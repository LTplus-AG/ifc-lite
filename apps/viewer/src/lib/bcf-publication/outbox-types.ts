/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Durable BCF publication outbox (#6896, P12).
 *
 * One record per (draft batch or Flow, server, project) holds an entry per
 * remote effect. Entry states:
 *
 *   queued ──► sending ──► done        (server receipt, or reconciled lookup)
 *                     ├──► failed      (definite: an HTTP refusal, nothing applied)
 *                     └──► uncertain   (no answer after dispatch: may have applied)
 *   blocked             (imported from a backup, or a remote edit conflicts with an update)
 *
 * `sending` is persisted BEFORE the request leaves; an entry found `sending`
 * after a reload is therefore `uncertain`. `uncertain` and `blocked` never
 * dispatch again automatically, and neither do entries depending on them;
 * only an explicit server check (or a definite receipt) moves them on.
 */

export type OutboxOperation = 'createTopic' | 'updateTopic' | 'createComment' | 'createViewpoint';
export type OutboxState = 'queued' | 'sending' | 'done' | 'failed' | 'uncertain' | 'blocked';
export type OutboxBlock = 'imported' | 'remote-conflict';

/**
 * How the server numbers a topic (#15994): on a receipt and a match candidate
 * as the server stated it, on an update as last read. Never part of a payload.
 */
export interface OutboxIssueNumber {
  /** BIMcollab's issue number. */
  index?: number;
  /** A BCF API 3.0 server's own id. */
  serverAssignedId?: string;
}

export interface OutboxReceipt extends OutboxIssueNumber {
  /** Server GUID of the created/updated topic, comment or viewpoint. */
  remoteGuid: string;
  at: string;
  /** How the effect is known: the write's own response, a server lookup, or a coordinator choice among lookup candidates. */
  evidence: 'response' | 'lookup' | 'user-choice';
  /** `authorization.topic_actions` the server reported for a created topic. */
  topicActions?: string[];
  /**
   * Owned topic fields as the server stored them, read from a topic write's
   * response (sent values only where the response omits a field). A server
   * may normalise what it keeps, e.g. drop a status the topic type has none
   * of, so the next update's conflict baseline is this, not the payload.
   */
  fields?: Record<string, unknown>;
}

export interface OutboxFailure {
  code: 'auth' | 'permission' | 'vocabulary' | 'rejected' | 'no-response' | 'server-error' | 'conflict-exists'
    | 'interrupted' | 'confirmed-absent' | 'discarded';
  message: string;
  /** Why the viewer itself refused; absent when the server or the browser did. `subject` is the field or action it names. */
  cause?: 'payload-field' | 'topic-unknown' | 'action-denied' | 'receipt-id' | 'receipt-credential' | 'journal-unrecorded'
    | 'server-status' | 'server-error' | 'server-answer' | 'server-unreachable' | 'no-reply' | 'remote-failure' | 'server-denied'
    | 'matches-rejected';
  subject?: string;
  status?: number;
  at: string;
}

export interface OutboxCandidate extends OutboxIssueNumber {
  guid: string;
  title?: string;
  author?: string;
  date?: string;
  /** A topic candidate's owned fields as the server states them, nulls included: a recovered receipt's stored copy. */
  fields?: Record<string, unknown>;
}

/** Result of an explicit "check server" for an uncertain or imported entry. */
export interface OutboxCheck {
  at: string;
  result: 'committed' | 'absent' | 'ambiguous' | 'unavailable';
  candidates: OutboxCandidate[];
  note?: string;
  /** Which of the viewer's own notes `note` is, so it can be shown in another language. */
  noteCode?: 'list-incomplete' | 'other-author' | 'flow-title' | 'flow-comment' | 'topic-unknown' | 'topic-differs';
}

export interface OutboxEntry extends OutboxIssueNumber {
  id: string;
  operation: OutboxOperation;
  /** Local draft topic GUID; empty for a Flow topic create. */
  topicGuid: string;
  /** Server topic GUID known when the entry was queued (Flow comments, updates). */
  remoteTopicGuid?: string;
  /** Entry whose receipt supplies the server topic GUID. */
  dependsOn?: string;
  /** Draft comment id or viewpoint GUID this entry publishes. */
  subject?: string;
  /** The queued intent. For panel updates the sending claim records the merged owned fields. */
  payload: Record<string, unknown>;
  /** Connector + project + effect + payload identity; equal digests are the same intended write. */
  digest: string;
  state: OutboxState;
  attempts: number;
  queuedAt: string;
  sentAt?: string;
  receipt?: OutboxReceipt;
  failure?: OutboxFailure;
  blocked?: OutboxBlock;
  check?: OutboxCheck;
  /** An update the coordinator chose to apply over a conflicting remote edit. */
  force?: boolean;
  /** Owned topic fields as last confirmed on the server, for update conflict checks. */
  baseline?: Record<string, unknown>;
  /** Draft fields left out of the payload because the server cannot keep them (a status for a type without one). */
  withheld?: Record<string, unknown>;
  /** The draft topic type this write's `topic_type` was chosen for (a server without that type). */
  topicTypeFrom?: string;
}

export interface PublicationTarget {
  /** Normalised BCF API base URL. */
  serverUrl: string;
  projectId: string;
  projectName?: string;
  /** Signed-in user id at planning time; empty when unknown (Flow). */
  userId: string;
}

export interface BcfPublication {
  version: 1;
  id: string;
  origin: 'draft' | 'flow' | 'panel';
  batchId?: string;
  batchName?: string;
  target: PublicationTarget;
  createdAt: string;
  updatedAt: string;
  entries: OutboxEntry[];
  /** Set when the record arrived through a library backup import. */
  imported?: boolean;
}

export const OUTBOX_STATES: readonly OutboxState[] = ['queued', 'sending', 'done', 'failed', 'uncertain', 'blocked'];
export const OUTBOX_OPERATIONS: readonly OutboxOperation[] = ['createTopic', 'updateTopic', 'createComment', 'createViewpoint'];
