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

import type { BCFTopic } from '@ifc-lite/bcf';
import { loadBcfServerConfig, subscribeBcfServer } from '@/services/bcf-server-config';
import { useViewerStore } from '@/store';
import { bcfTopicNumber } from '../bcf-topic-number.js';
import { sameTarget } from './outbox-dispatch.js';
import { useBcfOutbox } from './outbox-store.js';
import type { OutboxReceipt } from './outbox-types.js';

function adoptIssueNumbers(): void {
  const { bcfProject: project, bcfServerSource: source, numberTopics } = useViewerStore.getState();
  // A restored or imported project has no live pull; only the account now signed in can vouch for its numbers.
  const target = source?.target ?? loadBcfServerConfig();
  if (!project || !target?.userId) return;
  const receipts = new Map<string, OutboxReceipt>();
  for (const record of useBcfOutbox.getState().entries) {
    // A backup's receipts may be older than the project they would number.
    if (record.origin !== 'panel' || record.imported || record.target.projectId !== project.projectId
      || record.target.userId !== target.userId || !sameTarget(record, target)) continue;
    for (const { topicGuid, receipt } of record.entries) {
      const topic = project.topics.get(topicGuid);
      // The server gives a created topic its own GUID; a loaded topic already carries its number.
      if (!topic || !receipt || receipt.remoteGuid === topicGuid || !bcfTopicNumber(receipt)) continue;
      if (!source && bcfTopicNumber(topic)) continue; // A file's own number stays.
      const known = receipts.get(topicGuid);
      if (!known || receipt.at > known.at) receipts.set(topicGuid, receipt);
    }
  }
  const numbers = new Map<string, Pick<BCFTopic, 'index' | 'serverAssignedId'>>();
  for (const [guid, { index, serverAssignedId }] of receipts) {
    const topic = project.topics.get(guid);
    if (topic?.index !== index || topic?.serverAssignedId !== serverAssignedId) numbers.set(guid, { index, serverAssignedId });
  }
  // One update for all topics. It runs this again, which then finds nothing left to change.
  if (numbers.size > 0) numberTopics(numbers);
}

let registered = false;

/** Called when the BCF panel's module loads: publishing needs the panel, and its outbox stays out of the start-up code. */
export function registerIssueNumberBinding(): void {
  if (registered) return;
  registered = true;
  useBcfOutbox.subscribe((state, prev) => { if (state.entries !== prev.entries) adoptIssueNumbers(); });
  useViewerStore.subscribe((state, prev) => { if (state.bcfProject !== prev.bcfProject || state.bcfServerSource !== prev.bcfServerSource) adoptIssueNumbers(); });
  subscribeBcfServer(adoptIssueNumbers);
  adoptIssueNumbers();
}
