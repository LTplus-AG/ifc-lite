/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * ifc-lite validate <file.ifc> [--express] [--json]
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
 * With `--express`, lazily loads `@ifc-lite/validate` and runs full EXPRESS
 * schema validation (WHERE, UNIQUE, INVERSE, global rules, header, attribute
 * types/cardinalities, record syntax, and duplicate STEP IDs).
 *
 * Exit codes:
 * - `0` — valid
 * - `1` — invalid (structural and/or EXPRESS findings) or CLI usage error
 * - `2` — requested `--express` validation could not run or evaluate completely
 *         (unreadable/invalid input, unsupported/missing schema, unevaluated
 *         rules or `evaluation_error`, or runtime validator failure)
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { computeValidationIssues, type ValidationIssue } from '@ifc-lite/sdk/headless/delivery';
import type { FindingCategory, NotEvaluated, ValidationFinding, ValidationReport } from '@ifc-lite/validate';
import { loadIfcFile, parseIfcBytes } from '../loader.js';
import { openModelInput } from '../model-input.js';
import { fatal, printJson } from '../output.js';

export { computeValidationIssues, namedElementTypes, quantifiableTypes, NAMED_ELEMENT_BASE_TYPES, QUANTIFIABLE_BASE_TYPES, type ValidationIssue } from '@ifc-lite/sdk/headless/delivery';

const USAGE = 'Usage: ifc-lite validate <file.ifc> [--express] [--json]';

type ExpressValidationStatus = 'valid' | 'invalid' | 'unsupported' | 'not-evaluated' | 'error';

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
}

interface ParsedValidateArgs {
  filePath: string;
  jsonOutput: boolean;
  express: boolean;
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
  const files: string[] = [];
  let afterDoubleDash = false;

  for (const arg of args) {
    if (!afterDoubleDash && arg === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith('-')) {
      if (arg === '--json') {
        jsonOutput = true;
      } else if (arg === '--express') {
        express = true;
      } else {
        fatal(`Unknown option for validate: ${arg}\n${USAGE}`);
      }
      continue;
    }
    files.push(arg);
  }

  if (files.length !== 1 || !files[0]) fatal(USAGE);
  return { filePath: files[0], jsonOutput, express };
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
  const location = finding.instance !== undefined && finding.entity
    ? `#${finding.instance} ${finding.entity}${finding.attribute ? ` (${finding.attribute})` : ''}`
    : finding.instance !== undefined
      ? (finding.message.includes(`#${finding.instance}`) ? '' : `#${finding.instance}`)
      : finding.attribute && !finding.message.includes(finding.attribute)
        ? finding.attribute
        : '';
  return location ? `${location}: ${finding.message}` : finding.message;
}

function expressSummaryToIssues(express: ExpressValidationSummary): ExpressValidationIssue[] {
  const issues: ExpressValidationIssue[] = express.findings.map(finding => ({
    severity: 'error',
    rule: finding.rule,
    message: formatFindingMessage(finding),
    ...(finding.instance !== undefined ? { entityId: finding.instance } : {}),
    source: 'express',
    category: finding.category,
    ...(finding.entity !== undefined ? { entity: finding.entity } : {}),
    ...(finding.attribute !== undefined ? { attribute: finding.attribute } : {}),
    ...(finding.schema !== undefined ? { schema: finding.schema } : {}),
  }));

  for (const entry of express.notEvaluated) {
    issues.push({
      severity: 'error',
      rule: 'express-not-evaluated',
      message: `${entry.owner}.${entry.label} (${entry.scope}) was not evaluated: ${entry.reason}`,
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
  } else if (express.status === 'unsupported' && issues.length === 0) {
    issues.push({
      severity: 'error',
      rule: 'schema-not-supported',
      message: `No generated validator for FILE_SCHEMA ${express.schemaIdentifiers.join(', ') || '(missing)'}`,
      source: 'express',
      category: 'schema',
    });
  } else if (express.status === 'invalid' && issues.length === 0) {
    issues.push({
      severity: 'error',
      rule: 'express-validation-failed',
      message: 'EXPRESS schema validation reported an invalid model with no detailed findings',
      source: 'express',
    });
  }

  return issues;
}

function statusBanner(valid: boolean, express?: ExpressValidationSummary): string {
  if (express) {
    if (express.status === 'unsupported') return 'UNSUPPORTED';
    if (express.status === 'not-evaluated') return 'NOT EVALUATED';
    if (express.status === 'error') return 'ERROR';
  }
  return valid ? 'VALID' : 'INVALID';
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

export async function validateCommand(args: string[], deps?: ValidateCommandDeps): Promise<void> {
  const { filePath, jsonOutput, express: wantsExpress } = parseValidateArgs(args);

  let store: IfcDataStore;
  if (wantsExpress) {
    try {
      const input = await openModelInput(filePath);
      store = await parseIfcBytes(input.bytes, input.label);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      process.stderr.write(`Error: ${message}\n`);
      process.exitCode = 2;
      return;
    }
  } else {
    store = await loadIfcFile(filePath);
  }

  const structuralIssues = computeValidationIssues(store);
  const express = wantsExpress ? await runExpressValidation(store, deps?.validateExpress) : undefined;
  const issues: ExpressValidationIssue[] = express
    ? [...structuralIssues, ...expressSummaryToIssues(express)]
    : structuralIssues;

  const errors = issues.filter(i => i.severity === 'error').length;
  const warnings = issues.filter(i => i.severity === 'warning').length;
  const info = issues.filter(i => i.severity === 'info').length;
  const valid = errors === 0 && (!express || express.status === 'valid');

  const schema = express
    ? (express.schemaIdentifiers[0] ?? null)
    : store.schemaVersion;

  const summary = {
    file: filePath,
    schema,
    entityCount: store.entityCount,
    valid,
    errors,
    warnings,
    info,
    issues,
    ...(express ? { express } : {}),
  };

  if (jsonOutput) {
    printJson(summary);
  } else {
    const status = statusBanner(summary.valid, express);
    process.stdout.write(`\n  ${status}: ${filePath}\n`);
    process.stdout.write(`  Schema: ${schema ?? 'unknown'}\n`);
    process.stdout.write(`  Entities: ${store.entityCount}\n`);
    if (express) writeExpressTextHeader(express);
    process.stdout.write('\n');
    for (const issue of issues) {
      const icon = issue.severity === 'error' ? 'ERR' : issue.severity === 'warning' ? 'WRN' : 'INF';
      process.stdout.write(`  [${icon}] ${issue.rule}: ${issue.message}\n`);
    }
    process.stdout.write(`\n  ${summary.errors} error(s), ${summary.warnings} warning(s), ${summary.info} info\n\n`);
  }

  if (express && (express.status === 'unsupported' || express.status === 'not-evaluated' || express.status === 'error')) {
    process.exitCode = 2;
  } else {
    process.exitCode = summary.valid ? 0 : 1;
  }
}
