/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useEffect, useState } from 'react';
import type { BCFTopic } from '@ifc-lite/bcf';
import { Button } from '@/components/ui/button';
import { useAsyncRun } from '@/hooks/useAsyncRun';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { loadBcfServerConfig, type BcfServerConfig } from '@/services/bcf-server';
import { needsDecision, panelRecordId, publishPanelTopic, type PanelResult, type PanelSource } from '@/lib/bcf-publication/panel-topic';
import { latestPanelEntries, panelTopicEntry } from '@/lib/bcf-publication/panel-comments';
import { useBcfOutbox } from '@/lib/bcf-publication/outbox-store';
import { sameOwnedFields } from '@/lib/bcf-publication/outbox-plan';
import type { PublicationConnection } from '@/lib/bcf-publication/outbox-dispatch';
import { sameBcfTopicContent } from '@/lib/bcf-topic-number';
import { BCFOutboxEntry } from './BCFOutboxEntry';
import { useBcfConnection } from './BCFPublicationPanel';

/** The signed-in account is the one the project was loaded with. */
export function matches(source: PanelSource, config: BcfServerConfig | null): boolean {
  return !!config && config.serverUrl === source.target.serverUrl && config.userId === source.target.userId
    && config.clientId === source.clientId;
}

export function BCFServerTopic({ topic }: { topic: BCFTopic }) {
  const source = useViewerStore(s => s.bcfProject?.topics.get(topic.guid) === topic ? s.bcfServerSource : null);
  return source ? <PublishTopic key={source.id} source={source} topic={topic} /> : null;
}

function PublishTopic({ source, topic }: { source: PanelSource; topic: BCFTopic }) {
  const { t } = useTranslation();
  const { config, connect } = useBcfConnection();
  const { busy, start } = useAsyncRun();
  const [feedback, setFeedback] = useState<{ topic: BCFTopic; result: PanelResult | 'retry' } | null>(null);
  const result = feedback && sameBcfTopicContent(feedback.topic, topic) ? feedback.result : null;
  const { target } = source;
  const id = panelRecordId(source, topic.guid);
  const record = useBcfOutbox(s => s.entries.find(item => item.id === id));
  const entry = record && panelTopicEntry(record);
  const pending = record?.entries.some(needsDecision) ?? false;
  const connected = matches(source, config);
  const [connection, setConnection] = useState<PublicationConnection | null>(null);
  useEffect(() => {
    if (!connected || !pending) return;
    let active = true;
    void connect().then(value => { if (active) setConnection(value); })
      .catch(error => {
        console.warn('[BCF topic publish] Could not connect to BCF server', error);
        if (active) setFeedback({ topic, result: 'retry' });
      });
    return () => { active = false; };
  }, [connected, pending, connect, topic, config]);

  const publish = () => start(async ({ signal, isCurrent }) => {
    setFeedback(null);
    try {
      const current = await connect();
      if (!isCurrent()) return;
      if (!current || !matches(source, loadBcfServerConfig()) || useViewerStore.getState().bcfServerSource !== source) {
        setFeedback({ topic, result: 'target' });
        return;
      }
      const outcome = await publishPanelTopic(source, topic, current, signal, () =>
        isCurrent() && matches(source, loadBcfServerConfig()) && useViewerStore.getState().bcfServerSource === source);
      if (isCurrent()) setFeedback({ topic, result: outcome });
    } catch (error) {
      console.warn('[BCF topic publish] Publication failed', error);
      if (isCurrent()) setFeedback({ topic, result: 'retry' });
    }
  });
  const report = typeof result === 'object' ? result : null;
  // Entries that wait for a refused or undecided one are explained by its own row.
  const unread = report?.waiting.length && !report.failed.length && !report.uncertain.length && !report.blocked.length;
  const update = source.topics.has(topic.guid) || entry?.receipt || entry?.remoteTopicGuid;
  const message = !connected || result === 'target' || report?.stopped === 'target' ? t('bcf.topicPublish.reconnect')
    : result === 'storage' ? t('bcfDrafts.publish.storageRefused')
    : report?.stopped === 'storage' || result === 'decision' ? t('bcf.topicPublish.review')
    : result === 'retry' || unread ? t('bcf.topicPublish.retry')
    : result === 'unchanged' ? t('bcf.topicPublish.unchanged') : null;
  return (
    <section className="space-y-1 rounded-md border border-border p-2 text-xs">
      <p className="break-words">{t('bcf.topicPublish.target', {
        project: target.projectName || target.projectId, server: new URL(target.serverUrl).host, user: target.userId,
      })}</p>
      <p className="text-muted-foreground">{t('bcf.topicPublish.scope')}</p>
      <Button size="sm" disabled={!connected || busy || pending} onClick={() => void publish()}>
        {update ? t('bcf.topicPublish.update') : t('bcf.topicPublish.create')}
      </Button>
      {message && <output className="block">{message}</output>}
      {report?.preflight?.issues.map((issue, index) => (
        <p key={index} role="alert">{t(`bcfDrafts.preflight.${issue.kind}`, {
          field: issue.field ?? '', value: issue.value ?? '', type: issue.topicType ?? '',
          topic: topic.title, allowed: issue.allowed?.join(', ') || t('bcfDrafts.preflight.none'),
        })}</p>
      ))}
      {record && (pending || record.batchId === source.id) && (
        <div>
          <p>{t('bcf.topicPublish.previous')}</p>
          <ul>{latestPanelEntries(record).map(item => (
            <BCFOutboxEntry key={item.id} record={record} entry={item}
              label={String(item.payload.title ?? item.payload.comment ?? record.batchName ?? item.topicGuid)}
              connection={connected ? connection : null} />
          ))}</ul>
        </div>
      )}
      {entry?.receipt?.fields && record?.batchId === source.id && !sameOwnedFields(entry.receipt.fields, entry.payload)
        && <output className="block">{t('bcf.topicPublish.changed')}</output>}
    </section>
  );
}
