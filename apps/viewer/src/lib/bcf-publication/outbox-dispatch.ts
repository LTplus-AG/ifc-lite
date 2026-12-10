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

import type { BcfApiClient, BcfCommentWriteDto, BcfRequestOptions, BcfTopicDto, BcfTopicWriteDto, BcfViewpointDto } from '@ifc-lite/bcf-api';
import { classifyWriteError } from '@ifc-lite/flow-nodes/bcf-publication';
export { classifyWriteError } from '@ifc-lite/flow-nodes/bcf-publication';
import { confirmedOwnedFields, normalizeServerUrl, sameOwnedFields } from './outbox-plan.js';
import { preflightPublication, type PreflightReport } from './outbox-preflight.js';
import type { PublicationServerRules } from './outbox-server-rules.js';
import { markBlocked, markDone, markFailed, markSending, markUncertain, replaceEntry, waitingOn } from './outbox-state.js';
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
  /** Queued entries skipped because an entry they depend on is not done. */
  waiting: string[];
}


function remoteTopic(record: BcfPublication, entry: OutboxEntry): { guid?: string; actions?: string[] } {
  if (entry.remoteTopicGuid) return { guid: entry.remoteTopicGuid };
  const dependency = record.entries.find(item => item.id === entry.dependsOn);
  return { guid: dependency?.receipt?.remoteGuid, actions: dependency?.receipt?.topicActions };
}

type Prepared = { send: (request: BcfRequestOptions) => Promise<OutboxReceipt> } | { refuse: OutboxFailure } | { block: 'remote-conflict' };

/** Per-entry checks that need the server topic: its advertised actions and, for updates, unchanged owned fields. */
async function prepare(connection: PublicationConnection, record: BcfPublication, entry: OutboxEntry, request: BcfRequestOptions,
  at: string): Promise<Prepared> {
  const { client } = connection;
  const projectId = record.target.projectId;
  const receipt = (remoteGuid: string, topicActions?: string[] | null): OutboxReceipt =>
    ({ remoteGuid, at, evidence: 'response', ...(Array.isArray(topicActions) ? { topicActions: [...topicActions] } : {}) });
  const topicPayload = (payload: Record<string, unknown>): BcfTopicWriteDto => ({
    title: typeof payload.title === 'string' ? payload.title : '',
    ...(payload.topic_type !== undefined ? { topic_type: payload.topic_type as string | null } : {}),
    ...(payload.topic_status !== undefined ? { topic_status: payload.topic_status as string | null } : {}),
    ...(payload.priority !== undefined ? { priority: payload.priority as string | null } : {}),
    ...(payload.labels !== undefined ? { labels: payload.labels as string[] | null } : {}),
    ...(payload.assigned_to !== undefined ? { assigned_to: payload.assigned_to as string | null } : {}),
    ...(payload.stage !== undefined ? { stage: payload.stage as string | null } : {}),
    ...(payload.description !== undefined ? { description: payload.description as string | null } : {}),
    ...(payload.due_date !== undefined ? { due_date: payload.due_date as string | null } : {}),
  });
  const commentPayload = (payload: Record<string, unknown>): BcfCommentWriteDto => ({
    comment: typeof payload.comment === 'string' ? payload.comment : '',
    ...(payload.viewpoint_guid !== undefined ? { viewpoint_guid: payload.viewpoint_guid as string | null } : {}),
    ...(payload.reply_to_comment_guid !== undefined ? { reply_to_comment_guid: payload.reply_to_comment_guid as string | null } : {}),
  });
  const viewpointPayload = (payload: Record<string, unknown>): BcfViewpointDto => ({
    ...(payload as Partial<BcfViewpointDto>),
    guid: typeof payload.guid === 'string' ? payload.guid : '',
  });
  // A topic write's receipt keeps what the server stored, the baseline of the next update's conflict check.
  const topicReceipt = (written: BcfTopicDto): OutboxReceipt => ({ ...receipt(written.guid, written.authorization?.topic_actions),
    fields: confirmedOwnedFields(written, entry.payload) });
  if (entry.operation === 'createTopic') {
    return { send: async options => topicReceipt(await client.createTopic(projectId, topicPayload(entry.payload), options)) };
  }
  const topic = remoteTopic(record, entry);
  if (!topic.guid) return { refuse: { code: 'rejected', message: 'The server topic of this entry is unknown.', at } };
  const topicGuid = topic.guid;
  const denied = (action: string, actions?: string[] | null): Prepared | undefined =>
    Array.isArray(actions) && !actions.includes(action)
      ? { refuse: { code: 'permission', message: `The server does not allow ${action} on this topic.`, at } } : undefined;
  if (entry.operation === 'updateTopic') {
    const remote = await client.getTopic(projectId, topicGuid, request);
    const refusal = denied('update', remote.authorization?.topic_actions);
    if (refusal) return refusal;
    if (!entry.force && !sameOwnedFields(remote, entry.baseline)) return { block: 'remote-conflict' };
    return { send: async options => topicReceipt(await client.updateTopic(projectId, topicGuid, topicPayload(entry.payload), options)) };
  }
  if (entry.operation === 'createComment') {
    const refusal = denied('createComment', topic.actions);
    if (refusal) return refusal;
    return { send: async options => receipt((await client.createComment(projectId, topicGuid,
      commentPayload(entry.payload), options)).guid) };
  }
  const refusal = denied('createViewpoint', topic.actions);
  if (refusal) return refusal;
  return { send: async options => receipt((await client.createViewpoint(projectId, topicGuid,
    viewpointPayload(entry.payload), options)).guid) };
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
  report.preflight = await preflightPublication(connection.client, stored.record, request, options.now?.());
  if (!report.preflight.ok) return { ...report, stopped: 'preflight' };

  for (const { id: entryId } of stored.record.entries) {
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
    // The intent is durable before the request leaves; a refused write means nothing is sent.
    const claimed = await mutatePublication(id, record => {
      const latest = record?.entries.find(item => item.id === entryId);
      return record && latest?.state === 'queued' ? replaceEntry(record, markSending(latest, at), at) : null;
    });
    if (claimed?.entries.find(item => item.id === entryId)?.state !== 'sending') return { ...report, stopped: 'storage' };
    inFlightEntries.add(entryId);
    let outcome: { apply: (latest: OutboxEntry) => OutboxEntry; receipt?: OutboxReceipt };
    try {
      const receipt = await prepared.send(request);
      report.sent += 1;
      report.receipts.push({ entryId, operation: entry.operation, topicGuid: entry.topicGuid, remoteGuid: receipt.remoteGuid });
      outcome = { apply: latest => markDone(latest, receipt), receipt };
    } catch (error) {
      report.sent += 1;
      const classified = classifyWriteError(error, now());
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
