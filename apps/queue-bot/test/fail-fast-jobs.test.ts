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
  if (j.strategy?.matrix === undefined) return [base];
  const rows = expandMatrix(id, j.strategy.matrix);
  const re = new RegExp(MATRIX_EXPR.source, 'g');
  if (!MATRIX_EXPR.test(base)) {
    return rows.map((row) => `${base} (${Object.values(row).map(String).join(', ')})`);
  }
  return rows.map((row) =>
    base.replace(re, (_, key: string) => {
      if (!(key in row)) throw new Error(`${id}: matrix key "${key}" absent from expanded row`);
      return String(row[key]);
    }),
  );
}

/** Whether a called-workflow job can run on a merge-queue batch (`inputs.batch == true`); throws on unknown conditions. */
function runsOnBatchCall(id: string, inner: WfJob): boolean {
  if (inner.if === undefined) return true;
  const cond = String(inner.if);
  if (/inputs\.batch\s*!=\s*true/.test(cond)) return false;
  if (/inputs\.batch\s*==\s*true/.test(cond)) return true;
  if (/github\.event_name\s*==\s*'(?:schedule|workflow_dispatch)'/.test(cond) || /needs\.native-corpus-result\.result\s*==\s*'success'/.test(cond)) return false;
  throw new Error(`${id}: unrecognized if: condition in called workflow (${cond}); classify explicitly whether it runs on a batch`);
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

/** Executes the aggregate's Gate step with supplied dependency outcomes (`true` = exit 0). */
function runGate(results: Record<string, string>, outputs: Record<string, string> = {}): boolean {
  const rendered = gate
    .replace(/\$\{\{\s*needs\.([a-z0-9-]+)\.result\s*\}\}/g, (_, id: string) => results[id] ?? 'success')
    .replace(/\$\{\{\s*needs\.([a-z0-9-]+)\.outputs\.([a-z0-9_-]+)\s*\}\}/g, (_, id: string, key: string) => outputs[`${id}.${key}`] ?? 'false');
  if (/\$\{\{/.test(rendered)) throw new Error(`unrendered template in gate step:\n${rendered}`);
  const res = spawnSync('bash', ['-c', rendered], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_STEP_SUMMARY: '/dev/null' },
  });
  return res.status === 0;
}

/** Needed jobs the gate excuses outright: failing them still lets the gate pass. */
function excusedByGate(): string[] {
  return needs.filter((id) => runGate({ ...allSuccess, [id]: 'failure' }));
}

/** Every pattern the policy must hold, derived from test.yml (and the workflows it calls). */
function expectedPatterns(): string[] {
  const excused = new Set(excusedByGate());
  const out: string[] = [];
  for (const id of needs) {
    if (excused.has(id)) continue;
    const j = testYml.jobs[id];
    if (continuesOnError(id, j)) continue;
    if (j.uses === undefined) {
      out.push(displayPattern(id, j));
      continue;
    }
    // A called workflow: its jobs report as `<caller name> / <job name>`. Those that can run on a
    // queue batch (`inputs.batch == true` in their `if:`) and are not continue-on-error fail the caller.
    const called = workflow(j.uses.replace(/^\.\/\.github\/workflows\//, ''));
    for (const [innerId, inner] of Object.entries(called.jobs)) {
      if (continuesOnError(innerId, inner) || !runsOnBatchCall(innerId, inner)) continue;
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
    expect(excusedByGate()).toEqual(['native-adapter-reuse', 'native-adapter-verdict']);
  });

  it('FAIL_FAST_JOBS lists exactly the jobs the aggregate gates, in needs: order', () => {
    expect(policy).toEqual(expectedPatterns());
  });

  it('matches no job outside the aggregate gate (advisory, continue-on-error, excused or the aggregate itself)', () => {
    const gated = new Set(needs.filter((id) => !excusedByGate().includes(id)));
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
  });
});
