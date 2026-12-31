/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { BCFProject, BCFTopic } from '@ifc-lite/bcf';
import { loadApi } from '../../services/bcf-server-session.js';
import { digestStrings } from '../bcf-drafts/draft-footer.js';
import { clipOutboxText } from './outbox-codec.js';
import { dispatchPublication, sameTarget, type DispatchReport, type PublicationConnection } from './outbox-dispatch.js';
import { entryDigest, ownedFields, sameOwnedFields } from './outbox-plan.js';
import { mutatePublication, withPanelLock } from './outbox-store.js';
import type { BcfPublication, OutboxEntry, PublicationTarget } from './outbox-types.js';

// Only a live pull of the same target can make a cleared local create publishable again.
// Never add it to the server baseline: its next explicit publication is still a POST.
export function keepClearedCreates(pulled: BCFProject, local: BCFProject | null, source: PanelSource,
  records: BcfPublication[]): BCFProject {
  if (!local || local.projectId !== source.target.projectId) return pulled;
  let topics: Map<string, BCFTopic> | undefined;
  for (const record of records) {
    const [entry] = record.entries;
    if (!entry || record.origin !== 'panel' || record.imported || record.entries.length !== 1
      || entry.operation !== 'createTopic' || entry.state !== 'failed' || entry.receipt || entry.remoteTopicGuid
      || (entry.failure?.code !== 'confirmed-absent' && entry.failure?.cause !== 'matches-rejected')
      || record.target.projectId !== source.target.projectId || record.target.serverUrl !== source.target.serverUrl
      || record.target.userId !== source.target.userId || record.id !== panelRecordId(source, entry.topicGuid)) continue;
    const topic = local.topics.get(entry.topicGuid);
    if (!topic || pulled.topics.has(topic.guid)) continue;
    topics ??= new Map(pulled.topics);
    topics.set(topic.guid, topic);
  }
  return topics ? { ...pulled, topics } : pulled;
}

/** Live pull only. The store replaces the topic map on edit, leaving this baseline intact. */
export interface PanelSource {
  id: string;
  clientId: string;
  target: PublicationTarget;
  topics: ReadonlyMap<string, BCFTopic>;
}

export function panelRecordId({ target }: PanelSource, guid: string): string {
  return 'panel-' + digestStrings([JSON.stringify([target.serverUrl, target.userId, target.projectId, guid])]);
}

export function needsDecision(entry: OutboxEntry | undefined): boolean {
  return entry?.state === 'sending' || entry?.state === 'uncertain' || entry?.state === 'blocked';
}

export type PanelResult = 'storage' | 'decision' | 'unchanged' | 'target' | DispatchReport;

const OWNED_FIELDS = ['title', 'description', 'topic_type', 'topic_status', 'priority', 'labels', 'assigned_to', 'stage', 'due_date'] as const;
type OwnedField = typeof OWNED_FIELDS[number];
type OwnedFieldMap = Partial<Record<OwnedField, unknown>>;
const CLEARABLE_FIELDS = new Set<OwnedField>(['description', 'assigned_to', 'due_date', 'labels']);

interface TopicLocalHistory {
  /** Normalized local values from the most recently confirmed write in this pull session. */
  confirmed?: Record<string, unknown>;
  /** Normalized local values submitted by the latest entry; promoted once that entry gets a receipt. */
  submitted?: { entryId: string; fields: Record<string, unknown> };
}

const sessionLocalHistory = new WeakMap<PanelSource, Map<string, TopicLocalHistory>>();

function localHistoryFor(source: PanelSource, guid: string): TopicLocalHistory {
  let perTopic = sessionLocalHistory.get(source);
  if (!perTopic) {
    perTopic = new Map();
    sessionLocalHistory.set(source, perTopic);
  }
  let history = perTopic.get(guid);
  if (!history) {
    history = {};
    perTopic.set(guid, history);
  }
  return history;
}

/** Local values of the last confirmed write in this pull session, by the rule `publishLocked` applies to `last`. Reads only. */
export function confirmedLocalFields(source: PanelSource, guid: string, last: OutboxEntry | undefined): Record<string, unknown> | undefined {
  const history = sessionLocalHistory.get(source)?.get(guid);
  if (!last?.receipt) return history?.confirmed;
  return history?.submitted?.entryId === last.id ? history.submitted.fields : history?.confirmed ?? ownedFields(last.payload);
}

function hasFieldValue(source: OwnedFieldMap | undefined, field: OwnedField): boolean {
  const value = source?.[field];
  return Array.isArray(value) ? value.length > 0 : value != null;
}

function sameFieldValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

// Keep intent sparse even when Overwrite is authorized. Untouched fields,
// including the title, come from the fresh server topic at dispatch.
function buildUpdatePayload(
  fields: OwnedFieldMap,
  currentLocal: Record<string, unknown>,
  lastLocal: Record<string, unknown> | undefined,
  baseline: OwnedFieldMap | undefined,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};
  for (const field of OWNED_FIELDS) {
    const localValue = currentLocal[field];
    const prevValue = lastLocal?.[field];
    if (!sameFieldValue(localValue, prevValue)) {
      if (localValue !== undefined) {
        const raw = fields[field];
        payload[field] = Array.isArray(raw) ? [...raw] : raw;
      } else if (hasFieldValue(baseline, field) && CLEARABLE_FIELDS.has(field)) {
        payload[field] = field === 'labels' ? [] : null;
      }
    }
  }
  return payload;
}

/**
 * Each click authorizes one snapshot of one topic. A subsequent edit of a
 * locally created topic uses the server-assigned GUID, never a second POST.
 * A new pull supersedes older receipts as the baseline for loaded topics.
 */
export async function publishPanelTopic(source: PanelSource, topic: BCFTopic, connection: PublicationConnection,
  signal?: AbortSignal, canSend?: () => boolean): Promise<PanelResult> {
  const { target } = source;
  if (!target.userId || target.userId !== connection.userId || target.serverUrl !== connection.serverUrl) return 'target';
  const id = panelRecordId(source, topic.guid);
  return (await withPanelLock(id, () => publishLocked(id, source, topic, connection, signal, canSend))) ?? 'storage';
}

async function publishLocked(id: string, source: PanelSource, topic: BCFTopic, connection: PublicationConnection,
  signal?: AbortSignal, canSend?: () => boolean): Promise<PanelResult> {
  const { target } = source;
  const api = await loadApi();
  const original = source.topics.get(topic.guid);
  const originalFields = original ? api.topicToApiWrite(original) : undefined;
  const fields = api.topicToApiWrite(topic);
  const currentLocal = ownedFields(fields);
  const history = localHistoryFor(source, topic.guid);
  const trimmedTitle = topic.title.trim();
  const batchName = trimmedTitle ? clipOutboxText(trimmedTitle, 200) : undefined;
  const entryId = crypto.randomUUID();
  const at = new Date().toISOString();
  let reason: 'storage' | 'decision' | 'unchanged' = 'storage';
  let confirmedLocal: Record<string, unknown> | undefined;
  const record = await mutatePublication(id, current => {
    const last = current?.entries[0];
    if (current && (current.origin !== 'panel' || current.target.projectId !== target.projectId
      || !sameTarget(current, connection) || last?.topicGuid !== topic.guid || current.entries.length !== 1)) return null;
    if (needsDecision(last)) {
      reason = 'decision';
      return null;
    }
    const previous = current?.batchId === source.id ? last : undefined;
    const receipt = previous?.receipt;
    const remoteTopicGuid = original?.guid ?? receipt?.remoteGuid ?? previous?.remoteTopicGuid;
    const baseline = receipt?.fields ?? previous?.baseline ?? originalFields;
    confirmedLocal = previous?.receipt
      ? (history.submitted?.entryId === previous.id ? history.submitted.fields : history.confirmed ?? ownedFields(previous.payload))
      : history.confirmed;
    const lastLocal = confirmedLocal ?? (originalFields ? ownedFields(originalFields) : baseline ? ownedFields(baseline) : undefined);
    if (remoteTopicGuid && (!baseline || (lastLocal && sameOwnedFields(currentLocal, lastLocal)))) {
      reason = baseline ? 'unchanged' : 'storage';
      return null;
    }
    const operation = remoteTopicGuid ? 'updateTopic' : 'createTopic';
    const payload: Record<string, unknown> = operation === 'createTopic'
      ? { ...fields }
      : buildUpdatePayload(fields, currentLocal, lastLocal, baseline);
    const entry: OutboxEntry = {
      id: entryId, topicGuid: topic.guid, operation, payload, remoteTopicGuid,
      baseline: baseline ? { ...baseline } : undefined, state: 'queued', attempts: 0, queuedAt: at,
      digest: entryDigest(target, operation, topic.guid, payload),
      force: previous?.force && previous.state === 'queued' && JSON.stringify(payload) === JSON.stringify(previous.payload),
    };
    return {
      version: 1, id, origin: 'panel', batchId: source.id,
      ...(batchName !== undefined ? { batchName } : {}),
      target, createdAt: current?.createdAt ?? at, updatedAt: at, entries: [entry],
    } satisfies BcfPublication;
  });
  if (record?.entries[0]?.id !== entryId) return reason;
  if (confirmedLocal) history.confirmed = confirmedLocal;
  history.submitted = { entryId, fields: currentLocal };
  return dispatchPublication(id, connection, { signal, onlyEntryId: entryId, canSend });
}
