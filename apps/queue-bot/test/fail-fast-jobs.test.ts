/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `queue_ref.fail_fast_jobs` must name exactly the jobs whose failure fails
 * the required aggregate `Build + WASM + Rust + Node` (test.yml job `test`):
 * every job in its `needs:` that its "Gate on dependencies" step judges, as
 * Actions names them. That list is pinned in `FAIL_FAST_JOBS`
 * (test/fixtures/fail-fast-jobs.ts); the committed policy key must be absent
 * (fail fast off) or equal to it. A job added to `needs:` without an entry
 * would only lose the speed-up; an advisory or continue-on-error job in the
 * list would eject PRs for failures that never fail the aggregate. Both fail
 * here.
 */

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

import { jobNameMatches } from '../src/core/glob.js';
import { FAIL_FAST_JOBS } from './fixtures/fail-fast-jobs.js';
import { POLICY, POLICY_TEXT } from './helpers.js';

const WORKFLOWS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '.github', 'workflows');
const AGGREGATE_ID = 'test';
const AGGREGATE_NAME = 'Build + WASM + Rust + Node';

interface WfJob {
  name?: string;
  needs?: string | string[];
  uses?: string;
  if?: string;
  'continue-on-error'?: boolean | string;
  strategy?: { matrix?: unknown };
  steps?: Array<{ name?: string; run?: string }>;
}

function workflow(file: string): { jobs: Record<string, WfJob> } {
  return parseYaml(readFileSync(join(WORKFLOWS, file), 'utf8')) as { jobs: Record<string, WfJob> };
}

const MATRIX_EXPR = /\$\{\{\s*matrix\.([A-Za-z0-9_-]+)\s*\}\}/;
const UNRESOLVED_EXPR = /\$\{\{/;

/** The name Actions gives a job, matrix values as `*`. A matrix job whose name has no matrix expression gets ` (values)` appended. */
function displayPattern(id: string, j: WfJob): string {
  const base = j.name ?? id;
  if (j.strategy?.matrix !== undefined && !MATRIX_EXPR.test(base)) return `${base} (*)`;
  return base.replace(new RegExp(MATRIX_EXPR.source, 'g'), '*');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function rowMatches(row: Record<string, unknown>, filter: Record<string, unknown>): boolean {
  return Object.entries(filter).every(([k, v]) => row[k] === v);
}

/** Concrete matrix combinations from a static `strategy.matrix`, failing on dynamic expressions. */
function expandMatrix(id: string, raw: unknown): Array<Record<string, unknown>> {
  if (!isRecord(raw)) throw new Error(`${id}: strategy.matrix is not a static object; expand explicitly`);
  const axes: Array<[string, unknown[]]> = [];
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'include' || k === 'exclude') continue;
    if (!Array.isArray(v)) throw new Error(`${id}: matrix axis "${k}" is not a literal array (${String(v)})`);
    axes.push([k, v]);
  }
  let rows: Array<Record<string, unknown>> = axes.length > 0 ? [{}] : [];
  for (const [k, vals] of axes) {
    rows = rows.flatMap((row) => vals.map((v) => ({ ...row, [k]: v })));
  }
  if (raw.exclude !== undefined) {
    if (!Array.isArray(raw.exclude) || !raw.exclude.every(isRecord)) throw new Error(`${id}: matrix.exclude must be an array of objects`);
    const excludes = raw.exclude;
    rows = rows.filter((row) => !excludes.some((ex) => rowMatches(row, ex)));
  }
  if (raw.include !== undefined) {
    if (!Array.isArray(raw.include) || !raw.include.every(isRecord)) throw new Error(`${id}: matrix.include must be an array of objects`);
    const axisKeys = new Set(axes.map(([k]) => k));
    const baseRows = [...rows];
    for (const inc of raw.include) {
      const matchFilter = Object.fromEntries(Object.entries(inc).filter(([k]) => axisKeys.has(k)));
      const matches = baseRows.filter((row) => rowMatches(row, matchFilter));
      if (matches.length > 0) {
        for (const row of matches) Object.assign(row, inc);
      } else {
        rows.push({ ...inc });
      }
    }
  }
  if (rows.length === 0) throw new Error(`${id}: strategy.matrix expanded to 0 jobs`);
  return rows;
}

/** Every concrete display name Actions emits for `j`, substituting real matrix values. */
function sampleNames(id: string, j: WfJob): string[] {
  const base = j.name ?? id;
  if (j.strategy?.matrix === undefined) {
    if (UNRESOLVED_EXPR.test(base)) throw new Error(`${id}: unresolved expression in job name (${base})`);
    return [base];
  }
  const rows = expandMatrix(id, j.strategy.matrix);
  const re = new RegExp(MATRIX_EXPR.source, 'g');
  if (!MATRIX_EXPR.test(base)) {
    if (UNRESOLVED_EXPR.test(base)) throw new Error(`${id}: unresolved expression in job name (${base})`);
    return rows.map((row) => `${base} (${Object.values(row).map(String).join(', ')})`);
  }
  return rows.map((row) => {
    const rendered = base.replace(re, (_, key: string) => {
      if (!(key in row)) throw new Error(`${id}: matrix key "${key}" absent from expanded row`);
      return String(row[key]);
    });
    if (UNRESOLVED_EXPR.test(rendered)) throw new Error(`${id}: unresolved expression in job name (${rendered})`);
    return rendered;
  });
}

type Tri = boolean | 'unknown';
type ExprVal = boolean | string | number | null | 'unknown';

const BATCH_VARS: Record<string, Exclude<ExprVal, 'unknown'>> = {
  'inputs.batch': true,
  'inputs.bisect_sha': '',
  'inputs.bisect_adapter': false,
  'inputs.bisect_shards': '',
  'inputs.corpus': false,
  'github.event_name': 'push',
  'github.ref': 'refs/heads/queue/main/b-0001',
};

function toTriBool(v: ExprVal): Tri {
  if (v === 'unknown') return 'unknown';
  return Boolean(v);
}

function triNot(v: Tri): Tri {
  return v === 'unknown' ? 'unknown' : !v;
}

function triAnd(a: Tri, b: Tri): Tri {
  if (a === false || b === false) return false;
  if (a === true && b === true) return true;
  return 'unknown';
}

function triOr(a: Tri, b: Tri): Tri {
  if (a === true || b === true) return true;
  if (a === false && b === false) return false;
  return 'unknown';
}

function tokenizeExpr(raw: string): string[] {
  const s = raw.trim().replace(/^\$\{\{([\s\S]*)\}\}$/, '$1').trim();
  const tokens: string[] = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === '&' && s[i + 1] === '&') { tokens.push('&&'); i += 2; continue; }
    if (ch === '|' && s[i + 1] === '|') { tokens.push('||'); i += 2; continue; }
    if (ch === '=' && s[i + 1] === '=') { tokens.push('=='); i += 2; continue; }
    if (ch === '!' && s[i + 1] === '=') { tokens.push('!='); i += 2; continue; }
    if (ch === '!' || ch === '(' || ch === ')' || ch === ',') { tokens.push(ch); i++; continue; }
    if (ch === "'") {
      let val = "'";
      i++;
      while (i < s.length) {
        if (s[i] === "'" && s[i + 1] === "'") { val += "'"; i += 2; continue; }
        if (s[i] === "'") { val += "'"; i++; break; }
        val += s[i++];
      }
      if (!val.endsWith("'")) throw new Error(`unterminated string in expression: ${raw}`);
      tokens.push(val);
      continue;
    }
    const rest = s.slice(i);
    const m = /^(?:-?\d+(?:\.\d+)?|[A-Za-z_][A-Za-z0-9_.*-]*)/.exec(rest);
    if (!m) throw new Error(`unexpected token in expression near "${rest.slice(0, 20)}"`);
    tokens.push(m[0]);
    i += m[0].length;
  }
  return tokens;
}

function evalCondExpr(
  raw: string,
  calledJobs: Record<string, WfJob>,
  memo: Map<string, boolean>,
  visiting: Set<string>,
): Tri {
  const tokens = tokenizeExpr(raw);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  const evalNeedsResult = (dep: string): ExprVal => {
    const job = calledJobs[dep];
    if (!job) return 'unknown';
    return evalBatchJob(dep, calledJobs, memo, visiting) ? 'unknown' : 'skipped';
  };

  const parsePrimary = (): ExprVal => {
    const t = next();
    if (t === undefined) throw new Error(`unexpected end of expression: ${raw}`);
    if (t === '(') {
      const v = parseOr();
      if (next() !== ')') throw new Error(`missing ")" in expression: ${raw}`);
      return v;
    }
    if (t.startsWith("'")) return t.slice(1, -1);
    if (t === 'true') return true;
    if (t === 'false') return false;
    if (t === 'null') return null;
    if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
    if (peek() === '(') {
      next();
      const argTokens: string[] = [];
      let depth = 1;
      const args: ExprVal[][] = [[]];
      while (pos < tokens.length && depth > 0) {
        const cur = next();
        if (cur === '(') { depth++; argTokens.push(cur); args[args.length - 1].push(cur as ExprVal); }
        else if (cur === ')') {
          depth--;
          if (depth > 0) { argTokens.push(cur); args[args.length - 1].push(cur as ExprVal); }
        } else if (cur === ',' && depth === 1) {
          args.push([]);
        } else {
          argTokens.push(cur);
          args[args.length - 1].push(cur as ExprVal);
        }
      }
      if (depth !== 0) throw new Error(`unterminated call ${t}(...) in expression: ${raw}`);
      if (t === 'always' && argTokens.length === 0) return true;
      if (t === 'cancelled' && argTokens.length === 0) return false;
      if (t === 'contains' && args.length === 2 && args[0].join('') === 'needs.*.result' && args[1].join('') === "'cancelled'") {
        return false;
      }
      return 'unknown';
    }
    if (t in BATCH_VARS) return BATCH_VARS[t];
    const needMatch = /^needs\.([A-Za-z0-9_-]+)\.result$/.exec(t);
    if (needMatch) return evalNeedsResult(needMatch[1]);
    return 'unknown';
  };

  const parseUnary = (): ExprVal => (peek() === '!' ? (next(), triNot(toTriBool(parseUnary()))) : parsePrimary());

  const parseEq = (): ExprVal => {
    let left = parseUnary();
    while (peek() === '==' || peek() === '!=') {
      const op = next();
      const right = parseUnary();
      if (left === 'unknown' || right === 'unknown' || typeof left !== typeof right) {
        left = 'unknown';
        continue;
      }
      const eq =
        typeof left === 'string' && typeof right === 'string'
          ? left.toLowerCase() === right.toLowerCase()
          : left === right;
      left = op === '==' ? eq : !eq;
    }
    return left;
  };

  const parseAnd = (): ExprVal => {
    let left = parseEq();
    while (peek() === '&&') {
      next();
      left = triAnd(toTriBool(left), toTriBool(parseEq()));
    }
    return left;
  };

  const parseOr = (): ExprVal => {
    let left = parseAnd();
    while (peek() === '||') {
      next();
      left = triOr(toTriBool(left), toTriBool(parseAnd()));
    }
    return left;
  };

  const result = toTriBool(parseOr());
  if (pos !== tokens.length) throw new Error(`trailing tokens in expression "${raw}" near "${tokens[pos]}"`);
  return result;
}

function evalBatchJob(
  id: string,
  calledJobs: Record<string, WfJob>,
  memo: Map<string, boolean>,
  visiting: Set<string>,
): boolean {
  const cached = memo.get(id);
  if (cached !== undefined) return cached;
  if (visiting.has(id)) throw new Error(`${id}: cyclic needs dependency in called workflow`);
  const inner = calledJobs[id];
  if (!inner) throw new Error(`${id}: missing job in called workflow`);
  visiting.add(id);
  try {
    if (inner.if === undefined) {
      memo.set(id, true);
      return true;
    }
    const cond = String(inner.if);
    const tri = evalCondExpr(cond, calledJobs, memo, visiting);
    if (tri === 'unknown') {
      throw new Error(`${id}: cannot establish whether if: runs on a batch (${cond}); classify explicitly`);
    }
    memo.set(id, tri);
    return tri;
  } finally {
    visiting.delete(id);
  }
}

/** Whether a called-workflow job can run on a merge-queue batch (`inputs.batch == true`); throws on unknown conditions. */
function runsOnBatchCall(id: string, inner: WfJob, calledJobs: Record<string, WfJob> = {}, memo = new Map<string, boolean>()): boolean {
  if (inner.if === undefined) return true;
  const jobs = { ...calledJobs, [id]: inner };
  return evalBatchJob(id, jobs, memo, new Set());
}

/** A continue-on-error job's failure never fails what needs it. Only a literal `true` is certain; an expression is refused. */
function continuesOnError(id: string, j: WfJob): boolean {
  const coe = j['continue-on-error'];
  if (coe === undefined || coe === false) return false;
  if (coe === true) return true;
  throw new Error(`${id}: continue-on-error is an expression (${String(coe)}); decide by hand whether it belongs in fail_fast_jobs`);
}

const testYml = workflow('test.yml');
const aggregate = testYml.jobs[AGGREGATE_ID];
const needs = Array.isArray(aggregate.needs) ? aggregate.needs : [aggregate.needs ?? ''];
const gate = aggregate.steps?.find((s) => s.name === 'Gate on dependencies')?.run ?? '';

const allSuccess = Object.fromEntries(needs.map((id) => [id, 'success']));

/**
 * The gate uses `declare -A`, which bash 3.2 (macOS's /bin/bash) rejects. Under
 * plain `bash -c` that error was swallowed, the map stayed empty and every probe
 * passed, so the suite failed as if test.yml had drifted (#13318). Refuse up front.
 */
const BASH_MAJOR = Number(spawnSync('bash', ['-c', 'echo ${BASH_VERSINFO[0]}'], { encoding: 'utf8' }).stdout.trim());
if (!(BASH_MAJOR >= 4)) {
  throw new Error(`fail-fast-jobs.test.ts needs bash >= 4 on PATH (the gate uses declare -A); found bash ${BASH_MAJOR || 'unknown'}`);
}

/** Executes the aggregate's Gate step with supplied dependency outcomes (`true` = exit 0). */
function runGate(results: Record<string, string>, outputs: Record<string, string> = {}): boolean {
  const rendered = gate
    .replace(/\$\{\{\s*needs\.([a-z0-9-]+)\.result\s*\}\}/g, (_, id: string) => results[id] ?? 'success')
    .replace(/\$\{\{\s*needs\.([a-z0-9-]+)\.outputs\.([a-z0-9_-]+)\s*\}\}/g, (_, id: string, key: string) => outputs[`${id}.${key}`] ?? 'false');
  if (/\$\{\{/.test(rendered)) throw new Error(`unrendered template in gate step:\n${rendered}`);
  // GitHub's `shell: bash` flags, so a failing command fails the step here too.
  const res = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', rendered], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_STEP_SUMMARY: '/dev/null' },
  });
  return res.status === 0;
}

/** Probe each dependency once: every assertion uses the same gate and inputs. */
const excusedByGate = new Set(needs.filter((id) => runGate({ ...allSuccess, [id]: 'failure' })));

/** Every pattern the policy must hold, derived from test.yml (and the workflows it calls). */
function expectedPatterns(): string[] {
  const out: string[] = [];
  for (const id of needs) {
    if (excusedByGate.has(id)) continue;
    const j = testYml.jobs[id];
    if (continuesOnError(id, j)) continue;
    if (j.uses === undefined) {
      out.push(displayPattern(id, j));
      continue;
    }
    // A called workflow: its jobs report as `<caller name> / <job name>`. Those that can run on a
    // queue batch (`inputs.batch == true` in their `if:`) and are not continue-on-error fail the caller.
    const called = workflow(j.uses.replace(/^\.\/\.github\/workflows\//, ''));
    const memo = new Map<string, boolean>();
    for (const [innerId, inner] of Object.entries(called.jobs)) {
      if (continuesOnError(innerId, inner) || !runsOnBatchCall(innerId, inner, called.jobs, memo)) continue;
      out.push(`${j.name ?? id} / ${displayPattern(innerId, inner)}`);
    }
  }
  return out;
}

describe('queue_ref.fail_fast_jobs against test.yml', () => {
  const policy = FAIL_FAST_JOBS;

  it('the committed policy leaves the key out (fail fast off) or sets it to exactly FAIL_FAST_JOBS', () => {
    const raw = (parseYaml(POLICY_TEXT) as { queue_ref: Record<string, unknown> }).queue_ref.fail_fast_jobs;
    if (raw === undefined) expect(POLICY.queueRef.failFastJobs).toEqual([]);
    else expect(POLICY.queueRef.failFastJobs).toEqual(FAIL_FAST_JOBS);
  });

  it('reads the aggregate the policy requires', () => {
    expect(aggregate.name).toBe(AGGREGATE_NAME);
    expect(POLICY.queueRef.requiredChecks).toContain(AGGREGATE_NAME);
    expect(runGate(allSuccess)).toBe(true);
    for (const id of needs) expect(runGate({ ...allSuccess, [id]: 'skipped' }), `${id} skipped`).toBe(true);
    // The two excused jobs are evidence for native-adapter reuse, not tests.
    expect([...excusedByGate]).toEqual(['native-adapter-reuse', 'native-adapter-verdict']);
  });

  it('FAIL_FAST_JOBS lists exactly the jobs the aggregate gates, in needs: order', () => {
    expect(policy).toEqual(expectedPatterns());
  });

  it('matches no job outside the aggregate gate (advisory, continue-on-error, excused or the aggregate itself)', () => {
    const gated = new Set(needs.filter((id) => !excusedByGate.has(id)));
    for (const [id, j] of Object.entries(testYml.jobs)) {
      if (gated.has(id) && !continuesOnError(id, j)) continue;
      const names = sampleNames(id, j);
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) {
        expect(jobNameMatches(name, policy), `${id} (${name}) must not be fail-fast`).toBe(false);
      }
    }
  });

  it('matches no continue-on-error job of a called workflow', () => {
    for (const id of needs) {
      const j = testYml.jobs[id];
      if (j.uses === undefined) continue;
      const called = workflow(j.uses.replace(/^\.\/\.github\/workflows\//, ''));
      for (const [innerId, inner] of Object.entries(called.jobs)) {
        if (inner['continue-on-error'] !== true) continue;
        const names = sampleNames(innerId, inner).map((n) => `${j.name ?? id} / ${n}`);
        expect(names.length).toBeGreaterThan(0);
        for (const name of names) {
          expect(jobNameMatches(name, policy), `${name} must not be fail-fast`).toBe(false);
        }
      }
    }
  });

  it('matches every concrete matrix leg, e.g. the shards the 3 required checks sit beside', () => {
    for (const name of ['Node tests (shard 3/4)', 'Viewer tests (shard 19)', 'Viewer E2E smoke (8/8)', 'CSG accept gates (both)', 'Perf ratchet ceilings']) {
      expect(jobNameMatches(name, policy), name).toBe(true);
    }
  });
});

describe('expandMatrix / sampleNames', () => {
  it('adds property-only include keys to original rows without matching earlier appended includes or emitting an empty row', () => {
    expect(expandMatrix('advisory', { shard: [1, 2], include: [{ os: 'ubuntu-latest' }] })).toEqual([
      { shard: 1, os: 'ubuntu-latest' },
      { shard: 2, os: 'ubuntu-latest' },
    ]);
    expect(
      sampleNames('advisory', {
        name: 'Advisory ($' + '{{ matrix.shard }}, $' + '{{ matrix.os }})',
        strategy: { matrix: { shard: [1], include: [{ os: 'ubuntu-latest' }] } },
      }),
    ).toEqual(['Advisory (1, ubuntu-latest)']);
    expect(expandMatrix('advisory', { shard: [1], include: [{ shard: 2 }, { os: 'ubuntu-latest' }] })).toEqual([
      { shard: 1, os: 'ubuntu-latest' },
      { shard: 2 },
    ]);
    expect(expandMatrix('includeOnly', { include: [{ os: 'ubuntu' }, { os: 'macos' }] })).toEqual([
      { os: 'ubuntu' },
      { os: 'macos' },
    ]);
    expect(() =>
      sampleNames('advisory', {
        name: 'Node tests (shard $' + '{{ matrix.shard }}/$' + '{{ matrix.total || 4 }})',
        strategy: { matrix: { shard: [1], total: [4] } },
      }),
    ).toThrow(/unresolved expression/);
  });
});

describe('runsOnBatchCall', () => {
  it('evaluates compound boolean if: expressions with three-valued short-circuiting and fails on unknown results', () => {
    expect(runsOnBatchCall('unconditional', {})).toBe(true);
    expect(runsOnBatchCall('orTrue', { if: 'inputs.batch != true || inputs.batch == true' })).toBe(true);
    expect(runsOnBatchCall('andFalse', { if: 'inputs.batch == true && inputs.batch != true' })).toBe(false);
    expect(() => runsOnBatchCall('ambiguous', { if: "vars.SOME_FLAG == 'on'" })).toThrow(/cannot establish/);
    expect(() => runsOnBatchCall('coerced', { if: 'inputs.batch == 1' })).toThrow(/cannot establish/);
  });
});
