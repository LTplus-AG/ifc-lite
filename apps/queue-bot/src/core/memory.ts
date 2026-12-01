/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure reducers for outcomes that only the runtime learns: what the tree
 * builder produced, whether a merge passed its tree check, a pause from the
 * merge path, a resume, an answered decision. `plan` never assumes a
 * mutating action succeeded; the runtime records success here, and the next
 * tick plans from the result. Each reducer returns a new object.
 */

import type { DoMemory, Millis, PauseKind, Priority, Verdict } from './world.js';

export function cloneMemory(m: DoMemory): DoMemory {
  return structuredClone(m);
}

export type BuildResult =
  | { ok: true; refSha: string; trees: string[] }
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
  b.status = 'testing';
  b.testingSince = now;
  return m;
}

/**
 * `pr` from `batchId` merged and `main`'s new tree equalled `expectTree`.
 * Call only after that check passed; a mismatch goes to `pauseQueue` instead.
 */
export function recordMerge(memory: DoMemory, batchId: string, pr: number, newBaseSha: string): DoMemory {
  const m = cloneMemory(memory);
  const idx = m.batches.findIndex((x) => x.id === batchId);
  if (idx < 0) return m;
  const b = m.batches[idx];
  const entry = b.entries.find((e) => e.pr === pr);
  if (!entry) return m;
  entry.merged = true;
  m.baseSha = newBaseSha;
  m.counters.consecutiveInfra = 0;
  delete m.entries[String(pr)];
  // The runtime posts the final `Queue` check for a merged PR; plan must not post "removed".
  delete m.lastCheck[String(pr)];
  if (b.entries.every((e) => e.merged)) {
    m.baseEquivalent = b.refSha;
    m.batches.splice(idx, 1);
  } else {
    // Partly merged batch: main equals this entry's tree, not the tip's.
    m.baseEquivalent = null;
  }
  return m;
}

export function pauseQueue(memory: DoMemory, kind: PauseKind, reason: string, now: Millis): DoMemory {
  const m = cloneMemory(memory);
  if (!m.paused) m.paused = { kind, reason, since: now };
  return m;
}

/**
 * Lifts a pause. `main` is adopted as it is now; batches built on an older
 * base are rebuilt by the next tick.
 */
export function resumeQueue(memory: DoMemory, baseSha: string): DoMemory {
  const m = cloneMemory(memory);
  m.paused = null;
  if (m.baseSha !== baseSha) {
    m.baseSha = baseSha;
    m.baseEquivalent = null;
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
