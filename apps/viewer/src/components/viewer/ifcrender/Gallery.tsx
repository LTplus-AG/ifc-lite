/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo, useState, useSyncExternalStore } from 'react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { DISCLOSURE_GROUP, DisclosureSummary } from '@/components/ui/disclosure';
import { useDialogs } from '@/components/ui/confirm-dialog';
import {
  readRender, removeRenders, renderPage, saveRender, sessionPage, setFavorite,
  type Removal, type RemovalResult, type RenderPreview, type RenderRecord,
} from '@/lib/ifcrender/library';
import { Picture } from './Controls';
import { GalleryCompare } from './GalleryCompare';

interface GalleryProps {
  results: RenderRecord[];
  onRefine: (record: RenderRecord) => void;
  onReuse: (record: RenderRecord) => void;
  onRestore: (record: RenderRecord) => void;
  onDiscard: (removal: RemovalResult) => void;
}

// A read belongs to one page or one result. Start IndexedDB work only when
// mounted, and ignore any earlier read that finishes after a refresh.
function galleryRead<T>(fallback: T, load?: () => Promise<T>) {
  let snapshot = { value: fallback, failed: false };
  let generation = 0;
  const listeners = new Set<() => void>();
  async function refresh() {
    if (!load || !listeners.size) return;
    const current = ++generation;
    const next = await load().then(
      value => ({ value, failed: false }),
      () => ({ value: fallback, failed: true }),
    );
    if (current !== generation) return;
    snapshot = next;
    for (const notify of listeners) notify();
  }
  return {
    refresh,
    getSnapshot: () => snapshot,
    subscribe(notify: () => void) {
      listeners.add(notify);
      if (listeners.size === 1) void refresh();
      return () => { listeners.delete(notify); };
    },
  };
}

export function Gallery({ results, onRefine, onReuse, onRestore, onDiscard }: GalleryProps) {
  const { t, locale } = useTranslation();
  const { confirmDialog } = useDialogs();
  const [index, setIndex] = useState(0);
  const [favorites, setFavorites] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [writeFailed, setWriteFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const pages = useMemo(() => galleryRead(
    sessionPage(results, index, favorites),
    () => renderPage(results, index, favorites),
  ), [results, index, favorites]);
  const { value: page, failed: storageFailed } = useSyncExternalStore(pages.subscribe, pages.getSnapshot);
  const active = page.items.find(row => row.id === selected) ?? page.items[0];
  const id = active?.id;
  const session = results.find(record => record.id === id);
  const output = useMemo(() => galleryRead<RenderRecord | undefined>(session, id && !session ? async () => {
    const saved = await readRender(id);
    if (!saved) throw new Error('Saved render no longer available');
    return saved;
  } : undefined), [id, session]);
  const { value: current, failed: readFailed } = useSyncExternalStore(output.subscribe, output.getSnapshot);
  const record = current && active ? { ...current, favorite: active.favorite, parentId: active.parentId } : undefined;

  async function update(action: () => Promise<void>) {
    setBusy(true);
    setWriteFailed(false);
    try {
      await action();
      await pages.refresh();
    } catch {
      setWriteFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const remove = (scope: Removal) => update(async () => {
    const description = {
      version: t('ifcrender.deleteThisVersionOnly'),
      branch: t('ifcrender.deleteThisVersionAndAll'),
      all: t('ifcrender.clearAllSavedIfcrenderImages'),
    }[scope];
    if (!await confirmDialog({ description, destructive: true, confirmLabel: t('ifcrender.delete') })) return;
    if (storageFailed && scope === 'version') onDiscard({ ids: [id], parentId: active.parentId });
    else onDiscard(await removeRenders(results, id, scope));
    setSelected(undefined);
  });

  return <section className="space-y-3 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="toggle" aria-pressed={favorites} disabled={busy}
        onClick={() => { setFavorites(!favorites); setIndex(0); }}>
        {t('ifcrender.favorites')}
      </Button>
      {page.pages > 1 && <>
        <Button size="sm" variant="ghost" disabled={busy || !page.page} onClick={() => setIndex(page.page - 1)}>
          {t('ifcrender.previous')}
        </Button>
        <span>{page.page + 1} / {page.pages}</span>
        <Button size="sm" variant="ghost" disabled={busy || page.page + 1 === page.pages} onClick={() => setIndex(page.page + 1)}>
          {t('ifcrender.next')}
        </Button>
      </>}
      {page.hasSaved && <Button size="sm" variant="ghost" className="ml-auto text-destructive"
        disabled={busy} onClick={() => remove('all')}>{t('ifcrender.clearSavedImages')}</Button>}
    </div>
    {(storageFailed || readFailed) && <p role="alert">
      {t('ifcrender.couldNotReadSavedImages')}
    </p>}
    {writeFailed && <p role="alert">
      {t('ifcrender.couldNotUpdateBrowserStorage')}
    </p>}
    {!active && <output className="block py-8 text-center text-muted-foreground">
      {favorites ? (t('ifcrender.noFavoritesYet')) :
        (t('ifcrender.yourAiConceptsWillAppear'))}
    </output>}
    <div className="flex gap-2 overflow-x-auto p-1">
      {page.items.map((item, position) => <Preview key={item.id} item={item} selected={id === item.id}
        position={position} onSelect={() => setSelected(item.id)} />)}
    </div>
    {record && <>
      <div className="flex flex-wrap items-center gap-2">
        <strong>{t('ifcrender.aiConcept')}</strong>
        <span className="text-muted-foreground">
          {new Date(record.createdAt).toLocaleString(locale)} · {record.model === 'import' ? t('ifcrender.imported') : record.model} · {record.resolution}
          {record.parentId && (t('ifcrender.refinement'))}
        </span>
        {active.parentPage !== undefined && <Button variant="outline" size="sm" disabled={busy} onClick={() => {
          setFavorites(false);
          setIndex(active.parentPage ?? 0);
          setSelected(active.parentId);
        }}>{t('ifcrender.parentVersion')}</Button>}
        {active.saved ?
          <Button variant="toggle" size="sm" aria-pressed={record.favorite} disabled={busy}
            onClick={() => update(() => setFavorite(id, !record.favorite))}>
            {t('ifcrender.favorite')}
          </Button> :
          <Button variant="outline" size="sm" disabled={busy} onClick={() => update(() => saveRender(record))}>
            {t('ifcrender.saveLocally')}
          </Button>}
      </div>
      <GalleryCompare key={record.id} record={record} />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => onRefine(record)}>{t('ifcrender.refine')}</Button>
        <Button size="sm" variant="outline" onClick={() => onReuse(record)}>{t('ifcrender.newVariation')}</Button>
        <Button size="sm" variant="outline" onClick={() => onRestore(record)}>{t('ifcrender.restoreCamera')}</Button>
      </div>
      <details className={DISCLOSURE_GROUP}>
        <DisclosureSummary>{t('ifcrender.prompt')}</DisclosureSummary>
        <p className="whitespace-pre-wrap break-words py-2">{record.prompt}</p>
      </details>
      <div className="flex flex-wrap gap-2 border-t pt-2">
        <Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={() => remove('version')}>
          {storageFailed ? (t('ifcrender.discardFromSession')) : (t('ifcrender.deleteVersion'))}
        </Button>
        {!storageFailed && <Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={() => remove('branch')}>
          {t('ifcrender.deleteBranch')}
        </Button>}
      </div>
    </>}
  </section>;
}

function Preview({ item, position, selected, onSelect }: {
  item: RenderPreview; position: number; selected: boolean; onSelect: () => void;
}) {
  const { t, locale } = useTranslation();
  const date = new Date(item.createdAt).toLocaleString(locale);
  const label = `${t('ifcrender.aiConcept')} ${position + 1} · ${date}`;
  return <Button aria-label={label} title={date} aria-pressed={selected} onClick={onSelect}
    variant="outline" className="relative h-16 w-24 shrink-0 overflow-hidden p-0 aria-pressed:ring-2 aria-pressed:ring-ring">
    {item.thumbnail ? <Picture blob={item.thumbnail} alt="" className="size-full object-cover" /> : position + 1}
    {item.favorite && <span className="absolute right-0 top-0 rounded-bl bg-background px-1">★</span>}
  </Button>;
}
