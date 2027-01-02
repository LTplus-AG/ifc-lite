/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Collects the raw reports for one file. `ifc-schema-check` (or `ifc-certify`
 * from earlier releases) decides every check in one process and is preferred.
 * The single-check programs are used when it is not installed, for a
 * caller-supplied schema, and when it gives no report: except for WR11, it
 * refuses a file as a whole, while they can still decide the other checks.
 */

import { unifiedBinaryName, type RattleBinaries, type RattleBinaryName } from './locate.js';
import { WR11_REFUSAL, type SourceSpan } from './protocol.js';
import { RattleExecutionError, RattleTimeoutError, runProgram, type ProgramResult, type ProgramRunner } from './run.js';

/** Why a program gave no result at all. */
export type NoResult = 'timed-out' | 'not-installed';
/** `undefined` means no verified program covers the check for this schema. */
export type CheckResult = ProgramResult | NoResult | undefined;

export interface CheckReports {
  /** Status 1 is a refusal in all of these. */
  ledger: CheckResult;
  shapes: CheckResult;
  relations: CheckResult;
  /** Status 2 reports several projects. */
  project: CheckResult;
  placements: CheckResult;
}

export interface EngineReports extends CheckReports {
  parse: ProgramResult;
  integrity: ProgramResult;
  /** Entity WHERE rules and attribute types. Status 1 is a refusal. */
  where: CheckResult;
  types: CheckResult;
  /** The summary row of `ifc-schema-check` / `ifc-certify`, to compare with the rows below it. A WR11 refusal is no violation in it. */
  summary?: number[];
  /** The compact report of `ifc-schema-check` / `ifc-certify`, read only for malformed strings. Undefined when its full report accepts the file. The single-check programs do not look at strings. */
  strings?: CheckResult | 'no-schema';
  /** Name of the unified binary found in this installation, if any. */
  unifiedName?: 'ifc-schema-check' | 'ifc-certify';
}

/** `4` for IFC4, `3` for IFC4X3: the programs carry compiled tables for these two. */
export type CompiledMode = '4' | '3';

/** Compiled input of the optional checks. A missing one leaves its check out. */
export interface RuleBundles {
  where?: Uint8Array;
  types?: Uint8Array;
}

const SUMMARY_FIELDS = 14;
const SHAPES_FIELD = 8;
const SHAPE_VIOLATIONS_FIELD = 9;
const PROJECT_FIELD = 10;
/** Violations in the summary: fields, abstract entities, attribute counts, INVERSE, UNIQUE, WR11, projects, placements. */
const VIOLATION_FIELDS = [1, 2, 3, 5, 7, SHAPE_VIOLATIONS_FIELD, PROJECT_FIELD, 13];
const countsNoViolation = (summary: readonly number[]): boolean => VIOLATION_FIELDS.every(field => summary[field] === 0);
type ReportName = 'ledger' | 'shapes' | 'relations' | 'placements';
const ROWS: Record<string, ReportName | undefined> = {
  R: 'ledger', I: 'relations', U: 'relations', N: 'relations', W: 'shapes', P: 'placements', Q: 'placements', E: 'placements',
};

/** Exit status used by ifc-rattle v0.3.0+ when an input holds an unsupported STEP pattern. */
export const UNSUPPORTED_INPUT_STATUS = 65;

/** Sorts the rows of a full `ifc-schema-check` / `ifc-certify` report into the reports of the single-check programs. */
function splitCertificate({ stdout }: ProgramResult, program: string): CheckReports & { summary: number[] } {
  const bad = (line: string): never => { throw new RattleExecutionError(`${program} wrote an unexpected line: ${line.slice(0, 80)}`); };
  const parts: Record<ReportName, Buffer[]> = { ledger: [], shapes: [], relations: [], placements: [] };
  let summary: number[] | undefined;
  let wr11Refused = false;
  for (let start = 0, row = 0; start < stdout.length; row++) {
    const newline = stdout.indexOf(10, start);
    const end = newline < 0 ? stdout.length : newline + 1;
    const text = () => stdout.toString('latin1', start, end).trimEnd();
    if (newline < 0) bad(text());
    else if (row === 0) { if (text() !== 'CERTIFY 1') bad(text()); }
    else if (row === 1) {
      if (!/^S(?: \d+)+$/.test(text())) bad(text());
      summary = text().slice(2).split(' ').map(Number);
      if (summary.length !== SUMMARY_FIELDS) bad(text());
    } else {
      const tag = String.fromCharCode(stdout[start]);
      const report = ROWS[tag];
      if (tag === 'W' && text() === WR11_REFUSAL) {
        if (wr11Refused) bad(text());
        wr11Refused = true;
      } else if (report) parts[report].push(stdout.subarray(start, end));
      // The project row repeats the summary.
      else if (tag !== 'J' || text() !== `J ${summary?.[PROJECT_FIELD]}`) bad(text());
    }
    start = end;
  }
  if (!summary) return bad('(no summary)');
  if (wr11Refused) {
    // The summary counts a refusal as one failure among no shapes, and no verdict may stand beside it.
    if (parts.shapes.length > 0 || summary[SHAPES_FIELD] !== 0 || summary[SHAPE_VIOLATIONS_FIELD] !== 1) bad(WR11_REFUSAL);
    summary[SHAPE_VIOLATIONS_FIELD] = 0;
  }
  const report = (name: ReportName): ProgramResult => ({ status: 0, stdout: Buffer.concat(parts[name]) });
  return {
    summary, ledger: report('ledger'), relations: report('relations'), placements: report('placements'),
    // Status 1 is how ifc-bind refuses the same file.
    shapes: wr11Refused ? { status: 1, stdout: Buffer.alloc(0) } : report('shapes'),
    project: { status: summary[PROJECT_FIELD], stdout: Buffer.alloc(0) },
  };
}

/** The malformed strings in the compact report of `ifc-schema-check` / `ifc-certify`. Its other rows repeat what the other reports say. */
export function malformedStrings({ status, stdout }: ProgramResult, program = 'ifc-schema-check'): { rows: Array<SourceSpan & { id: number }>; unnamed: boolean } {
  const text = stdout.toString('latin1');
  const summary = /^CERTIFY 1\nS((?: \d+)+)\n/.exec(text)?.[1].trim().split(' ').map(Number);
  if (summary?.length !== SUMMARY_FIELDS || !text.endsWith('\n')) throw new RattleExecutionError(`${program} wrote an unexpected or incomplete compact report`);
  const rows = Array.from(text.matchAll(/^X.*$/gm), ([line]) => {
    const [, id, start, end] = /^X (\d+) (\d+) (\d+)$/.exec(line)?.map(Number) ?? [];
    if (end === undefined || status !== 1) throw new RattleExecutionError(`${program} wrote an unexpected line: ${line.slice(0, 80)}`);
    return { id, start, end };
  });
  return { rows, unnamed: rows.length === 0 && status === 1 && countsNoViolation(summary) };
}

const localRunner: ProgramRunner = (_name, path, request, accepted, timeoutMs) => runProgram(path, request, accepted, timeoutMs);

export class Engine {
  /** Programs started so far, with their paths. */
  readonly used = new Map<RattleBinaryName, string>();

  constructor(
    private readonly programs: RattleBinaries['binaries'],
    private readonly source: Buffer,
    private readonly timeoutMs: number,
    private readonly runner: ProgramRunner = localRunner,
  ) {}

  private async run(name: RattleBinaryName, accepted: readonly number[], ...prefix: Array<string | Uint8Array>): Promise<ProgramResult> {
    const path = this.programs[name];
    if (!path) throw new RattleExecutionError(`${name} is not installed`);
    this.used.set(name, path);
    return this.runner(name, path, [...prefix.map(part => (typeof part === 'string' ? Buffer.from(part) : part)), this.source], accepted, this.timeoutMs);
  }

  /** Like `run`, for a check that may stay undecided without spoiling the others. */
  private async attempt(name: RattleBinaryName, accepted: readonly number[], ...prefix: Array<string | Uint8Array>): Promise<ProgramResult | NoResult> {
    if (!this.programs[name]) return 'not-installed';
    try {
      return await this.run(name, accepted, ...prefix);
    } catch (error) {
      if (error instanceof RattleTimeoutError) return 'timed-out';
      throw error;
    }
  }

  private async single(mode: CompiledMode | undefined, express: Uint8Array | undefined): Promise<CheckReports> {
    const [ledger, shapes, relations, project, placements] = await Promise.all([
      express ? this.attempt('ifc-exp', [0, 1, UNSUPPORTED_INPUT_STATUS], `L\n${express.byteLength}\n`, express) : mode && this.attempt('ifc-bind', [0, 1, UNSUPPORTED_INPUT_STATUS], `${mode}\n`),
      mode && this.attempt('ifc-bind', [0, 1, UNSUPPORTED_INPUT_STATUS], `W${mode}\n`),
      mode && this.attempt('ifc-rel', [0, 1, UNSUPPORTED_INPUT_STATUS], `${mode}\n`),
      // Status 3 is a graph error, which the integrity check reports.
      this.attempt('ifc-project', [0, 1, 2, 3, UNSUPPORTED_INPUT_STATUS]),
      this.attempt('ifc-place', [0, 1, 2, UNSUPPORTED_INPUT_STATUS], 'ALL\n'),
    ]);
    return { ledger, shapes, relations, project, placements };
  }

  /** `mode` is undefined when the programs have no compiled tables for the schema. */
  async collect(mode: CompiledMode | undefined, express: Uint8Array | undefined, bundles: RuleBundles): Promise<EngineReports> {
    const unifiedName = unifiedBinaryName(this.programs);
    // The compact report of `ifc-schema-check` / `ifc-certify` for a raw schema omits passing fields, so ifc-exp provides that ledger.
    const unified = mode && !express ? unifiedName : undefined;
    const checks = unified ? this.attempt(unified, [0, 1, 2, UNSUPPORTED_INPUT_STATUS], `F${mode}\n`) : this.single(mode, express);
    // Without the raw schema, only the full certificate looks at strings.
    const compact: Promise<CheckResult> | EngineReports['strings'] = unified ? undefined
      : express ? (unifiedName ? this.attempt(unifiedName, [0, 1, 2, UNSUPPORTED_INPUT_STATUS], `E\n${express.byteLength}\n`, express) : 'not-installed')
      : mode ? 'not-installed' : 'no-schema';
    const optional = async (name: 'ifc-where' | 'ifc-type', bundle: Uint8Array | undefined): Promise<CheckResult> =>
      mode && (bundle ? this.attempt(name, [0, 1, UNSUPPORTED_INPUT_STATUS], bundle) : 'not-installed');
    const [parse, integrity, result, strings, where, types] = await Promise.all([
      this.run('ifc-parse', [0, UNSUPPORTED_INPUT_STATUS]),
      this.run('ifc-check', [0, 1, 2, 3, UNSUPPORTED_INPUT_STATUS]),
      checks,
      compact,
      optional('ifc-where', bundles.where),
      optional('ifc-type', bundles.types),
    ]);
    if (typeof result === 'object' && 'ledger' in result) return { parse, integrity, strings, unifiedName, where, types, ...result };
    const isUnsupported = (r: CheckResult): boolean => typeof r === 'object' && r.status === UNSUPPORTED_INPUT_STATUS;
    if (isUnsupported(parse) || isUnsupported(integrity) || isUnsupported(result) || isUnsupported(where) || isUnsupported(types)) {
      const none: CheckResult = typeof result === 'object'
        ? (result.status === UNSUPPORTED_INPUT_STATUS ? result : { status: 1, stdout: Buffer.alloc(0) })
        : result;
      return { parse, integrity, strings: result, unifiedName, where, types, ledger: none, shapes: none, relations: none, project: none, placements: none };
    }
    if (typeof result === 'object' && result.status !== 2) {
      // A full report exits with 1 for a malformed string but does not name it. The compact one does.
      const named = result.status === 1 && unified ? await this.attempt(unified, [0, 1, 2, UNSUPPORTED_INPUT_STATUS], `C${mode}\n`) : undefined;
      return { parse, integrity, strings: named, unifiedName, where, types, ...splitCertificate(result, unified!) };
    }
    if (integrity.status === 0 && this.programs['ifc-bind']) {
      return { parse, integrity, strings: result, unifiedName, where, types, ...await this.single(mode, express) };
    }
    const none: CheckResult = typeof result === 'object' ? { status: 1, stdout: Buffer.alloc(0) } : result;
    return { parse, integrity, strings: result, unifiedName, where, types, ledger: none, shapes: none, relations: none, project: none, placements: none };
  }
}
