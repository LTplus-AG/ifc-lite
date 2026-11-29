/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useCallback, useEffect, useState } from 'react';
import type { FileSourceProvider, PluginContext, SourceFile, SourceRevision } from '@ifc-lite/plugin-api';
import { useTranslation, type Locale } from '@/i18n';
import { formatLocaleDate } from '@/i18n/intlFormat';
import { Button } from '@/components/ui/button';
import { usePagedList } from './usePagedList';

type HistoryProps = {
  provider: FileSourceProvider; ctx: PluginContext; projectId: string; file: SourceFile; created: SourceRevision;
};

function RevisionDetails({ revision, locale }: { revision: SourceRevision; locale: Locale }) {
  const date = Date.parse(revision.createdAt ?? '');
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(revision.createdAt);
  const formattedDate = Number.isFinite(date)
    ? formatLocaleDate(locale, date, { dateStyle: 'medium', timeZone: dateOnly ? 'UTC' : undefined })
    : null;
  return <>{revision.label}{formattedDate && ` · ${formattedDate}`}{revision.createdBy && ` · ${revision.createdBy}`}</>;
}

export function SourceWriteBackHistory(props: HistoryProps) {
  const { t, locale } = useTranslation();
  const { provider, file, created } = props;
  const listRevisions = provider.listRevisions;
  if (listRevisions) return <PagedRevisionHistory {...props} listRevisions={listRevisions} />;

  return <div className="space-y-2">
    <p className="break-words">{file.name}</p>
    <p><RevisionDetails revision={created} locale={locale} /></p>
    <p>{t('sources.workspace.noVersions')}</p>
  </div>;
}

function PagedRevisionHistory({ provider, listRevisions, ctx, projectId, file, created }: HistoryProps & {
  listRevisions: NonNullable<FileSourceProvider['listRevisions']>;
}) {
  const { t, locale } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const fetchPage = useCallback((cursor: string | undefined, signal: AbortSignal) =>
    listRevisions.call(provider, ctx, { projectId, containerId: file.containerId, fileId: file.id }, { cursor, signal, limit: 50 }),
  [listRevisions, provider, ctx, projectId, file.containerId, file.id]);
  const history = usePagedList<SourceRevision>(fetchPage, setError), start = history.start;
  useEffect(() => { start(); }, [start]);
  const revisions = [created, ...history.items.filter(revision => revision.id !== created.id)];
  return <section aria-label={t('sources.writeBack.history')} className="space-y-2">
    <p className="break-words">{file.name}</p>
    <ul>{revisions.map(revision => <li key={revision.id}><RevisionDetails revision={revision} locale={locale} /></li>)}</ul>
    {error && <p role="alert">{t('sources.writeBack.historyError', { reason: error })}</p>}
    {history.loading && <output>{t('sources.writeBack.loading')}</output>}
    {history.hasMore && <Button type="button" variant="outline" disabled={history.loadingMore} onClick={history.loadMore}>{t('sources.writeBack.moreHistory')}</Button>}
  </section>;
}
