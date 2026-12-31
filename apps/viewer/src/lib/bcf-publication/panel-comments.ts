/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * New comments of a panel topic as outbox entries (#15993). A comment is new
 * when neither the live pull nor a confirmed entry has it. Confirmed entries
 * stay in the record, whatever pull sent them: they are the only link between
 * a local comment and its server GUID, so a second publish, or another tab
 * with the same topic, never posts a comment twice.
 *
 * A comment's viewpoint is published first when the server lacks it. A
 * viewpoint no comment refers to stays local: BIMcollab hides all of those
 * but the first. Editing or deleting a comment the server already has also
 * stays local; BIMcollab documents only GET and POST for comments.
 */

import type { BCFTopic, BCFViewpoint } from '@ifc-lite/bcf';
import type { BcfViewpointDto } from '@ifc-lite/bcf-api';
import { entryDigest } from './outbox-plan.js';
import type { BcfPublication, OutboxEntry, OutboxOperation, PublicationTarget } from './outbox-types.js';

/** The record's one topic write. A record that only sent comments has none. */
export function panelTopicEntry(record: BcfPublication): OutboxEntry | undefined {
  return record.entries.find(entry => entry.operation === 'createTopic' || entry.operation === 'updateTopic');
}

/** What the last click staged, without the confirmed entries kept from earlier ones. */
export function latestPanelEntries(record: BcfPublication): OutboxEntry[] {
  const latest = record.entries.reduce((at, entry) => entry.queuedAt > at ? entry.queuedAt : at, '');
  return record.entries.filter(entry => entry.queuedAt === latest || entry.state === 'sending'
    || entry.state === 'uncertain' || entry.state === 'blocked');
}

export interface StageCommentsOptions {
  topic: BCFTopic;
  /** The topic as last pulled; undefined for one created locally. */
  original: BCFTopic | undefined;
  entries: readonly OutboxEntry[];
  target: PublicationTarget;
  at: string;
  viewpointToApi: (viewpoint: BCFViewpoint) => BcfViewpointDto;
  /** The topic's server GUID, or else the queued create that will supply it. */
  remoteTopicGuid?: string;
  dependsOn?: string;
}

/**
 * Unsent or refused entries are left out of both lists and staged again from
 * the current topic. The caller has already refused undecided ones.
 */
export function stagePanelComments({ topic, original, entries, target, at, viewpointToApi, remoteTopicGuid, dependsOn }: StageCommentsOptions):
  { confirmed: OutboxEntry[]; queued: OutboxEntry[] } {
  const confirmed = entries.filter(entry => entry.state === 'done'
    && (entry.operation === 'createComment' || entry.operation === 'createViewpoint'))
    // The snapshot has served its purpose; do not store it again with every publish.
    .map(entry => entry.operation === 'createViewpoint' ? { ...entry, payload: { guid: entry.payload.guid } } : entry);
  const published = (operation: OutboxOperation, guid: string) =>
    confirmed.some(entry => entry.operation === operation && entry.subject === guid);
  const queued: OutboxEntry[] = [];
  const queue = (operation: OutboxOperation, subject: string, payload: Record<string, unknown>) => {
    queued.push({ id: crypto.randomUUID(), operation, topicGuid: topic.guid, subject, payload,
      digest: entryDigest(target, operation, topic.guid, payload), state: 'queued', attempts: 0, queuedAt: at,
      ...(remoteTopicGuid ? { remoteTopicGuid } : {}), ...(dependsOn ? { dependsOn } : {}) });
  };
  const pulledComments = new Set(original?.comments.map(comment => comment.guid));
  const serverViewpoints = new Set(original?.viewpoints.map(viewpoint => viewpoint.guid));
  for (const comment of topic.comments) {
    if (pulledComments.has(comment.guid) || published('createComment', comment.guid)) continue;
    const guid = comment.viewpointGuid;
    let linked = guid !== undefined && (serverViewpoints.has(guid) || published('createViewpoint', guid)
      || queued.some(entry => entry.operation === 'createViewpoint' && entry.subject === guid));
    if (guid !== undefined && !linked) {
      // A local viewpoint deleted before publishing has nothing to link to.
      const viewpoint = topic.viewpoints.find(item => item.guid === guid);
      if (viewpoint) {
        queue('createViewpoint', guid, { ...viewpointToApi(viewpoint) });
        linked = true;
      }
    }
    queue('createComment', comment.guid, { comment: comment.comment, ...(linked ? { viewpoint_guid: guid } : {}) });
  }
  return { confirmed, queued };
}
