/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Builders for queue-bot fixtures. Defaults describe a ready PR on a quiet queue. */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse as parseYaml } from 'yaml';

import { parsePolicyData, type QueuePolicy } from '../src/core/policy.js';
import {
  emptyMemory,
  type BatchMemory,
  type DoMemory,
  type JobState,
  type PrState,
  type RunState,
  type World,
} from '../src/core/world.js';

const here = dirname(fileURLToPath(import.meta.url));
export const POLICY_PATH = join(here, '..', '..', '..', '.github', 'queue-bot.yml');
export const POLICY_TEXT = readFileSync(POLICY_PATH, 'utf8');
/** Keep the shared fixture loadable when the revert oracle restores the old parser. */
export function rawFixturePolicy(): Record<string, unknown> {
  const data = parseYaml(POLICY_TEXT) as Record<string, unknown>;
  const batching = data.batching as Record<string, unknown>;
  delete batching.min_size;
  // Pin the adaptive threshold so batch-size tests don't follow production tuning.
  batching.adaptive_below_failure_rate = 0.3;
  return data;
}

export const POLICY: QueuePolicy = parsePolicyData(rawFixturePolicy());

export const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
export const MAIN = 'main0000000000000000000000000000000000000';
export const MAIN_TREE = 'tree-main';
export const REQUIRED = POLICY.queueRef.requiredChecks;

export function sha(label: string): string {
  return `${label}`.padEnd(40, '0');
}

export function policy(patch: (p: QueuePolicy) => void = () => {}): QueuePolicy {
  const p = structuredClone(POLICY);
  patch(p);
  return p;
}

export function pr(number: number, over: Partial<PrState> = {}): PrState {
  return {
    number,
    headSha: sha(`h${number}`),
    headRef: `feat/pr-${number}`,
    headRepoIsFork: false,
    forkWorkflowsApproved: false,
    draft: false,
    labels: ['queue'],
    mergeable: 'blocked',
    ...(over.headRef?.startsWith('changeset-release/') ? { releaseFreshnessBase: MAIN } : {}),
    checks: { CLA: 'success', 'PR review signal': 'success', 'PR viewer selection': 'success',
      ...(over.headRef?.startsWith('changeset-release/') ? { 'Version Packages freshness v2': 'success' as const } : {}) },
    unresolvedThreads: 0,
    reviewPostedAtHead: true,
    changesFiles: ['packages/x/src/index.ts'],
    workflowApproval: null,
    ...over,
  };
}

/** An entry already admitted at its head, ready since `readySince`. */
export function admitted(memory: DoMemory, p: PrState, readySince = T0 - 60_000): DoMemory {
  memory.entries[String(p.number)] = {
    headSha: p.headSha,
    readySince,
    admitted: true,
    admitDecisionId: null,
    ejectedHead: null,
  };
  return memory;
}

export function batch(id: string, p: PrState, over: Partial<BatchMemory> = {}): BatchMemory {
  return {
    id,
    ref: `queue/main/${id}`,
    baseSha: MAIN,
    status: 'testing',
    entries: [{ pr: p.number, headSha: p.headSha, tree: `tree-${id}`, merged: false }],
    refSha: sha(`tip-${id}`),
    createdAt: T0 - 600_000,
    testingSince: T0 - 300_000,
    singleton: false,
    conflict: null,
    ...over,
  };
}

/**
 * A batch of several PRs: entry i's tree is `tree-<id>-<i+1>`, and the last
 * one is the tip tree CI tested.
 */
export function multiBatch(id: string, prs: readonly PrState[], over: Partial<BatchMemory> = {}): BatchMemory {
  const entries = prs.map((p, i) => ({ pr: p.number, headSha: p.headSha, tree: `tree-${id}-${i + 1}`, merged: false }));
  return batch(id, prs[0], { entries, tipTree: entries[entries.length - 1].tree, ...over });
}

/** Recent PR outcomes for the adaptive batch size: `merged` merges then `failed` failures. */
export function outcomes(merged: number, failed = 0): Array<'merged' | 'failed'> {
  return [...Array<'merged'>(merged).fill('merged'), ...Array<'failed'>(failed).fill('failed')];
}

export function job(name: string, conclusion: JobState['conclusion'], over: Partial<JobState> = {}): JobState {
  return { name, status: conclusion === null ? 'in_progress' : 'completed', conclusion, ...over };
}

export function run(refSha: string, jobs: JobState[], over: Partial<RunState> = {}): RunState {
  return { runId: 100, headSha: refSha, ref: 'queue/main/x', attempt: 1, status: 'completed', jobs, ...over };
}

export function greenRun(refSha: string, over: Partial<RunState> = {}): RunState {
  return run(refSha, REQUIRED.map((n) => job(n, 'success')), over);
}

export function memory(patch: (m: DoMemory) => void = () => {}): DoMemory {
  const m = emptyMemory();
  m.baseSha = MAIN;
  patch(m);
  return m;
}

export function world(over: Partial<World> = {}): World {
  return {
    now: T0,
    base: { ref: 'main', sha: MAIN, tree: MAIN_TREE },
    policy: POLICY,
    switches: { queueEnabled: true, grokKill: 'off' },
    prs: [],
    queueRefs: [],
    runs: [],
    commands: [],
    memory: memory(),
    ...over,
  };
}
