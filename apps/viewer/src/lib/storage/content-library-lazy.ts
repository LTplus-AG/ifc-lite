/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lazy-definition wrapper around `createContentLibrary`. Keeps heavy schema,
 * migration, and validation code (Documents, Saved Comparisons, Validation
 * Reports) out of the cold startup bundle: when IndexedDB and legacy
 * `localStorage` hold no entries for `kind`, `initialize()` records the empty
 * migration marker and transitions to `'ready'` without fetching the chunk.
 * Any stored data or write/restore action loads the real definition on demand
 * and delegates to `createContentLibrary`.
 */

import {
  contentTransaction,
  readContentRows,
  requestValue,
  transactionDone,
  type ContentFailure,
  type MigrationRow,
} from './content-database.js';
import { readLegacyOriginals, type ContentDefinition } from './content-migration.js';
import type { ContentKind } from './content-kinds.js';
import {
  createContentLibrary,
  initialContentStatus,
  registerContentController,
  type ContentCommitReceipt,
  type ContentLibraryOptions,
  type ContentStatus,
} from './content-library.js';

type InnerLibrary<T extends { id: string }> = ReturnType<typeof createContentLibrary<T>>;

export interface LazyContentLibraryOptions<T extends { id: string }> extends ContentLibraryOptions {
  /** Optional transform applied before staging once the definition loads (e.g. validation + provenance). */
  normalizeStaged?: (definition: ContentDefinition<T>, entry: T) => T | null;
}

const copyItems = (items?: ContentStatus['items']): ContentStatus['items'] =>
  Object.assign(Object.create(null), items);

async function tryFastEmptyInitialize(kind: ContentKind, legacyKey: string): Promise<{ empty: true; recovered: boolean } | { empty: false }> {
  const inspect = await contentTransaction(['migrations', 'recovery'], 'readonly');
  const inspected = transactionDone(inspect);
  const previous = requestValue(inspect.objectStore('migrations').get(legacyKey)) as Promise<MigrationRow | undefined>;
  const archived = requestValue(inspect.objectStore('recovery').getAllKeys());
  const [marker, keys] = await Promise.all([previous, archived, inspected]);
  const hasLaterRecovery = keys.some((key) => typeof key === 'string' && key.startsWith(`${legacyKey}:later:`));

  if (!marker) {
    const originals = readLegacyOriginals(legacyKey);
    if (originals.length > 0) return { empty: false };
  }

  const rows = await readContentRows(kind);
  if (rows.length > 0) return { empty: false };

  if (!marker) {
    const tx = await contentTransaction(['migrations'], 'readwrite');
    const done = transactionDone(tx);
    const migrations = tx.objectStore('migrations');
    const check = migrations.get(legacyKey);
    check.onsuccess = () => {
      if (!check.result) {
        migrations.put({ key: legacyKey, originalKey: null, recovered: false } satisfies MigrationRow);
      }
    };
    await done;
    return { empty: true, recovered: hasLaterRecovery };
  }

  return { empty: true, recovered: marker.recovered || hasLaterRecovery };
}

export function createLazyContentLibrary<T extends { id: string }>(
  kind: ContentKind,
  legacyKey: string,
  loadDefinition: () => Promise<ContentDefinition<T>>,
  read: () => T[],
  publish: (entries: T[], status: ContentStatus) => void,
  options?: LazyContentLibraryOptions<T>,
) {
  let inner: InnerLibrary<T> | null = null;
  let loadedDef: ContentDefinition<T> | null = null;
  let loadingInner: Promise<InnerLibrary<T>> | null = null;
  let fastReady = false;
  let fastRecovered = false;
  let openingFast: Promise<boolean> | null = null;
  let status = initialContentStatus();
  const pendingStaged = new Map<string, { entry: T | null; reason: ContentFailure }>();

  const normalizeEntry = (def: ContentDefinition<T>, entry: T): T | null =>
    options?.normalizeStaged ? options.normalizeStaged(def, entry) : def.decode(entry);

  const ensureInner = (): Promise<InnerLibrary<T>> => {
    if (inner) return Promise.resolve(inner);
    if (loadingInner) return loadingInner;
    loadingInner = loadDefinition()
      .then((def) => {
        loadedDef = def;
        const created = createContentLibrary(def, read, publish, {
          autoActivate: false,
          register: false,
          initialPhase: fastReady ? 'ready' : 'loading',
          initialRecovered: fastRecovered,
        });
        if (pendingStaged.size > 0) {
          const snapshot = [...pendingStaged.entries()];
          pendingStaged.clear();
          for (const [id, { entry, reason }] of snapshot) {
            if (entry === null) {
              created.stage(id, null, reason);
            } else {
              const valid = normalizeEntry(def, entry);
              if (valid) {
                created.stage(valid.id, valid, reason);
              } else {
                // Entry failed validation once the real decoder loaded; remove the tentative draft.
                const next = read().filter((item) => item.id !== id);
                delete status.items[id];
                publish(next, { ...status, items: copyItems(status.items) });
              }
            }
          }
        }
        inner = created;
        return created;
      })
      .finally(() => {
        loadingInner = null;
      });
    return loadingInner;
  };

  const initialize = (): Promise<boolean> => {
    if (inner) return inner.initialize();
    if (fastReady && pendingStaged.size === 0) return Promise.resolve(true);
    if (openingFast) return openingFast;
    status = { ...status, phase: 'loading' };
    publish(read(), { ...status, items: copyItems(status.items) });
    openingFast = (async () => {
      if (pendingStaged.size > 0) {
        const lib = await ensureInner();
        return lib.initialize();
      }
      try {
        const probe = await tryFastEmptyInitialize(kind, legacyKey);
        if (probe.empty && !inner && pendingStaged.size === 0) {
          fastReady = true;
          fastRecovered = probe.recovered;
          status = { ...status, phase: 'ready', recovered: probe.recovered };
          publish(read(), { ...status, items: copyItems(status.items) });
          return true;
        }
      } catch (err) {
        console.warn(`[User content] Lazy probe fell back to full loader for ${kind}:`, err);
      }
      const lib = await ensureInner();
      return lib.initialize();
    })().finally(() => {
      openingFast = null;
    });
    return openingFast;
  };

  const stage = (id: string, entry: T | null, reason: ContentFailure = 'unavailable'): void => {
    if (inner && loadedDef) {
      if (entry === null) {
        inner.stage(id, null, reason);
        return;
      }
      const valid = normalizeEntry(loadedDef, entry);
      if (valid) inner.stage(valid.id, valid, reason);
      return;
    }
    const current = read();
    const entries = entry
      ? current.map((value) => (value.id === id ? entry : value))
      : current.filter((value) => value.id !== id);
    if (entry && !current.some((value) => value.id === id)) entries.push(entry);
    status.items[id] = reason;
    publish(entries, { ...status, items: copyItems(status.items) });
    pendingStaged.set(id, { entry: entry === null ? null : structuredClone(entry), reason });
    void ensureInner().catch((err) => {
      console.warn(`[User content] Failed to load definition while staging ${kind}:`, err);
    });
  };

  const put = (id: string, value: T | null, beforeWrite?: () => boolean | Promise<boolean>): Promise<boolean> =>
    ensureInner().then((lib) => lib.put(id, value, beforeWrite));

  const retry = (): Promise<boolean> =>
    ensureInner().then((lib) => lib.retry());

  const refresh = async (committed: readonly ContentCommitReceipt[] = []): Promise<boolean> => {
    if (inner) return inner.refresh(committed);
    if (committed.length === 0 && pendingStaged.size === 0) {
      if (!fastReady) return false;
      try {
        const rows = await readContentRows(kind);
        if (rows.length === 0) return true;
      } catch (err) {
        console.warn(`[User content] Refresh probe fell back to full loader for ${kind}:`, err);
      }
    }
    const lib = await ensureInner();
    return lib.refresh(committed);
  };

  const restore = (): Promise<boolean> =>
    ensureInner().then((lib) => lib.restore());

  const cancelDeletion = (id: string, beforeWrite: () => boolean | Promise<boolean>): Promise<boolean> =>
    ensureInner().then((lib) => lib.cancelDeletion(id, beforeWrite));

  const autoActivate = options?.autoActivate !== false;
  const activate = () => (options?.onActivate ? options.onActivate() : initialize());
  registerContentController({ kind, autoActivate, activate, refresh, restore });

  return { initialize, put, retry, refresh, stage, restore, cancelDeletion };
}
