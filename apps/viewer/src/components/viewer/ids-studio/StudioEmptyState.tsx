/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * No document open: start a new IDS, or open the IDS that Data validation has
 * loaded. Creating or opening a document replaces the Studio document
 * wholesale; it is not an edit, so it is not an op.
 */

import { useId, useRef, useState, type DragEvent } from 'react';
import { ClipboardPen, FilePlus2, FolderOpen } from 'lucide-react';
import { createStudioDocument, fromIdsDocument } from '@ifc-lite/ids-authoring';
import { HiddenFileInput } from '@/components/ui/hidden-file-input';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { downloadFile, modelExportFilename } from '@/lib/export/download';
import { importStudioFile } from '@/lib/ids-studio/import';
import { cn } from '@/lib/utils';
import { StudioDrafts } from './StudioDrafts';

export function StudioEmptyState() {
  const { t } = useTranslation();
  const id = useId();
  const open = useViewerStore((s) => s.idsStudioOpen);
  const loaded = useViewerStore((s) => s.idsDocument);
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const openFile = async (file: File) => {
    const revision = useViewerStore.getState().idsStudioRevision;
    const result = await importStudioFile(file);
    if (useViewerStore.getState().idsStudioRevision !== revision) return;
    if (!result.ok) { setError(result.error); return; }
    setError(null);
    open(result.state ?? result.doc);
    // An IDS-Light or sheet import reports what it changed or left out.
    const notes = result.notes ?? [];
    if (notes.length > 0) {
      const text = notes.join('\n');
      // Without clipboard access the notes are saved as a file, so none is lost behind the first.
      const save = (error: unknown) => {
        console.warn('[ids-studio] could not copy import notes; saving them as a file', error);
        // A long source name loses its tail, not the `-import-notes` suffix.
        const name = modelExportFilename(file.name, 'txt', '-import-notes');
        downloadFile(text, name, 'text/plain;charset=utf-8');
        toast.info(t('idsStudio.empty.notesSaved', { file: name }));
      };
      toast.info(t('idsStudio.empty.importNotes', { count: notes.length, first: notes[0] }), {
        label: t('idsStudio.empty.copyNotes'),
        // Written inside the click, as Safari requires; a missing clipboard or one that throws at once is a refusal too.
        onClick: () => {
          try {
            void navigator.clipboard.writeText(text).catch(save);
          } catch (error) {
            save(error);
          }
        },
      });
    }
  };
  const [dragging, setDragging] = useState(false);
  // Dropping an .ids / .xml / .idsz / IDS-Light / sheet file anywhere on the empty state opens it.
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (![...(event.dataTransfer?.types ?? [])].includes('Files')) return;
    event.preventDefault();
    setDragging(true);
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    const file = event.dataTransfer?.files?.[0];
    setDragging(false);
    if (!file) return;
    event.preventDefault();
    void openFile(file);
  };
  return <div className={cn('space-y-4 p-3', dragging && 'outline-dashed outline-2 outline-primary')}
    onDragOver={onDragOver} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
    <div className="flex items-start gap-2">
      <ClipboardPen className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden />
      <div className="min-w-0 space-y-1">
        <h2 className="text-sm font-semibold">{t('idsStudio.empty.heading')}</h2>
        <p className="text-xs text-muted-foreground">{t('idsStudio.empty.body')}</p>
      </div>
    </div>
    <StudioDrafts />
    <form className="space-y-2 rounded border border-border p-2" onSubmit={(event) => {
      event.preventDefault();
      open(createStudioDocument({ title: title.trim() || t('idsStudio.empty.defaultTitle') }));
    }}>
      <label htmlFor={id} className="block text-2xs text-muted-foreground">{t('idsStudio.info.title')}</label>
      <Input id={id} className="h-7 px-2 text-xs" value={title}
        placeholder={t('idsStudio.empty.titlePlaceholder')} onChange={(event) => setTitle(event.target.value)} />
      <Button type="submit" size="sm" className="h-7"><FilePlus2 className="mr-1 h-3.5 w-3.5" aria-hidden />{t('idsStudio.empty.create')}</Button>
    </form>
    <div className="space-y-1 rounded border border-border p-2">
      <HiddenFileInput ref={fileInput} accept=".ids,.xml,.idsz,.yaml,.yml,.json,.xlsx,.csv" aria-label={t('idsStudio.empty.openFile')}
        onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void openFile(file); }} />
      <Button size="sm" variant="outline" className="h-7" onClick={() => fileInput.current?.click()}>
        <FolderOpen className="mr-1 h-3.5 w-3.5" aria-hidden />{t('idsStudio.empty.openFile')}
      </Button>
      <p className="text-2xs text-muted-foreground">{t('idsStudio.empty.openFileHint')}</p>
      {error && <p role="alert" className="text-2xs text-destructive break-words">{t('idsStudio.empty.openFailed', { reason: error })}</p>}
    </div>
    {loaded && <div className="space-y-1 rounded border border-border p-2">
      <p className="text-xs">{t('idsStudio.empty.loaded', { title: loaded.info.title || t('idsStudio.outline.untitled') })}</p>
      <Button size="sm" variant="outline" className="h-7" onClick={() => open(fromIdsDocument(loaded))}>
        <FolderOpen className="mr-1 h-3.5 w-3.5" aria-hidden />{t('idsStudio.empty.editLoaded')}
      </Button>
    </div>}
  </div>;
}
