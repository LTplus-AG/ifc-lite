/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Off-path OPFS snapshot writer for primary cold loads.
 *
 * Runs strictly AFTER the scene is interactive and settled (`afterModelSettled`
 * + `idlePeriod`), packing:
 *  - `gpu.bin`: merged flat batches + trimmed 12-byte compact GPU pages (with
 *    retained LOD1 parts) + instanced shards + camera fit + TypeHiddenIndex
 *  - `meta.bin`: zero-copy aligned columnar store + O(1) CSR byType index +
 *    spatial hierarchy + cached georef facts + symbolic overlay + meshed IDs
 *  - `source.bin`: raw bytes (<= 8 MiB) or 64 KiB deflated `BlockStore` blocks
 *
 * Cold-open time is unaffected because nothing runs before settle.
 */

import { encodeSceneSnapshotInSlices, sceneSnapshotPolicyCompatible } from '@ifc-lite/renderer/core';
import { yieldToTask } from '@ifc-lite/data';
import {
  compressSourceInPlace,
  extractGeoreferencingOnDemand,
  extractLengthUnitScale,
  type IfcDataStore,
  type IfcSourceTransfer,
} from '@ifc-lite/parser';
import { importOptionalChunk } from '../lib/chunk-version-skew.js';
import { offersCesium } from '../lib/geo/effective-georef.js';
import { decodeInstancedShard, type CoordinateInfo, type MeshData, type TessellationQuality } from '@ifc-lite/geometry';
import type { LoadTrace } from '@ifc-lite/load-trace';
import { afterModelSettled } from '../lib/perf/afterLoad.js';
import { idlePeriod } from '../lib/perf/afterLoadIdle.js';
import { compressInWorker } from '../lib/source-compaction/source-compaction.js';
import { TypeHiddenIndex } from '../components/viewer/type-hidden-index.js';
import { overlayRtcContextFor } from '../lib/overlay-parse/rtc-context.js';
import { getWholeSourceForWorker, parseSymbolicFlatWithOutcome } from '../lib/overlay-parse/index.js';
import type { FlatSymbolic } from '../lib/overlay-parse/symbolic-flat.js';
import { hasSymbolicOwners } from './symbolic-parse-source-key.js';
import { flatParseCompletion, markFlatParse } from './symbolic-parse-outcomes.js';
import { sourceFlatKey, sourceSpatialDigest } from './symbolic-parse-cache-keys.js';
import { peekSourceFlat, seedSourceFlat } from './symbolic-source-flat-cache.js';
import { getGlobalRenderer } from '../lib/renderer-ref.js';
import { useViewerStore } from '../store/index.js';
import { SNAPSHOT_CAPTURE_MAX_BYTES } from './coldSceneCapture.js';
import type { CapturedScene, SnapshotWriteOutcome } from './sceneSnapshotWrite.js';
import { buildOpfsOptionsKey } from './geometryCacheKey.js';
import { computeHeadHash } from '../services/opfs-cache/opfs-format.js';
import { encodeOpfsGpuSnapshot, packCompactPages } from '../services/opfs-cache/opfs-gpu-codec.js';
import { encodeOpfsMeta } from '../services/opfs-cache/opfs-meta-codec.js';
import { encodeOpfsSource, OPFS_RAW_SOURCE_MAX_BYTES, storeReadableAtReopen } from '../services/opfs-cache/opfs-source-codec.js';
import { encodeOpfsCpuGeometry } from '../services/opfs-cache/opfs-cpu-geometry.js';
import type { InstancedEvidence } from '../services/opfs-cache/opfs-analysis-evidence.js';
import { writeOpfsSnapshotEntry } from '../services/opfs-cache/opfs-store.js';

const SLICE_IDLE_TIMEOUT_MS = 500;
const pageHidden = (): boolean => typeof document !== 'undefined' && document.visibilityState === 'hidden';
const sliceGap = (): Promise<void> => (pageHidden() ? yieldToTask() : idlePeriod(SLICE_IDLE_TIMEOUT_MS));

export interface WriteOpfsColdSnapshotParams {
  captured: CapturedScene;
  cacheKey: string;
  sampledFingerprint: string;
  file: File;
  headBuf: ArrayBuffer;
  modelId: string;
  dataStore: IfcDataStore;
  allMeshes: readonly MeshData[];
  totalVertices: number;
  totalTriangles: number;
  coordinateInfo: CoordinateInfo;
  maxExpressId: number;
  instancedShards: readonly ArrayBuffer[];
  instancedEvidence: InstancedEvidence;
  placementIdentity: Promise<string | undefined>;
  mergeLayers: boolean;
  skipSmallCuts: boolean;
  tessellationTier: TessellationQuality | undefined;
  compact: boolean;
  isStale: () => boolean;
  trace: LoadTrace;
}

function collectMeshedIdArray(
  allMeshes: readonly MeshData[],
  batches: readonly { expressIds: ArrayLike<number> }[],
  compactPages: readonly { expressIds: ArrayLike<number> }[],
  shards: readonly ArrayBuffer[],
): Uint32Array {
  const ids = new Set<number>();
  for (let i = 0; i < allMeshes.length; i++) ids.add(allMeshes[i].expressId);
  for (let b = 0; b < batches.length; b++) {
    const batchIds = batches[b].expressIds;
    for (let i = 0; i < batchIds.length; i++) ids.add(batchIds[i]);
  }
  for (let p = 0; p < compactPages.length; p++) {
    const pageIds = compactPages[p].expressIds;
    for (let i = 0; i < pageIds.length; i++) ids.add(pageIds[i]);
  }
  for (const buf of shards) {
    try {
      const decoded = decodeInstancedShard(buf);
      for (let i = 0; i < decoded.instances.length; i++) {
        ids.add(decoded.instances[i].entityId);
      }
    } catch {
      // swallow-ok: skip unreadable shard while gathering meshed-id summary
    }
  }
  const out = new Uint32Array(ids.size);
  let w = 0;
  for (const id of ids) out[w++] = id;
  return out;
}

async function resolveSymbolicFlatForSnapshot(dataStore: IfcDataStore): Promise<FlatSymbolic | undefined> {
  if (!dataStore.source || dataStore.source.byteLength === 0 || !hasSymbolicOwners(dataStore)) return undefined;
  const rtc = overlayRtcContextFor(dataStore);
  if (rtc.mode === 'pending') return undefined;
  const key = sourceFlatKey(dataStore, rtc);
  if (key) {
    const existing = peekSourceFlat(key);
    if (existing) return flatParseCompletion(existing).kind === 'success' ? existing : undefined;
  }
  try {
    const parsed = await parseSymbolicFlatWithOutcome(getWholeSourceForWorker({ source: dataStore.source }), false, 'overlay', rtc.frame);
    if (parsed.kind === 'success') {
      const flat = markFlatParse(parsed.flat, { kind: 'success' });
      if (key) seedSourceFlat(key, flat);
      return flat;
    }
  } catch (err) {
    console.warn('[OPFS Cache] symbolic overlay capture skipped:', err);
  }
  return undefined;
}

/** Schedule and execute the off-path OPFS snapshot write for a settled cold load. */
export async function writeOpfsColdSnapshot(params: WriteOpfsColdSnapshotParams): Promise<SnapshotWriteOutcome> {
  const {
    instancedEvidence, captured, cacheKey, sampledFingerprint, file, headBuf, modelId,
    dataStore, allMeshes, totalVertices, totalTriangles, coordinateInfo, maxExpressId,
    instancedShards, placementIdentity, mergeLayers, skipSmallCuts, tessellationTier, compact,
    isStale, trace,
  } = params;

  const meshCount = allMeshes.length;
  const span = trace.begin('cache.writeSceneSnapshot', { batches: captured.snapshot.batches.length, storage: 'opfs' });
  let ended: SnapshotWriteOutcome | null = null;
  const finish = (outcome: SnapshotWriteOutcome, attrs: Record<string, number | string> = {}) => {
    if (ended) return ended;
    ended = outcome;
    trace.end(span, { outcome, storage: 'opfs', ...attrs });
    return outcome;
  };
  const gone = () => isStale() || captured.loadFailed();

  const write = async (signal: AbortSignal): Promise<SnapshotWriteOutcome> => {
    if (signal.aborted || gone()) return finish('abandoned', { reason: 'superseded' });
    if (!sceneSnapshotPolicyCompatible(captured.snapshot.policy, captured.policyNow())) return finish('policy-changed');
    const changed = captured.changedSince();
    if (changed) return finish('scene-changed', { reason: changed });

    const georeferencing = extractGeoreferencingOnDemand(dataStore);
    if (offersCesium(georeferencing)) return finish('refused', { reason: 'world-view-needs-meshes' });
    if (georeferencing) dataStore.georeferencing = georeferencing;

    const t0 = performance.now();
    const renderer = getGlobalRenderer();
    const compactSource = renderer?.getScene().compactSnapshotSource?.() ?? null;
    const compactPages = compactSource ? packCompactPages(compactSource) : [];
    if (compactPages === null || (compactPages.length === 0 && captured.snapshot.paged.length > 0)) {
      return finish('failed', { reason: 'compact-pack-failed' });
    }
    if (signal.aborted || gone()) return finish('abandoned', { reason: 'superseded' });

    const meshTypeIndex = TypeHiddenIndex.metadataOf(allMeshes.length > 0 ? allMeshes : captured.sources);
    const fullSnapshot = {
      ...captured.snapshot,
      ...(compactPages.length > 0 ? { compactPages } : {}),
      hostData: { ...captured.fit, shards: null, typeIndex: meshTypeIndex },
    };

    const snapBlob = await encodeSceneSnapshotInSlices(fullSnapshot, sliceGap);
    if (signal.aborted || gone()) return finish('abandoned', { reason: 'superseded' });
    const snapBytes = new Uint8Array(await snapBlob.arrayBuffer());
    if (snapBytes.byteLength > SNAPSHOT_CAPTURE_MAX_BYTES * 4) {
      return finish('refused', { reason: 'over-cap', bytes: snapBytes.byteLength });
    }
    const gpuBuffer = encodeOpfsGpuSnapshot(captured.key, snapBytes, instancedShards);

    await sliceGap();
    if (signal.aborted || gone()) return finish('abandoned', { reason: 'superseded' });

    // Precompute georef metadata, georef doctor facts, and symbolic overlays while source is still uncompressed!
    if (dataStore.lengthUnitScale === undefined && dataStore.source?.length && dataStore.entityIndex) {
      dataStore.lengthUnitScale = extractLengthUnitScale(dataStore.source, dataStore.entityIndex);
    }
    let georefFacts: import('@ifc-lite/sdk/georef-doctor').GeorefFacts | null | undefined;
    if (dataStore.georeferencing?.hasGeoreference) {
      try {
        const georefModule = await importOptionalChunk(() => import('../lib/geo/georef-diagnosis.js'), error => {
          console.warn('[OPFS Cache] georef facts capture skipped:', error);
        });
        georefFacts = georefModule?.getOrCollectGeorefFacts(dataStore);
      } catch (err) {
        console.warn('[OPFS Cache] georef facts capture skipped:', err);
      }
    }
    const symbolicFlat = await resolveSymbolicFlatForSnapshot(dataStore);
    if (signal.aborted || gone()) return finish('abandoned', { reason: 'superseded' });

    const contentKey = dataStore.source.contentKey ?? undefined;
    let sourceTransfer: IfcSourceTransfer = dataStore.source.toTransferable();
    if (sourceTransfer.kind === 'contiguous' && sourceTransfer.bytes.byteLength > OPFS_RAW_SOURCE_MAX_BYTES) {
      const compressed = await compressInWorker(sourceTransfer.bytes);
      if (signal.aborted || gone()) return finish('abandoned', { reason: 'superseded' });
      try {
        compressSourceInPlace(dataStore.source, compressed);
      } catch {
        // swallow-ok: live store may already have compacted concurrently
      }
      sourceTransfer = {
        kind: 'blocked',
        blocks: compressed.blocks,
        index: compressed.index,
        storedMask: compressed.storedMask,
        blockSize: compressed.blockSize,
        totalLength: compressed.totalLength,
        contentKey: contentKey ?? `${file.size.toString(16)}-${sampledFingerprint}`,
      };
    }
    if (sourceTransfer.kind === 'blocked') {
      // The storey lists the reopening render builds read each storey's own record.
      // @raw-entity-enumeration-ok the snapshot stores the immutable source, not the live session's edits
      const storeys = [...dataStore.spatialHierarchy?.byStorey.keys() ?? []].flatMap((id) => dataStore.entityIndex.byId.get(id) ?? []);
      sourceTransfer = storeReadableAtReopen(sourceTransfer, storeys, (start, end) => dataStore.source.slice(start, end));
    }
    const sourceBuffer = encodeOpfsSource(sourceTransfer);

    await sliceGap();
    if (signal.aborted || gone()) return finish('abandoned', { reason: 'superseded' });

    const meshedExpressIds = collectMeshedIdArray(allMeshes, captured.snapshot.batches, compactPages, instancedShards);
    const metaBuffer = encodeOpfsMeta(
      dataStore,
      { totalVertices, totalTriangles, meshCount, maxExpressId, coordinateInfo },
      {
        meshedExpressIds,
        analysis: { meshes: allMeshes, instanced: instancedEvidence },
        ...(georefFacts !== undefined ? { georefFacts } : {}),
        ...(symbolicFlat ? { symbolicFlat, symbolicFlatComplete: true as const } : {}),
        spatialDigest: sourceSpatialDigest(dataStore, useViewerStore.getState().mutationVersion),
      },
    );

    await sliceGap();
    if (signal.aborted || gone()) return finish('abandoned', { reason: 'superseded' });
    const cpuBuffer = await encodeOpfsCpuGeometry(allMeshes, coordinateInfo);
    const fullSourceHash = await placementIdentity;
    if (signal.aborted || gone()) return finish('abandoned', { reason: 'superseded' });
    const changedAfter = captured.changedSince();
    if (changedAfter) return finish('scene-changed', { reason: changedAfter });

    const totalBytes = gpuBuffer.byteLength + metaBuffer.byteLength + sourceBuffer.byteLength + cpuBuffer.byteLength;
    const stored = await writeOpfsSnapshotEntry({
      key: cacheKey,
      optionsKey: buildOpfsOptionsKey({ mergeLayers, skipSmallCuts, tessellationTier, compact }),
      fileName: file.name,
      fileSize: file.size,
      lastModified: file.lastModified,
      headHash: computeHeadHash(headBuf),
      sampledFingerprint,
      fullSourceHash,
      sourceContentKey: contentKey,
      sceneSnapshotKey: captured.key,
      worldView: false, // refused above otherwise
      gpuBuffer,
      metaBuffer,
      sourceBuffer,
      cpuBuffer,
    });

    const encodeMs = Math.round(performance.now() - t0);
    return finish(stored ? 'written' : 'refused', { bytes: totalBytes, encodeMs });
  };

  const failed = (err: unknown): SnapshotWriteOutcome => {
    console.warn('[OPFS Cache] Cold snapshot write failed:', err);
    return finish('failed');
  };
  try {
    const job = afterModelSettled({ job: 'snapshot-write', modelId, store: dataStore }, (signal) =>
      write(signal).catch((err: unknown) => signal.aborted || gone() ? finish('abandoned', { reason: 'superseded' }) : failed(err)));

    const outcome = await job.result;
    return outcome ?? finish('abandoned', { reason: 'model-removed' });
  } catch (err) {
    return failed(err);
  }
}
