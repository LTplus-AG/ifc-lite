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

const MATRIX_EXPR = /\$\{\{\s*matrix\.[A-Za-z0-9_-]+\s*\}\}/;

/** The name Actions gives a job, matrix values as `*`. A matrix job whose name has no matrix expression gets ` (values)` appended. */
function displayPattern(id: string, j: WfJob): string {
  const base = j.name ?? id;
  if (j.strategy?.matrix !== undefined && !MATRIX_EXPR.test(base)) return `${base} (*)`;
  return base.replace(new RegExp(MATRIX_EXPR.source, 'g'), '*');
}

/** The name with every matrix value as `0`, to probe patterns with. */
function sampleName(id: string, j: WfJob): string {
  return displayPattern(id, j).replaceAll('*', '0');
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
      if (continuesOnError(innerId, inner) || !/inputs\.batch == true/.test(String(inner.if ?? ''))) continue;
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
      expect(jobNameMatches(sampleName(id, j), policy), `${id} (${sampleName(id, j)}) must not be fail-fast`).toBe(false);
    }
  });

  it('matches no continue-on-error job of a called workflow', () => {
    for (const id of needs) {
      const j = testYml.jobs[id];
      if (j.uses === undefined) continue;
      const called = workflow(j.uses.replace(/^\.\/\.github\/workflows\//, ''));
      for (const [innerId, inner] of Object.entries(called.jobs)) {
        if (inner['continue-on-error'] !== true) continue;
        const name = `${j.name ?? id} / ${sampleName(innerId, inner)}`;
        expect(jobNameMatches(name, policy), `${name} must not be fail-fast`).toBe(false);
      }
    }
  });

  it('matches every concrete matrix leg, e.g. the shards the 3 required checks sit beside', () => {
    for (const name of ['Node tests (shard 3/4)', 'Viewer tests (shard 19)', 'Viewer E2E smoke (8/8)', 'CSG accept gates (both)', 'Perf ratchet ceilings']) {
      expect(jobNameMatches(name, policy), name).toBe(true);
    }
  });
});
