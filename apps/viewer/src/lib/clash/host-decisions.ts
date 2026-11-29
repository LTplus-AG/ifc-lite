/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The host hook for clash review decisions: each time the user marks a clash
 * open, resolved, accepted or ignored, a host listener receives the decision,
 * matched to the findings of the latest run document it was handed
 * (`ViewerHandle.onClashRunComplete`), so it can file the decision against
 * the run it stored. The host gives decisions back with `applyClashDecisions`
 * when it reopens the viewer.
 *
 * Eager (the clash slice calls it on every review write), so it stays small
 * and imports only types from `@ifc-lite/clash`.
 */

import type { ClashReview, ClashReviewStatus, ClashRunDocument } from '@ifc-lite/clash';
import { deliverClashRunEvent, NO_OPTIONS, type ClashRunListenerOptions } from './host-run-listeners';

export interface ClashDecisionEvent {
  /** The viewer's review key for the clash (`clashReviewKey`): the rule and both elements, not qualified by slot. */
  legacyKey: string;
  /** The decision as the viewer now holds it; `open` with no comment is a decision withdrawn. */
  review: ClashReview;
  /**
   * The findings this decision covers in the latest run document delivered
   * with the same listener options: usually one, several when a GlobalId
   * repeats across slots. Empty when no such document was delivered or it
   * does not list the clash.
   */
  findings: ReadonlyArray<{ id: string; key: string | null }>;
  /** Which run document `findings` refers to. */
  run: { runId: string | null; createdAt: string } | null;
}

export type ClashDecisionListener = (event: ClashDecisionEvent) => unknown;

/** A decision the host stored, given back to the viewer. */
export interface ClashDecisionInput {
  legacyKey: string;
  status: ClashReviewStatus;
  comment?: string;
}

interface Registration { listener: ClashDecisionListener; options: ClashRunListenerOptions }

const registrations = new Set<Registration>();
/** The latest run document delivered per options object (the one `onClashRunComplete` was given). */
const latest = new WeakMap<ClashRunListenerOptions, { document: ClashRunDocument; byLegacyKey: Map<string, Array<{ id: string; key: string | null }>> | null }>();
/** Set while host-supplied decisions are written, so they are not echoed back. */
let applyingHostDecisions = false;

/**
 * Pass the options object given to `onClashRunComplete`, so decisions refer to
 * the documents that listener received. Omitted on both, they match too.
 */
export function onClashDecision(listener: ClashDecisionListener, options: ClashRunListenerOptions = NO_OPTIONS): () => void {
  const registration: Registration = { listener, options };
  registrations.add(registration);
  return () => { registrations.delete(registration); };
}

/** Called when a run document was delivered: decisions from now on refer to it. */
export function rememberRunDocument(options: ClashRunListenerOptions, document: ClashRunDocument | null): void {
  // null: the latest run's document could not be built; decisions then name no run rather than an older one.
  if (document) latest.set(options, { document, byLegacyKey: null });
  else latest.delete(options);
}

function findingsOf(options: ClashRunListenerOptions, legacyKey: string): Pick<ClashDecisionEvent, 'findings' | 'run'> {
  const entry = latest.get(options);
  if (!entry) return { findings: [], run: null };
  if (!entry.byLegacyKey) {
    // Indexed once per document, on the first decision against it.
    entry.byLegacyKey = new Map();
    for (const finding of entry.document.findings) {
      const list = entry.byLegacyKey.get(finding.legacyKey);
      const item = { id: finding.id, key: finding.key };
      if (list) list.push(item); else entry.byLegacyKey.set(finding.legacyKey, [item]);
    }
  }
  return {
    findings: [...(entry.byLegacyKey.get(legacyKey) ?? [])],
    run: { runId: entry.document.runId, createdAt: entry.document.createdAt },
  };
}

/** The clash slice's review write calls this; a no-op without listeners or for host-supplied decisions. */
export function notifyClashDecision(legacyKey: string, review: ClashReview): void {
  if (registrations.size === 0 || applyingHostDecisions) return;
  for (const { listener, options } of [...registrations]) {
    const event: ClashDecisionEvent = Object.freeze({ legacyKey, review: Object.freeze({ ...review }), ...findingsOf(options, legacyKey) });
    // Same isolation as run listeners: a throw or rejection is logged, never reaches the viewer.
    deliverClashRunEvent(listener, event);
  }
}

/**
 * Write decisions the host stored, without echoing them back to its
 * listeners. Returns how many were written; malformed entries are skipped
 * and logged.
 */
export function applyHostDecisions(
  decisions: readonly ClashDecisionInput[],
  write: (key: string, patch: { status: ClashReviewStatus; comment: string }) => void,
  statuses: readonly ClashReviewStatus[],
): number {
  let written = 0;
  applyingHostDecisions = true;
  try {
    for (const decision of decisions) {
      const ok = typeof decision?.legacyKey === 'string' && decision.legacyKey.length > 0 && statuses.includes(decision.status)
        && (decision.comment === undefined || typeof decision.comment === 'string');
      if (!ok) { console.warn('[clash] host decision skipped: malformed', decision); continue; }
      write(decision.legacyKey, { status: decision.status, comment: decision.comment ?? '' });
      written += 1;
    }
  } finally {
    applyingHostDecisions = false;
  }
  return written;
}

export function resetClashDecisionsForTests(): void {
  registrations.clear();
}
