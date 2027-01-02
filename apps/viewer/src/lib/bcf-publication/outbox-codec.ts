/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Strict decoder for durable outbox records. */

import { isRecord, isText } from '../bcf-drafts/draft-codec.js';
import { isBcfTopicIndex } from '../bcf-topic-number.js';
import {
  OUTBOX_OPERATIONS, OUTBOX_STATES, type BcfPublication, type OutboxCandidate, type OutboxCheck, type OutboxEntry,
  type OutboxFailure, type OutboxIssueNumber, type OutboxOperation, type OutboxReceipt, type OutboxState,
} from './outbox-types.js';

export const MAX_OUTBOX_GUID = 200;
export const MAX_OUTBOX_FAILURE_MESSAGE = 2_000;
export const MAX_OUTBOX_CANDIDATE_TEXT = 500;
export const MAX_OUTBOX_DATE = 60;
const MAX_OUTBOX_ASSIGNED_ID = 200;

export const isValidOutboxGuid = (value: unknown): value is string => isText(value, MAX_OUTBOX_GUID);

export function clipOutboxText(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export function boundOutboxMessage(message: string): string {
  return clipOutboxText(message, MAX_OUTBOX_FAILURE_MESSAGE);
}

/** The usable part of a topic's numbering. It is display data: an unusable value is dropped, never a reason to lose a record (#15994). */
export function outboxIssueNumber({ index, serverAssignedId }: { index?: unknown; serverAssignedId?: unknown }): OutboxIssueNumber {
  return { ...(isBcfTopicIndex(index) ? { index } : {}), ...(isText(serverAssignedId, MAX_OUTBOX_ASSIGNED_ID) ? { serverAssignedId } : {}) };
}

const FAILURES: ReadonlyArray<OutboxFailure['code']> = ['auth', 'permission', 'vocabulary', 'rejected', 'no-response', 'server-error',
  'conflict-exists', 'interrupted', 'confirmed-absent', 'discarded'];
const CAUSES: ReadonlyArray<NonNullable<OutboxFailure['cause']>> = ['payload-field', 'topic-unknown', 'action-denied',
  'receipt-id', 'receipt-credential', 'journal-unrecorded', 'server-status', 'server-error', 'server-answer', 'server-unreachable', 'no-reply', 'remote-failure', 'server-denied',
  'matches-rejected'];
const NOTE_CODES: ReadonlyArray<NonNullable<OutboxCheck['noteCode']>> = ['list-incomplete', 'other-author', 'flow-title', 'flow-comment',
  'topic-unknown', 'topic-differs'];
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string');
const optional = (value: unknown, max: number) => value === undefined || isText(value, max);
const clippedOptional = (value: unknown, max: number): string | undefined | null =>
  value === undefined ? undefined : typeof value !== 'string' ? null
    : value.trim().length > 0 ? clipOutboxText(value.trim(), max) : undefined;

function receipt(value: unknown): OutboxReceipt | null {
  if (!isRecord(value) || !isValidOutboxGuid(value.remoteGuid) || !isText(value.at, 40)
    || !['response', 'lookup', 'user-choice'].includes(String(value.evidence))
    || value.topicActions !== undefined && !strings(value.topicActions)
    || value.fields !== undefined && !isRecord(value.fields)) return null;
  return { remoteGuid: value.remoteGuid, at: value.at, evidence: value.evidence as OutboxReceipt['evidence'],
    ...(value.topicActions ? { topicActions: [...value.topicActions as string[]] } : {}), ...outboxIssueNumber(value),
    ...(value.fields !== undefined ? { fields: JSON.parse(JSON.stringify(value.fields)) as Record<string, unknown> } : {}) };
}

function failure(value: unknown): OutboxFailure | null {
  if (!isRecord(value) || !FAILURES.includes(value.code as OutboxFailure['code']) || typeof value.message !== 'string'
    || !isText(value.at, 40) || value.status !== undefined && !Number.isSafeInteger(value.status)) return null;
  return { code: value.code as OutboxFailure['code'], message: boundOutboxMessage(value.message), at: value.at,
    // An unknown cause comes from a newer viewer; its English message still says it.
    ...(CAUSES.includes(value.cause as NonNullable<OutboxFailure['cause']>) ? { cause: value.cause as OutboxFailure['cause'] } : {}),
    ...(isText(value.subject, MAX_OUTBOX_GUID) ? { subject: value.subject } : {}),
    ...(value.status !== undefined ? { status: value.status as number } : {}) };
}

function candidate(value: unknown): OutboxCandidate | null {
  if (!isRecord(value) || !isValidOutboxGuid(value.guid)
    || value.fields !== undefined && !isRecord(value.fields)) return null;
  const title = clippedOptional(value.title, MAX_OUTBOX_CANDIDATE_TEXT);
  const author = clippedOptional(value.author, MAX_OUTBOX_CANDIDATE_TEXT);
  const date = clippedOptional(value.date, MAX_OUTBOX_DATE);
  if (title === null || author === null || date === null) return null;
  return { guid: value.guid, ...(title !== undefined ? { title } : {}),
    ...(author !== undefined ? { author } : {}), ...(date !== undefined ? { date } : {}), ...outboxIssueNumber(value),
    ...(value.fields !== undefined ? { fields: JSON.parse(JSON.stringify(value.fields)) as Record<string, unknown> } : {}) };
}

function check(value: unknown): OutboxCheck | null {
  if (!isRecord(value) || !isText(value.at, 40) || !['committed', 'absent', 'ambiguous', 'unavailable'].includes(String(value.result))
    || !Array.isArray(value.candidates) || value.candidates.length > 50) return null;
  const note = clippedOptional(value.note, MAX_OUTBOX_FAILURE_MESSAGE);
  if (note === null) return null;
  const candidates = value.candidates.map(candidate);
  if (candidates.some(item => !item)) return null;
  return { at: value.at, result: value.result as OutboxCheck['result'], candidates: candidates.flatMap(item => item ? [item] : []),
    ...(note !== undefined ? { note } : {}),
    ...(NOTE_CODES.includes(value.noteCode as NonNullable<OutboxCheck['noteCode']>) ? { noteCode: value.noteCode as OutboxCheck['noteCode'] } : {}) };
}

export function decodeEntry(value: unknown): OutboxEntry | null {
  if (!isRecord(value)) return null;
  // Legacy rows may carry an unusable (>200-char or blank) remoteTopicGuid; omit it rather than
  // truncating so the row stays readable and blocking while server checks treat the target as unavailable.
  const decodedRemoteTopicGuid = value.remoteTopicGuid === undefined ? undefined
    : typeof value.remoteTopicGuid !== 'string' ? null
      : isValidOutboxGuid(value.remoteTopicGuid) ? value.remoteTopicGuid : undefined;
  if (!isText(value.id, 200) || !OUTBOX_OPERATIONS.includes(value.operation as OutboxOperation)
    || !isText(value.topicGuid, 200, true) || decodedRemoteTopicGuid === null || !optional(value.dependsOn, 200)
    || !optional(value.subject, 200) || !isRecord(value.payload) || !isText(value.digest, 100)
    || !OUTBOX_STATES.includes(value.state as OutboxState) || !Number.isSafeInteger(value.attempts) || !isText(value.queuedAt, 40)
    || !optional(value.sentAt, 40) || value.force !== undefined && typeof value.force !== 'boolean'
    || value.blocked !== undefined && value.blocked !== 'imported' && value.blocked !== 'remote-conflict'
    || value.baseline !== undefined && !isRecord(value.baseline)
    || value.withheld !== undefined && !isRecord(value.withheld) || !optional(value.topicTypeFrom, 200)) return null;
  // Legacy entries from earlier builds may have stored a `done` receipt with a blank or >200-char
  // GUID; demote them to `uncertain` on read so they remain visible for server check and block resends.
  const legacyBadReceipt = value.state === 'done' && isRecord(value.receipt)
    && typeof value.receipt.remoteGuid === 'string'
    && !isValidOutboxGuid(value.receipt.remoteGuid) && isText(value.receipt.at, 40);
  const decodedReceipt = legacyBadReceipt || value.receipt === undefined ? undefined : receipt(value.receipt);
  const decodedFailure: OutboxFailure | null | undefined = legacyBadReceipt
    ? { code: 'no-response', cause: 'receipt-id', message: 'BCF server receipt has no valid identifier.', at: (value.receipt as { at: string }).at }
    : value.failure === undefined ? undefined : failure(value.failure);
  // A bad legacy check snapshot (e.g. a server candidate with a >200-char GUID saved by an earlier
  // build) must never drop the entry or lock the project: discard the stale check and keep the entry.
  const decodedCheck = value.check === undefined ? undefined : (check(value.check) ?? undefined);
  if (decodedReceipt === null || decodedFailure === null) return null;
  const state: OutboxState = legacyBadReceipt ? 'uncertain' : value.state as OutboxState;
  // State and evidence must agree: a done entry always has its receipt, a blocked one its reason.
  if (state === 'done' && !decodedReceipt || state === 'blocked' && !value.blocked || (state === 'failed' || state === 'uncertain') && !decodedFailure) return null;
  return {
    id: value.id, operation: value.operation as OutboxOperation, topicGuid: value.topicGuid as string,
    ...(decodedRemoteTopicGuid !== undefined ? { remoteTopicGuid: decodedRemoteTopicGuid } : {}),
    ...(value.dependsOn !== undefined ? { dependsOn: value.dependsOn as string } : {}),
    ...(value.subject !== undefined ? { subject: value.subject as string } : {}),
    payload: JSON.parse(JSON.stringify(value.payload)) as Record<string, unknown>, digest: value.digest, state,
    attempts: value.attempts as number, queuedAt: value.queuedAt,
    ...(value.sentAt !== undefined ? { sentAt: value.sentAt as string } : {}),
    ...(decodedReceipt ? { receipt: decodedReceipt } : {}), ...(decodedFailure ? { failure: decodedFailure } : {}),
    ...(value.blocked !== undefined ? { blocked: value.blocked } : {}), ...(decodedCheck ? { check: decodedCheck } : {}),
    ...(value.force !== undefined ? { force: value.force } : {}),
    ...(value.baseline !== undefined ? { baseline: JSON.parse(JSON.stringify(value.baseline)) as Record<string, unknown> } : {}),
    ...(value.withheld !== undefined ? { withheld: JSON.parse(JSON.stringify(value.withheld)) as Record<string, unknown> } : {}),
    ...(value.topicTypeFrom !== undefined ? { topicTypeFrom: value.topicTypeFrom as string } : {}),
    ...outboxIssueNumber(value),
  };
}

export function decodePublication(value: unknown): BcfPublication | null {
  if (!isRecord(value) || value.version !== 1 || !isText(value.id, 200) || (value.origin !== 'draft' && value.origin !== 'flow' && value.origin !== 'panel')
    || !optional(value.batchId, 200) || !optional(value.batchName, 200) || !isRecord(value.target)
    || !isText(value.target.serverUrl, 2_000) || !isText(value.target.projectId, 500) || !optional(value.target.projectName, 500)
    || !isText(value.target.userId, 500, true) || !isText(value.createdAt, 40) || !isText(value.updatedAt, 40)
    || !Array.isArray(value.entries) || value.entries.length > 20_000
    || value.imported !== undefined && typeof value.imported !== 'boolean') return null;
  const entries = value.entries.map(decodeEntry);
  const ids = new Set<string>();
  for (const entry of entries) {
    if (!entry || ids.has(entry.id)) return null;
    ids.add(entry.id);
  }
  const target = value.target;
  return {
    version: 1, id: value.id, origin: value.origin,
    ...(value.batchId !== undefined ? { batchId: value.batchId as string } : {}),
    ...(value.batchName !== undefined ? { batchName: value.batchName as string } : {}),
    target: { serverUrl: target.serverUrl as string, projectId: target.projectId as string,
      ...(target.projectName !== undefined ? { projectName: target.projectName as string } : {}), userId: target.userId as string },
    createdAt: value.createdAt, updatedAt: value.updatedAt, entries: entries.flatMap(entry => entry ? [entry] : []),
    ...(value.imported !== undefined ? { imported: value.imported } : {}),
  };
}
