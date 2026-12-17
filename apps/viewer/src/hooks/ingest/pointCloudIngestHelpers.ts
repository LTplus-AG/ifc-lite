/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Helper builders, diagnostics, classification histogram tracking, and
 * rollback cleanup extracted from `pointCloudIngest.ts`.
 */

import type { Renderer } from '@ifc-lite/renderer';
import {
  accumulateClassificationCounts,
  classificationCountEntries,
  createClassificationCounts,
  type DecodedPointChunk,
} from '@ifc-lite/pointcloud';
import type { CoordinateInfo, GeometryResult, PointCloudAsset } from '@ifc-lite/geometry';
import { createSyntheticDataStore, type IfcDataStore } from '@ifc-lite/parser';
import { createCoordinateInfo } from '../../utils/localParsingUtils.js';
import { unregisterPointCloudAlignment } from './pointCloudAlignment.js';
import { removePointCloudScanCache } from './pointCloudScanCache.js';
import type { PointCloudFormat } from './pointCloudFormat.js';

export type PointCloudStreamAssetHandle = ReturnType<Renderer['beginPointCloudStream']>;

/**
 * Synthetic IfcDataStore for a point-cloud-only model. Picking a point sets
 * the synthetic expressId as the selected entity, which then runs through the
 * regular property/hover/properties-panel pipeline. That pipeline calls
 * `entities.getTypeName / getName / getGlobalId` and `properties.getForEntity`
 * — `createSyntheticDataStore` builds a real single-row entity table (plus the
 * lazy `getEntity` / `getProperties` accessors) so every member of the
 * `IfcDataStore` contract is present and compiler-enforced — no `as unknown as`
 * shims that silently drop an accessor and crash picking at runtime (#1004).
 *
 * `IfcGeographicElement` is the closest IFC4 entity for a real-world scan; the
 * entity table derives its enum (58) from the type name itself.
 */
export function createPointCloudDataStore(
  fileSize: number,
  expressId: number,
  fileName: string,
): IfcDataStore {
  return createSyntheticDataStore({
    schemaVersion: 'IFC4',
    fileSize,
    entityCount: 1,
    entities: [{
      expressId,
      type: 'IfcGeographicElement',
      globalId: `pointcloud-${expressId}`,
      name: fileName,
      hasGeometry: true,
    }],
  });
}

/**
 * Build a minimal GeometryResult that satisfies the model registry.
 * The actual point data is on the GPU, not in memory.
 */
export function createPointCloudGeometryResult(expressId: number): GeometryResult {
  const coordinateInfo: CoordinateInfo = createCoordinateInfo({
    min: { x: 0, y: 0, z: 0 },
    max: { x: 0, y: 0, z: 0 },
  });
  // Synthetic pointcloud descriptor. `finalizeModel` folds `idOffset` into
  // every entry's `expressId`, and `bindPointCloudIdentity` then relabels the
  // renderer asset with it (#6887); without an entry here streamed assets
  // keep their local synthetic id and pick collisions appear once a second
  // model is added.
  const pointClouds: PointCloudAsset[] = [{
    expressId,
    ifcType: 'IfcGeographicElement',
    chunk: {
      // Empty placeholder — actual point data is GPU-resident, never
      // re-uploaded from JS.
      positions: new Float32Array(0),
      pointCount: 0,
      bbox: { min: [0, 0, 0], max: [0, 0, 0] },
    },
  }];
  return {
    meshes: [],
    pointClouds,
    totalVertices: 0,
    totalTriangles: 0,
    coordinateInfo,
  };
}

/**
 * Counter shared across all in-flight ingests. We log up to
 * `DEBUG_CLASS_LOG_LIMIT` chunks total per page session — enough to
 * see whether the first scan's classifications are reaching the
 * renderer without spamming the console for users with many files.
 *
 * Reset to zero on a hot module reload (HMR re-evaluates the module),
 * so the dev workflow is "load file → see ≤ 3 chunk diagnostics".
 */
const DEBUG_CLASS_LOG_LIMIT = 3;
let debugClassChunkLogs = 0;

/**
 * Log presence + 32-bin histogram of the chunk's classification IDs for the
 * first few chunks of a session. Used to debug "classification colour mode
 * shows everything as unclassified".
 */
export function maybeLogChunkClassHistogram(
  fileName: string,
  format: PointCloudFormat,
  chunk: DecodedPointChunk,
): void {
  if (debugClassChunkLogs >= DEBUG_CLASS_LOG_LIMIT) return;
  debugClassChunkLogs++;

  const classes = chunk.classifications;
  if (!classes) {
    // E57 has no standard classification field per ASTM E2807, so
    // most scans (Faro Focus, Leica BLK, Trimble) won't carry one.
    // A non-standard `classification` prototype field IS now read
    // when present; absence here means the file genuinely doesn't
    // include per-point class IDs.
    const hint = format === 'e57'
      ? ' (E57 spec doesn\'t define classification — file must be from CloudCompare or a custom LIDAR pipeline to have it)'
      : ' (decoder didn\'t emit any per-point class IDs)';
    console.log(
      `[pointcloud-debug] ${format} ${fileName} chunk #${debugClassChunkLogs}: `
      + `pointCount=${chunk.pointCount} classifications=undefined${hint}`,
    );
    return;
  }
  // 32-wide histogram (covers the ASPRS LAS 1.4 standard range).
  // Anything past 31 lands in `overflow` so misclassified high
  // values still surface.
  const hist = new Uint32Array(32);
  let overflow = 0;
  const sample: number[] = [];
  const n = Math.min(classes.length, chunk.pointCount);
  for (let i = 0; i < n; i++) {
    const c = classes[i];
    if (c < 32) hist[c]++;
    else overflow++;
    if (sample.length < 8) sample.push(c);
  }
  const nonZero: string[] = [];
  for (let c = 0; c < 32; c++) {
    if (hist[c] > 0) nonZero.push(`${c}=${hist[c]}`);
  }
  if (overflow > 0) nonZero.push(`>31:${overflow}`);
  console.log(
    `[pointcloud-debug] ${format} ${fileName} chunk #${debugClassChunkLogs}: `
    + `pointCount=${chunk.pointCount} classes.length=${classes.length} `
    + `first8=[${sample.join(',')}] hist={${nonZero.join(', ')}}`,
  );
}

const CHUNKS_PER_COUNTS_PUSH = 8;

export interface PointCloudClassCountsTracker {
  recordChunk(chunk: DecodedPointChunk): void;
  flush(): void;
}

/**
 * Running per-class histogram, pushed to the caller periodically so
 * the classes checklist populates while a large scan is still
 * streaming (#1783). Every 8 chunks ≈ every 1.6M points at the
 * default 200k chunk size — frequent enough to feel live, rare
 * enough not to spam store updates.
 */
export function createPointCloudClassCountsTracker(
  hasConsumer: () => boolean,
  emitClassCounts: (counts: Record<number, number> | null) => void,
): PointCloudClassCountsTracker {
  const classCounts = createClassificationCounts();
  let sawClassifications = false;
  let chunksSinceCountsPush = 0;

  const flush = () => {
    if (!hasConsumer()) return;
    // A classification-free stream reports null, as documented on the
    // option — the store treats that as "drop this asset's histogram",
    // which is a no-op when nothing was ever recorded.
    if (!sawClassifications) {
      emitClassCounts(null);
      return;
    }
    const counts: Record<number, number> = {};
    for (const { classId, count } of classificationCountEntries(classCounts)) {
      counts[classId] = count;
    }
    emitClassCounts(counts);
  };

  return {
    recordChunk(chunk: DecodedPointChunk) {
      // Classification histogram — the axis swap doesn't touch the
      // classifications buffer, so accumulate from the source chunk.
      sawClassifications = accumulateClassificationCounts(classCounts, chunk) || sawClassifications;
      if (++chunksSinceCountsPush >= CHUNKS_PER_COUNTS_PUSH) {
        chunksSinceCountsPush = 0;
        flush();
      }
    },
    flush,
  };
}

/**
 * Roll back renderer asset, optional class histogram, alignment registry,
 * scan cache, and asset count delta after a failed ingest or setup throw.
 */
export function cleanupPointCloudIngest(
  renderer: Renderer,
  handle: PointCloudStreamAssetHandle,
  onCountChange: (delta: number) => void,
  clearClassCounts?: () => void,
): void {
  renderer.removePointCloudAsset(handle);
  clearClassCounts?.();
  unregisterPointCloudAlignment(handle.id);
  removePointCloudScanCache(handle.id);
  onCountChange(-1);
}
