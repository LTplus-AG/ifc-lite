/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { freeWasmInstanceQuietly } from '@ifc-lite/geometry';
import { IfcAPI } from '@ifc-lite/wasm';
import { installTileClosure, isRecoverableClosureLimitError, TileBlockCache, type TileSource } from './sparse-tile-closure.js';
import type { UnboundedPrototypePayload, UnboundedTilePagePayload, UnboundedTilePayload } from './tile-codec.js';
import { groupByUnits, type ProjectUnitClasses, type UnitScales } from './project-unit-classes.js';
import type { ScanFrame } from './unbounded-scan-protocol.js';
import {
  appendRebasedPages, mergeInstancedBuckets, packFlatPages, protoHashKey, type InstancedBucket,
} from './unbounded-mesher-pack.js';

type Point = [number, number, number];
export interface TileFrame extends ScanFrame {
  preamble: Uint8Array;
  planeAngleToRadians: number;
  repMapIds: Uint32Array;
  /** Without it, every element is in the units of the frame. */
  projectUnits?: ProjectUnitClasses;
}

export interface TileTask {
  tileId: number;
  productIds: Uint32Array;
  originYup: Point;
  /** The scanner could only supply provisional bounds for this tile or preview. */
  discoverOrigin?: boolean;
}

interface MeshOutput {
  opaquePages: UnboundedTilePagePayload[];
  transparentPages: UnboundedTilePagePayload[];
  productIds: Uint32Array;
  productColors: Uint32Array;
  missingProductIds: Uint32Array;
  failedProductIds: Uint32Array;
  prototypes: UnboundedPrototypePayload[];
  instancedGroups: Array<Omit<InstancedBucket, 'chunks'> & { instances: Uint8Array }>;
  flatTriangles: number;
  instanceCount: number;
  hasBounds: boolean;
  bounds: Float64Array;
}

export interface MeshResult {
  tile: UnboundedTilePayload;
  missingDependencies: number;
  missingProducts: Uint32Array;
  failedProducts: Uint32Array;
}

const BATCH_SIZE = 32;
const MAX_TILE_BYTES = 32 * 1024 * 1024;
// Both halves around a tile centre must fit the renderer's MAX_RTE_LOCAL_METRES.
const MAX_TILE_SPAN_METRES = 2 * 8192;

/** Produce a self-contained tile, including prototypes even on a cold GPU cache. */
export async function meshSparseTile(source: TileSource, frame: TileFrame, task: TileTask): Promise<MeshResult> {
  const first = await meshAtOrigin(source, frame, task);
  if (!Array.isArray(first)) return first;
  // The first pass returned only a centre. Rebuild from source, never translate
  // already rounded f32 vertices or instance rows. Only this pass can be cached.
  return meshAtOrigin(source, frame, { ...task, originYup: first, discoverOrigin: false });
}

async function meshAtOrigin(source: TileSource, frame: TileFrame, task: TileTask & { discoverOrigin: false }): Promise<MeshResult>;
async function meshAtOrigin(source: TileSource, frame: TileFrame, task: TileTask): Promise<MeshResult | Point>;
async function meshAtOrigin(source: TileSource, frame: TileFrame, task: TileTask): Promise<MeshResult | Point> {
  const { tileId, productIds, originYup } = task;
  if (productIds.length > 2048) throw new RangeError('IFC product count exceeds tile budget');
  const opaque: UnboundedTilePagePayload[] = [], transparent: UnboundedTilePagePayload[] = [];
  const products: number[] = [], colors: number[] = [], missing: number[] = [], failed: number[] = [];
  const prototypes: UnboundedPrototypePayload[] = [];
  const hashes: number[] = [];
  const groups = new Map<string, InstancedBucket>();
  const min: Point = [Infinity, Infinity, Infinity], max: Point = [-Infinity, -Infinity, -Infinity];
  let remaining = MAX_TILE_BYTES;
  let flatTriangles = 0, instanceCount = 0, missingDependencies = 0;

  function collect(out: MeshOutput) {
    for (const pages of [out.opaquePages, out.transparentPages, out.prototypes]) {
      for (const page of pages) remaining -= page.vertices.byteLength + page.indices.byteLength;
    }
    for (const group of out.instancedGroups) remaining -= group.instances.byteLength;
    if (remaining < 0) throw new RangeError('IFC tile mesh budget exceeded');
    appendRebasedPages(out.opaquePages, products.length, opaque);
    appendRebasedPages(out.transparentPages, products.length, transparent);
    for (const id of out.productIds) products.push(id);
    for (const color of out.productColors) colors.push(color);
    missing.push(...out.missingProductIds);
    failed.push(...out.failedProductIds);
    for (const prototype of out.prototypes) {
      hashes.push(prototype.hashLo, prototype.hashHi);
      prototypes.push(prototype);
    }
    for (const { repMapId, hashLo, hashHi, instances } of out.instancedGroups) {
      const key = repMapId + '/' + protoHashKey(hashLo, hashHi);
      const bucket = groups.get(key);
      if (bucket) bucket.chunks.push(instances);
      else groups.set(key, { repMapId, hashLo, hashHi, chunks: [instances] });
    }
    if (out.hasBounds) {
      for (let axis = 0; axis < 3; axis++) {
        min[axis] = Math.min(min[axis]!, out.bounds[axis]!);
        max[axis] = Math.max(max[axis]!, out.bounds[axis + 3]!);
      }
    }
    flatTriangles += out.flatTriangles;
    instanceCount += out.instanceCount;
  }

  async function processBatch(batch: Uint32Array, units: UnitScales): Promise<void> {
    if (batch.length === 0) return;
    try {
      const { voids, missingCount } = await installTileClosure(api, source, batch, blockCache);
      missingDependencies += missingCount;
      collect(api.meshUnboundedTileSparse(
        batch, units.lengthScale, ...frame.rtcZup, frame.needsShift, ...originYup,
        voids.keys, voids.counts, voids.values, [], [], units.planeAngleToRadians, frame.repMapIds, hashes,
      ));
    } catch (err) {
      if (!isRecoverableClosureLimitError(err)) throw err;
      if (batch.length === 1) {
        failed.push(batch[0]!);
        return;
      }
      api.sparseEndTile();
      const mid = batch.length >>> 1;
      await processBatch(batch.subarray(0, mid), units);
      await processBatch(batch.subarray(mid), units);
    } finally {
      api.sparseEndTile();
    }
  }

  const api = new IfcAPI();
  const blockCache = new TileBlockCache();
  try {
    api.sparseBegin(frame.preamble, 4 * 1024 * 1024);
    try {
      for (const group of groupByUnits(productIds, frame)) {
        for (let start = 0; start < group.productIds.length; start += BATCH_SIZE) {
          await processBatch(group.productIds.subarray(start, start + BATCH_SIZE), group);
        }
      }
    } finally {
      api.sparseEnd();
    }
  } finally {
    blockCache.clear();
    freeWasmInstanceQuietly(api);
  }
  if (task.discoverOrigin && (flatTriangles || instanceCount) && Number.isFinite(min[0])) {
    // Products without positions share a tile in file order. Use the existing
    // split path if they need different anchors. A preview has no parts.
    if (tileId && productIds.length > 1 && min.some((lo, i) => max[i]! - lo > MAX_TILE_SPAN_METRES)) {
      throw new RangeError('IFC tile mesh budget exceeded');
    }
    const middle: Point = [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
    // Preview bounds commonly already give a useful origin inside the model.
    const needsOrigin = tileId === 0
      ? originYup.some((x, i) => x < min[i]! || x > max[i]!)
      : middle.some((x, i) => x !== originYup[i]);
    if (needsOrigin) return middle;
  }
  return {
    missingDependencies, missingProducts: Uint32Array.from(missing), failedProducts: Uint32Array.from(failed),
    tile: {
      tileId, originYup, boundsMin: Number.isFinite(min[0]) ? min : originYup,
      boundsMax: Number.isFinite(max[0]) ? max : originYup,
      productIds: Uint32Array.from(products), productColors: Uint32Array.from(colors),
      opaquePages: packFlatPages(opaque), transparentPages: packFlatPages(transparent),
      prototypes, instancedGroups: mergeInstancedBuckets(groups.values()), flatTriangles, instanceCount,
    },
  };
}
