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

import type { ClashReview, ClashReviewDisposition, ClashReviewStatus, ClashRunDocument } from '@ifc-lite/clash';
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
  /** With `status: 'accepted'` only: `'ignored'` for a clash the team decided is not a real clash. */
  disposition?: ClashReviewDisposition;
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

/** Per options object: the generation of the latest run whose document is being built or delivered. */
const generations = new WeakMap<ClashRunListenerOptions, number>();

/**
 * A new run starts for these options (published, or submitted): returns its
 * token. A document remembered later with an older token is stale, because a
 * lazily loaded builder may finish after the next run has started.
 */
export function startRunDocument(options: ClashRunListenerOptions): number {
  const next = (generations.get(options) ?? 0) + 1;
  generations.set(options, next);
  return next;
}

/**
 * Called when a run document was delivered: decisions from now on refer to it.
 * `null`: that run's document could not be built; decisions then name no run
 * rather than an older one. With a `token`, ignored unless it is still the
 * latest run for these options (`startRunDocument`).
 */
export function rememberRunDocument(options: ClashRunListenerOptions, document: ClashRunDocument | null, token?: number): void {
  if (token !== undefined && generations.get(options) !== token) return;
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
    // Copied item by item: a listener that edits its event must not change what later decisions report.
    findings: (entry.byLegacyKey.get(legacyKey) ?? []).map((finding) => ({ ...finding })),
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

/** The longest review key and comment accepted from a host (the panel's comment box holds 2000). */
const MAX_KEY_LENGTH = 1024;
const MAX_COMMENT_LENGTH = 2000;

/** Why one host decision is malformed, or null when it is well formed. */
function decisionError(decision: unknown, statuses: readonly ClashReviewStatus[]): string | null {
  if (typeof decision !== 'object' || decision === null || Array.isArray(decision)) return 'not an object';
  const { legacyKey, status, comment, disposition } = decision as Record<string, unknown>;
  if (typeof legacyKey !== 'string' || legacyKey.trim() === '' || legacyKey.length > MAX_KEY_LENGTH) return 'legacyKey must be a non-empty string';
  if (typeof status !== 'string' || !statuses.includes(status as ClashReviewStatus)) return `status must be one of ${statuses.join(', ')}`;
  if (comment !== undefined && (typeof comment !== 'string' || comment.length > MAX_COMMENT_LENGTH)) return `comment must be a string of at most ${MAX_COMMENT_LENGTH} characters`;
  if (disposition !== undefined && (disposition !== 'ignored' || status !== 'accepted')) return "disposition must be 'ignored', with status 'accepted'";
  return null;
}

/**
 * Write decisions the host stored, without echoing them back to its
 * listeners. All or nothing: a list with any malformed entry is refused
 * whole, with every entry's reason, and nothing is written. Returns how many
 * were written.
 */
export function applyHostDecisions(
  decisions: unknown,
  write: (key: string, patch: { status: ClashReviewStatus; comment: string; disposition: ClashReviewDisposition | null }) => void,
  statuses: readonly ClashReviewStatus[],
): number {
  if (!Array.isArray(decisions)) throw new TypeError('applyClashDecisions expects a list of decisions');
  const errors: string[] = [];
  for (let i = 0; i < decisions.length; i++) {
    const error = decisionError(decisions[i], statuses);
    if (error) errors.push(`[${i}] ${error}`);
  }
  if (errors.length) throw new TypeError(`No decision written; malformed entries: ${errors.slice(0, 20).join('; ')}${errors.length > 20 ? `; and ${errors.length - 20} more` : ''}`);
  applyingHostDecisions = true;
  try {
    for (const decision of decisions as ClashDecisionInput[]) write(decision.legacyKey, { status: decision.status, comment: decision.comment ?? '', disposition: decision.disposition ?? null });
  } finally {
    applyingHostDecisions = false;
  }
  return decisions.length;
}

export function resetClashDecisionsForTests(): void {
  registrations.clear();
}
