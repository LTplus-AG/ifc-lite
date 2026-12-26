/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Hook for IFC file caching operations
 * Handles loading from and saving to binary cache for fast subsequent loads
 *
 * Extracted from useIfc.ts for better separation of concerns
 */

import { atOneHeight } from '@/lib/held-lift';
import { importOptionalChunk } from '../lib/chunk-version-skew.js';
import { useCallback } from 'react';
import type { CacheDataStore, GeometryData } from '@ifc-lite/cache';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { CacheLoadResult, loadFederatedCacheHit } from './ifcCacheDecode.js';
import type { AdoptedSceneSnapshot } from './sceneSnapshotLoad.js';
import type { SnapshotEntry } from './sceneSnapshotWrite.js';
import { getGlobalRenderer } from '../lib/renderer-ref.js';
import type { MeshData } from '@ifc-lite/geometry';
import { NOOP_LOAD_TRACE, type LoadTrace } from '@ifc-lite/load-trace';

import { useShallow } from 'zustand/react/shallow';
import { useViewerStore } from '../store/index.js';
import { modelDataWriters } from './ingest/modelDataWriters.js';
import { completeInstancedShardSupply, enqueueInstancedShards, instancedShardModelRemoved, instancedShardSupplyToken } from '../store/instancedShardQueue.js';
import { getCached, setCached, deleteCached, writeOfHit, type CacheResult } from '../services/cacheService.js';
import { recordFirstVisible } from '../lib/perf/loadTrace.js';
import { publishMetadataAtMark } from '../lib/geometry-restore-gate.js';
import { yieldForPaint } from '@ifc-lite/data';
import { loadPhase } from '@/lib/file-opening-text';

const cacheMiss = (): CacheLoadResult => ({ success: false, meshCount: 0, totalVertices: 0, totalTriangles: 0 });
const loadCacheRuntime = () => import('./ifcCacheRuntime.js').catch((error: unknown) => {
  console.warn('[useIfcCache] Cache runtime did not load:', error);
  return null;
});
const loadFederatedFromCache: typeof loadFederatedCacheHit = async (...args) =>
  (await loadCacheRuntime())?.loadFederatedCacheHit(...args) ?? cacheMiss();

/**
 * Triangles a cache hit draws as transient streaming fragments for first paint
 * (×3 indices). The rest joins its buckets and is merged and uploaded once, by
 * finalize, instead of twice (Scene.limitStreamingFragments).
 */
const CACHE_FIRST_PAINT_INDICES = 500_000 * 3;

// Re-export types for convenience
export type { CacheResult } from '../services/cacheService.js';
export type { CacheLoadResult } from './ifcCacheDecode.js';
export { getCached, setCached, deleteCached } from '../services/cacheService.js';

/**
 * Progress callback for cache operations
 */
export interface CacheProgress {
  phase: string;
  percent: number;
}

/**
 * Geometry result from cache
 */
export interface CacheGeometryResult {
  meshes: MeshData[];
  totalVertices: number;
  totalTriangles: number;
  coordinateInfo?: {
    originShift: { x: number; y: number; z: number };
    bounds: { min: { x: number; y: number; z: number }; max: { x: number; y: number; z: number } };
  };
}

/**
 * Hook providing cache loading and saving operations
 */
export function useIfcCache() {
  const {
    setProgress,
    appendGeometryBatch,
    setGeometryStreamingActive,
  } = useViewerStore(useShallow((s) => ({
    setProgress: s.setProgress,
    appendGeometryBatch: s.appendGeometryBatch,
    setGeometryStreamingActive: s.setGeometryStreamingActive,
  })));

  /**
   * Load from binary cache: metadata hydrates first, then geometry STREAMS
   * chunk-by-chunk (v13 format) so first paint lands after the first chunk.
   */
  const loadFromCache = useCallback(async (
    cacheResult: CacheResult,
    fileName: string,
    // Owning model id for the restored instanced shards (#1912) — this path
    // is PRIMARY-only (a federated hit decodes via `decodeCachedModel` and
    // registers through `finalizeModel`), so its id-offset is always 0 and the
    // modelId only needs to match the model useIfcLoader.ts registers via
    // `upsertModel` for the same load.
    modelId: string,
    cacheKey?: string,
    fallbackSourceBuffer?: ArrayBufferLike,
    /**
     * Optional staleness check — returns true if this load has been
     * superseded. Same contract as `loadFromServer`'s (useIfcServer.ts:120),
     * and it exists for the same reason: an IndexedDB read is slow enough to
     * finish after a newer load has already painted, and the writes below go
     * straight into the ACTIVE model slot. Without it a superseded cache hit
     * blanks the new model's geometry and then repopulates it with the
     * previous file's.
     *
     * Optional so existing callers are unaffected; a caller that omits it
     * keeps the old behaviour.
     */
    isStale?: () => boolean,
    trace: LoadTrace = NOOP_LOAD_TRACE, // #6956: the J2 (warm open) spans land on the caller's load trace
  ): Promise<CacheLoadResult> => {
    const { setIfcDataStore, setGeometryResult } = modelDataWriters(modelId);
    // Before any await: a reset during the IndexedDB reads supersedes this hit's shards.
    const shardGeneration = instancedShardSupplyToken(modelId);
    const supplyMoved = (): CacheLoadResult | null => (!instancedShardModelRemoved(modelId, shardGeneration) ? null : { success: false, meshCount: 0, totalVertices: 0, totalTriangles: 0, superseded: true }); // this model discarded (maybe re-added) since: superseded, isStale or not (r4655084060); a full clear keeps the hit live (#9628), refusing only its shards
    const [runtime, snapMod] = await Promise.all([
      loadCacheRuntime(),
      importOptionalChunk(() => import('./sceneSnapshotLoad.js'), error => console.warn('[useIfcCache] snapshot loader unavailable:', error)),
    ]);
    if (!runtime) return cacheMiss();
    const supersededBeforeAdoption = supplyMoved();
    if (supersededBeforeAdoption) return supersededBeforeAdoption;
    const { createCacheChunkInflater, decodeCachedMetadata, makeColdGeometryProvider,
      openGeometryChunksV13, readCachedInstancedShards } = runtime;
    let adopted: AdoptedSceneSnapshot | null = null;
    // Compressed geometry chunks inflate on workers, which boot while the metadata decodes (only when there are any).
    const inflater = createCacheChunkInflater();
    try {
      const cacheLoadStart = performance.now();

      // A newer load can own active-model progress after the lookup or runtime import.
      if (isStale?.()) return cacheMiss();

      setProgress({ ...loadPhase('fromCache'), percent: 10 });

      // Reset geometry first so Viewport detects this as a new file
      setGeometryResult(null);
      adopted = snapMod ? await snapMod.adoptCachedSceneSnapshot(cacheResult, modelId, isStale, trace) : null;
      const afterAdoption = supplyMoved(); if (afterAdoption) return afterAdoption; // a null adoption may be this, not a miss

      const { dataStore, cacheBuffer, cacheBlob, headerInfo, geometrySection } =
        await decodeCachedMetadata(cacheResult, fallbackSourceBuffer, trace, inflater.prepare);
      const afterMetadata = supplyMoved(); if (afterMetadata) return afterMetadata; // before metadata reaches a re-added model (r4655084108)
      // Reopen mark (user decision 2026-11-14): with the stored scene adopted, tree and properties go out before the geometry restore.
      const earlyPublished = adopted !== null && !isStale?.() && publishMetadataAtMark(modelId, dataStore, adopted.firstVisible, trace, isStale);

      let meshCount = 0;
      let loadedTotalVertices = 0;
      let loadedTotalTriangles = 0;

      if (geometrySection && headerInfo.hasGeometry) {
        // v13 STREAMED path: decode + append geometry chunk-by-chunk so the
        // first chunks paint while the rest still decompress. Mirrors the
        // fresh streaming path's store contract (appendGeometryBatch under
        // geometryStreamingActive, so useGeometryStreaming finalizes the
        // fragments when the flag flips back off).
        const open = openGeometryChunksV13(
          cacheBuffer,
          geometrySection.offset,
          headerInfo.version,
          { inflate: inflater.inflate, sharedArena: true },
        );
        loadedTotalVertices = open.totalVertices;
        loadedTotalTriangles = open.totalTriangles;

        // Re-check before the streaming flag: `reader.read` above was awaited,
        // so a newer load can own the slot by now. The flag is global
        // (active-model) state — a superseded load raising it here, or lowering
        // it in the `finally` below, would drive the NEWER load's stream.
        if (isStale?.() || supplyMoved()) { // the model's supply moved during the reads: superseded too (r4655099399)
          return { success: false, meshCount: 0, totalVertices: 0, totalTriangles: 0, superseded: true };
        }

        // Before anything draws: an entry with a shard that cannot be read throws, is deleted and the file is parsed.
        const shards = adopted ? [] : readCachedInstancedShards({ dataStore, cacheBuffer, cacheBlob, headerInfo, geometrySection }, cacheResult); // an adoption drew its own
        let allMeshes: MeshData[] = [];
        let superseded = false;
        let firstVisible: Promise<void> | undefined;
        if (adopted && snapMod) {
          firstVisible = adopted.firstVisible;
          const published = await snapMod.publishAdoptedSceneMeshes(adopted, open, modelId, cacheResult, cacheKey, isStale, trace, appendGeometryBatch);
          if (published === null) superseded = true; else allMeshes = published; // superseded: `finally` abandons the adoption
        } else {
          if (snapMod && await snapMod.captureSceneSnapshotOfHit(cacheResult, cacheKey, { headerInfo }, isStale, trace, modelId)) {
            return { success: false, meshCount: 0, totalVertices: 0, totalTriangles: 0 };
          }
          const afterCapture = supplyMoved(); if (afterCapture) return afterCapture; // before the streaming flag is raised (r4655425345)
          getGlobalRenderer()?.getScene().limitStreamingFragments(CACHE_FIRST_PAINT_INDICES);
          setGeometryStreamingActive(true);
          try {
            for (let i = 0; i < open.chunks.length; i++) {
              const chunkMeshes = await trace.span('cache.chunkDecode', () => open.readChunk(i), { chunk: i });
              // Per-chunk re-check: every iteration awaits `readChunk` AND yields
              // to the event loop at the end of the body, so supersession can
              // land BETWEEN chunks. Without this, the remaining chunks of the
              // old file keep appending into the new model's geometry.
              if (isStale?.() || supplyMoved()) {
                superseded = true;
                break;
              }
              allMeshes.push(...chunkMeshes);
              appendGeometryBatch(modelId, chunkMeshes, open.coordinateInfo);
              if (i === 0) firstVisible = recordFirstVisible(trace, trace.milestone('geometry.firstAppend')); // every load: ifc_model_loaded reads it (#6961)
              if ((i & 3) === 3 || i === open.chunks.length - 1) {
                setProgress({
                  ...loadPhase('geometryFromCache'),
                  percent: 20 + Math.round((70 * (i + 1)) / open.chunks.length),
                });
              }
              await yieldForPaint(); // the animation loop drains the mesh queue between chunks, like a fresh stream
            }
          } catch (chunkErr) {
            // A corrupt/truncated entry can fail AFTER earlier chunks were
            // already appended. Roll the partial geometry back so the caller's
            // fallback fresh stream starts from a clean scene instead of
            // appending onto half a cached model. Only when we still own the
            // slot: for a superseded load the partial geometry is the NEWER
            // model's, and clearing it would blank the file the user is looking
            // at (this path's own fallback reparse is abandoned anyway).
            if (!isStale?.()) setGeometryResult(null);
            throw chunkErr;
          } finally {
            // Same ownership condition: only the load that raised the flag (and
            // still owns the slot) may lower it. A superseded load lowering it
            // ends the newer load's stream early and finalizes half a model.
            if (!isStale?.()) setGeometryStreamingActive(false);
          }
        }

        await firstVisible; // bounded (rAF or 250 ms); ahead of the ownership re-check below
        // Re-check after the chunk loop: it awaits per chunk (and yields to the
        // event loop after each append), so a newer load can have taken the
        // active slot mid-stream — including after the LAST chunk's yield. This
        // sits ahead of the shard append, which is an active-slot write too:
        // shards from the old file would be instanced into the new model.
        if (superseded || isStale?.() || supplyMoved()) {
          return { success: false, meshCount: 0, totalVertices: 0, totalTriangles: 0, superseded: true };
        }

        meshCount = allMeshes.length;
        trace.milestone('geometry.streamComplete');

        // The GPU-instancing shards (opaque repeated occurrences that were partitioned off the flat meshes).
        if (shards.length > 0) enqueueInstancedShards(modelId, shards, shardGeneration);
        if (!adopted) completeInstancedShardSupply(modelId, shards.length, shardGeneration); // an adopted snapshot states its own

        // Measurement (post-pixel attribution): the store write, with its synchronous subscribers.
        if (!earlyPublished) trace.span('cache.publishStore', () => setIfcDataStore(dataStore));

        // Cold-storage provider (issue #1682 phase 3b): with this wired the
        // scene may drop CPU meshData for cold chunks and restore them from
        // this entry via partial reads (Blob slice when available). Primary
        // loads only — a federated add clears the provider (its geometry is
        // not in this entry, so cold restores could not serve it).
        const renderer = getGlobalRenderer();
        if (renderer) {
          renderer.getScene().setColdGeometryProvider(makeColdGeometryProvider({
            source: cacheBlob ?? cacheBuffer,
            geometrySectionOffset: geometrySection.offset,
            chunks: open.chunks,
            version: headerInfo.version,
          }));
        }
      } else {
        // The no-geometry entry bypasses BOTH guards in the geometry branch
        // above, yet it still crosses the awaited `reader.read` (and the
        // Blob `arrayBuffer()` materialization) after the entry check — so it
        // needs its own re-check before writing the store and the progress
        // line below, or a superseded metadata-only hit hands the new model the
        // previous file's entities.
        if (isStale?.()) {
          return { success: false, meshCount: 0, totalVertices: 0, totalTriangles: 0 };
        }
        trace.span('cache.publishStore', () => setIfcDataStore(dataStore));
      }

      trace.milestone('cache.storeReady'); // #6961: spatial tree and properties are queryable from here
      if (!earlyPublished) trace.milestone('load.metadataInteractive'); // no stored scene: the mark is the whole load
      setProgress({ ...loadPhase('completeFromCache'), percent: 100 });
      const totalCacheTime = performance.now() - cacheLoadStart;
      console.log(`[useIfcCache] ✓ ${fileName} (cached) → ${meshCount} meshes | ${totalCacheTime.toFixed(0)}ms`);
      adopted = null; // served: Scene sync owns the adoption now

      return {
        success: true,
        meshCount,
        totalVertices: loadedTotalVertices,
        totalTriangles: loadedTotalTriangles,
      };
    } catch (err) {
      console.error('[useIfcCache] Failed to load from cache:', err);
      // Clear corrupted cache entry if we have the key
      if (cacheKey) {
        try {
          await deleteCached(cacheKey, writeOfHit(cacheResult)); // a copy stored since this read stays
        } catch (cleanupErr) {
          console.warn('[useIfcCache] Failed to delete corrupted cache entry:', cacheKey, cleanupErr);
        }
      }
      return {
        success: false,
        meshCount: 0,
        totalVertices: 0,
        totalTriangles: 0,
      };
    } finally {
      inflater.close();
      snapMod?.abandonAdoptedSceneSnapshot(adopted);
    }
  }, [setProgress, appendGeometryBatch, setGeometryStreamingActive]);

  /**
   * Save parsed data and geometry to cache
   */
  const saveToCache = useCallback(async (
    cacheKey: string,
    dataStore: IfcDataStore,
    geometry: GeometryData,
    sourceBuffer: ArrayBuffer | SharedArrayBuffer,
    fileName: string,
    options: { lastModified?: number; fullSourceHash?: Promise<string | undefined>; ownFrame?: boolean } = {}
  ): Promise<SnapshotEntry | null> => {
    // The raw source is never persisted (cacheTier.ts `planCacheWrite`): on
    // re-open the freshly read file buffer rehydrates the lazy accessors, so a
    // stored copy would only be deserialized next to it. `sourceBuffer` is read
    // for its length alone, which also lets it stay a SharedArrayBuffer (an
    // IndexedDB value cannot be one).
    //
    // The header's full-file `xxhash64` is OMITTED (`omitSourceHash`) so a 400MB
    // cold-load write pays no full-file main-thread hash. The source-decoupled hit
    // is instead validated by the source File's `lastModified` (mtime guard) plus
    // a full-content SHA-256 (`fullSourceHash`: the load's own placement identity,
    // #7022, so the write never hashes the source a second time), both stored in
    // the IndexedDB record — distinct from the header hash and the key's spread
    // fingerprint. The loader re-validates a served hit against it (#4269).
    const { lastModified } = options;
    try {
      console.log(`[useIfcCache] Starting cache write for: ${fileName}`);
      const runtime = await loadCacheRuntime();
      if (!runtime) return null;
      const { BinaryCacheReader, BinaryCacheWriter, SectionType, toCacheDataStore } = runtime;

      // The cache package owns the schema mapping and entity count fallback.
      const cacheDataStore: CacheDataStore = toCacheDataStore(dataStore);

      console.log('[useIfcCache] Writing cache buffer...');
      let meshOrder: readonly MeshData[] | undefined;
      const cacheBuffer = await atOneHeight(geometry.meshes, (meshes) => new BinaryCacheWriter().write(cacheDataStore, { ...geometry, meshes }, new Uint8Array(sourceBuffer), {
        includeGeometry: true, compressGeometryChunksInWorker: true,
        omitSourceHash: true, onGeometryOrder: (ordered) => { meshOrder = ordered; },
        yieldBetweenSections: true, // written while the page is interactive
      }));
      console.log('[useIfcCache] Cache buffer written:', cacheBuffer.byteLength, 'bytes');

      // BOTH tiers (#4269): the only gate for an mtime-preserved, length-preserving edit.
      const fullSourceHash = await options.fullSourceHash;

      console.log('[useIfcCache] Saving to cache storage...');
      const write = await setCached(
        cacheKey,
        cacheBuffer,
        fileName,
        sourceBuffer.byteLength,
        undefined,
        { lastModified, fullSourceHash, ownFrame: options.ownFrame, sourceContentKey: dataStore.source.contentKey ?? undefined, dropCensus: dataStore.dropCensus },
      );
      if (!write) return null;
      console.log(`[useIfcCache] ✓ Cache saved successfully (mtime=${lastModified ?? 'n/a'}, fullHash=${fullSourceHash ? 'yes' : 'no'})`);
      // A snapshot reopen reads the shards straight from the entry, at the offsets written here.
      const shards = new BinaryCacheReader().readHeader(cacheBuffer).sections.find((s) => s.type === SectionType.InstancedShards);
      return { cacheKey, write, shards: shards ? { offset: shards.offset, size: shards.size } : null, meshOrder };
    } catch (err) {
      console.error('[useIfcCache] Failed to cache model:', err);
      console.error('[useIfcCache] Error stack:', err instanceof Error ? err.stack : 'No stack trace');
      return null;
    }
  }, []);

  return {
    loadFromCache,
    loadFederatedFromCache,
    saveToCache,
    getCached,
    setCached,
  };
}
