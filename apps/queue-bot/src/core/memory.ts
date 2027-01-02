/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure reducers for outcomes that only the runtime learns: what the tree
 * builder produced, whether a merge passed its tree check, a manual or safety
 * pause, a resume, an answered decision. `plan` never assumes a
 * mutating action succeeded; the runtime records success here, and the next
 * tick plans from the result. Each reducer returns a new object.
 */

import { pushOutcome } from './batching.js';
import type { BatchMemory, DoMemory, ManualPauseSource, Millis, Priority, SafetyCause, Verdict } from './world.js';

export function cloneMemory(m: DoMemory): DoMemory {
  return structuredClone(m);
}

/** Attempts awaiting a rerun stay red until GitHub reports the next attempt. */
export function rerunsInFlight(b: BatchMemory): Set<string> {
  const inFlight = new Set<string>();
  for (const [key, f] of Object.entries(b.failures ?? {})) {
    if (f.action === 'rerun') for (const k of key.split(',')) inFlight.add(k);
  }
  return inFlight;
}

/** A refused request may leave only the other runs in a shared failure key. */
export function spentTimeoutRetry(b: BatchMemory, runId: number): boolean {
  return Object.entries(b.failures ?? {}).some(([key, f]) =>
    f.timeoutRunIds?.includes(runId) && key.split(',').some((k) => k.startsWith(`${runId}#`)),
  );
}

export type BuildResult =
  /** `tipTree`: the tree of `refSha`, which the last entry's tree must equal. Optional for older journals. */
  | { ok: true; refSha: string; trees: string[]; tipTree?: string }
  | { ok: false; conflictPr: number; detail: string };

/** Tree builder finished `batchId`: either the tip and per-entry trees, or the entry that conflicted. */
export function recordBuild(memory: DoMemory, batchId: string, result: BuildResult, now: Millis): DoMemory {
  const m = cloneMemory(memory);
  const b = m.batches.find((x) => x.id === batchId);
  if (!b || b.status !== 'building') return m;
  if (!result.ok) {
    b.conflict = { pr: result.conflictPr, detail: result.detail };
    return m;
  }
  if (result.trees.length !== b.entries.length) {
    throw new Error(`recordBuild(${batchId}): ${result.trees.length} trees for ${b.entries.length} entries`);
  }
  b.entries.forEach((e, i) => {
    e.tree = result.trees[i];
  });
  b.refSha = result.refSha;
  if (result.tipTree !== undefined) b.tipTree = result.tipTree;
  b.status = 'testing';
  b.testingSince = now;
  return m;
}

/**
 * `pr` from `batchId` merged and `main`'s new tree equalled `expectTree`.
 * Call only after that check passed; a mismatch goes to `pauseQueue` (safety,
 * `tree-mismatch`) instead, and an unknown outcome to `pauseQueue` (safety,
 * `merge-unknown`).
 */
/**
 * GitHub did not accept `rerunFailed` for `runId`. The rerun is handed back:
 * the run leaves `reruns` and its `rerun` failure record is dropped, so the
 * next tick plans it again (plan-failure.ts bounds and spaces the requests).
 * `wait` (our own rate limit or budget) is not counted as a refusal;
 * anything else is, a 403 "already running" for a run read as completed too.
 */
export function recordRerunRefused(memory: DoMemory, runId: number, wait: boolean, detail: string, now: Millis): DoMemory {
  const m = cloneMemory(memory);
  for (const b of m.batches) {
    if (!b.reruns?.includes(runId)) continue;
    b.reruns = b.reruns.filter((id) => id !== runId);
    const failures = b.failures ?? {};
    for (const [key, f] of Object.entries(failures)) {
      const parts = key.split(',');
      if (f.action !== 'rerun' || !parts.some((k) => k.startsWith(`${runId}#`))) continue;
      delete failures[key];
      // The other runs in a shared key were accepted: keep them in flight, or a
      // red attempt GitHub still shows would read as a failure after the rerun.
      const rest = parts.filter((k) => !k.startsWith(`${runId}#`));
      if (rest.length > 0) failures[rest.join(',')] = f;
    }
    const prev = b.rerunRequests?.[String(runId)];
    (b.rerunRequests ??= {})[String(runId)] = { refused: (prev?.refused ?? 0) + (wait ? 0 : 1), at: now, detail };
  }
  return m;
}

/**
 * GitHub cleanly refused to merge `pr` from `batchId` (it did not act): a 405
 * "Base branch was modified", a 409 or 422, or the PR changed since testing.
 * The planner retries after a backoff and drops the batch after
 * `MAX_MERGE_REFUSALS` (plan-batches.ts), instead of waiting for the timeout.
 */
export function recordMergeRefused(memory: DoMemory, batchId: string, pr: number, detail: string, now: Millis): DoMemory {
  const m = cloneMemory(memory);
  const entry = m.batches.find((x) => x.id === batchId)?.entries.find((e) => e.pr === pr && !e.merged);
  if (entry) entry.mergeRefused = { count: (entry.mergeRefused?.count ?? 0) + 1, at: now, detail: detail.slice(0, 200) };
  return m;
}

export function recordMerge(memory: DoMemory, batchId: string, pr: number, newBaseSha: string, now?: Millis): DoMemory {
  const m = cloneMemory(memory);
  const idx = m.batches.findIndex((x) => x.id === batchId);
  if (idx < 0) return m;
  const b = m.batches[idx];
  const entry = b.entries.find((e) => e.pr === pr);
  if (!entry) return m;
  if (!entry.merged) pushOutcome(m, 'merged');
  entry.merged = true;
  entry.mergeSha = newBaseSha;
  m.baseSha = newBaseSha;
  m.counters.consecutiveInfra = 0;
  delete m.entries[String(pr)];
  // The runtime posts the final `Queue` check for a merged PR; plan must not post "removed".
  delete m.lastCheck[String(pr)];
  if (b.entries.every((e) => e.merged)) {
    m.baseEquivalent = b.refSha;
    m.batches.splice(idx, 1);
  } else {
    // Partly merged batch: main equals this entry's tree, not the tip's. The
    // batch stays valid while main is still `entry.mergeSha` (plan-batches.ts).
    m.baseEquivalent = null;
    if (now !== undefined) b.lastMergedAt = now;
  }
  return m;
}

export type PauseRequest =
  | { kind: 'manual'; source: ManualPauseSource; reason: string }
  | { kind: 'safety'; cause: SafetyCause; reason: string };

/**
 * Sets a manual or safety pause. A kind that is already set keeps its first
 * reason and time, so a repeated pause never resets `since`. Manual and safety
 * pauses are independent: setting one leaves the other alone.
 */
export function pauseQueue(memory: DoMemory, request: PauseRequest, now: Millis): DoMemory {
  const m = cloneMemory(memory);
  if (request.kind === 'manual') {
    m.pause.manual ??= { kind: 'manual', source: request.source, reason: request.reason, since: now };
  } else {
    m.pause.safety ??= { kind: 'safety', cause: request.cause, reason: request.reason, since: now };
  }
  return m;
}

/**
 * What a resume lifts.
 * - `manual`: `/queue resume` or a Grok decision. Lifts only the manual pause;
 *   an active safety pause stays, whoever asks.
 * - `safety`: the explicit human resume of a safety pause. The runtime calls it
 *   only for an unmarked comment by a maintainer, never for a Grok decision.
 *   `main` is adopted as it is now (`baseSha`), so batches built on an older
 *   base are rebuilt by the next tick. If `baseSha` is not the real `main`
 *   (main still diverged), the next tick pauses for safety again.
 */
export type ResumeRequest = { scope: 'manual' } | { scope: 'safety'; baseSha: string };

export function resumeQueue(memory: DoMemory, request: ResumeRequest, now?: Millis): DoMemory {
  const m = cloneMemory(memory);
  if (request.scope === 'manual') {
    m.pause.manual = null;
    return m;
  }
  m.pause.safety = null;
  if (m.baseSha !== request.baseSha) {
    m.baseSha = request.baseSha;
    m.baseEquivalent = null;
  }
  if (now !== undefined) {
    for (const b of m.batches) {
      if (b.entries.some((e) => e.merged)) b.lastMergedAt = now;
    }
  }
  return m;
}

export function setPriority(memory: DoMemory, pr: number, priority: Priority): DoMemory {
  const m = cloneMemory(memory);
  if (priority === 'normal') delete m.priorities[String(pr)];
  else m.priorities[String(pr)] = priority;
  return m;
}

/** Records an answer if the decision is still open. Late answers are ignored (`accepted: false`). */
export function answerDecision(
  memory: DoMemory,
  decisionId: string,
  verdict: Verdict,
  now: Millis,
): { memory: DoMemory; accepted: boolean } {
  const m = cloneMemory(memory);
  const d = m.decisions.find((x) => x.id === decisionId);
  if (!d || d.answer !== null || (d.deadline !== null && now >= d.deadline)) {
    return { memory: m, accepted: false };
  }
  d.answer = verdict;
  return { memory: m, accepted: true };
}
