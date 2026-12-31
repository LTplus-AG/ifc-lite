/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Validates one IFC file with the formally verified Rattle programs and binds the result to the file's SHA-256. */

import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { NotEvaluated, ValidationReport } from '../engine/findings.js';
import { fileSchemaIdentifier, loadSchema, releaseFor, type SchemaRelease } from '../index.js';
import type { SchemaRuntime } from '../runtime/schema-runtime.js';
import { headerBoundaryReached } from '../runtime/step-reader.js';
import {
  ledgerFindings, projectFinding, relationFindings, shapeFindings, type LedgerCounts, type RelationCounts,
} from './findings.js';
import {
  createDockerRunner, RATTLE_DOCKER_BIN_DIR, resolveDockerImage, validateDockerImageRef, type DockerTransportOptions,
} from './docker.js';
import { Engine, type CheckResult, type RuleBundles } from './engine.js';
import { refusalFindings } from './integrity.js';
import {
  bundleNames, locateRattleBinaries, RATTLE_BINARIES, type RattleBinaries, type RattleBinaryName, type RattleBundleName,
} from './locate.js';
import {
  formatManifestFailure, parseSha256Sums, RattleIntegrityError, verifyRattleManifest,
} from './manifest.js';
import { oddNumbers, type NumberFault } from './numbers.js';
import { placementFindings, type PlacementCounts } from './placements.js';
import { readParseReport } from './protocol.js';
import { readWhereRules, typeFindings, whereFindings, type TypeCounts, type WhereCounts, type WhereRules } from './rules.js';
import { RattleExecutionError, RattleUnavailableError, type ProgramResult, type ProgramRunner } from './run.js';
import { SourceIndex, type RattleCheck, type RattleFinding } from './source-index.js';

export interface RattleOptions {
  /** Directory with the verified programs. See `locateRattleBinaries` for the default search. */
  binDir?: string;
  /**
   * Docker image carrying the verified Linux x64 programs (for example
   * `ghcr.io/ltplus-ag/ifc-lite-rattle:latest`), enabling execution on macOS,
   * Windows (Docker Desktop / WSL2), or Linux without local binaries.
   * Defaults to `IFC_LITE_RATTLE_DOCKER` when neither `binDir` nor `IFC_LITE_RATTLE_BIN` is set.
   */
  dockerImage?: string;
  /** Advanced Docker CLI overrides (binary path or spawn hook for testing). */
  dockerTransport?: DockerTransportOptions;
  /**
   * `SHA256SUMS` manifest (file path or raw bytes) to verify local binaries and
   * bundles against before executing any program. Throws `RattleIntegrityError` on mismatch.
   */
  verifySums?: string | Uint8Array;
  /**
   * EXPRESS schema (`.exp`) for the field ledger, as a path or its bytes. IFC2X3 needs
   * `IFC2X3_TC1.exp`; without this option it is looked up beside the programs.
   */
  expressSchema?: string | Uint8Array;
  /** Time limit for each program in milliseconds. A check that exceeds it is listed in `notEvaluated`. Default: 10 minutes. */
  timeoutMs?: number;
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
  /** SHA-256 of the `SHA256SUMS` manifest when checksum pinning was requested via `verifySums`. */
  manifestSha256?: string;
  /** SHA-256 of the exact bytes the programs read. Every span is an offset into them. */
  sourceSha256: string;
  sourceBytes: number;
  schemaFamily: SchemaRelease | null;
  /** SHA-256 of the `.exp` file, when the field ledger was compiled from one. */
  expressSchemaSha256?: string;
  binariesUsed: Array<{ name: RattleBinaryName; sha256: string }>;
  /** The compiled rule and type tables given to `ifc-where` and `ifc-type`. */
  bundlesUsed: Array<{ name: RattleBundleName; sha256: string }>;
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
  'defined-type WHERE rules other than sign rules on direct attributes',
  'global rules other than IfcSingleProjectInstance',
  'FILE_DESCRIPTION and FILE_NAME header attributes',
];

/** What the optional checks leave open, given how they ended. */
function openRuleFamilies({ checks }: RattleAttestation, schemaName: string, where: WhereRules | undefined): string[] {
  const why = (check: RattleCheck) => (checks[check] === 'unsupported' ? '' : ` (${check}: ${checks[check]})`);
  const out: string[] = [];
  if (checks['attribute-type'] !== 'complete') out.push(`attribute value types and aggregate bounds${why('attribute-type')}`);
  const elsewhere = 'IfcShapeModel.WR11, single-attribute sign rules and the local placement rules';
  if (checks['entity-where'] !== 'complete' || !where) out.push(`entity WHERE rules other than ${elsewhere}${why('entity-where')}`);
  else if (where.total > where.rules.length) {
    out.push(`${where.total - where.rules.length} of the ${where.total} entity WHERE rules of ${schemaName}, which have no compiled program (the sign and local placement rules among them have checks of their own)`);
  }
  return out;
}

interface LoadedBundles extends RuleBundles {
  rules?: WhereRules;
  used: RattleAttestation['bundlesUsed'];
}

/** Reads the bundles of the optional checks. A check without its program or bundle is left out. */
async function loadBundles({ binaries, bundles }: RattleBinaries, family: SchemaRelease, schema: SchemaRuntime): Promise<LoadedBundles> {
  const names = bundleNames(family);
  const out: LoadedBundles = { used: [] };
  if (!names) return out;
  const read = async (name: RattleBundleName, path: string) => {
    const bytes = await readFile(path);
    out.used.push({ name, sha256: sha256(bytes) });
    return bytes;
  };
  const [bin, list] = names.where;
  const binPath = bundles[bin], listPath = bundles[list], typePath = bundles[names.type];
  if (binaries['ifc-where'] && binPath && listPath) {
    out.rules = readWhereRules((await read(list, listPath)).toString('utf8'), schema);
    out.where = await read(bin, binPath);
  }
  if (binaries['ifc-type'] && typePath) out.types = await read(names.type, typePath);
  return out;
}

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
    notCovered: [...NOT_COVERED],
    counts: {
      records: 0, fields: 0, abstract: 0, wrongArity: 0, failedFields: 0, signChecks: 0, findings: 0, shapes: { checked: 0, violations: 0 },
      inverse: { rules: 0, checked: 0, violations: 0 }, unique: { rules: 0, checked: 0, unset: 0, violations: 0 },
    },
    placements: { total: 0, rational: 0, irrational: 0, errors: 0, irrationalIds: [], errorIds: [] },
    whereRulesCompiled: 0, whereApplications: 0, whereFailures: 0, whereUnknown: 0, typeSlotsChecked: 0, typeFailures: 0,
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
  /** Rules `ifc-where` decided, and `rule|instance` of its UNKNOWN verdicts. */
  where?: { rules: Set<string>; unknown: Set<string> };
}

interface ResolvedExecution {
  transport: RattleTransport;
  dockerImage?: string;
  located: RattleBinaries;
  runner?: ProgramRunner;
  manifestSha256?: string;
  pinnedHashes?: Map<string, string>;
}

async function resolveExecution(options: RattleOptions): Promise<ResolvedExecution> {
  const configuredDocker = options.dockerImage !== undefined
    ? resolveDockerImage(options.dockerImage)
    : (options.binDir === undefined && !process.env.IFC_LITE_RATTLE_BIN ? resolveDockerImage(undefined) : undefined);

  let sumsBytes: Uint8Array | undefined;
  let sumsText: string | undefined;
  let manifestSha256: string | undefined;
  if (options.verifySums !== undefined) {
    sumsBytes = typeof options.verifySums === 'string' ? await readFile(options.verifySums) : options.verifySums;
    manifestSha256 = sha256(sumsBytes);
    sumsText = new TextDecoder().decode(sumsBytes);
  }

  if (configuredDocker !== undefined) {
    const dockerImage = validateDockerImageRef(configuredDocker);
    const binaries: RattleBinaries['binaries'] = {};
    for (const name of RATTLE_BINARIES) binaries[name] = `${RATTLE_DOCKER_BIN_DIR}/${name}`;
    const pinnedHashes = sumsText !== undefined
      ? new Map(parseSha256Sums(sumsText).map(entry => [entry.file, entry.sha256]))
      : undefined;
    return {
      transport: 'docker',
      dockerImage,
      located: { available: true, binDir: RATTLE_DOCKER_BIN_DIR, binaries, bundles: {} },
      runner: createDockerRunner(dockerImage, options.dockerTransport),
      manifestSha256,
      pinnedHashes,
    };
  }

  const located = locateRattleBinaries(options.binDir);
  if (!located.available) throw new RattleUnavailableError(located.reason ?? 'The verified Rattle programs are unavailable');
  if (sumsText !== undefined) {
    const requiredFiles = [...Object.keys(located.binaries), ...Object.keys(located.bundles)];
    const check = await verifyRattleManifest(located.binDir!, sumsText, { requiredFiles });
    if (!check.ok) throw new RattleIntegrityError(formatManifestFailure(check));
  }
  return { transport: 'local', located, manifestSha256 };
}

export async function runRattle(input: Uint8Array | string, options: RattleOptions = {}): Promise<RattleRun> {
  const started = Date.now();
  // A view, not a copy: callers must not change the bytes while the programs read them.
  const source = typeof input === 'string' ? Buffer.from(input, 'utf8') : Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const exec = await resolveExecution(options);
  const { located, transport, dockerImage, runner, manifestSha256, pinnedHashes } = exec;

  const declared = declaredSchema(source);
  const family = declared === undefined ? undefined : releaseFor(declared);
  const attestation = emptyAttestation(source, family ?? null, transport, dockerImage, manifestSha256);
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
  const engine = new Engine(located.binaries, source, timeoutMs, runner);
  const bundles = await loadBundles(located, family, schema);
  const reports = await engine.collect(mode, express, bundles);
  const { parse: parsed, integrity, ledger, shapes, relations, project, placements, summary } = reports;

  const parse = readParseReport(parsed.stdout);
  const index = new SourceIndex(source, parse.rows, schema);
  const findings: RattleFinding[] = [];
  const notEvaluated: NotEvaluated[] = [];
  const { checks, counts } = attestation;
  checks.integrity = 'complete';
  refusalFindings(index, integrity.status, parse.errorOffset, findings);
  // A defect found above explains why a program refuses the file. Any other refusal leaves the check undecided.
  const explained = findings.length > 0;
  const settle = (check: RattleCheck, label: string, result: CheckResult, excused = explained): result is ProgramResult => {
    if (!result) return false;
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
  if (reports.unnamedViolation) {
    notEvaluated.push({ scope: 'schema', owner: 'rattle', label: 'STEP strings', reason: 'ifc-certify reports a violation that its full report does not name, such as a malformed string escape' });
  }
  const numbers = openNumbers(index);
  if (numbers) notEvaluated.push({ scope: 'schema', owner: 'rattle', label: 'STEP numbers', reason: numbers });
  // The optional checks run last, because they skip what an earlier check already reported.
  let where: RattleRun['where'];
  if (reports.where === 'not-installed') checks['entity-where'] = 'not-installed';
  // ifc-where refuses a file with a wrong attribute count, which the ledger has reported.
  else if (settle('entity-where', 'entity WHERE rules', reports.where, explained || counts.wrongArity > 0) && bundles.rules) {
    const result = whereFindings(index, bundles.rules, reports.where.stdout, findings);
    Object.assign(attestation, result.counts);
    where = { rules: new Set(bundles.rules.rules.map(rule => rule.name)), unknown: result.unknown };
  }
  if (reports.types === 'not-installed') checks['attribute-type'] = 'not-installed';
  else if (settle('attribute-type', 'attribute value types', reports.types)) Object.assign(attestation, typeFindings(index, reports.types.stdout, findings));
  attestation.notCovered.unshift(...openRuleFamilies(attestation, schema.name, bundles.rules));
  attestation.bundlesUsed = bundles.used;
  if (!mode) attestation.notCovered.push(`IfcShapeModel.WR11, INVERSE cardinalities and UNIQUE rules of ${schema.name}`);

  for (const finding of findings) finding.schema = schema.name;
  counts.findings = findings.length;
  attestation.binariesUsed = transport === 'docker'
    ? [...engine.used.keys()].map(name => ({ name, sha256: pinnedHashes?.get(name) ?? `docker:${dockerImage}` }))
    : await Promise.all([...engine.used].map(async ([name, path]) => ({ name, sha256: sha256(await readFile(path)) })));
  const report: RattleValidationReport = {
    schema: schema.name, schemaIdentifiers, valid: findings.length === 0 && notEvaluated.length === 0, findings, notEvaluated, attestation,
    stats: {
      instances: parse.rows.length, entityRuleEvaluations: (where ? attestation.whereApplications : counts.shapes.checked) + attestation.placements.total,
      typeRuleEvaluations: counts.signChecks, milliseconds: Date.now() - started,
    },
  };
  if (declared!.toUpperCase() !== schema.upperName) report.schemaNote = `FILE_SCHEMA ${declared} was validated with the ${schema.name} tables.`;
  return { report, source, index, where, ledger: typeof ledger === 'object' && checks['field-ledger'] === 'complete' ? ledger.stdout : undefined };
}

const NUMBER_FAULT: Record<NumberFault, string> = {
  'no-point': 'has an exponent but no decimal point',
  'no-digit-before-point': 'has no digit before the decimal point',
  'lower-case-e': 'has a lower-case e',
};

/** The programs read these numbers, but ISO 10303-21 does not allow them. Without this, such a file would pass. */
function openNumbers({ source, rows }: SourceIndex): string | undefined {
  const { total, first } = oddNumbers(source, rows);
  if (!first) return undefined;
  const shown = source.toString('latin1', first.start, Math.min(first.end, first.start + 40));
  return `${total} malformed number${total === 1 ? '' : 's'}, the first in #${first.id} at bytes ${first.start} to ${first.end}: ${shown} ${NUMBER_FAULT[first.fault]}`;
}

const REFUSAL_HINT: Partial<Record<RattleCheck, string>> = {
  'field-ledger': 'The header must hold exactly one FILE_SCHEMA label that the schema tables accept.',
  'shape-wr11': 'A representation list or map does not hold plain references.',
  'entity-where': 'It needs a matching FILE_SCHEMA label, exact attribute counts and an intact rule bundle.',
};

/**
 * Validate an IFC-SPF file with the verified engine. Throws `RattleUnavailableError`
 * when the programs are not installed and `RattleExecutionError` when one gives no usable answer.
 */
export async function validateWithRattle(source: Uint8Array | string, options: RattleOptions = {}): Promise<RattleValidationReport> {
  return (await runRattle(source, options)).report;
}

export { RattleExecutionError, RattleUnavailableError };
