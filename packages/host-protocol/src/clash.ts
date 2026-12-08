/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Clash runs and review decisions as they cross the bridge. The run document
 * itself is defined (with its own JSON Schema) by `@ifc-lite/clash`; this
 * package names only the members every reader relies on, so it stays
 * dependency-free.
 */

export type HostClashReviewStatus = 'open' | 'resolved' | 'accepted';

/** `'ignored'`, with status `accepted` only: a clash the team decided is not a real clash. */
export type HostClashReviewDisposition = 'ignored';

/** A clash review as the viewer holds it (`ClashReview` in `@ifc-lite/clash`). */
export interface HostClashReview {
  status: HostClashReviewStatus;
  comment?: string;
  /** Epoch milliseconds of the last edit. */
  updatedAt?: number;
  disposition?: HostClashReviewDisposition;
}

/** When a clash run reaches the host: when the user submits it (default), or every finished run. */
export type ClashRunDelivery = 'on-submit' | 'every-run';

/**
 * A clash run document, version 1 or 2 (`AnyClashRunDocument` in
 * `@ifc-lite/clash`, which validates it in full). Version 2 is written only
 * when a review carries a disposition.
 */
export interface HostClashRunDocument {
  schema: string;
  version: 1 | 2;
  runId: string | null;
  createdAt: string;
}

/**
 * A submitted (or, with `every-run`, finished) run. `missingSlots`: configured
 * federation slots the run did not cover, so a partial run never reads as complete.
 */
export type ClashRunMessage<Document extends HostClashRunDocument = HostClashRunDocument> =
  | { ok: true; document: Document; missingSlots: string[] }
  | { ok: false; error: string };

/**
 * What a decision is attributed to. `run`: the current run document the host
 * was handed. `run-pending`: a newer run is on screen whose document the host
 * has not been handed yet. `no-run`: no document is current. Only with `run`
 * does a decision name findings and a run; it is never attributed to an earlier run.
 */
export type ClashDecisionAttribution = 'run' | 'run-pending' | 'no-run';

/** One review decision the user made in the viewer. */
export interface ClashDecisionEvent<Review extends HostClashReview = HostClashReview> {
  /** The viewer's review key for the clash: the rule and both elements, not qualified by slot. */
  legacyKey: string;
  /** The decision as the viewer now holds it; `open` with no comment is a decision withdrawn. */
  review: Review;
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

/** A decision the host stored, given back to the viewer (all or nothing). */
export interface ClashDecisionInput {
  legacyKey: string;
  status: HostClashReviewStatus;
  comment?: string;
  /** With `status: 'accepted'` only. */
  disposition?: HostClashReviewDisposition;
}

/** The longest review key and comment the viewer accepts from a host. */
export const MAX_DECISION_KEY_LENGTH = 1024;
export const MAX_DECISION_COMMENT_LENGTH = 2000;
