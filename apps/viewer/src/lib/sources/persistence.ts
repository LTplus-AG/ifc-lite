/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SourceContainer, SourceFile } from '@ifc-lite/plugin-api';
import { clearSourcePrefs } from './preferences';
import { FAVOURITES_KEY_PREFIX } from './favourites';
import { tryWrite } from './localStorageWrite';
import {
  getDownloadedSourceFileRecord,
  getDownloadedSourceFileStatus,
  loadDownloadedSourceFileRecords,
  recordDownloadedSourceFile,
  saveDownloadedSourceFileRecords,
  type DownloadedSourceFileRecord,
  type DownloadedSourceFileStatus,
} from './downloadedFiles';

export {
  getDownloadedSourceFileRecord,
  getDownloadedSourceFileStatus,
  loadDownloadedSourceFileRecords,
  recordDownloadedSourceFile,
  saveDownloadedSourceFileRecords,
  type DownloadedSourceFileRecord,
  type DownloadedSourceFileStatus,
};

const CATALOG_KEY_PREFIX = 'ifc-lite-source-catalog:';
/** Identity that populated the catalog cache for a provider. Persisted because
 *  the cache is persisted: the owning identity has to survive the reload the
 *  cache survives, or the check cannot fire on a new session. */
const CATALOG_OWNER_KEY_PREFIX = 'ifc-lite-source-catalog-owner:';
const WATCH_CURSOR_KEY_PREFIX = 'ifc-lite-source-watch:';
/** Prefix `createNamespacedStorage` (services/sources/host-storage.ts) uses for
 *  a provider's own `ctx.storage` keys. Mirrored here so "forget saved values"
 *  can sweep them; the conformance of the two constants is asserted by
 *  `persistence.test.ts`. */
const PROVIDER_STORAGE_KEY_PREFIX = 'ifc-lite-source:';
const STORAGE_VERSION = 2;

export interface SourceCatalogCacheEntry {
  readonly version: number;
  readonly providerId: string;
  readonly projectId: string;
  readonly fileAreaId: string;
  readonly updatedAt: number;
  readonly folders: readonly SourceContainer[];
  readonly files: readonly SourceFile[];
}


/** Minimum shape the catalog UI dereferences on a cached container. */
function isSourceContainerish(v: unknown): boolean {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.id === 'string' && typeof o.name === 'string';
}

/** Minimum shape the catalog UI dereferences on a cached file. */
function isSourceFileish(v: unknown): boolean {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.id === 'string' && typeof o.name === 'string'
    && typeof o.currentRevisionId === 'string';
}

export function loadSourceCatalogCache(
  providerId: string,
  projectId: string,
  fileAreaId: string,
): SourceCatalogCacheEntry | null {
  try {
    const raw = localStorage.getItem(
      `${CATALOG_KEY_PREFIX}${providerId}:${projectId}:${fileAreaId}`,
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SourceCatalogCacheEntry>;
    if (
      parsed.version !== STORAGE_VERSION ||
      parsed.providerId !== providerId ||
      parsed.projectId !== projectId ||
      parsed.fileAreaId !== fileAreaId ||
      !Array.isArray(parsed.folders) ||
      !Array.isArray(parsed.files) ||
      typeof parsed.updatedAt !== 'number'
    ) {
      return null;
    }
    // Shape-check the ELEMENTS, not just the arrays. localStorage survives
    // across app versions, so a cache written by an older build (or edited by
    // hand) can hold entries missing fields the UI dereferences — the
    // downloaded-file loader below already validates per-record for this
    // reason, and the catalog path should not be the weaker one.
    if (!parsed.folders.every(isSourceContainerish) || !parsed.files.every(isSourceFileish)) {
      return null;
    }
    return {
      version: STORAGE_VERSION,
      providerId,
      projectId,
      fileAreaId,
      updatedAt: parsed.updatedAt,
      folders: parsed.folders,
      files: parsed.files,
    };
  } catch (err) {
    console.warn(`Failed to parse source catalog cache for "${providerId}"`, err);
    return null;
  }
}

/**
 * Persists a fully-fetched file-area catalog. Returns the entry either way —
 * a failed write (quota) only means the cache misses next session.
 */
export function saveSourceCatalogCache(
  providerId: string,
  projectId: string,
  fileAreaId: string,
  folders: readonly SourceContainer[],
  files: readonly SourceFile[],
): SourceCatalogCacheEntry {
  const entry: SourceCatalogCacheEntry = {
    version: STORAGE_VERSION,
    providerId,
    projectId,
    fileAreaId,
    updatedAt: Date.now(),
    folders: [...folders],
    files: [...files],
  };
  tryWrite(
    `${CATALOG_KEY_PREFIX}${providerId}:${projectId}:${fileAreaId}`,
    JSON.stringify(entry),
    `catalog cache for "${providerId}"`,
  );
  return entry;
}


// ---------------------------------------------------------------------------
// watchRevisions cursor — persisted per provider + project so change
// detection resumes from the provider's delta cursor instead of re-sweeping.
// ---------------------------------------------------------------------------

export function loadRevisionWatchCursor(providerId: string, projectId: string): string | undefined {
  try {
    return localStorage.getItem(`${WATCH_CURSOR_KEY_PREFIX}${providerId}:${projectId}`) ?? undefined;
  } catch (err) {
    console.warn('[sources] Failed to read revision-watch cursor', err);
    return undefined;
  }
}

export function saveRevisionWatchCursor(
  providerId: string,
  projectId: string,
  cursor: string | undefined,
): void {
  const key = `${WATCH_CURSOR_KEY_PREFIX}${providerId}:${projectId}`;
  if (cursor === undefined) {
    try {
      localStorage.removeItem(key);
    } catch (err) {
      console.warn('[sources] Failed to clear revision-watch cursor', err);
    }
    return;
  }
  tryWrite(key, cursor, 'revision-watch cursor');
}

/**
 * Sweeps every cached file-area catalog for one provider, regardless of
 * project or file area. The catalog cache key carries only provider-defined
 * project/file-area ids, never the signed-in identity — two identities that
 * happen to receive the same provider-defined ids in one browser profile
 * would otherwise see each other's cached folder/file listing. Call this on
 * every identity change (sign-out, failed restore) so no cache hit outlives its
 * identity. A write-back passes `keepOwner`: stale listing, same signed-in user.
 */
export function clearSourceCatalogCache(providerId: string, { keepOwner = false } = {}): void {
  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(`${CATALOG_KEY_PREFIX}${providerId}:`)) doomed.push(key);
    }
    for (const key of doomed) localStorage.removeItem(key);
    if (!keepOwner) localStorage.removeItem(`${CATALOG_OWNER_KEY_PREFIX}${providerId}`);
  } catch (err) {
    console.warn(`[sources] Failed to clear catalog cache for "${providerId}"`, err);
  }
}

/**
 * The identity that currently owns a provider's persisted state, or `null` for
 * signed out and for preference-auth providers (which never write the key).
 * Read-only companion to `syncSourceCatalogCacheOwner`, so other host state
 * scoped to the signed-in identity — favourites — can be filtered by the same
 * stamp instead of inventing a second notion of "who is signed in".
 */
export function readSourceCatalogCacheOwner(providerId: string): string | null {
  try {
    return localStorage.getItem(`${CATALOG_OWNER_KEY_PREFIX}${providerId}`);
  } catch (err) {
    console.warn(`[sources] Failed to read catalog cache owner for "${providerId}"`, err);
    return null;
  }
}

/**
 * Drops the cached catalog whenever the identity it belongs to is not the one
 * now signed in, and records the new owner.
 *
 * Calling `clearSourceCatalogCache` from `signOut` alone is not enough, and
 * the difference is the whole point: the cache lives in `localStorage` and so
 * outlives the tab, while the owning identity lived only in React state. A
 * user who never signs out — closes the tab, or lets the session expire — left
 * their folder and file names readable by whoever signed in next on that
 * browser profile, because the provider hands out the same project/file-area
 * ids to both. Persisting the owner alongside the cache is what makes the
 * check survive the reload.
 *
 * `identityId` is `null` for signed-out, a failed silent restore, or a restore
 * that resolves no session — all of which must drop the cache too.
 *
 * Returns true when the cache was dropped, so callers can assert on it.
 */
export function syncSourceCatalogCacheOwner(providerId: string, identityId: string | null): boolean {
  let owner: string | null = null;
  try {
    owner = localStorage.getItem(`${CATALOG_OWNER_KEY_PREFIX}${providerId}`);
  } catch (err) {
    // An unreadable owner must fail CLOSED — drop the cache rather than serve
    // a listing we cannot attribute to the identity now signed in.
    console.warn(`[sources] Failed to read catalog cache owner for "${providerId}"`, err);
    clearSourceCatalogCache(providerId);
    return true;
  }

  if (owner === identityId) return false;

  clearSourceCatalogCache(providerId);
  if (identityId !== null) {
    tryWrite(`${CATALOG_OWNER_KEY_PREFIX}${providerId}`, identityId, 'catalog cache owner');
  }
  return true;
}

// ---------------------------------------------------------------------------
// Forget-everything sweep
// ---------------------------------------------------------------------------

/**
 * Removes every piece of persistent state the sources feature owns for one
 * provider: saved preferences (API keys), catalog caches, downloaded-file
 * records, revision-watch cursors, and the provider's own `ctx.storage`
 * namespace. This is what "Forget saved values" must mean on a shared
 * machine — not just the prefs key.
 */
export function clearAllSourceData(providerId: string): void {
  clearSourcePrefs(providerId);

  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key) continue;
      if (
        key.startsWith(`${CATALOG_KEY_PREFIX}${providerId}:`) ||
        key === `${CATALOG_OWNER_KEY_PREFIX}${providerId}` ||
        key.startsWith(`${WATCH_CURSOR_KEY_PREFIX}${providerId}:`) ||
        key.startsWith(`${PROVIDER_STORAGE_KEY_PREFIX}${providerId}:`) ||
        // Favourites hold folder and file NAMES — the same identity-sensitive
        // data as the catalog cache above — so "forget saved values" has to
        // take them too. One key per provider, no trailing separator.
        key === `${FAVOURITES_KEY_PREFIX}${providerId}`
      ) {
        doomed.push(key);
      }
    }
    for (const key of doomed) localStorage.removeItem(key);
  } catch (err) {
    console.warn(`[sources] Failed to sweep stored data for "${providerId}"`, err);
  }

  const records = loadDownloadedSourceFileRecords();
  let changed = false;
  for (const [key, record] of records) {
    if (record.providerId === providerId) {
      records.delete(key);
      changed = true;
    }
  }
  if (changed) saveDownloadedSourceFileRecords(records);
}
