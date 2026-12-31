/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite validate <file.ifc> [--express] [--verified [--rattle-bin <dir>]] [--json]
 *
 * Perform structural validation checks on an IFC file:
 * - Schema version detection
 * - Required entity presence (IfcProject, IfcSite, IfcBuilding)
 * - Spatial structure completeness
 * - Orphan entity detection
 * - GlobalId uniqueness
 * - Reference integrity (#N references that point at no entity)
 * - Physical vs structural analysis model consistency (#9668)
 *
 * With `--express`, lazily loads `@ifc-lite/validate` and additionally runs
 * compiled buildingSMART EXPRESS schema checks against the parsed model using
 * the bundled schema tables (`IFC2X3` from IFC2X3 TC1, `IFC4_ADD2_TC1` from
 * IFC4 ADD2 TC1, and `IFC4X3_DEV_923b0514` for IFC4X3/IFC4X3_ADD2). Inputs
 * must first pass the CLI STEP envelope and record pre-parse (`validateStepInput`
 * / `assertParsedEntities`); malformed statements alongside at least one
 * parseable record are reported by `@ifc-lite/validate` as `record-syntax`.
 *
 * With `--verified`, runs the formally verified Rattle engine on the same bytes
 * (see `validate-verified.ts`). A confirmed error then gives `1`, also when a
 * check stayed open; without one, any check or rule without an answer gives `2`.
 * The ordinary TypeScript checker looks at the rules outside those programs. A
 * rule that it finds broken is not a confirmed error, so it also gives `2`.
 *
 * Exit codes:
 * - `0` — valid
 * - `1` — invalid (structural, EXPRESS and/or verified findings) or CLI usage error
 * - `2` — requested `--express` or `--verified` validation could not run or
 *         evaluate completely (unreadable/non-STEP/truncated/unparseable input,
 *         unsupported or missing schema, unevaluated rules or `evaluation_error`,
 *         missing verified programs without `--fallback`, or runtime validator failure)
 */

import { validateStepInput, type IfcDataStore } from '@ifc-lite/parser';
import { computeValidationIssuesAsync, type ValidationIssue } from '@ifc-lite/sdk/headless/read';
import type { FindingCategory, NotEvaluated, ValidationFinding, ValidationReport } from '@ifc-lite/validate';
import { loadIfcFile, parseIfcBytes } from '../loader.js';
import { openModelInput } from '../model-input.js';
import { fatal, printJson } from '../output.js';
import {
  runVerifiedValidation, verifiedIssues, verifiedOutcome, writeVerifiedTextHeader, type VerifiedFlags, type VerifiedIssue, type VerifiedRunner, type VerifiedSummary,
} from './validate-verified.js';

const USAGE = 'Usage: ifc-lite validate <file.ifc> [--express] [--verified [--rattle-bin <dir> | --rattle-docker <image>] [--rattle-verify-sums <SHA256SUMS>] [--rattle-schema <file.exp>] [--fallback]] [--json]';

/** Cap on individual EXPRESS findings copied into `issues` (matching `validation-issues.ts`); `express.findings` stays complete. */
const EXPRESS_ISSUE_CAP = 50;

type ExpressValidationStatus = 'valid' | 'invalid' | 'unsupported' | 'not-evaluated' | 'error';

const INCOMPLETE_EXPRESS_BANNERS: Partial<Record<ExpressValidationStatus, string>> = {
  unsupported: 'UNSUPPORTED',
  'not-evaluated': 'NOT EVALUATED',
  error: 'ERROR',
};

interface ExpressValidationIssue extends ValidationIssue {
  source?: 'express';
  category?: FindingCategory;
  entity?: string;
  attribute?: string;
  schema?: string;
}

interface ExpressValidationSummary {
  status: ExpressValidationStatus;
  valid: boolean;
  schema: string | null;
  schemaIdentifiers: string[];
  schemaNote?: string;
  findings: ValidationFinding[];
  notEvaluated: NotEvaluated[];
  stats: ValidationReport['stats'];
  error?: string;
}

interface ValidateCommandDeps {
  validateExpress?: (store: IfcDataStore) => Promise<ValidationReport>;
  validateVerified?: VerifiedRunner;
}

interface ParsedValidateArgs {
  filePath: string;
  jsonOutput: boolean;
  express: boolean;
  /** Set when `--verified` was given. */
  verified?: VerifiedFlags;
}

const EMPTY_EXPRESS_STATS: ValidationReport['stats'] = {
  instances: 0,
  entityRuleEvaluations: 0,
  typeRuleEvaluations: 0,
  milliseconds: 0,
};

function parseValidateArgs(args: readonly string[]): ParsedValidateArgs {
  let jsonOutput = false;
  let express = false;
  let verified = false;
  const flags: VerifiedFlags = { fallback: false };
  const files: string[] = [];
  let afterDoubleDash = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith('-')) {
      if (arg === '--json') {
        jsonOutput = true;
      } else if (arg === '--express') {
        express = true;
      } else if (arg === '--verified') {
        verified = true;
      } else if (arg === '--fallback') {
        flags.fallback = true;
      } else if (arg === '--rattle-bin' || arg === '--rattle-schema' || arg === '--rattle-docker' || arg === '--rattle-verify-sums') {
        const value = args[++i];
        if (!value || value.startsWith('-')) fatal(`${arg} needs a value\n${USAGE}`);
        if (arg === '--rattle-bin') flags.rattleBin = value;
        else if (arg === '--rattle-schema') flags.rattleSchema = value;
        else if (arg === '--rattle-docker') flags.rattleDocker = value;
        else flags.rattleVerifySums = value;
      } else {
        fatal(`Unknown option for validate: ${arg}\n${USAGE}`);
      }
      continue;
    }
    files.push(arg);
  }

  if (files.length !== 1 || !files[0]) fatal(USAGE);
  const hasVerifiedOnlyFlag = flags.fallback
    || flags.rattleBin !== undefined
    || flags.rattleSchema !== undefined
    || flags.rattleDocker !== undefined
    || flags.rattleVerifySums !== undefined;
  if (!verified && hasVerifiedOnlyFlag) {
    fatal(`--rattle-bin, --rattle-docker, --rattle-verify-sums, --rattle-schema and --fallback need --verified\n${USAGE}`);
  }
  if (flags.rattleBin !== undefined && flags.rattleDocker !== undefined) {
    fatal(`--rattle-bin and --rattle-docker cannot be used together\n${USAGE}`);
  }
  return { filePath: files[0], jsonOutput, express, ...(verified ? { verified: flags } : {}) };
}

function classifyExpressStatus(report: ValidationReport): ExpressValidationStatus {
  if (report.schema === 'unsupported') return 'unsupported';
  if (report.notEvaluated.length > 0 || report.findings.some(f => f.category === 'evaluation_error')) {
    return 'not-evaluated';
  }
  if (!report.valid || report.findings.length > 0) return 'invalid';
  return 'valid';
}

async function runExpressValidation(
  store: IfcDataStore,
  runner?: (store: IfcDataStore) => Promise<ValidationReport>,
): Promise<ExpressValidationSummary> {
  try {
    const validate = runner ?? (await import('@ifc-lite/validate')).validateDataStore;
    const report = await validate(store);
    const status = classifyExpressStatus(report);
    return {
      status,
      valid: status === 'valid',
      schema: report.schema,
      schemaIdentifiers: report.schemaIdentifiers ?? store.sourceHeader?.schemaIdentifiers ?? [],
      ...(report.schemaNote !== undefined ? { schemaNote: report.schemaNote } : {}),
      findings: report.findings,
      notEvaluated: report.notEvaluated,
      stats: report.stats,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      status: 'error',
      valid: false,
      schema: null,
      schemaIdentifiers: store.sourceHeader?.schemaIdentifiers ?? [],
      findings: [],
      notEvaluated: [],
      stats: { ...EMPTY_EXPRESS_STATS },
      error: message,
    };
  }
}

function formatFindingMessage(finding: ValidationFinding): string {
  const attribute = finding.attribute && finding.attribute !== finding.rule ? finding.attribute : undefined;
  const location = finding.instance !== undefined && finding.entity
    ? `#${finding.instance} ${finding.entity}${attribute ? ` (${attribute})` : ''}`
    : finding.instance !== undefined
      ? (new RegExp(`#${finding.instance}(?!\\d)`).test(finding.message) ? '' : `#${finding.instance}`)
      : attribute && !finding.message.includes(attribute)
        ? attribute
        : '';
  return location ? `${location}: ${finding.message}` : finding.message;
}

function findingToIssue(finding: ValidationFinding): ExpressValidationIssue {
  return {
    severity: 'error',
    rule: finding.rule,
    message: formatFindingMessage(finding),
    ...(finding.instance !== undefined ? { entityId: finding.instance } : {}),
    source: 'express',
    category: finding.category,
    ...(finding.entity !== undefined ? { entity: finding.entity } : {}),
    ...(finding.attribute !== undefined ? { attribute: finding.attribute } : {}),
    ...(finding.schema !== undefined ? { schema: finding.schema } : {}),
  };
}

function expressSummaryToIssues(express: ExpressValidationSummary): ExpressValidationIssue[] {
  // Prioritize evaluation_error findings before ordinary findings so the exit-2
  // trigger is never hidden behind the 50-item summary cap while express.findings
  // preserves every verbatim finding in full.
  const orderedFindings = express.findings.length > EXPRESS_ISSUE_CAP
    ? [
        ...express.findings.filter(f => f.category === 'evaluation_error'),
        ...express.findings.filter(f => f.category !== 'evaluation_error'),
      ]
    : express.findings;

  const issues: ExpressValidationIssue[] = orderedFindings.slice(0, EXPRESS_ISSUE_CAP).map(findingToIssue);
  if (orderedFindings.length > EXPRESS_ISSUE_CAP) {
    issues.push({
      severity: 'error',
      rule: 'express-findings-summary',
      message: `${orderedFindings.length - EXPRESS_ISSUE_CAP} more EXPRESS finding(s) not listed (${orderedFindings.length} total; see --json express.findings)`,
      source: 'express',
    });
  }

  for (const entry of express.notEvaluated.slice(0, EXPRESS_ISSUE_CAP)) {
    issues.push({
      severity: 'error',
      rule: 'express-not-evaluated',
      message: `${entry.owner}.${entry.label} (${entry.scope}) was not evaluated: ${entry.reason}`,
      source: 'express',
    });
  }
  if (express.notEvaluated.length > EXPRESS_ISSUE_CAP) {
    issues.push({
      severity: 'error',
      rule: 'express-not-evaluated',
      message: `${express.notEvaluated.length - EXPRESS_ISSUE_CAP} more unevaluated EXPRESS rule(s) not listed (${express.notEvaluated.length} total; see --json express.notEvaluated)`,
      source: 'express',
    });
  }

  if (express.status === 'error') {
    issues.push({
      severity: 'error',
      rule: 'express-validation-error',
      message: `EXPRESS validation failed: ${express.error ?? 'unknown error'}`,
      source: 'express',
    });
  } else if (express.status !== 'valid' && issues.length === 0) {
    issues.push({
      severity: 'error',
      rule: express.status === 'unsupported' ? 'schema-not-supported' : 'express-validation-failed',
      message: `EXPRESS validation did not pass (${express.status})`,
      source: 'express',
    });
  }

  return issues;
}

function writeExpressTextHeader(express: ExpressValidationSummary): void {
  if (express.status === 'unsupported') {
    const declared = express.schemaIdentifiers.length > 0 ? express.schemaIdentifiers.join(', ') : '(missing)';
    process.stdout.write(`  EXPRESS: unsupported (declared: ${declared})\n`);
  } else if (express.status === 'error') {
    process.stdout.write(`  EXPRESS: error (${express.error ?? 'unknown error'})\n`);
  } else {
    const details: string[] = [];
    if (express.schema) details.push(`table: ${express.schema}`);
    details.push(`${express.stats.instances} instances`);
    details.push(`${express.stats.entityRuleEvaluations} entity rules`);
    details.push(`${express.stats.typeRuleEvaluations} type rules`);
    const evalErrors = express.findings.filter(f => f.category === 'evaluation_error').length;
    if (evalErrors > 0) details.push(`${evalErrors} evaluation error(s)`);
    if (express.notEvaluated.length > 0) details.push(`${express.notEvaluated.length} not evaluated`);
    process.stdout.write(`  EXPRESS: ${express.status} (${details.join(', ')})\n`);
  }
  if (express.schemaNote) {
    process.stdout.write(`  Note: ${express.schemaNote}\n`);
  }
}

const incompleteBannerOf = ({ status }: VerifiedSummary): string =>
  status === 'unsupported' ? 'UNSUPPORTED' : status === 'error' ? 'ERROR' : 'NOT EVALUATED';

export async function validateCommand(args: string[], deps?: ValidateCommandDeps): Promise<void> {
  const { filePath, jsonOutput, express: requestsExpress, verified: verifiedFlags } = parseValidateArgs(args);

  let store: IfcDataStore;
  let stepBytes: Uint8Array | undefined;
  if (requestsExpress || verifiedFlags) {
    try {
      const input = await openModelInput(filePath);
      store = await parseIfcBytes(input.bytes, input.label);
      // The STEP text itself, which for an .ifczip is not the file on disk.
      if (verifiedFlags) stepBytes = await validateStepInput(input.bytes, input.label);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Error: ${message}\n`);
      process.exitCode = 2;
      return;
    }
  } else {
    store = await loadIfcFile(filePath);
  }

  const verified = verifiedFlags && stepBytes ? await runVerifiedValidation(stepBytes, verifiedFlags, deps?.validateVerified) : undefined;
  if (verified?.status === 'unavailable' && !verified.fallback) {
    process.stderr.write(`Error: ${verified.error}\nAdd --fallback to run the unverified EXPRESS checks instead.\n`);
    process.exitCode = 2;
    return;
  }
  const wantsExpress = requestsExpress || verified?.fallback === 'express';

  const structuralIssues = await computeValidationIssuesAsync(store);
  const express = wantsExpress ? await runExpressValidation(store, deps?.validateExpress) : undefined;
  const issues: Array<ExpressValidationIssue | VerifiedIssue> = [
    ...structuralIssues,
    ...(express ? expressSummaryToIssues(express) : []),
    ...(verified ? verifiedIssues(verified) : []),
  ];

  const errors = issues.filter(i => i.severity === 'error').length;
  const warnings = issues.filter(i => i.severity === 'warning').length;
  const info = issues.filter(i => i.severity === 'info').length;
  // Under --fallback no verified program ran, so the result is that of --express.
  const outcome = verified && !verified.fallback
    ? verifiedOutcome(verified, {
      confirmedError: structuralIssues.some(i => i.severity === 'error')
        || (express !== undefined && express.status !== 'unsupported' && express.findings.some(f => f.category !== 'evaluation_error')),
      complete: !express || express.status === 'valid' || express.status === 'invalid',
    })
    : undefined;
  const valid = outcome ? outcome === 'valid' : errors === 0 && (!express || express.status === 'valid');

  const schema = express
    ? (express.schemaIdentifiers[0] ?? null)
    : verified?.attestation
      ? (verified.schemaIdentifiers[0] ?? null)
      : store.schemaVersion;

  const summary = {
    file: filePath,
    schema,
    entityCount: store.entityCount,
    valid,
    ...(outcome ? { status: outcome } : {}),
    errors,
    warnings,
    info,
    issues,
    ...(express ? { express } : {}),
    ...(verified ? { verified } : {}),
  };

  const incompleteBanner = outcome
    ? (outcome === 'not-evaluated' ? incompleteBannerOf(verified!) : undefined)
    : express && INCOMPLETE_EXPRESS_BANNERS[express.status];

  if (jsonOutput) {
    printJson(summary);
  } else {
    const status = (incompleteBanner ?? (summary.valid ? 'VALID' : 'INVALID')) + (verified?.fallback ? ' (not verified)' : outcome === 'valid' ? ' (not everything proved)' : '');
    process.stdout.write(`\n  ${status}: ${filePath}\n`);
    process.stdout.write(`  Schema: ${schema ?? 'unknown'}\n`);
    process.stdout.write(`  Entities: ${store.entityCount}\n`);
    if (express) writeExpressTextHeader(express);
    if (verified) writeVerifiedTextHeader(verified);
    process.stdout.write('\n');
    for (const issue of issues) {
      const icon = issue.severity === 'error' ? 'ERR' : issue.severity === 'warning' ? 'WRN' : 'INF';
      const tag = issue.category === 'evaluation_error' ? ' [evaluation_error]' : '';
      process.stdout.write(`  [${icon}] ${issue.rule}${tag}: ${issue.message}\n`);
    }
    process.stdout.write(`\n  ${summary.errors} error(s), ${summary.warnings} warning(s), ${summary.info} info\n\n`);
  }

  process.exitCode = incompleteBanner ? 2 : (summary.valid ? 0 : 1);
}
