/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Validates one IFC file with the Rattle programs and binds the result to the file's SHA-256. */

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { NotEvaluated, ValidationReport } from '../engine/findings.js';
import { fileSchemaIdentifier, loadSchema, releaseFor, type SchemaRelease } from '../index.js';
import { ambiguityOf } from '@ifc-lite/encoding';
import { headerBoundaryReached } from '../runtime/step-reader.js';
import { ambiguousReport, programUnsupportedReport } from './ambiguous.js';
import {
  ledgerFindings, projectFinding, relationFindings, shapeFindings, type LedgerCounts, type RelationCounts,
} from './findings.js';
import type { DockerTransportOptions } from './docker.js';
import { Engine, UNSUPPORTED_INPUT_STATUS, type CheckResult, type EngineReports } from './engine.js';
import { loadPrograms, resolveExecution, sha256 } from './execution.js';
import { refusalFindings } from './integrity.js';
import type { RattleBinaries, RattleBinaryName, RattleBundleName } from './locate.js';
import { openNumbers } from './numbers.js';
import { runOrdinaryChecks, type OrdinaryChecks } from './ordinary.js';
import { CHECK_LABELS, openChecks, openRules, notCovered, REFUSAL_HINT, stringFindings, uncoveredFamilies } from './open-checks.js';
import { placementFindings, type PlacementCounts } from './placements.js';
import { readParseReport } from './protocol.js';
import { typeFindings, whereFindings, type TypeCounts, type WhereCounts } from './rules.js';
import { RattleExecutionError, RattleUnavailableError, type ProgramResult } from './run.js';
import { SourceIndex, type RattleCheck, type RattleFinding } from './source-index.js';
import { checkHeaderStrings, scanHeader } from './strings.js';

export interface RattleOptions {
  /** Directory with the verified programs. See `locateRattleBinaries` for the default search. */
  binDir?: string;
  /**
   * Docker image with the verified Linux x64 programs, built from `docker/rattle/Dockerfile`.
   * Defaults to `IFC_LITE_RATTLE_DOCKER` when neither `binDir` nor `IFC_LITE_RATTLE_BIN` is set.
   */
  dockerImage?: string;
  /** Advanced Docker CLI overrides (binary path or spawn hook for testing). */
  dockerTransport?: DockerTransportOptions;
  /**
   * `SHA256SUMS` manifest (file path or raw bytes). The programs and the rule tables, in a directory or
   * in a Docker image, are compared with it before any program runs. Throws `RattleIntegrityError` on
   * a difference or a missing entry.
   */
  verifySums?: string | Uint8Array;
  /**
   * EXPRESS schema (`.exp`) for the field ledger, as a path or its bytes. IFC2X3 needs
   * `IFC2X3_TC1.exp`; without this option it is looked up beside the programs.
   */
  expressSchema?: string | Uint8Array;
  /** Time limit for each program in milliseconds. A check that exceeds it is listed in `notEvaluated`. Default: 10 minutes. */
  timeoutMs?: number;
  /**
   * Also run the generated TypeScript validator on the rule families in `attestation.notCovered`.
   * A rule that it finds broken or cannot decide is listed in `notEvaluated` and is never a finding,
   * because no proof stands behind it. Default: true. With `false`, `valid` says nothing about these families.
   */
  ordinaryChecks?: boolean;
}

export type RattleTransport = 'local' | 'docker';

/**
 * - `complete`: the program decided the whole file.
 * - `timed-out`: the program ran into `timeoutMs`, so the check is undecided.
 * - `not-installed`: the program directory lacks the program for this check.
 * - `refused`: the program gave no report because the file fails a precondition.
 * - `unsupported`: no verified program covers this check for the file's schema.
 */
export type RattleCheckStatus = 'complete' | 'timed-out' | 'not-installed' | 'refused' | 'unsupported';

/** The totals of `ifc-where` and `ifc-type` are zero unless their check is `complete`. */
export interface RattleAttestation extends WhereCounts, TypeCounts {
  engine: 'rattle';
  /** How the verified Linux x64 programs were executed (`local` or `docker`). */
  transport: RattleTransport;
  /** OCI image reference when `transport === 'docker'`. */
  dockerImage?: string;
  /** Id of the image that was read and run. A tag in `dockerImage` can point to another image later. */
  dockerImageId?: string;
  /** SHA-256 of the `SHA256SUMS` manifest when checksum pinning was requested via `verifySums`. */
  manifestSha256?: string;
  /** SHA-256 of the exact bytes the programs read. Every span is an offset into them. */
  sourceSha256: string;
  sourceBytes: number;
  schemaFamily: SchemaRelease | null;
  /** SHA-256 of the `.exp` file, when the field ledger was compiled from one. */
  expressSchemaSha256?: string;
  /** SHA-256 of each program that ran, computed from its bytes. Those of an image are copied out of it first. */
  binariesUsed: Array<{ name: RattleBinaryName; sha256: string }>;
  /** The compiled rule and type tables given to `ifc-where` and `ifc-type`. */
  bundlesUsed: Array<{ name: RattleBundleName; sha256: string }>;
  checks: Record<RattleCheck, RattleCheckStatus>;
  /** What the verified engine does not check, for this file or for every file: rule families, and limits that no rule holds. */
  notCovered: string[];
  counts: LedgerCounts & RelationCounts & { shapes: { checked: number; violations: number }; findings: number };
  placements: PlacementCounts;
}

export interface RattleValidationReport extends ValidationReport {
  /** True only without a finding and when every check and every rule that applies to the file gave its answer. */
  valid: boolean;
  findings: RattleFinding[];
  attestation: RattleAttestation;
  /** Texts in the HEADER section that hold characters outside ASCII directly, in a file whose level asks for an escape. The file can still be valid. */
  headerNote?: string;
  /** What the generated TypeScript validator did for `attestation.notCovered`. No proof covers it. Absent when it was turned off. */
  ordinary?: OrdinaryChecks;
}

const DEFAULT_TIMEOUT_MS = 600_000;

function headerText(source: Buffer): string {
  for (let end = Math.min(source.length, 1 << 16); ; end = Math.min(source.length, end * 2)) {
    const text = source.toString('latin1', 0, end);
    if (end === source.length || headerBoundaryReached(text)) return text;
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

function emptyAttestation(
  source: Buffer,
  schemaFamily: SchemaRelease | null,
  transport: RattleTransport,
  dockerImage?: string,
  manifestSha256?: string,
): RattleAttestation {
  return {
    engine: 'rattle', transport, ...(dockerImage !== undefined ? { dockerImage } : {}),
    ...(manifestSha256 !== undefined ? { manifestSha256 } : {}),
    sourceSha256: sha256(source), sourceBytes: source.length, schemaFamily, binariesUsed: [], bundlesUsed: [],
    checks: {
      integrity: 'unsupported', 'field-ledger': 'unsupported', 'shape-wr11': 'unsupported', inverse: 'unsupported',
      unique: 'unsupported', 'single-project': 'unsupported', placement: 'unsupported',
      'entity-where': 'unsupported', 'attribute-type': 'unsupported',
    },
    notCovered: [],
    counts: {
      records: 0, fields: 0, abstract: 0, wrongArity: 0, failedFields: 0, signChecks: 0, findings: 0, shapes: { checked: 0, violations: 0 },
      inverse: { rules: 0, checked: 0, violations: 0 }, unique: { rules: 0, checked: 0, unset: 0, violations: 0 },
    },
    placements: { total: 0, rational: 0, irrational: 0, errors: 0, irrationalIds: [], errorIds: [] },
    whereRulesCompiled: 0, whereApplications: 0, whereFailures: 0, whereUnknown: 0, typeSlotsChecked: 0, typeFailures: 0,
  };
}

/** `ifc-schema-check` / `ifc-certify` counts its own rows. Different totals mean the adapter read them wrongly. */
function checkSummary(summary: readonly number[], { counts, placements }: RattleAttestation, program = 'ifc-schema-check'): void {
  const { records, failedFields, abstract, wrongArity, inverse, unique, shapes } = counts;
  const read = [
    records, failedFields, abstract, wrongArity, inverse.checked, inverse.violations, unique.checked, unique.violations,
    shapes.checked, shapes.violations, summary[10], placements.rational, placements.irrational, placements.errors,
  ];
  if (read.some((count, i) => count !== summary[i])) {
    throw new RattleExecutionError(`The rows of ${program} add up to ${read.join(' ')}, but its summary says ${summary.join(' ')}`);
  }
}

/** True when any program exited 65 with `NOT SUPPORTED`; throws if exit 65 wrote anything else. */
function hasProgramUnsupported(reports: EngineReports): boolean {
  const results = [
    reports.parse, reports.integrity, reports.ledger, reports.shapes, reports.relations,
    reports.project, reports.placements, reports.where, reports.types, reports.strings,
  ];
  let unsupported = false;
  for (const result of results) {
    if (typeof result !== 'object' || result === null || !('status' in result) || result.status !== UNSUPPORTED_INPUT_STATUS) continue;
    const text = result.stdout.toString('latin1').trim();
    if (text !== 'NOT SUPPORTED') {
      throw new RattleExecutionError(`Verified program exited ${UNSUPPORTED_INPUT_STATUS} with unexpected output: ${text.slice(0, 80)}`);
    }
    unsupported = true;
  }
  return unsupported;
}

/** The report plus the raw material `compareWithJsValidator` needs to decide what the engine covered. */
export interface RattleRun {
  report: RattleValidationReport;
  source: Buffer;
  index?: SourceIndex;
  ledger?: Buffer;
  /** A check that ran stayed undecided. A check that could not run at all is only listed in the report. */
  undecided: boolean;
  /** Rules `ifc-where` decided, and `rule|instance` of its UNKNOWN verdicts. */
  where?: { rules: Set<string>; unknown: Set<string> };
}

export async function runRattle(input: Uint8Array | string, options: RattleOptions = {}): Promise<RattleRun> {
  const started = Date.now();
  // A view, not a copy: callers must not change the bytes while the programs read them.
  const source = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const exec = await resolveExecution(options);
  const { transport, dockerImage, manifestSha256 } = exec;

  const header = headerText(source);
  const declared = fileSchemaIdentifier(header);
  const family = declared === undefined ? undefined : releaseFor(declared);
  const attestation = emptyAttestation(source, family ?? null, transport, dockerImage, manifestSha256);
  const schemaIdentifiers = declared === undefined ? [] : [declared];
  // Before any program runs, so that none of their answers can reach a verdict.
  const ambiguity = ambiguityOf(source);
  if (ambiguity) {
    // Nothing was read from a Docker image, and its list of hashes was compared with nothing.
    const untouched = transport === 'docker' ? emptyAttestation(source, null, transport) : attestation;
    return { source, undecided: true, report: ambiguousReport(ambiguity, untouched, started) };
  }
  if (!family) {
    const message = `No verified rules for FILE_SCHEMA ${declared ?? '(missing)'}`;
    attestation.counts.findings = 1;
    return {
      source, undecided: false,
      report: {
        schema: 'unsupported', schemaIdentifiers, valid: false, notEvaluated: [], attestation,
        findings: [{ category: 'schema', rule: 'schema-not-supported', message, check: 'integrity' }],
        stats: { instances: 0, entityRuleEvaluations: 0, typeRuleEvaluations: 0, milliseconds: Date.now() - started },
      },
    };
  }

  const schema = await loadSchema(family);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  // IFC2X3 has no compiled tables, so only its field ledger can be checked, from the .exp file.
  const mode = family === 'IFC4' ? '4' : family === 'IFC4X3' ? '3' : undefined;
  const { located, bundles, runner, imageId, hashes } = await loadPrograms(exec, options, timeoutMs, family, schema);
  if (imageId !== undefined) attestation.dockerImageId = imageId;
  const express = await expressBytes(family, options, located);
  if (express) attestation.expressSchemaSha256 = sha256(express);
  const engine = new Engine(located.binaries, source, timeoutMs, runner);
  const reports = await engine.collect(mode, express, bundles);
  if (hasProgramUnsupported(reports)) {
    attestation.bundlesUsed = bundles.used;
    attestation.binariesUsed = await Promise.all([...engine.used].map(async ([name, path]) => ({ name, sha256: hashes?.get(name) ?? sha256(await readFile(path)) })));
    return { source, undecided: true, report: programUnsupportedReport(attestation, started) };
  }
  const { parse: parsed, integrity, ledger, shapes, relations, project, placements, summary, unifiedName } = reports;

  const parse = readParseReport(parsed.stdout);
  const index = new SourceIndex(source, parse.rows, schema);
  const findings: RattleFinding[] = [];
  const notEvaluated: NotEvaluated[] = [];
  const { checks, counts } = attestation;
  checks.integrity = 'complete';
  refusalFindings(index, integrity.status, parse.errorOffset, findings);
  // A defect found above explains why a program refuses the file. Any other refusal leaves the check undecided.
  const explained = findings.length > 0;
  /** Checks whose missing answer is listed or follows from a finding. `openChecks` lists every other one that is not complete. */
  const accounted = new Set<RattleCheck>();
  const settle = (check: RattleCheck, result: CheckResult, excused = explained): result is ProgramResult => {
    if (!result) return false;
    accounted.add(check);
    const label = CHECK_LABELS[check];
    if (typeof result === 'string') {
      checks[check] = result;
      const reason = result === 'timed-out' ? `The verified program did not finish within ${timeoutMs} ms` : `The verified program is missing in ${located.binDir}`;
      notEvaluated.push({ scope: 'schema', owner: 'rattle', label, reason });
      return false;
    }
    checks[check] = result.status === 1 ? 'refused' : 'complete';
    if (result.status !== 1) return true;
    if (!excused) notEvaluated.push({ scope: 'schema', owner: 'rattle', label, reason: `The verified program refused the file. ${REFUSAL_HINT[check] ?? ''}`.trim() });
    return false;
  };

  if (settle('field-ledger', ledger)) Object.assign(counts, ledgerFindings(index, ledger.stdout, findings));
  else if (!ledger) {
    accounted.add('field-ledger');
    notEvaluated.push({ scope: 'schema', owner: 'rattle', label: 'field ledger', reason: 'IFC2X3 needs IFC2X3_TC1.exp; pass it as the EXPRESS schema' });
  }
  if (settle('shape-wr11', shapes)) counts.shapes = shapeFindings(index, shapes.stdout, findings);
  if (settle('inverse', relations)) Object.assign(counts, relationFindings(index, relations.stdout, findings));
  checks.unique = checks.inverse;
  if (accounted.has('inverse')) accounted.add('unique');
  // Status 3 means the project count passed but the graph check, reported above, failed.
  if (settle('single-project', project) && project.status === 2) findings.push(projectFinding(index));
  if (settle('placement', placements)) attestation.placements = placementFindings(index, placements.stdout, findings, notEvaluated);
  if (summary) checkSummary(summary, attestation, unifiedName);
  const headerScan = scanHeader(header);
  const strings = stringFindings(reports.strings, index, timeoutMs, findings, unifiedName);
  for (const reason of strings?.reasons ?? []) notEvaluated.push({ scope: 'schema', owner: 'rattle', label: 'STEP strings', reason });
  const numbers = openNumbers(index);
  if (numbers) notEvaluated.push({ scope: 'schema', owner: 'rattle', label: 'STEP numbers', reason: numbers });
  // The optional checks run last, because they skip what an earlier check already reported.
  let where: RattleRun['where'];
  if (reports.where === 'not-installed') checks['entity-where'] = 'not-installed';
  // ifc-where refuses a file with a wrong attribute count, which the ledger has reported.
  else if (settle('entity-where', reports.where, explained || counts.wrongArity > 0) && bundles.rules) {
    const result = whereFindings(index, bundles.rules, reports.where.stdout, findings);
    Object.assign(attestation, result.counts);
    where = { rules: new Set(bundles.rules.rules.map(rule => rule.name)), unknown: result.unknown };
  }
  if (reports.types === 'not-installed') checks['attribute-type'] = 'not-installed';
  else if (settle('attribute-type', reports.types)) Object.assign(attestation, typeFindings(index, reports.types.stdout, findings));
  // Strings that no installed program can judge, or that stayed unread because of a defect found above, are an open check,
  // and no disagreement for `compareWithJsValidator`.
  const excused = strings && (strings.because === 'not-installed' || strings.because === 'direct' || (strings.because === 'refused' && explained));
  const undecided = notEvaluated.length > (excused ? strings.reasons.length : 0);
  // In a file with a syntax error nobody knows where a string of the header ends. That error is named already, and the file cannot pass.
  const headerStrings = findings.some(({ rule }) => rule === 'record-syntax') ? {} : checkHeaderStrings(header, headerScan);
  if (headerStrings.open) notEvaluated.push({ scope: 'schema', owner: 'rattle', label: 'STEP header strings', reason: headerStrings.open });
  notEvaluated.push(...openChecks(checks, accounted, schema.name, located.binDir));
  if (where && bundles.rules) notEvaluated.push(...openRules(index, bundles.rules, where.unknown));
  const uncovered = uncoveredFamilies(checks, schema.name, bundles.rules);
  attestation.notCovered = notCovered(checks, schema.name, bundles.rules).map(({ text }) => text);
  attestation.bundlesUsed = bundles.used;

  const ordinary = options.ordinaryChecks === false ? undefined
    : runOrdinaryChecks({ index, header, findings, checks, compiled: where?.rules, uncovered, refused: explained }, notEvaluated);

  for (const finding of findings) finding.schema = schema.name;
  counts.findings = findings.length;
  attestation.binariesUsed = await Promise.all([...engine.used].map(async ([name, path]) => ({ name, sha256: hashes?.get(name) ?? sha256(await readFile(path)) })));
  const report: RattleValidationReport = {
    schema: schema.name, schemaIdentifiers, valid: findings.length === 0 && notEvaluated.length === 0, findings, notEvaluated, attestation, ...(ordinary ? { ordinary } : {}),
    stats: {
      instances: parse.rows.length, entityRuleEvaluations: (where ? attestation.whereApplications : counts.shapes.checked) + attestation.placements.total,
      typeRuleEvaluations: counts.signChecks, milliseconds: Date.now() - started,
    },
  };
  if (headerStrings.note) report.headerNote = headerStrings.note;
  if (declared!.toUpperCase() !== schema.upperName) report.schemaNote = `FILE_SCHEMA ${declared} was validated with the ${schema.name} tables.`;
  return { report, source, undecided, index, where, ledger: typeof ledger === 'object' && checks['field-ledger'] === 'complete' ? ledger.stdout : undefined };
}

/**
 * Validate an IFC-SPF file with the verified engine. Throws `RattleUnavailableError`
 * when the programs are not installed and `RattleExecutionError` when one gives no usable answer.
 */
export async function validateWithRattle(source: Uint8Array | string, options: RattleOptions = {}): Promise<RattleValidationReport> {
  return (await runRattle(source, options)).report;
}

export { RattleExecutionError, RattleUnavailableError };
