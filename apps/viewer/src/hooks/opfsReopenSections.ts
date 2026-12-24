/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The metadata half of an OPFS instant reopen (`opfsReopen.ts`): decoding
 * `meta.bin` + `source.bin`, and what the decoded sections publish. A snapshot
 * that draws first runs this after its first frame.
 */

import type { GeometryResult } from '@ifc-lite/geometry';
import { extractGeoreferencingOnDemand, type IfcDataStore, type IfcStoreData } from '@ifc-lite/parser';
import type { LoadTrace } from '@ifc-lite/load-trace';
import { importOptionalChunk } from '../lib/chunk-version-skew.js';
import { offersCesium } from '../lib/geo/effective-georef.js';
import { seedSharedMeshedIds } from '../lib/object-count.js';
import { overlayRtcContextForFrame } from '../lib/overlay-parse/rtc-context.js';
import { sourceFlatKey } from './symbolic-parse-cache-keys.js';
import { seedSourceFlat } from './symbolic-source-flat-cache.js';
import { markFlatParse } from './symbolic-parse-outcomes.js';
import { ensureParseFor } from './symbolic-parse-cache.js';
import { defineLazyOnDemandMaps, lazyOnDemandMapsBuilder } from './ifcCacheDecodeStore.js';
import type { OpfsManifestEntry } from '../services/opfs-cache/opfs-format.js';
import { deleteOpfsSnapshotEntry, readOpfsCpuFile, type RetainedOpfsRead } from '../services/opfs-cache/opfs-store.js';
import { decodeOpfsSource } from '../services/opfs-cache/opfs-source-codec.js';
import { restoreInstancedEvidence } from '../services/opfs-cache/opfs-analysis-evidence.js';
import { setOpfsAnalysisBacking } from '../services/opfs-cache/opfs-analysis-backing.js';
import { decodeOpfsMeta, type DecodedOpfsMeta } from '../services/opfs-cache/opfs-meta-codec.js';

export type OpfsSections = DecodedOpfsMeta & { analysis: NonNullable<DecodedOpfsMeta['analysis']> };

/** Decode both metadata sections; null (with a warning) when either is corrupt or incomplete. */
export function decodeOpfsSections(metaBuf: ArrayBuffer, sourceBuf: ArrayBuffer, fileName: string, trace: LoadTrace): OpfsSections | null {
  // The I/O worker already verified the payload checksums off the main thread (`verifyPayload = false`).
  const source = trace.span('cache.sourceDecode', () => decodeOpfsSource(sourceBuf, false));
  if (!source) {
    console.warn(`[OPFS Cache] corrupt source.bin for "${fileName}"; purging and falling back`);
    return null;
  }
  const decoded = trace.span('cache.decode', () => decodeOpfsMeta(metaBuf, source, (storeData: IfcStoreData) => {
    defineLazyOnDemandMaps(storeData, lazyOnDemandMapsBuilder(storeData.entities, storeData.relationships, storeData.entityIndex, trace));
  }, false));
  if (!decoded?.analysis) {
    console.warn(`[OPFS Cache] incomplete meta.bin for "${fileName}"; purging and falling back`);
    return null;
  }
  return { ...decoded, analysis: decoded.analysis };
}

/**
 * Lets go of a stored copy that was not used. A reopen can end before the whole copy was read, without WebGPU for
 * example (#14752): the read then ends on its own while the file loads, and `entry`'s generation is deleted if a part is missing.
 */
export function endUnusedOpfsRead(read: RetainedOpfsRead, entry: OpfsManifestEntry | null): void {
  if (!entry) { read.release(); return; }
  void Promise.all([read.gpu, read.meta, read.source])
    .then((parts) => (parts.includes(null) ? deleteOpfsSnapshotEntry(entry.key, entry.dirName) : undefined))
    .finally(read.release);
}

/** Whether the model offers the World View, which needs CPU meshes. */
export function needsWorldView({ dataStore }: OpfsSections): boolean {
  return offersCesium(extractGeoreferencingOnDemand(dataStore));
}

/** The GPU-only geometry result: no meshes, with the stored totals, evidence and drawn ids. */
export function opfsGeometryResult({ geometry, meshedExpressIds, analysis }: OpfsSections): GeometryResult {
  const result: GeometryResult = {
    meshes: [],
    totalVertices: geometry.totalVertices,
    totalTriangles: geometry.totalTriangles,
    coordinateInfo: geometry.coordinateInfo,
  };
  // Descriptors, not a spread: a spread would build every map here.
  Object.defineProperties(result, Object.getOwnPropertyDescriptors(restoreInstancedEvidence(analysis.instanced)));
  if (meshedExpressIds && meshedExpressIds.length > 0) seedSharedMeshedIds(result, new Set(meshedExpressIds));
  return result;
}

/**
 * Seed the restored store's symbolic flat before readers can see it and start a
 * worker parse. Returns what to run once the store is published.
 */
export function seedOpfsSymbolicFlat({ dataStore, geometry, symbolicFlat, symbolicFlatComplete }: OpfsSections): () => void {
  const key = symbolicFlat && sourceFlatKey(dataStore, overlayRtcContextForFrame(geometry.coordinateInfo.wasmRtcFrame));
  if (!symbolicFlat || !key) return () => {};
  if (symbolicFlatComplete) markFlatParse(symbolicFlat, { kind: 'success' });
  seedSourceFlat(key, symbolicFlat);
  return () => { void Promise.allSettled(ensureParseFor([dataStore])); };
}

/** Back the store's analysis with the stored evidence, and its CPU meshes with `cpu.bin` on demand. */
export function backOpfsAnalysis(dataStore: IfcDataStore, { analysis, geometry }: OpfsSections, entry: OpfsManifestEntry): void {
  setOpfsAnalysisBacking(dataStore, {
    flatEvidence: analysis.flat,
    coordinateInfo: geometry.coordinateInfo,
    async readMeshes() {
      const codec = await importOptionalChunk(() => import('../services/opfs-cache/opfs-cpu-geometry.js'), error => {
        console.warn('[OPFS Cache] CPU geometry reader unavailable:', error);
      });
      if (!codec) throw new Error('The cached CPU geometry reader is unavailable.');
      try {
        const buffer = await readOpfsCpuFile(entry);
        if (!buffer) throw new Error('Missing or corrupt CPU geometry frame');
        return await codec.decodeOpfsCpuGeometry(buffer, geometry.meshCount);
      } catch (error) {
        await deleteOpfsSnapshotEntry(entry.key, entry.dirName);
        throw new Error('The cached CPU geometry could not be restored. Reopen the IFC to rebuild it.', { cause: error });
      }
    },
  });
}
