/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Queue ordering: hotfix > release train > high > normal, then FIFO by readiness time. */

import { matchesAny } from './glob.js';
import type { QueuePolicy } from './policy.js';
import type { DoMemory, Priority, PrState } from './world.js';

const RANK: Record<Priority, number> = { hotfix: 0, train: 1, high: 2, normal: 3 };

/** Head branches of release-train PRs. */
export const TRAIN_HEAD_PREFIX = 'changeset-release/';

/** A release-train (Version Packages) PR: its head is a `changeset-release/*` branch. */
export function isReleaseTrain(pr: PrState): boolean {
  return pr.headRef.startsWith(TRAIN_HEAD_PREFIX);
}

export function priorityOf(pr: PrState, policy: QueuePolicy, memory: DoMemory): Priority {
  if (pr.labels.includes(policy.labels.hotfix)) return 'hotfix';
  if (isReleaseTrain(pr)) return 'train';
  return memory.priorities[String(pr.number)] ?? 'normal';
}

export function isQueueLabelled(pr: PrState, policy: QueuePolicy): boolean {
  return pr.labels.some((l) => policy.labels.queue.includes(l));
}

/** Queue policy file: changes always run alone so the Worker never reads an untested intermediate policy. */
export const POLICY_FILE = '.github/queue-bot.yml';

export function isSingleton(pr: PrState, policy: QueuePolicy): boolean {
  return pr.changesFiles.includes(POLICY_FILE) || pr.changesFiles.some((f) => matchesAny(f, policy.singletons.paths));
}

export function compareQueued(
  a: PrState,
  b: PrState,
  policy: QueuePolicy,
  memory: DoMemory,
): number {
  const rank = RANK[priorityOf(a, policy, memory)] - RANK[priorityOf(b, policy, memory)];
  if (rank !== 0) return rank;
  const ra = memory.entries[String(a.number)]?.readySince ?? Number.MAX_SAFE_INTEGER;
  const rb = memory.entries[String(b.number)]?.readySince ?? Number.MAX_SAFE_INTEGER;
  if (ra !== rb) return ra - rb;
  return a.number - b.number;
}
