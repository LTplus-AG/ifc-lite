/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Coordinate transform utilities and batch-conversion helpers.
 *
 * Pure functions that convert WASM mesh/instanced-geometry collections
 * into plain MeshData arrays, compute streaming batch sizes, and merge
 * building rotation into coordinate info.
 */

import { freeWasmInstanceQuietly } from './wasm-instance-free.js';
import type { MeshData, CoordinateInfo } from './types.js';
import type { DynamicBatchConfig } from './index.js';
import { extractGeometryFingerprints } from './geometry-fingerprints.js';
import { readWasmMeshData, type ReadWasmMeshOptions } from './wasm-mesh-reader.js';

// ── Batch-size heuristics ──

/**
 * Return a fixed or heuristic batch size for streaming, given the file
 * buffer and the caller-supplied config.
 */
export function getStreamingBatchSize(
  buffer: Uint8Array,
  batchConfig: number | DynamicBatchConfig,
): number {
  if (typeof batchConfig === 'number') {
    return batchConfig;
  }

  const fileSizeMB = batchConfig.fileSizeMB
    ? batchConfig.fileSizeMB
    : buffer.length / (1024 * 1024);

  return fileSizeMB < 10 ? 100
    : fileSizeMB < 50 ? 200
    : fileSizeMB < 100 ? 300
    : fileSizeMB < 300 ? 500
    : fileSizeMB < 500 ? 1500
    : 3000;
}

// ── WASM collection → MeshData[] conversion ──

/**
 * Convert a WASM MeshCollection into a plain MeshData array, freeing
 * each mesh and the collection itself.
 */
export function convertMeshCollectionToBatch(
  collection: import('@ifc-lite/wasm').MeshCollection,
): MeshData[] {
  const batch: MeshData[] = [];
  let converted = false;

  try {
    // Per-entity geometry hashes + world boxes — only populated when hashing
    // was enabled via `IfcAPI.setComputeGeometryHashes` (#924 / #1891).
    const geometryFingerprints = extractGeometryFingerprints(collection);
    const hasFingerprints = geometryFingerprints.size > 0;
    const readOpts: ReadWasmMeshOptions = { fingerprint: undefined };

    const count = collection.length;
    for (let i = 0; i < count; i++) {
      const mesh = collection.get(i);
      if (!mesh) continue;

      let read = false;
      try {
        readOpts.fingerprint = hasFingerprints ? geometryFingerprints.get(mesh.expressId) : undefined;
        const { meshData } = readWasmMeshData(mesh, readOpts);
        batch.push(meshData);
        read = true;
      } finally {
        if (read) mesh.free();
        else freeWasmInstanceQuietly(mesh);
      }
    }
    converted = true;
  } finally {
    if (converted) collection.free();
    else freeWasmInstanceQuietly(collection);
  }

  return batch;
}

// ── Coordinate-info helpers ──

/**
 * Merge an optional building rotation value into a CoordinateInfo object.
 */
export function withBuildingRotation(
  coordinateInfo: CoordinateInfo,
  buildingRotation?: number,
): CoordinateInfo {
  return buildingRotation !== undefined
    ? { ...coordinateInfo, buildingRotation }
    : coordinateInfo;
}
