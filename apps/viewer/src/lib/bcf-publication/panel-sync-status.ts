/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether a panel topic's local changes have reached the BCF server (#16003),
 * read from the live pull, the topic's outbox record and the local values of
 * its last confirmed write: the same inputs `publishPanelTopic` decides on.
 */

import type { BCFTopic } from '@ifc-lite/bcf';
import { ownedFields, sameOwnedFields } from './outbox-plan.js';
import type { BcfPublication, OutboxEntry } from './outbox-types.js';
import { confirmedLocalFields, needsDecision, type PanelSource } from './panel-topic.js';

/**
 * - `unpublished`: a local change the server has not confirmed, whatever became of the attempt.
 * - `published`: this pull session's changes are confirmed and nothing was edited since.
 * - `unchanged`: nothing to publish since the pull.
 */
export type PanelSyncStatus = 'unpublished' | 'published' | 'unchanged';

/** The BCF API mapping (`topicToApiWrite`), passed in because the connector loads on demand. */
export type TopicToWrite = (topic: BCFTopic) => object;

const isTopicWrite = (entry: OutboxEntry) => entry.operation === 'createTopic' || entry.operation === 'updateTopic';

/** Not sent, or refused. A discarded write is closed: what it carried shows as an ordinary local change. */
const isOpen = (entry: OutboxEntry) => entry.state === 'queued'
  || entry.state === 'failed' && entry.failure?.code !== 'discarded';

/** A comment is new until the pull has it, or a confirmed entry with the comment's GUID as its subject. */
function hasNewComment(topic: BCFTopic, original: BCFTopic | undefined, entries: readonly OutboxEntry[]): boolean {
  if (topic.comments.length === 0) return false;
  const known = new Set(original?.comments.map(comment => comment.guid));
  for (const entry of entries) {
    if (entry.operation === 'createComment' && entry.state === 'done' && entry.subject) known.add(entry.subject);
  }
  return topic.comments.some(comment => !known.has(comment.guid));
}

export function panelSyncStatus(source: PanelSource, topic: BCFTopic, record: BcfPublication | undefined,
  toWrite: TopicToWrite): PanelSyncStatus {
  const original = source.topics.get(topic.guid);
  const entries = record?.entries ?? [];
  // An open decision outlives a reload. Other results of an earlier pull are superseded by the current one.
  if (entries.some(entry => needsDecision(entry)) || hasNewComment(topic, original, entries)) return 'unpublished';
  const session = record?.batchId === source.id ? entries : [];
  if (session.some(isOpen)) return 'unpublished';
  const onServer = confirmedLocalFields(source, topic.guid, session.find(isTopicWrite))
    ?? (original ? ownedFields(toWrite(original)) : undefined);
  if (!onServer || !sameOwnedFields(toWrite(topic), onServer)) return 'unpublished';
  return session.some(entry => entry.state === 'done') ? 'published' : 'unchanged';
}
