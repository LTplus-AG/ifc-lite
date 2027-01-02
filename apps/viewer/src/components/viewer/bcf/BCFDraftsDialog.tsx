/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * BCF drafts & publication (#6896): review draft batches drafted from clash
 * groups or findings, edit and reconcile them, exchange them as .bcfzip, and
 * publish them through the durable outbox. Every outbox entry that needs a
 * decision — from any batch, an imported backup or a Flow run — is listed.
 */

import { useEffect, useRef, useState } from 'react';
import { useAsyncRun } from '@/hooks/useAsyncRun';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { bcfExportFilename } from '@/lib/export/download';
import { publishBcfArchive } from '@/lib/bcf-drafts/archive-activity';
import { DraftArchiveError, exportDraftArchive, importDraftArchive } from '@/lib/bcf-drafts/draft-archive';
import { mergeDraftTopics } from '@/lib/bcf-drafts/draft-edit';
import { adoptImportedBatches, bcfDraftLibrary, saveDraftBatch, useBcfDraftLibrary } from '@/lib/bcf-drafts/draft-library';
import type { DraftBatch } from '@/lib/bcf-drafts/draft-types';
import { bcfTopicNumber } from '@/lib/bcf-topic-number';
import { sameTarget } from '@/lib/bcf-publication/outbox-dispatch';
import { bcfOutboxLibrary, useBcfOutbox } from '@/lib/bcf-publication/outbox-store';
import { ContentStorageNotice } from '../ContentStorageNotice';
import { BCFDraftReconcile } from './BCFDraftReconcile';
import { BCFDraftTopicEditor } from './BCFDraftTopicEditor';
import { BCFOutboxEntry } from './BCFOutboxEntry';
import { BCFPublicationPanel, useBcfConnection } from './BCFPublicationPanel';
import { useDraftEdits } from './useDraftEdits';

const ARCHIVE_REFUSALS = {
  import: { topic: 'bcfDrafts.archive.refused.topic', member: 'bcfDrafts.archive.refused.member',
    'source-finding': 'bcfDrafts.archive.refused.sourceFinding', unreadable: 'bcfDrafts.archive.refused.unreadable' },
  export: { topic: 'bcfDrafts.archive.exportRefused.topic', member: 'bcfDrafts.archive.exportRefused.member',
    'source-finding': 'bcfDrafts.archive.exportRefused.sourceFinding', unreadable: 'bcfDrafts.archive.exportRefused.unreadable' },
} as const;

/** Outbox entries elsewhere (other batches, imports, Flow) that wait for a coordinator decision. */
function OutboxAttention({ excludeId }: { excludeId: string | null }) {
  const { t } = useTranslation();
  const records = useBcfOutbox(state => state.entries);
  const { config, connect } = useBcfConnection();
  const [connection, setConnection] = useState<Awaited<ReturnType<typeof connect>>>(null);
  useEffect(() => {
    // A reconnect supersedes an earlier, slower connect: only the latest lands.
    let live = true;
    void connect().then(next => { if (live) setConnection(next); })
      .catch(error => console.warn('[BCF publication] Not connected', error));
    return () => { live = false; };
  }, [config, connect]);
  const open = records.filter(record => record.id !== excludeId && record.entries.some(entry => entry.state === 'uncertain' || entry.state === 'blocked'));
  if (!open.length) return null;
  return (
    <section className="rounded-md border border-warn-border p-2 text-xs" aria-label={t('bcfDrafts.attention.region')}>
      <p className="font-medium">{t('bcfDrafts.attention.title')}</p>
      {open.map(record => (
        <div key={record.id} className="mt-1">
          <p>{t(record.origin === 'flow' ? 'bcfDrafts.attention.flow'
            : record.origin === 'panel' ? 'bcfDrafts.attention.panel'
            : 'bcfDrafts.attention.batch',
            { name: record.batchName ?? '', server: record.target.serverUrl, project: record.target.projectName ?? record.target.projectId })}</p>
          {record.origin === 'panel' && (
            <p className="text-muted-foreground">{t('bcfDrafts.attention.panelReload')}</p>
          )}
          <ul>{record.entries.filter(entry => entry.state === 'uncertain' || entry.state === 'blocked').map(entry => (
            <BCFOutboxEntry key={entry.id} record={record} entry={entry}
              label={String(entry.payload.title ?? entry.payload.comment ?? entry.subject ?? (record.origin === 'panel' ? record.batchName : undefined) ?? entry.id)}
              connection={connection && sameTarget(record, connection) ? connection : null}
              allowOverwrite={record.origin !== 'panel'} />
          ))}</ul>
        </div>
      ))}
    </section>
  );
}

export function BCFDraftsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation();
  const library = useBcfDraftLibrary();
  const author = useViewerStore(state => state.bcfAuthor);
  const fileInput = useRef<HTMLInputElement>(null);
  const [mergeSet, setMergeSet] = useState<Set<string>>(new Set());
  const [users, setUsers] = useState<string[]>([]);
  useEffect(() => { if (open) void bcfDraftLibrary.initialize(); }, [open]);
  const batch = library.entries.find(entry => entry.id === library.activeId) ?? null;
  const [recordId, setRecordId] = useState<string | null>(null);
  const record = useBcfOutbox(state => state.entries.find(item => item.id === recordId));
  const outboxStatus = useBcfOutbox(state => state.status);

  // C-2: one asynchronous edit at a time, owned by the batch on screen (`useDraftEdits`).
  const save = (next: DraftBatch) => { void saveDraftBatch(next); setMergeSet(new Set()); };
  const { onEdit, busy: editing } = useDraftEdits(batch?.id ?? null, save);
  const exportFlight = useAsyncRun();
  const exportArchive = () => exportFlight.start(async () => {
    if (!batch) return;
    try {
      await publishBcfArchive(batch.name, bcfExportFilename(batch.name), () => exportDraftArchive(batch, author));
    } catch (error) {
      console.error('[BCF drafts] Archive export failed', error);
      toast.error(error instanceof DraftArchiveError ? t(ARCHIVE_REFUSALS[error.direction][error.reason])
        : error instanceof Error ? error.message : t('bcfDrafts.archive.exportFailed'));
    }
  });
  const importArchive = async (file: File) => {
    try {
      const imported = await importDraftArchive(await file.arrayBuffer());
      const adopted = await adoptImportedBatches(imported.batches);
      if (adopted[0]) useBcfDraftLibrary.setState({ activeId: adopted[0].id });
      toast.success(t('bcfDrafts.archive.imported', { count: adopted.length }));
      const withoutFindings = imported.unmapped + imported.damaged - imported.droppedFindings;
      if (withoutFindings) toast.info(t('bcfDrafts.archive.unmapped', { count: withoutFindings }));
      if (imported.droppedFindings) toast.info(t('bcfDrafts.archive.droppedFindings', { count: imported.droppedFindings }));
    } catch (error) {
      console.error('[BCF drafts] Archive import failed', error);
      toast.error(error instanceof DraftArchiveError ? t(ARCHIVE_REFUSALS[error.direction][error.reason])
        : error instanceof Error ? error.message : t('bcfDrafts.archive.failed'));
    }
  };
  const publicationOf = (guid: string) => {
    const create = record?.entries.find(entry => entry.operation === 'createTopic' && entry.topicGuid === guid);
    return create ? t(`bcfDrafts.topic.publication.${create.state}`, { guid: [create.receipt && bcfTopicNumber(create.receipt), create.receipt?.remoteGuid].filter(Boolean).join(' · ') }) : undefined;
  };

  const hasStorageProblem = (status: typeof library.status) => status.phase === 'unavailable'
    || Object.values(status.items).some(s => s === 'quota' || s === 'unavailable' || s === 'conflict' || s === 'invalid');
  const showOutboxNotice = hasStorageProblem(outboxStatus) && !hasStorageProblem(library.status);
  const displayedLibrary = showOutboxNotice ? bcfOutboxLibrary : bcfDraftLibrary;
  const storageStatus = showOutboxNotice ? outboxStatus : library.status;
  const retryStorage = async () => (await Promise.all([bcfDraftLibrary.retry(), bcfOutboxLibrary.retry()])).every(Boolean);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader><DialogTitle>{t('bcfDrafts.dialog.title')}</DialogTitle></DialogHeader>
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-1 text-xs">
            <label className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              {t('bcfDrafts.dialog.batch')}
              <select className="h-7 min-w-32 flex-1 rounded border border-border bg-background" value={batch?.id ?? ''}
                disabled={!library.entries.length} onChange={event => { useBcfDraftLibrary.setState({ activeId: event.target.value }); setMergeSet(new Set()); }}>
                {!library.entries.length && <option value="">{t('bcfDrafts.dialog.noBatches')}</option>}
                {library.entries.map(entry => <option key={entry.id} value={entry.id}>{entry.name} · {entry.topics.length}</option>)}
              </select>
            </label>
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => fileInput.current?.click()}>{t('bcfDrafts.archive.import')}</Button>
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={!batch || exportFlight.busy} onClick={() => void exportArchive()}>{t('bcfDrafts.archive.export')}</Button>
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={!batch || mergeSet.size < 2 || editing}
              onClick={() => batch && onEdit(mergeDraftTopics(batch, batch.topics.filter(topic => mergeSet.has(topic.guid)).map(topic => topic.guid)))}>
              {t('bcfDrafts.dialog.merge', { count: mergeSet.size })}
            </Button>
            <HiddenFileInput ref={fileInput} accept=".bcf,.bcfzip" aria-label={t('bcfDrafts.archive.import')}
              onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importArchive(file); }} />
          </div>
          <ContentStorageNotice status={storageStatus} retry={retryStorage} restore={displayedLibrary.restore} />
          {!batch && <p className="text-xs text-muted-foreground">{t('bcfDrafts.dialog.empty')}</p>}
          {batch && batch.source.kind === 'clash' && <BCFDraftReconcile key={batch.id} batch={batch} onChange={save} />}
          {/* A disabled fieldset disables every control in every editor while an edit lands. */}
          <fieldset disabled={editing} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
            {batch?.topics.map(topic => (
              <BCFDraftTopicEditor key={topic.guid} batch={batch} topic={topic} users={users} publication={publicationOf(topic.guid)}
                mergeSelected={mergeSet.has(topic.guid)} onEdit={onEdit}
                onToggleMerge={guid => setMergeSet(current => { const next = new Set(current); if (!next.delete(guid)) next.add(guid); return next; })} />
            ))}
          </fieldset>
          {batch && <BCFPublicationPanel batch={batch} onUsers={setUsers} onRecordId={setRecordId} />}
          <OutboxAttention excludeId={batch ? recordId : null} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
