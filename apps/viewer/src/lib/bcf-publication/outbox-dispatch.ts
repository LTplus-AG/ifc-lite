/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Send queued outbox entries, one durable step at a time (#6896):
 *
 * 1. preflight the project's permissions and vocabulary (nothing sent on refusal);
 * 2. per entry, commit `sending` with CAS — if storage refuses, stop before the request;
 * 3. send once; commit `done` with the server receipt, `failed` for an HTTP
 *    refusal, or `uncertain` when no answer arrived after dispatch.
 *
 * Uncertain/blocked entries and everything depending on them are skipped,
 * never resent. Authentication: the connected client refreshes the token
 * once on HTTP 401 and repeats that request; a 401 means the server rejected
 * it before applying anything, so the repeat cannot duplicate an effect. A
 * second 401 is recorded as a definite `auth` failure.
 */

import type { BcfApiClient, BcfRequestOptions, BcfTopicDto } from '@ifc-lite/bcf-api';
import { classifyWriteError } from '@ifc-lite/flow-nodes/bcf-publication';
import { boundOutboxMessage, isValidOutboxGuid, outboxIssueNumber } from './outbox-codec.js';
import { ownFailure } from './outbox-text.js';
import { RefusalError } from '../refusal.js';
import { startupRefusal } from '../startup-refusals.js';
export { classifyWriteError } from '@ifc-lite/flow-nodes/bcf-publication';
import { confirmedOwnedFields, entryDigest, normalizeServerUrl, sameOwnedFields, statedOwnedFields } from './outbox-plan.js';
import { preflightPublication, type PreflightReport } from './outbox-preflight.js';
import type { PublicationServerRules } from './outbox-server-rules.js';
import { linkedViewpoint, markBlocked, markDone, markFailed, markSending, markUncertain, replaceEntry, waitingOn } from './outbox-state.js';
import { inFlightEntries, mutatePublication, readPublication } from './outbox-store.js';
import type { BcfPublication, OutboxEntry, OutboxFailure, OutboxReceipt } from './outbox-types.js';

export type PublicationClient = Pick<BcfApiClient, 'getProject' | 'getExtensions' | 'getTopics' | 'getTopic' | 'createTopic'
  | 'updateTopic' | 'getComments' | 'createComment' | 'getViewpoint' | 'createViewpoint'>;

export interface PublicationConnection {
  client: PublicationClient;
  serverUrl: string;
  userId: string;
  /** How this server departs from the BCF API; defaults to its profile (`publicationRules`). */
  rules?: PublicationServerRules | null;
}

export interface DispatchOptions {
  /** Send only what this click staged, and nothing if another tab has replaced any of it since. */
  onlyEntryIds?: readonly string[];
  /** Recheck the live panel and account after async preflight and conflict reads. */
  canSend?: () => boolean;
  signal?: AbortSignal;
  /** Per-request wall-clock limit; expiry after dispatch is an unknown outcome. */
  timeoutMs?: number;
  now?: () => Date;
}

export interface DispatchReceipt { entryId: string; operation: OutboxEntry['operation']; topicGuid: string; remoteGuid: string }

export interface DispatchReport {
  preflight?: PreflightReport;
  /** Why dispatch stopped early, if it did. */
  stopped?: 'target' | 'preflight' | 'storage' | 'aborted';
  sent: number;
  receipts: DispatchReceipt[];
  failed: string[];
  uncertain: string[];
  blocked: string[];
  /** Queued entries not sent: one they depend on is not done, the pre-send read failed, or an earlier panel write has no answer. */
  waiting: string[];
}


function remoteTopic(record: BcfPublication, entry: OutboxEntry): { guid?: string; actions?: string[] } {
  if (entry.remoteTopicGuid) return { guid: entry.remoteTopicGuid };
  const dependency = record.entries.find(item => item.id === entry.dependsOn);
  return { guid: dependency?.receipt?.remoteGuid, actions: dependency?.receipt?.topicActions };
}

type Prepared = { panelPayload?: Record<string, unknown>; send: (request: BcfRequestOptions) => Promise<OutboxReceipt> } | { refuse: OutboxFailure } | { block: 'remote-conflict' };

class InvalidReceiptIdError extends RefusalError {
  constructor() {
    super(startupRefusal('bcf.receiptId'));
    this.name = 'InvalidReceiptIdError';
  }
}

/** Per-entry checks that need the server topic: its advertised actions and, for updates, unchanged owned fields. */
async function prepare(connection: PublicationConnection, record: BcfPublication, entry: OutboxEntry, request: BcfRequestOptions,
  at: string): Promise<Prepared> {
  const { client } = connection;
  const projectId = record.target.projectId;
  const receipt = (remoteGuid: string, topicActions?: string[] | null): OutboxReceipt => {
    if (!isValidOutboxGuid(remoteGuid)) throw new InvalidReceiptIdError();
    return { remoteGuid, at, evidence: 'response', ...(Array.isArray(topicActions) ? { topicActions: [...topicActions] } : {}) };
  };
  const { payload } = entry;
  const invalidPayload = (field: string): Prepared => ({
    refuse: ownFailure(at, { code: 'rejected', cause: 'payload-field', subject: field }),
  });
  // A topic write's receipt keeps what the server stored, the baseline of the next update's conflict check.
  const topicReceipt = (written: BcfTopicDto, sent = entry.payload): OutboxReceipt => ({ ...receipt(written.guid, written.authorization?.topic_actions),
    fields: confirmedOwnedFields(written, sent),
    ...outboxIssueNumber({ index: written.index, serverAssignedId: written.server_assigned_id }) });
  if (entry.operation === 'createTopic') {
    if (typeof payload.title !== 'string') return invalidPayload('title');
    const write = { ...payload, title: payload.title };
    return { send: async options => topicReceipt(await client.createTopic(projectId, write, options)) };
  }
  const topic = remoteTopic(record, entry);
  if (!topic.guid) return { refuse: ownFailure(at, { code: 'rejected', cause: 'topic-unknown' }) };
  const topicGuid = topic.guid;
  const denied = (action: string, actions?: string[] | null): Prepared | undefined =>
    Array.isArray(actions) && !actions.includes(action)
      ? { refuse: ownFailure(at, { code: 'permission', cause: 'action-denied', subject: action }) } : undefined;
  if (entry.operation === 'updateTopic') {
    const remote = await client.getTopic(projectId, topicGuid, request);
    if (record.origin === 'panel') {
      if (remote.guid !== topicGuid) return { refuse: ownFailure(at, { code: 'rejected', cause: 'topic-unknown' }) };
      const statuses: unknown = remote.authorization && Reflect.get(remote.authorization, 'topic_status');
      if (typeof payload.topic_status === 'string' && payload.topic_status !== remote.topic_status
        && Array.isArray(statuses) && !statuses.includes(payload.topic_status)) {
        return { refuse: ownFailure(at, { code: 'permission', cause: 'action-denied', subject: payload.topic_status }) };
      }
    }
    const refusal = denied('update', remote.authorization?.topic_actions);
    if (refusal) return refusal;
    if (!entry.force && !sameOwnedFields(remote, entry.baseline)) return { block: 'remote-conflict' };
    // BIMcollab replaces the topic. Only the local patch overrides the latest
    // GET. Keep the sent owned fields for recovery, never vendor data or permissions.
    // The server's own `index` goes back unchanged with the rest: a PUT without it may clear the issue number.
    const { authorization: _authorization, ...remoteBody } = remote;
    const body: Record<string, unknown> = record.origin === 'panel' ? { ...remoteBody, ...payload } : payload;
    if (typeof body.title !== 'string') return invalidPayload('title');
    const write = { ...body, title: body.title };
    const panelPayload = record.origin === 'panel' ? statedOwnedFields(write) : undefined;
    return { panelPayload, send: async options => {
      const written = await client.updateTopic(projectId, topicGuid, write, options);
      if (record.origin === 'panel' && written.guid !== topicGuid) throw new InvalidReceiptIdError();
      return topicReceipt(written, panelPayload);
    } };
  }
  if (entry.operation === 'createComment') {
    const refusal = denied('createComment', topic.actions);
    if (refusal) return refusal;
    if (typeof payload.comment !== 'string') return invalidPayload('comment');
    // The server may have given a viewpoint published here its own GUID.
    const viewpointGuid = linkedViewpoint(record, entry)?.receipt?.remoteGuid;
    const write = { ...payload, comment: payload.comment, ...(viewpointGuid ? { viewpoint_guid: viewpointGuid } : {}) };
    return { ...(record.origin === 'panel' ? { panelPayload: write } : {}),
      send: async options => receipt((await client.createComment(projectId, topicGuid, write, options)).guid) };
  }
  const refusal = denied('createViewpoint', topic.actions);
  if (refusal) return refusal;
  if (typeof payload.guid !== 'string') return invalidPayload('guid');
  const write = { ...payload, guid: payload.guid };
  return { send: async options => receipt((await client.createViewpoint(projectId, topicGuid, write, options)).guid) };
}

export function sameTarget(record: BcfPublication, connection: Pick<PublicationConnection, 'serverUrl' | 'userId'>): boolean {
  return normalizeServerUrl(record.target.serverUrl) === normalizeServerUrl(connection.serverUrl)
    && (!record.target.userId || record.target.userId === connection.userId);
}

export async function dispatchPublication(id: string, connection: PublicationConnection, options: DispatchOptions = {}): Promise<DispatchReport> {
  const now = () => (options.now?.() ?? new Date()).toISOString();
  const request: BcfRequestOptions = { ...(options.signal ? { signal: options.signal } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) };
  const report: DispatchReport = { sent: 0, receipts: [], failed: [], uncertain: [], blocked: [], waiting: [] };
  const stored = await readPublication(id);
  if (!stored || !sameTarget(stored.record, connection)) return { ...report, stopped: 'target' };
  const { onlyEntryIds } = options;
  if (onlyEntryIds?.some(only => !stored.record.entries.some(entry => entry.id === only))) {
    return { ...report, stopped: 'storage' };
  }
  report.preflight = await preflightPublication(connection.client, stored.record, request, options.now?.());
  if (!report.preflight.ok) return { ...report, stopped: 'preflight' };

  for (const { id: entryId } of stored.record.entries) {
    if (onlyEntryIds && !onlyEntryIds.includes(entryId)) continue;
    // A panel click sends a conversation in order. After an unknown outcome the rest waits for the user's decision.
    if (stored.record.origin === 'panel' && report.uncertain.length) { report.waiting.push(entryId); continue; }
    if (options.signal?.aborted) return { ...report, stopped: 'aborted' };
    const current = await readPublication(id);
    const entry = current?.record.entries.find(item => item.id === entryId);
    if (!current || !entry || entry.state !== 'queued') continue;
    if (waitingOn(current.record, entry)) { report.waiting.push(entry.id); continue; }
    const at = now();
    let prepared: Prepared;
    try { prepared = await prepare(connection, current.record, entry, request, at); }
    catch (error) {
      // A failed read sent nothing; the entry stays queued for the next attempt.
      console.warn('[BCF outbox] Pre-send check failed; entry stays queued', error);
      report.waiting.push(entry.id);
      continue;
    }
    if ('refuse' in prepared || 'block' in prepared) {
      const changed = await mutatePublication(id, record => {
        const latest = record?.entries.find(item => item.id === entryId);
        if (!record || latest?.state !== 'queued') return null;
        return replaceEntry(record, 'refuse' in prepared ? markFailed(latest, prepared.refuse) : markBlocked(latest, prepared.block), at);
      });
      if (!changed) return { ...report, stopped: 'storage' };
      ('refuse' in prepared ? report.failed : report.blocked).push(entryId);
      continue;
    }
    if (options.canSend && !options.canSend()) return { ...report, stopped: 'target' };
    // The intent is durable before the request leaves; a refused write means nothing is sent.
    const claimed = await mutatePublication(id, record => {
      if (options.canSend && !options.canSend()) return null;
      const latest = record?.entries.find(item => item.id === entryId);
      if (!record || latest?.state !== 'queued') return null;
      const payload = prepared.panelPayload;
      const sending = payload ? { ...latest, payload, digest: entryDigest(record.target, latest.operation, latest.topicGuid, payload) } : latest;
      return replaceEntry(record, markSending(sending, at), at);
    });
    if (claimed?.entries.find(item => item.id === entryId)?.state !== 'sending') return { ...report, stopped: 'storage' };
    if (options.canSend && !options.canSend()) {
      // Account changed during the durable claim. No request has left.
      await mutatePublication(id, record => {
        const latest = record?.entries.find(item => item.id === entryId);
        return record && latest?.state === 'sending' ? replaceEntry(record, entry, now()) : null;
      });
      return { ...report, stopped: 'target' };
    }
    inFlightEntries.add(entryId);
    let outcome: { apply: (latest: OutboxEntry) => OutboxEntry; receipt?: OutboxReceipt };
    try {
      const receipt = await prepared.send(request);
      report.sent += 1;
      report.receipts.push({ entryId, operation: entry.operation, topicGuid: entry.topicGuid, remoteGuid: receipt.remoteGuid });
      outcome = { apply: latest => markDone(latest, receipt), receipt };
    } catch (error) {
      report.sent += 1;
      const classified = error instanceof InvalidReceiptIdError
        ? { state: 'uncertain' as const, failure: ownFailure(now(), { code: 'no-response', cause: 'receipt-id' }) }
        : classifyWriteError(error, now());
      classified.failure.message = boundOutboxMessage(classified.failure.message);
      (classified.state === 'failed' ? report.failed : report.uncertain).push(entryId);
      outcome = { apply: latest => classified.state === 'failed' ? markFailed(latest, classified.failure) : markUncertain(latest, classified.failure) };
    } finally {
      inFlightEntries.delete(entryId);
    }
    // If this commit is refused the row stays `sending`, which recovery turns into `uncertain`: never a resend.
    const settled = await mutatePublication(id, record => {
      const latest = record?.entries.find(item => item.id === entryId);
      if (!record || !latest || latest.state === 'done') return null;
      // Another tab may have marked this entry uncertain meanwhile; this attempt's own answer still settles it.
      if (latest.state === 'uncertain' && !('receipt' in outcome)) return null;
      return replaceEntry(record, outcome.apply(latest), now());
    });
    if (!settled) return { ...report, stopped: 'storage' };
  }
  return report;
}
