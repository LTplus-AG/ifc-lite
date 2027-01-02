/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sync state of the live BCF project for the topic panel (#16003): one status
 * per topic, and "publish all changes". It belongs to the panel, not the list,
 * so opening a topic does not end a running batch.
 */

import { useMemo, useSyncExternalStore } from 'react';
import { useAsyncRun } from '@/hooks/useAsyncRun';
import { publishPanelTopics, unsentBatch, type PanelBatchOutcome, type PanelBatchProgress } from '@/lib/bcf-publication/panel-batch';
import { panelSyncStatus, type PanelSyncStatus, type TopicToWrite } from '@/lib/bcf-publication/panel-sync-status';
import { panelRecordId } from '@/lib/bcf-publication/panel-topic';
import { useBcfOutbox } from '@/lib/bcf-publication/outbox-store';
import { loadBcfServerConfig } from '@/services/bcf-server';
import { loadApi } from '@/services/bcf-server-session';
import { useViewerStore } from '@/store';
import { useBcfConnection } from './BCFPublicationPanel';
import { matches } from './BCFServerTopic';

export interface BcfPanelSync {
  statuses: ReadonlyMap<string, PanelSyncStatus>;
  /** Topics "publish all" would try. */
  unpublished: number;
  /** Signed in to the account the project was loaded with. */
  connected: boolean;
  busy: boolean;
  progress: PanelBatchProgress | null;
  outcome: PanelBatchOutcome | null;
  publishAll: () => void;
}

// The connector is a lazy chunk. A live source means it has loaded once, so this settles at once.
let topicToWrite: TopicToWrite | null = null;
const readTopicToWrite = () => topicToWrite;
const subscribeNever = () => () => undefined;
function subscribeTopicToWrite(changed: () => void): () => void {
  let active = true;
  void loadApi().then(api => {
    topicToWrite = api.topicToApiWrite;
    if (active) changed();
  }).catch(error => console.warn('[BCF sync status] Could not load the BCF connector', error));
  return () => { active = false; };
}

/** Null without a live server project, or until this browser's record of earlier writes has been read. */
export function useBcfPanelSync(): BcfPanelSync | null {
  const source = useViewerStore(s => s.bcfServerSource);
  const topics = useViewerStore(s => s.bcfProject?.topics);
  const records = useBcfOutbox(s => s.entries);
  const recordsRead = useBcfOutbox(s => s.status.phase === 'ready');
  const toWrite = useSyncExternalStore(source ? subscribeTopicToWrite : subscribeNever, readTopicToWrite);
  const { config, connect } = useBcfConnection();
  const { state, busy, start } = useAsyncRun<PanelBatchOutcome, PanelBatchProgress>({ key: source, label: 'BCF publish all' });

  const statuses = useMemo(() => {
    if (!source || !topics || !recordsRead || !toWrite) return null;
    const byId = new Map(records.map(record => [record.id, record]));
    return new Map([...topics.values()].map(topic =>
      [topic.guid, panelSyncStatus(source, topic, byId.get(panelRecordId(source, topic.guid)), toWrite)] as const));
  }, [source, topics, records, recordsRead, toWrite]);
  if (!source || !topics || !statuses) return null;

  const publishAll = () => {
    const pending = [...topics.values()].filter(topic => statuses.get(topic.guid) === 'unpublished');
    void start(async ({ isCurrent, progress }) => {
      const isLive = () => isCurrent() && matches(source, loadBcfServerConfig())
        && useViewerStore.getState().bcfServerSource === source;
      let connection: Awaited<ReturnType<typeof connect>>;
      try { connection = await connect(); }
      catch (error) {
        console.warn('[BCF publish all] Could not connect to the BCF server', error);
        return unsentBatch(pending.length, 'connection');
      }
      if (!connection || !isLive()) return unsentBatch(pending.length, 'target');
      return publishPanelTopics(source, pending, connection, {
        isLive, currentTopic: guid => useViewerStore.getState().bcfProject?.topics.get(guid), onProgress: progress,
      });
    });
  };
  return {
    statuses, busy, publishAll,
    unpublished: [...statuses.values()].filter(status => status === 'unpublished').length,
    connected: matches(source, config),
    progress: state.kind === 'running' ? state.progress ?? null : null,
    outcome: state.kind === 'succeeded' ? state.result : null,
  };
}
