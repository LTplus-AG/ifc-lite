/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Shot } from './capture';

export interface RenderRecord {
  id: string;
  shot: Shot;
  image: Blob;
  prompt: string;
  model: 'flash' | 'pro' | 'import';
  resolution: string;
  parentId?: string;
  createdAt: number;
  favorite: boolean;
}

type Entry = Pick<RenderRecord, 'id' | 'parentId' | 'createdAt' | 'favorite'> & { shotId: string };
type Output = Pick<RenderRecord, 'image' | 'prompt' | 'model' | 'resolution'>;
export type RenderPreview = Entry & { saved: boolean; thumbnail?: Blob; parentPage?: number };
export const PAGE_SIZE = 8;

function entry(record: RenderRecord): Entry {
  const { id, shot, parentId, createdAt, favorite } = record;
  return { id, shotId: shot.id, parentId, createdAt, favorite };
}

function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });
}

// No network, localStorage fallback, reference photos or credentials. Metadata
// stays separate so paging and branch walks never read full-size images.
const stores = ['entries', 'shots', 'outputs', 'thumbnails'];
async function transaction<T>(mode: IDBTransactionMode, run: (tx: IDBTransaction) => Promise<T>): Promise<T> {
  const open = indexedDB.open('ifc-lite-ifcrender', 1);
  open.onupgradeneeded = () => {
    for (const name of stores) open.result.createObjectStore(name);
  };
  const db = await request(open);
  try {
    const tx = db.transaction(stores, mode);
    const committed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('Storage transaction aborted'));
    });
    // A successful put can still be rolled back at commit by a quota error.
    const [result] = await Promise.all([run(tx).catch(error => {
      // A synchronous structured-clone error does not abort prior writes.
      if (!(error instanceof DOMException && error.name === 'AbortError')) tx.abort();
      throw error;
    }), committed]);
    return result;
  } finally {
    db.close();
  }
}

async function thumbnail(image: Blob): Promise<Blob | undefined> {
  if (typeof createImageBitmap !== 'function') return undefined;
  const bitmap = await createImageBitmap(image);
  try {
    const scale = Math.min(1, 224 / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
    const context = canvas.getContext('2d');
    if (!context) return undefined;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
  } finally {
    bitmap.close();
  }
}

export async function saveRender(record: RenderRecord): Promise<void> {
  const preview = await thumbnail(record.image);
  const { id, shot, image, prompt, model, resolution } = record;
  await transaction('readwrite', async tx => {
    const shots = tx.objectStore('shots');
    if (await request(shots.getKey(shot.id)) === undefined) shots.add(shot, shot.id);
    tx.objectStore('entries').put(entry(record), id);
    tx.objectStore('outputs').put({ image, prompt, model, resolution } satisfies Output, id);
    if (preview) tx.objectStore('thumbnails').put(preview, id);
  });
}

export async function readRender(id: string): Promise<RenderRecord | undefined> {
  return transaction('readonly', async tx => {
    const row: Entry | undefined = await request(tx.objectStore('entries').get(id));
    if (!row) return undefined;
    const { shotId, ...meta } = row;
    const shot: Shot = await request(tx.objectStore('shots').get(shotId));
    const output: Output = await request(tx.objectStore('outputs').get(id));
    return { ...meta, shot, ...output };
  });
}

export async function setFavorite(id: string, favorite: boolean): Promise<void> {
  await transaction('readwrite', async tx => {
    const entries = tx.objectStore('entries');
    const row: Entry | undefined = await request(entries.get(id));
    if (row) entries.put({ ...row, favorite }, id);
  });
}

function combined(session: RenderRecord[], saved: Entry[]) {
  const rows = new Map(session.map(record => [record.id, { ...entry(record), saved: false }]));
  for (const row of saved) rows.set(row.id, { ...row, saved: true });
  return [...rows.values()].sort((a, b) => b.createdAt - a.createdAt);
}

function pageOf(rows: RenderPreview[], index: number, favorites: boolean) {
  const filtered = favorites ? rows.filter(row => row.favorite) : rows;
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const page = Math.min(index, pages - 1);
  const items = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  for (const item of items) {
    if (!item.parentId) continue;
    // A favorite's parent might be on another page and outside the filter.
    const parent = rows.findIndex(row => row.id === item.parentId);
    if (parent >= 0) item.parentPage = Math.floor(parent / PAGE_SIZE);
  }
  return {
    page, pages, items,
    hasSaved: rows.some(row => row.saved),
  };
}

export function sessionPage(session: RenderRecord[], index: number, favorites: boolean) {
  const page = pageOf(combined(session, []), index, favorites);
  for (const item of page.items) item.thumbnail = session.find(record => record.id === item.id)?.image;
  return page;
}

export async function renderPage(session: RenderRecord[], index: number, favorites: boolean) {
  return transaction('readonly', async tx => {
    const saved: Entry[] = await request(tx.objectStore('entries').getAll());
    const page = pageOf(combined(session, saved), index, favorites);
    await Promise.all(page.items.map(async item => {
      item.thumbnail = item.saved
        ? await request(tx.objectStore('thumbnails').get(item.id))
        : session.find(record => record.id === item.id)?.image;
    }));
    return page;
  });
}

function childIndex(rows: Pick<RenderRecord, 'id' | 'parentId'>[]) {
  const children = new Map<string, string[]>();
  for (const { id, parentId } of rows) {
    if (!parentId) continue;
    const siblings = children.get(parentId) ?? [];
    siblings.push(id);
    children.set(parentId, siblings);
  }
  return children;
}

export function branchIds(rows: Pick<RenderRecord, 'id' | 'parentId'>[], root: string): Set<string> {
  const children = childIndex(rows);
  // Set iteration includes additions and visits each version at most once.
  const branch = new Set([root]);
  for (const id of branch) {
    for (const child of children.get(id) ?? []) branch.add(child);
  }
  return branch;
}

export type Removal = 'version' | 'branch' | 'all';

// A saved parent can be absent from this tab. Return its link with the committed
// deletion so the tab applies the same reparenting as the IndexedDB transaction.
export type RemovalResult = { ids: string[]; parentId?: string; clearedParents?: ReadonlyMap<string, string> };

function clearSaved(session: RenderRecord[], saved: Entry[]): RemovalResult {
  const deleted = new Set(saved.map(row => row.id));
  const children = childIndex(saved);
  const clearedParents = new Map<string, string>();
  // Start at each surviving version and follow only saved children. Each path
  // stops at the next survivor, which starts its own path. Disconnected cycles
  // and missing parents have no surviving ancestor.
  for (const row of session) {
    if (deleted.has(row.id)) continue;
    for (const child of children.get(row.id) ?? []) clearedParents.set(child, row.id);
  }
  // Map iteration includes additions. Visit each removed version at most once.
  for (const [id, ancestor] of clearedParents) {
    for (const child of children.get(id) ?? []) {
      if (!clearedParents.has(child)) clearedParents.set(child, ancestor);
    }
  }
  return { ids: [...deleted], clearedParents };
}

function survivingParent(child: string, ancestor: string | undefined, deleted: ReadonlySet<string>) {
  return ancestor === undefined || ancestor === child || deleted.has(ancestor) ? undefined : ancestor;
}

export function afterRemoval(session: RenderRecord[], { ids, parentId, clearedParents }: RemovalResult): RenderRecord[] {
  const deleted = new Set(ids);
  return session.filter(row => !deleted.has(row.id)).map(row => {
    if (!row.parentId || !deleted.has(row.parentId)) return row;
    const ancestor = clearedParents?.get(row.parentId) ?? parentId;
    return { ...row, parentId: survivingParent(row.id, ancestor, deleted) };
  });
}

/** Clear removes saved copies and their session entries. Unsaved work survives. */
export async function removeRenders(session: RenderRecord[], root: string, scope: Removal): Promise<RemovalResult> {
  return transaction('readwrite', async tx => {
    const entries = tx.objectStore('entries');
    const saved: Entry[] = await request(entries.getAll());
    if (scope === 'all') {
      for (const name of stores) tx.objectStore(name).clear();
      return clearSaved(session, saved);
    }
    const rows = combined(session, saved);
    const ids = scope === 'branch' ? branchIds(rows, root) : new Set([root]);
    const removed = rows.find(row => row.id === root);
    const remainingShots = new Set<string>();
    for (const row of saved) {
      if (ids.has(row.id)) {
        entries.delete(row.id);
        tx.objectStore('outputs').delete(row.id);
        tx.objectStore('thumbnails').delete(row.id);
      } else {
        remainingShots.add(row.shotId);
        // Keep descendants reachable from the nearest retained ancestor.
        if (scope === 'version' && row.parentId === root) {
          entries.put({ ...row, parentId: survivingParent(row.id, removed?.parentId, ids) }, row.id);
        }
      }
    }
    for (const row of saved) {
      if (ids.has(row.id) && !remainingShots.has(row.shotId)) tx.objectStore('shots').delete(row.shotId);
    }
    return { ids: [...ids], parentId: removed?.parentId };
  });
}
