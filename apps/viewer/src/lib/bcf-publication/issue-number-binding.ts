/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Give a topic created from the panel the number its server assigned, so the
 * header, the list, the search and the archive export show it without loading
 * the project again (#15994).
 *
 * A store subscription outside React, like `mutation-view-store-binding`. It
 * follows the stored receipts rather than one publish call, because a create
 * may also be confirmed by a server check, a chosen match, the assistant or
 * another tab. It follows the project too: after a reload the project and the
 * receipts arrive in either order.
 */

import { useViewerStore } from '@/store';
import { bcfTopicNumber } from '../bcf-topic-number.js';
import { sameTarget } from './outbox-dispatch.js';
import { useBcfOutbox } from './outbox-store.js';
import type { OutboxReceipt } from './outbox-types.js';

/** An equal number changes nothing, so the store update this makes settles after one pass. */
function adoptIssueNumbers(): void {
  const { bcfProject: project, bcfServerSource: source, updateTopic } = useViewerStore.getState();
  if (!project) return;
  const receipts = new Map<string, OutboxReceipt>();
  for (const record of useBcfOutbox.getState().entries) {
    if (record.origin !== 'panel' || record.target.projectId !== project.projectId || source && !sameTarget(record, source.target)) continue;
    for (const { topicGuid, receipt } of record.entries) {
      // The server gives a created topic its own GUID; a loaded topic already carries its number.
      if (!receipt || receipt.remoteGuid === topicGuid || !bcfTopicNumber(receipt)) continue;
      const known = receipts.get(topicGuid);
      if (!known || receipt.at > known.at) receipts.set(topicGuid, receipt);
    }
  }
  for (const [guid, { index, serverAssignedId }] of receipts) {
    const topic = project.topics.get(guid);
    if (!topic || topic.index === index && topic.serverAssignedId === serverAssignedId) continue;
    // Not an edit by the user, so the modification date stays.
    updateTopic(guid, { index, serverAssignedId, modifiedDate: topic.modifiedDate });
  }
}

let registered = false;

/** Called when the BCF panel's module loads: publishing needs the panel, and its outbox stays out of the start-up code. */
export function registerIssueNumberBinding(): void {
  if (registered) return;
  registered = true;
  useBcfOutbox.subscribe((state, prev) => { if (state.entries !== prev.entries) adoptIssueNumbers(); });
  useViewerStore.subscribe((state, prev) => { if (state.bcfProject !== prev.bcfProject) adoptIssueNumbers(); });
  adoptIssueNumbers();
}
