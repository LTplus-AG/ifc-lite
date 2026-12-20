/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Data shared by `apply.ts`, its crash recovery and the runtime journal.
 * Everything here is plain JSON, so a prepared action and its outcome can be
 * written to Durable Object storage before and after the side effect.
 */

import { pauseQueue, recordBuild, recordMerge, recordMergeRefused, recordRerunRefused, type BuildResult } from '../core/memory.js';
import type { Action, DoMemory, GrokEvent, Hook, Millis, SafetyCause, Verdict } from '../core/world.js';

/** Hidden marker on every comment the queue bot writes; the reader skips such comments as commands. */
export const BOT_COMMENT_MARKER = '<!-- queue-bot -->';

/** An action with every input it needs resolved at plan time, so it can run (or resume) without the `World`. */
export type PreparedAction =
  | {
      key: string | null;
      action: Extract<Action, { kind: 'buildBatch' }>;
      entries: Array<{ pr: number; headSha: string; title: string; body: string | null }>;
      /** Real `main` sha to anchor the staging ref on when stacking past a `baseEquivalent` merge. */
      anchorBaseSha?: string;
    }
  | { key: string | null; action: Extract<Action, { kind: 'mergeEntry' }>; expectedBaseSha: string; ref: string }
  | { key: string | null; action: Extract<Action, { kind: 'eject' }>; batchId: string | null; headSha: string | null }
  | { key: string | null; action: Exclude<Action, { kind: 'buildBatch' | 'mergeEntry' | 'eject' }> };

/** A memory change learned at apply time. Replayed from the journal after a restart. */
export type MemoryEffect =
  | { kind: 'build'; batchId: string; result: BuildResult }
  /** The build failed before producing a tip: forget the batch, the next tick rebuilds it under a new id. */
  | { kind: 'abandonBatch'; batchId: string }
  | { kind: 'merge'; batchId: string; pr: number; mergeSha: string }
  /** GitHub cleanly refused the merge (nothing landed): the planner retries after a backoff, then drops the batch. */
  | { kind: 'mergeRefused'; batchId: string; pr: number; detail: string }
  /** A safety pause (nothing merges or starts until a human lifts it). */
  | { kind: 'pause'; cause: SafetyCause; reason: string }
  /** GitHub did not accept `rerunFailed`: the planner asks again later. `wait`: not a refusal (the run is still going). */
  | { kind: 'rerunRefused'; runId: number; wait: boolean; detail: string };

export type OutcomeStatus =
  /** The side effect happened (or was confirmed absent and needs none). */
  | 'done'
  /** Not executed on purpose: shadow mode, a duplicate key, an unsupported action. */
  | 'skipped'
  /** Executed and failed; GitHub state is known and unchanged (or cleaned up). */
  | 'failed';

/** Telemetry facts an outcome carries. */
export type OutcomeFact =
  | { kind: 'ejection'; pr: number; headSha: string | null; batchId: string | null; reason: string; evidence: string }
  | { kind: 'merge'; pr: number; headSha: string; batchId: string; mergeSha: string | null; outcome: string; detail: string }
  | { kind: 'grok'; event: GrokEvent; source: 'relay' }
  | { kind: 'decision'; decisionId: string; hook: Hook; subject: number | 'queue'; deadline: Millis | null; default: Verdict };

export interface ApplyOutcome {
  status: OutcomeStatus;
  detail: string;
  effects?: MemoryEffect[];
  facts?: OutcomeFact[];
  /** Stop every later `mergeEntry` in this tick (tree mismatch, main moved, unknown merge). */
  haltMerges?: boolean;
  /** Failed without a side effect and may be planned again: the ledger does not keep the key. */
  retryable?: boolean;
  /** Next `prev` comments URL to resume scanning on the next tick when reply recovery hits its per-tick page cap (#13786). */
  recoveryResumeUrl?: string;
  /** Distinct comment IDs already matched during an interrupted legacy untagged reply recovery scan (#13786). */
  recoveryMatchedIds?: number[];
  /** True when an in-flight write's outcome could not be verified after restart, so confirming replies report unknown rather than unapplied (#13786). */
  outcomeUnknown?: true;
  /** Labels from `remove` that returned 404 (already absent on GitHub, so no `UnlabeledEvent` was created, #13786). */
  absentRemovals?: string[];
}

export function applyEffect(memory: DoMemory, effect: MemoryEffect, now: Millis): DoMemory {
  switch (effect.kind) {
    case 'build':
      return recordBuild(memory, effect.batchId, effect.result, now);
    case 'abandonBatch': {
      const m = structuredClone(memory);
      m.batches = m.batches.filter((b) => b.id !== effect.batchId || b.status !== 'building');
      return m;
    }
    case 'merge':
      return recordMerge(memory, effect.batchId, effect.pr, effect.mergeSha, now);
    case 'mergeRefused':
      return recordMergeRefused(memory, effect.batchId, effect.pr, effect.detail, now);
    case 'pause':
      return pauseQueue(memory, { kind: 'safety', cause: effect.cause, reason: effect.reason }, now);
    case 'rerunRefused':
      return recordRerunRefused(memory, effect.runId, effect.wait, effect.detail, now);
  }
}

/** Idempotency key `(batchId, pr, headSha, kind)`; null for actions that are safe to repeat on a later tick. */
export function keyOf(batchId: string | null, pr: number | string | null, headSha: string | null, kind: string): string {
  return [batchId ?? '-', pr ?? '-', headSha ?? '-', kind].join('|');
}
