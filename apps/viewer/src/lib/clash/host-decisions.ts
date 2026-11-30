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

import type { ClashReview, ClashReviewDisposition, ClashReviewStatus } from '@ifc-lite/clash';
import { deliverClashRunEvent, NO_OPTIONS, type ClashRunListenerOptions } from './host-run-listeners';
import { attributeDecision, type ClashDecisionAttribution } from './host-run-state';

export type { ClashDecisionAttribution } from './host-run-state';

export interface ClashDecisionEvent {
  /** The viewer's review key for the clash (`clashReviewKey`): the rule and both elements, not qualified by slot. */
  legacyKey: string;
  /** The decision as the viewer now holds it; `open` with no comment is a decision withdrawn. */
  review: ClashReview;
  /**
   * What the decision is attributed to (lib/clash/host-run-state.ts). `run`:
   * the current run document delivered with the same listener options.
   * `run-pending`: a newer run is on screen whose document the host has not
   * been handed yet. `no-run`: no document is current. Only with `run` does
   * the event name findings and a run; it is never attributed to an earlier run.
   */
  attribution: ClashDecisionAttribution;
  /**
   * With `attribution: 'run'`, the findings this decision covers in that
   * document: usually one, several when a GlobalId repeats across slots;
   * empty when it does not list the clash. Empty otherwise.
   */
  findings: ReadonlyArray<{ id: string; key: string | null }>;
  /** With `attribution: 'run'`, which run document `findings` refers to; `null` otherwise. */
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

/** The clash slice's review write calls this; a no-op without listeners or for host-supplied decisions. */
export function notifyClashDecision(legacyKey: string, review: ClashReview): void {
  if (registrations.size === 0 || applyingHostDecisions) return;
  for (const { listener, options } of [...registrations]) {
    const event: ClashDecisionEvent = Object.freeze({ legacyKey, review: Object.freeze({ ...review }), ...attributeDecision(options, legacyKey) });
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
