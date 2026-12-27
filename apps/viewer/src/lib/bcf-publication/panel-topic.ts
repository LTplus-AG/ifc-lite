/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { BCFTopic } from '@ifc-lite/bcf';
import { loadApi } from '../../services/bcf-server-session.js';
import { digestStrings } from '../bcf-drafts/draft-footer.js';
import { dispatchPublication, sameTarget, type DispatchReport, type PublicationConnection } from './outbox-dispatch.js';
import { entryDigest, sameOwnedFields } from './outbox-plan.js';
import { mutatePublication } from './outbox-store.js';
import type { BcfPublication, OutboxEntry, PublicationTarget } from './outbox-types.js';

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

const CLEARABLE_FIELDS = ['description', 'assigned_to', 'due_date', 'labels'] as const;
type ClearableField = typeof CLEARABLE_FIELDS[number];
type ClearableFields = Partial<Record<ClearableField, unknown>>;

function hasFieldValue(source: ClearableFields | undefined, field: ClearableField): boolean {
  const value = source?.[field];
  return Array.isArray(value) ? value.length > 0 : value != null;
}

/**
 * Only clear an optional field on PUT when the user removed it from the loaded
 * topic or from the last local values sent, preserving a pending clear across
 * failed or retried updates without erasing server-added or colleague-set fields.
 */
function wasLocallyRemoved(previous: OutboxEntry | undefined, originalFields: ClearableFields | undefined, field: ClearableField): boolean {
  if (!previous) return hasFieldValue(originalFields, field);
  if (hasFieldValue(previous.payload, field)) return true;
  if (previous.receipt) return false;
  const value = previous.payload[field];
  return field === 'labels' ? Array.isArray(value) && value.length === 0 : value === null;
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
  const api = await loadApi();
  const id = panelRecordId(source, topic.guid);
  const original = source.topics.get(topic.guid);
  const originalFields = original ? api.topicToApiWrite(original) : undefined;
  const fields = api.topicToApiWrite(topic);
  const entryId = crypto.randomUUID();
  const at = new Date().toISOString();
  let reason: 'storage' | 'decision' | 'unchanged' = 'storage';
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
    if (remoteTopicGuid && (!baseline || sameOwnedFields(fields, receipt ? previous?.payload : baseline))) {
      reason = baseline ? 'unchanged' : 'storage';
      return null;
    }
    const operation = remoteTopicGuid ? 'updateTopic' : 'createTopic';
    const payload: Record<string, unknown> = { ...fields };
    // PUT overlays the fresh GET. Explicitly clear optional values only when removed locally.
    for (const field of CLEARABLE_FIELDS) {
      if (hasFieldValue(baseline, field) && fields[field] === undefined && wasLocallyRemoved(previous, originalFields, field)) {
        payload[field] = field === 'labels' ? [] : null;
      }
    }
    const entry: OutboxEntry = {
      id: entryId, topicGuid: topic.guid, operation, payload, remoteTopicGuid,
      baseline: baseline ? { ...baseline } : undefined, state: 'queued', attempts: 0, queuedAt: at,
      digest: entryDigest(target, operation, topic.guid, payload),
      force: previous?.force && previous.state === 'queued' && sameOwnedFields(payload, previous.payload),
    };
    return {
      version: 1, id, origin: 'panel', batchId: source.id, batchName: topic.title.slice(0, 500),
      target, createdAt: current?.createdAt ?? at, updatedAt: at, entries: [entry],
    } satisfies BcfPublication;
  });
  if (record?.entries[0]?.id !== entryId) return reason;
  return dispatchPublication(id, connection, { signal, onlyEntryId: entryId, canSend });
}
