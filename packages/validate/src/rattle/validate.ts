/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Validates one IFC file with the formally verified Rattle programs and binds the result to the file's SHA-256. */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { NotEvaluated, ValidationReport } from '../engine/findings.js';
import { fileSchemaIdentifier, loadSchema, releaseFor, type SchemaRelease } from '../index.js';
import { headerBoundaryReached } from '../runtime/step-reader.js';
import {
  ledgerFindings, projectFinding, relationFindings, shapeFindings, type LedgerCounts, type RelationCounts,
} from './findings.js';
import { Engine, type CheckResult } from './engine.js';
import { refusalFindings } from './integrity.js';
import { locateRattleBinaries, type RattleBinaries, type RattleBinaryName } from './locate.js';
import { placementFindings, type PlacementCounts } from './placements.js';
import { readParseReport } from './protocol.js';
import { RattleExecutionError, RattleUnavailableError, type ProgramResult } from './run.js';
import { SourceIndex, type RattleCheck, type RattleFinding } from './source-index.js';

export interface RattleOptions {
  /** Directory with the verified programs. See `locateRattleBinaries` for the default search. */
  binDir?: string;
  /**
   * EXPRESS schema (`.exp`) for the field ledger, as a path or its bytes. IFC2X3 needs
   * `IFC2X3_TC1.exp`; without this option it is looked up beside the programs.
   */
  expressSchema?: string | Uint8Array;
  /** Time limit for each program in milliseconds. A check that exceeds it is listed in `notEvaluated`. Default: 10 minutes. */
  timeoutMs?: number;
}

/**
 * - `complete`: the program decided the whole file.
 * - `timed-out`: the program ran into `timeoutMs`, so the check is undecided.
 * - `not-installed`: the program directory lacks the program for this check.
 * - `refused`: the program gave no report because the file fails a precondition.
 * - `unsupported`: no verified program covers this check for the file's schema.
 */
export type RattleCheckStatus = 'complete' | 'timed-out' | 'not-installed' | 'refused' | 'unsupported';

export interface RattleAttestation {
  engine: 'rattle';
  /** SHA-256 of the exact bytes the programs read. Every span is an offset into them. */
  sourceSha256: string;
  sourceBytes: number;
  schemaFamily: SchemaRelease | null;
  /** SHA-256 of the `.exp` file, when the field ledger was compiled from one. */
  expressSchemaSha256?: string;
  binariesUsed: Array<{ name: RattleBinaryName; sha256: string }>;
  checks: Record<RattleCheck, RattleCheckStatus>;
  /** Rule families outside the verified engine. A valid report makes no claim about them. */
  notCovered: string[];
  counts: LedgerCounts & RelationCounts & { shapes: { checked: number; violations: number }; findings: number };
  placements: PlacementCounts;
}

export interface RattleValidationReport extends ValidationReport {
  findings: RattleFinding[];
  attestation: RattleAttestation;
}

const NOT_COVERED = [
  'attribute value types and aggregate bounds',
  'entity WHERE rules other than IfcShapeModel.WR11, single-attribute sign rules and the local placement rules',
  'defined-type WHERE rules other than sign rules on direct attributes',
  'global rules other than IfcSingleProjectInstance',
  'FILE_DESCRIPTION and FILE_NAME header attributes',
];

const DEFAULT_TIMEOUT_MS = 600_000;
const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

function declaredSchema(source: Buffer): string | undefined {
  for (let end = Math.min(source.length, 1 << 16); ; end = Math.min(source.length, end * 2)) {
    const text = source.toString('latin1', 0, end);
    if (end === source.length || headerBoundaryReached(text)) return fileSchemaIdentifier(text);
  }
}

async function expressBytes(family: SchemaRelease, options: RattleOptions, binaries: RattleBinaries): Promise<Uint8Array | undefined> {
  if (options.expressSchema !== undefined) {
    return typeof options.expressSchema === 'string' ? readFile(options.expressSchema) : options.expressSchema;
  }
  if (family !== 'IFC2X3' || !binaries.binDir) return undefined;
  for (const directory of [binaries.binDir, join(binaries.binDir, 'schemas'), join(dirname(binaries.binDir), 'schemas')]) {
    try {
      return await readFile(join(directory, 'IFC2X3_TC1.exp'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return undefined;
}

function emptyAttestation(source: Buffer, schemaFamily: SchemaRelease | null): RattleAttestation {
  return {
    engine: 'rattle', sourceSha256: sha256(source), sourceBytes: source.length, schemaFamily, binariesUsed: [],
    checks: {
      integrity: 'unsupported', 'field-ledger': 'unsupported', 'shape-wr11': 'unsupported', inverse: 'unsupported',
      unique: 'unsupported', 'single-project': 'unsupported', placement: 'unsupported',
    },
    notCovered: [...NOT_COVERED],
    counts: {
      records: 0, fields: 0, abstract: 0, wrongArity: 0, failedFields: 0, signChecks: 0, findings: 0, shapes: { checked: 0, violations: 0 },
      inverse: { rules: 0, checked: 0, violations: 0 }, unique: { rules: 0, checked: 0, unset: 0, violations: 0 },
    },
    placements: { total: 0, rational: 0, irrational: 0, errors: 0, irrationalIds: [], errorIds: [] },
  };
}

/** `ifc-certify` counts its own rows. Different totals mean the adapter read them wrongly. */
function checkSummary(summary: readonly number[], { counts, placements }: RattleAttestation): void {
  const { records, failedFields, abstract, wrongArity, inverse, unique, shapes } = counts;
  const read = [
    records, failedFields, abstract, wrongArity, inverse.checked, inverse.violations, unique.checked, unique.violations,
    shapes.checked, shapes.violations, summary[10], placements.rational, placements.irrational, placements.errors,
  ];
  if (read.some((count, i) => count !== summary[i])) {
    throw new RattleExecutionError(`The rows of ifc-certify add up to ${read.join(' ')}, but its summary says ${summary.join(' ')}`);
  }
}

/** The report plus the raw material `compareWithJsValidator` needs to decide what the engine covered. */
export interface RattleRun {
  report: RattleValidationReport;
  source: Buffer;
  index?: SourceIndex;
  ledger?: Buffer;
}

export async function runRattle(input: Uint8Array | string, options: RattleOptions = {}): Promise<RattleRun> {
  const started = Date.now();
  // A view, not a copy: callers must not change the bytes while the programs read them.
  const source = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const located = locateRattleBinaries(options.binDir);
  if (!located.available) throw new RattleUnavailableError(located.reason ?? 'The verified Rattle programs are unavailable');

  const declared = declaredSchema(source);
  const family = declared === undefined ? undefined : releaseFor(declared);
  const attestation = emptyAttestation(source, family ?? null);
  const schemaIdentifiers = declared === undefined ? [] : [declared];
  if (!family) {
    const message = `No verified rules for FILE_SCHEMA ${declared ?? '(missing)'}`;
    attestation.counts.findings = 1;
    return {
      source,
      report: {
        schema: 'unsupported', schemaIdentifiers, valid: false, notEvaluated: [], attestation,
        findings: [{ category: 'schema', rule: 'schema-not-supported', message, check: 'integrity' }],
        stats: { instances: 0, entityRuleEvaluations: 0, typeRuleEvaluations: 0, milliseconds: Date.now() - started },
      },
    };
  }

  const schema = await loadSchema(family);
  const express = await expressBytes(family, options, located);
  if (express) attestation.expressSchemaSha256 = sha256(express);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // IFC2X3 has no compiled tables, so only its field ledger can be checked, from the .exp file.
  const mode = family === 'IFC4' ? '4' : family === 'IFC4X3' ? '3' : undefined;
  const engine = new Engine(located.binaries, source, timeoutMs);
  const { parse: parsed, integrity, ledger, shapes, relations, project, placements, summary } = await engine.collect(mode, express);

  const parse = readParseReport(parsed.stdout);
  const index = new SourceIndex(source, parse.rows, schema);
  const findings: RattleFinding[] = [];
  const notEvaluated: NotEvaluated[] = [];
  const { checks, counts } = attestation;
  checks.integrity = 'complete';
  refusalFindings(index, integrity.status, parse.errorOffset, findings);
  // A defect found above explains why a program refuses the file. Any other refusal leaves the check undecided.
  const explained = findings.length > 0;
  const settle = (check: RattleCheck, label: string, result: CheckResult): result is ProgramResult => {
    if (!result) return false;
    if (typeof result === 'string') {
      checks[check] = result;
      const reason = result === 'timed-out' ? `The verified program did not finish within ${timeoutMs} ms` : `The verified program is missing in ${located.binDir}`;
      notEvaluated.push({ scope: 'schema', owner: 'rattle', label, reason });
      return false;
    }
    checks[check] = result.status === 1 ? 'refused' : 'complete';
    if (result.status !== 1) return true;
    if (!explained) notEvaluated.push({ scope: 'schema', owner: 'rattle', label, reason: `The verified program refused the file. ${REFUSAL_HINT[check] ?? ''}`.trim() });
    return false;
  };

  if (settle('field-ledger', 'field ledger', ledger)) Object.assign(counts, ledgerFindings(index, ledger.stdout, findings));
  else if (!ledger) {
    notEvaluated.push({ scope: 'schema', owner: 'rattle', label: 'field ledger', reason: 'IFC2X3 needs IFC2X3_TC1.exp; pass it as the EXPRESS schema' });
  }
  if (settle('shape-wr11', 'IfcShapeModel.WR11', shapes)) counts.shapes = shapeFindings(index, shapes.stdout, findings);
  if (settle('inverse', 'INVERSE and UNIQUE rules', relations)) Object.assign(counts, relationFindings(index, relations.stdout, findings));
  checks.unique = checks.inverse;
  // Status 3 means the project count passed but the graph check, reported above, failed.
  if (settle('single-project', 'IfcSingleProjectInstance.WR1', project) && project.status === 2) findings.push(projectFinding(index));
  if (settle('placement', 'local placements', placements)) attestation.placements = placementFindings(index, placements.stdout, findings, notEvaluated);
  if (summary) checkSummary(summary, attestation);
  if (!mode) attestation.notCovered.push(`IfcShapeModel.WR11, INVERSE cardinalities and UNIQUE rules of ${schema.name}`);

  for (const finding of findings) finding.schema = schema.name;
  counts.findings = findings.length;
  attestation.binariesUsed = await Promise.all([...engine.used].map(async ([name, path]) => ({ name, sha256: sha256(await readFile(path)) })));
  const report: RattleValidationReport = {
    schema: schema.name, schemaIdentifiers, valid: findings.length === 0 && notEvaluated.length === 0, findings, notEvaluated, attestation,
    stats: {
      instances: parse.rows.length, entityRuleEvaluations: counts.shapes.checked + attestation.placements.total,
      typeRuleEvaluations: counts.signChecks, milliseconds: Date.now() - started,
    },
  };
  if (declared!.toUpperCase() !== schema.upperName) report.schemaNote = `FILE_SCHEMA ${declared} was validated with the ${schema.name} tables.`;
  return { report, source, index, ledger: typeof ledger === 'object' && checks['field-ledger'] === 'complete' ? ledger.stdout : undefined };
}

const REFUSAL_HINT: Partial<Record<RattleCheck, string>> = {
  'field-ledger': 'The header must hold exactly one FILE_SCHEMA label that the schema tables accept.',
  'shape-wr11': 'A representation list or map does not hold plain references.',
};

/**
 * Validate an IFC-SPF file with the verified engine. Throws `RattleUnavailableError`
 * when the programs are not installed and `RattleExecutionError` when one gives no usable answer.
 */
export async function validateWithRattle(source: Uint8Array | string, options: RattleOptions = {}): Promise<RattleValidationReport> {
  return (await runRattle(source, options)).report;
}

export { RattleExecutionError, RattleUnavailableError };
