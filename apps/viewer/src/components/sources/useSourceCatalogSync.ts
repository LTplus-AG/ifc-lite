/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { resolve as translate } from '@/i18n/registry';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FileSourceProvider, PluginContext, SourceContainer, SourceFile } from '@ifc-lite/plugin-api';
import { useAsyncRun } from '@/hooks/useAsyncRun';
import { useCatalogPages } from './useCatalogPages';
import { toast } from '@/components/ui/toast';
import { isCatalogCacheable, persistCompleteCatalog, readCachedCatalog } from './sourceCatalogCache';
import { appendPage, fetchAllFilePages, fetchContainerPage, fetchFilePage } from './sourceCatalogPaging';
import {
  collectUniqueById,
  isCatalogComplete,
  pageHasMore,
  resolveCatalogKey,
  type CatalogArea,
} from './sourceCatalogSelectors';

interface UseSourceCatalogSyncOptions {
  provider: FileSourceProvider;
  ctx: PluginContext;
  setError: (message: string | null) => void;
  onSynced?: () => void;
}

/**
 * Owns a file area's folder/file catalog, driven by the provider's declared
 * capabilities:
 *
 * - `containerListing: 'flat-subtree'` — one (paged) listing per file area
 *   returns every descendant folder; the tree nests client-side.
 * - `containerListing: 'direct-children'` — one listing per browsed folder;
 *   entering a folder fetches its children on demand.
 * - `listFilesIsRecursive` — files are fetched once per area and filtered
 *   client-side per folder; otherwise entering a folder fetches its files.
 * - `eagerFileSweep` — file listings are swept in full up front, the same way
 *   Dalux always has been (no source exposes "load more files" as a real user
 *   concept in its own UI; see `fetchAllFilePages`). Off by default: file
 *   listings are cursor-paged exactly like folders, first page eager, further
 *   pages on demand via `loadMoreFiles`.
 *
 * Folder listings are cursor-paged: the first page loads eagerly, further
 * pages on demand via `loadMoreFolders` (never an eager drain, never a silent
 * truncation). File listings follow the same pattern unless `eagerFileSweep`
 * opts a provider into the full up-front drain instead.
 * Fully-fetched flat-subtree catalogs are cached in localStorage; partial or
 * per-folder catalogs stay in memory only.
 *
 * Page fetching lives in `sourceCatalogPaging`, cache read/write in
 * `sourceCatalogCache`, and the derived views in `sourceCatalogSelectors`;
 * what remains here is the request lifecycle (generations, aborts, flags).
 */
export function useSourceCatalogSync({ provider, ctx, setError, onSynced }: UseSourceCatalogSyncOptions) {
  const { containerListing, listFilesIsRecursive, eagerFileSweep } = provider.manifest.capabilities;
  const flatSubtree = containerListing === 'flat-subtree';
  const cacheable = isCatalogCacheable(provider.manifest.capabilities);
  const providerName = provider.manifest.name;

  // Guards against a slow, stale fetch overwriting a newer one if the user
  // backs out and re-enters a file area quickly. Bumping it also orphans any
  // in-flight request, which the paired AbortController then cancels.
  const requestGenRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const areaRef = useRef<CatalogArea | null>(null);
  // Container ids with an on-demand fetch already running (direct-children /
  // per-folder files), so rapid re-selection cannot double-fetch.
  const openingContainersRef = useRef(new Set<string>());
  // Keep completed opens as well as pending ones until this sync generation ends.
  const openedParentsRef = useRef(new Set<string>());
  const [loadingContainers, setLoadingContainers] = useState<ReadonlySet<string>>(new Set());

  // flat-subtree: single entry keyed by the file-area id.
  // direct-children: one entry per browsed parent container.
  const { pages: containersByParent, current: containersRef, replace: setContainersByParent, setPage: setContainerPage } = useCatalogPages<SourceContainer>();
  // recursive files: single entry keyed by the file-area id.
  // per-folder files: one entry per browsed container.
  const { pages: filesByContainer, current: filesRef, replace: setFilesByContainer, setPage: setFilePage } = useCatalogPages<SourceFile>();

  const [loadingFolders, setLoadingFolders] = useState(false);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const { busy: loadingMore, start: startPaging, reset: resetPaging } = useAsyncRun({ label: 'source catalog pagination' });
  const [syncing, setSyncing] = useState(false);
  const [catalogUpdatedAt, setCatalogUpdatedAt] = useState<number | null>(null);

  const folders = useMemo(() => collectUniqueById(containersByParent.values()), [containersByParent]);
  const allFiles = useMemo(() => collectUniqueById(filesByContainer.values()), [filesByContainer]);
  const catalogComplete = useMemo(
    () => isCatalogComplete(containersByParent, filesByContainer),
    [containersByParent, filesByContainer],
  );

  const beginGeneration = useCallback((): { gen: number; signal: AbortSignal } => {
    abortRef.current?.abort();
    openingContainersRef.current.clear();
    openedParentsRef.current.clear();
    setLoadingContainers(new Set());
    resetPaging();
    const controller = new AbortController();
    abortRef.current = controller;
    return { gen: ++requestGenRef.current, signal: controller.signal };
  }, [resetPaging]);

  useEffect(() => () => {
    abortRef.current?.abort();
    requestGenRef.current++;
  }, []);

  const fetchContainers = useCallback(
    (projectId: string, parentKey: string, cursor: string | undefined, signal: AbortSignal) =>
      fetchContainerPage(provider, ctx, projectId, parentKey, cursor, signal),
    [ctx, provider],
  );

  const fetchFiles = useCallback(
    (projectId: string, containerId: string, signal: AbortSignal) =>
      eagerFileSweep
        ? fetchAllFilePages(provider, ctx, projectId, containerId, signal)
        : fetchFilePage(provider, ctx, projectId, containerId, undefined, signal),
    [ctx, eagerFileSweep, provider],
  );

  const maybePersist = useCallback(
    (projectId: string, fileAreaId: string) => {
      if (!cacheable) return;
      const updatedAt = persistCompleteCatalog({ providerName, projectId, fileAreaId }, containersRef.current, filesRef.current);
      if (updatedAt !== null) setCatalogUpdatedAt(updatedAt);
    },
    [cacheable, containersRef, filesRef, providerName],
  );

  const applyCachedCatalog = useCallback(
    (projectId: string, fileAreaId: string): boolean => {
      if (!cacheable) return false;
      const cached = readCachedCatalog({ providerName, projectId, fileAreaId });
      if (!cached) return false;

      setContainersByParent(cached.containersByParent);
      setFilesByContainer(cached.filesByContainer);
      setCatalogUpdatedAt(cached.updatedAt);
      return true;
    },
    [cacheable, providerName, setContainersByParent, setFilesByContainer],
  );

  const syncFileArea = useCallback(
    async (projectId: string, fileAreaId: string, options: { announce?: boolean } = {}) => {
      const { gen, signal } = beginGeneration();
      areaRef.current = { projectId, fileAreaId };
      setFilesByContainer(new Map());
      setSyncing(true);
      setLoadingFolders(true);
      setLoadingFiles(true);
      setError(null);

      try {
        // Fetch sequentially to avoid bursting provider-side rate limits.
        const containerPage = await fetchContainers(projectId, fileAreaId, undefined, signal);
        if (requestGenRef.current !== gen) return;
        const next = new Map([[fileAreaId, containerPage]]);
        // Retire the old catalog, preserving parent pages opened by this sync.
        for (const parentId of openedParentsRef.current) {
          const page = containersRef.current.get(parentId);
          if (page) next.set(parentId, page);
        }
        setContainersByParent(next);
        setLoadingFolders(false);

        const filePage = await fetchFiles(projectId, fileAreaId, signal);
        if (requestGenRef.current !== gen) return;
        setFilePage(fileAreaId, filePage);
        setCatalogUpdatedAt(null);
        maybePersist(projectId, fileAreaId);
        onSynced?.();
        if (options.announce) {
          const folderCount = containerPage.items.length;
          const fileCount = filePage.items.length;
          const partial = containerPage.cursor !== undefined || filePage.cursor !== undefined;
          toast.success(
            translate(partial ? 'notices.sources.catalogSyncedPartly' : 'notices.sources.catalogSynced', { folders: folderCount, files: fileCount }),
          );
        }
      } catch (err) {
        if (requestGenRef.current === gen && !(err instanceof DOMException && err.name === 'AbortError')) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (requestGenRef.current === gen) {
          setLoadingFolders(false);
          setLoadingFiles(false);
          setSyncing(false);
        }
      }
    },
    [beginGeneration, containersRef, fetchContainers, fetchFiles, maybePersist, onSynced, setError, setContainersByParent, setFilesByContainer, setFilePage],
  );

  /** Resolves a newly-entered file area's catalog: localStorage cache (complete
   *  flat catalogs only), else a fresh first-page sync. */
  const openFileArea = useCallback(
    (projectId: string, fileAreaId: string) => {
      abortRef.current?.abort();
      // See resetCatalog: cached activation must not retain an aborted signal.
      abortRef.current = null;
      requestGenRef.current += 1;
      areaRef.current = { projectId, fileAreaId };
      openingContainersRef.current.clear();
      setLoadingContainers(new Set());
      setContainersByParent(new Map());
      setFilesByContainer(new Map());
      setCatalogUpdatedAt(null);
      // Retired finally blocks can no longer clear these flags.
      setLoadingFolders(false);
      setLoadingFiles(false);
      resetPaging();
      setSyncing(false);

      if (applyCachedCatalog(projectId, fileAreaId)) return;
      void syncFileArea(projectId, fileAreaId);
    },
    [applyCachedCatalog, syncFileArea, resetPaging, setContainersByParent, setFilesByContainer],
  );

  /**
   * Ensures the data a newly-selected container needs is fetched, per the
   * provider's capabilities: children for `direct-children` providers, files
   * for non-recursive ones. No-op (client-side filtering) otherwise.
   */
  const openContainer = useCallback(
    (container: SourceContainer) => {
      const area = areaRef.current;
      if (!area || container.id === area.fileAreaId) return;
      const gen = requestGenRef.current;
      const signal = abortRef.current?.signal ?? new AbortController().signal;

      const needChildren =
        !flatSubtree && container.hasChildren !== false && !containersByParent.has(container.id);
      const needFiles = !listFilesIsRecursive && !filesByContainer.has(container.id);
      if (!needChildren && !needFiles) return;
      if (openingContainersRef.current.has(container.id)) return;
      openingContainersRef.current.add(container.id);
      openedParentsRef.current.add(container.id);
      setLoadingContainers(new Set(openingContainersRef.current));

      setError(null);
      void (async () => {
        try {
          if (needChildren) {
            const page = await fetchContainers(area.projectId, container.id, undefined, signal);
            if (requestGenRef.current !== gen) return;
            setContainerPage(container.id, page);
          }
          if (needFiles) {
            const page = await fetchFiles(area.projectId, container.id, signal);
            if (requestGenRef.current !== gen) return;
            setFilePage(container.id, page);
          }
        } catch (err) {
          if (requestGenRef.current === gen && !(err instanceof DOMException && err.name === 'AbortError')) {
            setError(err instanceof Error ? err.message : String(err));
          }
        } finally {
          if (requestGenRef.current === gen) {
            openingContainersRef.current.delete(container.id);
            setLoadingContainers(new Set(openingContainersRef.current));
          }
        }
      })();
    },
    [containersByParent, fetchContainers, fetchFiles, filesByContainer, flatSubtree, listFilesIsRecursive, setError, setContainerPage, setFilePage],
  );

  /** The map key holding folders for the current selection. */
  const folderKeyFor = useCallback(
    (selectedContainerId: string | null) =>
      resolveCatalogKey(areaRef.current, selectedContainerId, flatSubtree),
    [flatSubtree],
  );

  const hasMoreFolders = useCallback(
    (selectedContainerId: string | null) => pageHasMore(containersByParent, folderKeyFor(selectedContainerId)),
    [containersByParent, folderKeyFor],
  );

  const loadMoreFolders = useCallback(
    (selectedContainerId: string | null) => {
      const area = areaRef.current;
      const key = folderKeyFor(selectedContainerId);
      if (!area || key === null || loadingMore) return;
      const current = containersByParent.get(key);
      if (current?.cursor === undefined) return;

      const gen = requestGenRef.current;
      void startPaging(async ({ signal }) => {
        try {
          const page = await fetchContainers(area.projectId, key, current.cursor, signal);
          if (requestGenRef.current !== gen) return;
          const merged = appendPage(current, page);
          setContainerPage(key, merged);
          maybePersist(area.projectId, area.fileAreaId);
        } catch (err) {
          if (requestGenRef.current === gen && !(err instanceof DOMException && err.name === 'AbortError')) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }
      });
    },
    [containersByParent, fetchContainers, folderKeyFor, loadingMore, maybePersist, startPaging, setError, setContainerPage],
  );

  /** The map key holding files for the current selection. */
  const fileKeyFor = useCallback(
    (selectedContainerId: string | null) =>
      resolveCatalogKey(areaRef.current, selectedContainerId, listFilesIsRecursive),
    [listFilesIsRecursive],
  );

  const hasMoreFiles = useCallback(
    (selectedContainerId: string | null) => pageHasMore(filesByContainer, fileKeyFor(selectedContainerId)),
    [filesByContainer, fileKeyFor],
  );

  const loadMoreFiles = useCallback(
    (selectedContainerId: string | null) => {
      const area = areaRef.current;
      const key = fileKeyFor(selectedContainerId);
      if (!area || key === null || loadingMore) return;
      const current = filesByContainer.get(key);
      if (current?.cursor === undefined) return;

      const gen = requestGenRef.current;
      void startPaging(async ({ signal }) => {
        try {
          const page = await fetchFilePage(provider, ctx, area.projectId, key, current.cursor, signal);
          if (requestGenRef.current !== gen) return;
          const merged = appendPage(current, page);
          setFilePage(key, merged);
          maybePersist(area.projectId, area.fileAreaId);
        } catch (err) {
          if (requestGenRef.current === gen && !(err instanceof DOMException && err.name === 'AbortError')) {
            setError(err instanceof Error ? err.message : String(err));
          }
        }
      });
    },
    [ctx, fileKeyFor, filesByContainer, loadingMore, maybePersist, startPaging, provider, setError, setFilePage],
  );

  const resetCatalog = useCallback(() => {
    // Null the aborted controller: a cached-area activation may return without
    // beginGeneration replacing it. Otherwise a later on-demand consumer could
    // inherit an aborted signal and silently stop before fetching.
    abortRef.current?.abort();
    abortRef.current = null;
    requestGenRef.current += 1;
    areaRef.current = null;
    openingContainersRef.current.clear();
    setLoadingContainers(new Set());
    setContainersByParent(new Map());
    setFilesByContainer(new Map());
    setCatalogUpdatedAt(null);
    setLoadingFolders(false);
    setLoadingFiles(false);
    resetPaging();
    setSyncing(false);
  }, [resetPaging, setContainersByParent, setFilesByContainer]);

  return {
    folders,
    allFiles,
    filesByContainer,
    catalogComplete,
    loadingFolders,
    loadingFiles,
    loadingMore,
    loadingContainers,
    syncing,
    catalogUpdatedAt,
    openFileArea,
    openContainer,
    syncFileArea,
    resetCatalog,
    hasMoreFolders,
    loadMoreFolders,
    hasMoreFiles,
    loadMoreFiles,
  };
}
