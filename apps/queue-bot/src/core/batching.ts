/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Batch size and bisection (build plan C-8).
 *
 * **Size.** A batch holds up to `batching.max_size` consecutive PRs from the
 * head of the queue while the recent failure rate is below
 * `batching.adaptive_below_failure_rate`. Otherwise the limit is
 * `batching.min_size`. The failure rate is per PR, over the last
 * `OUTCOME_WINDOW` PRs that finished queue testing (`DoMemory.recentOutcomes`):
 *
 * - `merged`: the PR landed from a queue batch (`recordMerge`);
 * - `failed`: the PR was ejected for a real CI failure on a queue ref
 *   (`ci-failure`, i.e. class `pr`, including `unknown` decided as `pr`).
 *
 * Conflicts, readiness losses, head pushes, timeouts and infra or flake
 * failures are not outcomes: they say nothing about whether a PR's change is
 * broken. Below `MIN_OUTCOMES` outcomes (a fresh Durable Object) the rate is
 * unknown. A bisected batch counts one `failed` for the culprit and one
 * `merged` per innocent PR, never a failure per retest.
 *
 * **Bisection.** A multi-PR batch that fails for a real reason does not eject
 * anyone. Its unmerged PRs get a bisect group (`EntryMemory.group`) and go
 * back to the front of the queue in their original order (they keep their
 * readiness time). PRs only share a batch with PRs of the same group, so the
 * groups are retested separately; a group that fails again is split again,
 * and a group of one that fails is ejected as today. With `n` PRs no more than
 * `batching.parallel`, every PR is its own group: the stack tests them all at
 * once, each on the one before. Larger batches are halved.
 */

import { priorityOf } from './order.js';
import type { QueuePolicy } from './policy.js';
import type { BatchEntry, DoMemory, PrState } from './world.js';

/** PR outcomes the failure rate is computed over. */
export const OUTCOME_WINDOW = 20;
/** Fewer outcomes than this: the rate is unknown. */
export const MIN_OUTCOMES = 5;

export type PrOutcome = 'merged' | 'failed';

/** Appends a PR outcome, keeping the last `OUTCOME_WINDOW`. Mutates `mem`. */
export function pushOutcome(mem: DoMemory, outcome: PrOutcome): void {
  const list = [...(mem.recentOutcomes ?? []), outcome];
  mem.recentOutcomes = list.slice(-OUTCOME_WINDOW);
}

export interface FailureRate {
  failed: number;
  total: number;
  /** `failed / total`, or null below `MIN_OUTCOMES`. */
  rate: number | null;
}

export function failureRate(mem: DoMemory): FailureRate {
  const list = mem.recentOutcomes ?? [];
  const failed = list.filter((o) => o === 'failed').length;
  return { failed, total: list.length, rate: list.length < MIN_OUTCOMES ? null : failed / list.length };
}

/** How many PRs a new batch may hold this tick. */
export function batchSize(mem: DoMemory, policy: QueuePolicy): number {
  const { maxSize, minSize, adaptiveBelowFailureRate } = policy.batching;
  if (maxSize <= 1) return 1;
  const { rate } = failureRate(mem);
  return rate !== null && rate < adaptiveBelowFailureRate ? maxSize : minSize;
}

/** One line for `/queue status`. */
export function batchSizeText(mem: DoMemory, policy: QueuePolicy): string {
  const r = failureRate(mem);
  const rate = r.rate === null ? `unknown below ${MIN_OUTCOMES} outcomes` : `${r.failed} of the last ${r.total} PRs failed`;
  return `Batch size: ${batchSize(mem, policy)} (min ${policy.batching.minSize}, max ${policy.batching.maxSize}; ${rate}; max applies below ${+(policy.batching.adaptiveBelowFailureRate * 100).toFixed(2)}%).`;
}

/** The bisect group a queued PR is in, or undefined. */
export function groupOf(mem: DoMemory, pr: number): string | undefined {
  return mem.entries[String(pr)]?.group;
}

/**
 * The PRs a new batch starting with `queued[from]` takes: consecutive PRs of
 * the same priority and bisect group, at most `size`, stopping at a singleton
 * or release-train PR (those always run alone; the caller has already decided
 * whether the first PR may start at all).
 */
export function fillBatch(
  queued: readonly PrState[],
  from: number,
  size: number,
  mem: DoMemory,
  policy: QueuePolicy,
  alone: (pr: PrState) => boolean,
): PrState[] {
  const first = queued[from];
  const members = [first];
  if (alone(first)) return members;
  const rank = priorityOf(first, policy, mem);
  const group = groupOf(mem, first.number);
  for (let j = from + 1; j < queued.length && members.length < size; j++) {
    const next = queued[j];
    if (alone(next) || priorityOf(next, policy, mem) !== rank || groupOf(mem, next.number) !== group) break;
    members.push(next);
  }
  return members;
}

/** Splits the unmerged entries of a failed batch into the groups to retest: singles up to `parallel`, else halves. */
export function bisectGroups(entries: readonly BatchEntry[], parallel: number): BatchEntry[][] {
  if (entries.length <= Math.max(1, parallel)) return entries.map((e) => [e]);
  const half = Math.ceil(entries.length / 2);
  return [entries.slice(0, half), entries.slice(half)];
}
