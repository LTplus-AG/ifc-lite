/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite validate --verified`: runs the Rattle engine of
 * `@ifc-lite/validate/rattle` on the exact STEP bytes and reports its
 * findings, its coverage and an attestation bound to their SHA-256.
 */

import type { NotEvaluated, ValidationReport } from '@ifc-lite/validate';
import type { RattleAttestation, RattleFinding, RattleOptions, RattleValidationReport } from '@ifc-lite/validate/rattle';
import type { ValidationIssue } from '@ifc-lite/sdk/headless/read';

type OrdinaryChecks = NonNullable<RattleValidationReport['ordinary']>;

/** Cap on individual findings copied into `issues`; `verified.findings` stays complete. */
const VERIFIED_ISSUE_CAP = 50;

export interface VerifiedFlags {
  rattleBin?: string;
  rattleDocker?: string;
  rattleVerifySums?: string;
  rattleSchema?: string;
  fallback: boolean;
}

export type VerifiedStatus = 'valid' | 'invalid' | 'unsupported' | 'not-evaluated' | 'error' | 'unavailable';

export interface VerifiedSummary {
  status: VerifiedStatus;
  valid: boolean;
  schema: string | null;
  schemaIdentifiers: string[];
  schemaNote?: string;
  /** Texts in the HEADER section that hold characters outside ASCII directly. The file can still be valid. */
  headerNote?: string;
  findings: RattleFinding[];
  notEvaluated: NotEvaluated[];
  stats?: ValidationReport['stats'];
  attestation?: RattleAttestation;
  /** What the unproved TypeScript checker did for the rules outside the verified programs. */
  ordinary?: OrdinaryChecks;
  /** Why the engine did not run, for `unavailable` and `error`. */
  error?: string;
  /** Set when `--fallback` replaced an unavailable engine: its result is in `express` and is not verified. */
  fallback?: 'express';
}

export interface VerifiedIssue extends ValidationIssue {
  source?: 'rattle';
  category?: RattleFinding['category'];
  entity?: string;
  attribute?: string;
  schema?: string;
  span?: RattleFinding['span'];
}

export type VerifiedRunner = (source: Uint8Array, options: RattleOptions) => Promise<RattleValidationReport>;

export async function runVerifiedValidation(source: Uint8Array, flags: VerifiedFlags, runner?: VerifiedRunner): Promise<VerifiedSummary> {
  const none = { valid: false, schema: null, schemaIdentifiers: [], findings: [], notEvaluated: [] };
  try {
    const validate = runner ?? (await import('@ifc-lite/validate/rattle')).validateWithRattle;
    const report = await validate(source, {
      ...(flags.rattleBin !== undefined ? { binDir: flags.rattleBin } : {}),
      ...(flags.rattleDocker !== undefined ? { dockerImage: flags.rattleDocker } : {}),
      ...(flags.rattleVerifySums !== undefined ? { verifySums: flags.rattleVerifySums } : {}),
      ...(flags.rattleSchema !== undefined ? { expressSchema: flags.rattleSchema } : {}),
    });
    const status = report.schema === 'unsupported' && report.findings.length > 0 ? 'unsupported'
      : report.findings.length > 0 ? 'invalid'
        : report.valid && report.notEvaluated.length === 0 ? 'valid' : 'not-evaluated';
    return {
      status, valid: status === 'valid', schema: report.schema, schemaIdentifiers: report.schemaIdentifiers ?? [],
      ...(report.schemaNote !== undefined ? { schemaNote: report.schemaNote } : {}),
      ...(report.headerNote !== undefined ? { headerNote: report.headerNote } : {}),
      findings: report.findings, notEvaluated: report.notEvaluated, stats: report.stats, attestation: report.attestation,
      ...(report.ordinary !== undefined ? { ordinary: report.ordinary } : {}),
    };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    if (err instanceof Error && err.name === 'RattleUnavailableError') {
      return { ...none, status: 'unavailable', error, ...(flags.fallback ? { fallback: 'express' as const } : {}) };
    }
    return { ...none, status: 'error', error };
  }
}

/** The result of the whole command, and with it the exit code: 0, 1 or 2. */
export type VerifiedOutcome = 'valid' | 'invalid' | 'not-evaluated';

/** A confirmed error comes first. Without one, only a file with an answer to every check is valid. `other` stands for the checks beside the verified ones. */
export function verifiedOutcome({ status }: VerifiedSummary, other: { confirmedError: boolean; complete: boolean }): VerifiedOutcome {
  if (status === 'invalid' || other.confirmedError) return 'invalid';
  return status === 'valid' && other.complete ? 'valid' : 'not-evaluated';
}

/** Whether an open entry comes from the ordinary checker, and not from the verified programs. */
const isOrdinary = (entry: NotEvaluated, { ordinary }: VerifiedSummary): boolean => ordinary !== undefined && entry.owner === ordinary.checker;

export function verifiedIssues(verified: VerifiedSummary): VerifiedIssue[] {
  if (verified.fallback) {
    return [{
      severity: 'warning', rule: 'verified-engine-unavailable', source: 'rattle',
      message: `Not verified: ${verified.error}. --fallback ran the EXPRESS checks of @ifc-lite/validate instead.`,
    }];
  }
  if (verified.error !== undefined) {
    return [{ severity: 'error', rule: 'verified-validation-error', source: 'rattle', message: `Verified validation failed: ${verified.error}` }];
  }
  const issues = verified.findings.slice(0, VERIFIED_ISSUE_CAP).map((finding): VerifiedIssue => {
    const { instance, entity, attribute, schema, span } = finding;
    const subject = instance === undefined ? '' : `#${instance}${entity ? ` ${entity}` : ''}${attribute ? ` (${attribute})` : ''}: `;
    return {
      severity: 'error', rule: finding.rule, message: `${subject}${finding.message}`, source: 'rattle', category: finding.category,
      ...(instance !== undefined ? { entityId: instance } : {}), ...(entity !== undefined ? { entity } : {}),
      ...(attribute !== undefined ? { attribute } : {}), ...(schema !== undefined ? { schema } : {}), ...(span !== undefined ? { span } : {}),
    };
  });
  const hidden = verified.findings.length - VERIFIED_ISSUE_CAP;
  if (hidden > 0) {
    issues.push({
      severity: 'error', rule: 'verified-findings-summary', source: 'rattle',
      message: `${hidden} more verified finding(s) not listed (${verified.findings.length} total; see --json verified.findings)`,
    });
  }
  for (const entry of verified.notEvaluated) {
    const message = isOrdinary(entry, verified) ? `${entry.label} is open: ${entry.reason}`
      : `${entry.owner === 'rattle' ? '' : `${entry.owner} `}${entry.label} was not evaluated: ${entry.reason}`;
    issues.push({ severity: 'error', rule: 'verified-not-evaluated', source: 'rattle', message });
  }
  return issues;
}

function ordinaryResult({ status, open, evaluations }: OrdinaryChecks): string {
  if (status === 'not-run') return 'did not check these parts, because the syntax, ids or references are broken';
  if (status === 'failed') return 'stopped, so these parts are open';
  return `checked these parts and ${open === 0 ? 'found no broken rule' : `leaves ${open} open, listed below`} (${evaluations} rule evaluations)`;
}

export function writeVerifiedTextHeader(verified: VerifiedSummary): void {
  const { attestation } = verified;
  if (!attestation) {
    process.stdout.write(`  Verified: ${verified.fallback ? 'no, the verified programs did not run' : verified.status} (${verified.error})\n`);
    return;
  }
  const { counts, placements } = attestation;
  // This line is about the Rattle programs alone; the ordinary checker has its own line below.
  const open = verified.notEvaluated.some(entry => !isOrdinary(entry, verified));
  // An unsupported schema is a finding. Without one, either the pre-check stopped before any program ran
  // or a v0.3.0+ program refused the file directly with exit status 65 (NOT SUPPORTED).
  const stopped = verified.schema === 'unsupported' && verified.findings.length === 0;
  const programsRan = (attestation.binariesUsed?.length ?? 0) > 0;
  const result = verified.findings.length > 0 || verified.status === 'unsupported' ? `${verified.status}${open ? ', and not fully checked' : ''}`
    : open ? 'not fully checked, no violation found'
      : `no violation found, all ${Object.keys(attestation.checks).length} checks of the Rattle programs complete`;
  process.stdout.write(stopped
    ? (programsRan ? '  Verified: not checked, the verified programs refused this file as unsupported\n' : '  Verified: not checked, no program ran on this file\n')
    : `  Verified: ${result} (${verified.schema}, ${counts.records} records, ${counts.fields} fields, ${counts.findings} finding(s))\n`);
  if (attestation.transport === 'docker') {
    process.stdout.write(`  Transport: docker${attestation.dockerImage ? ` (${attestation.dockerImage})` : ''}\n`);
    if (attestation.dockerImageId) process.stdout.write(`  Image id: ${attestation.dockerImageId}\n`);
  }
  if (attestation.manifestSha256) {
    process.stdout.write(`  Manifest SHA-256: ${attestation.manifestSha256}\n`);
  }
  process.stdout.write(`  SHA-256: ${attestation.sourceSha256}\n`);
  process.stdout.write(`  Placements: ${placements.total} (${placements.rational} rational, ${placements.irrational} irrational, ${placements.errors} errors)\n`);
  const { checks } = attestation;
  process.stdout.write(`  WHERE rules: ${checks['entity-where'] === 'complete'
    ? `${attestation.whereApplications} applications of ${attestation.whereRulesCompiled} compiled rules, ${attestation.whereFailures} failures, ${attestation.whereUnknown} unknown`
    : checks['entity-where']}\n`);
  process.stdout.write(`  Attribute types: ${checks['attribute-type'] === 'complete'
    ? `${attestation.typeSlotsChecked} values, ${attestation.typeFailures} failures` : checks['attribute-type']}\n`);
  if (verified.schemaNote) process.stdout.write(`  Note: ${verified.schemaNote}\n`);
  if (verified.headerNote) process.stdout.write(`  Note: ${verified.headerNote}\n`);
  process.stdout.write(`  Not covered: ${attestation.notCovered.join('; ')}\n`);
  const { ordinary } = verified;
  if (ordinary) process.stdout.write(`  Not proved: the ordinary checker ${ordinary.checker} ${ordinaryResult(ordinary)}\n`);
}
