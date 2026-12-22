/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { freeWasmInstanceQuietly } from '@ifc-lite/geometry';
import { IfcAPI } from '@ifc-lite/wasm';
import {
  findLenders, installTileClosure, isRecoverableClosureLimitError, TileBlockCache, type Lenders, type TileSource,
} from './sparse-tile-closure.js';
import type { UnboundedPrototypePayload, UnboundedTilePagePayload, UnboundedTilePayload } from './tile-codec.js';
import type { ScanFrame } from './unbounded-scan-protocol.js';
import {
  appendRebasedPages, mergeInstancedBuckets, packFlatPages, protoHashKey, type InstancedBucket,
} from './unbounded-mesher-pack.js';
import { limitOpenings, productBoxes, type Box } from './unbounded-opening-limit.js';

type Point = [number, number, number];
export interface TileFrame extends ScanFrame {
  preamble: Uint8Array;
  planeAngleToRadians: number;
  repMapIds: Uint32Array;
}

export interface TileTask {
  tileId: number;
  productIds: Uint32Array;
  originYup: Point;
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
/** The most products one mesher call takes. */
const MAX_MESH_CALL = 256;
/**
 * When a tile stops trying to cut parts with the openings of their wholes. A
 * part on its own that is beyond a closure limit counts: at first for parts
 * that share such a whole, then for all parts. The last number bounds all
 * failed attempts of a tile, also of batches that only have to be split.
 * Cached tiles keep the result: raise `UNBOUNDED_MANIFEST_VERSION` with every
 * change here.
 */
const SHARED_LENDER_AFTER = 8, ANY_LENDER_AFTER = 32, MAX_FAILED_ATTEMPTS = 256;
const MAX_TILE_BYTES = 32 * 1024 * 1024;

const NO_WHOLES = 'none';
/** Products with the same key inherit the same openings. */
const lenderKey = (lenders: readonly number[] | undefined) => lenders ? lenders.join() : NO_WHOLES;

/** Two parts of a batch that failed: between products that inherit from different wholes, or else in the middle. */
function halves(batch: Uint32Array, lenders: Lenders | undefined): [Uint32Array, Uint32Array] {
  const groups = new Map<string, number[]>();
  for (const id of batch) {
    const key = lenderKey(lenders?.get(id));
    const group = groups.get(key);
    if (group) group.push(id); else groups.set(key, [id]);
  }
  const lists = [...groups.values()], mid = lists.length >>> 1;
  if (mid === 0) return [batch.subarray(0, batch.length >>> 1), batch.subarray(batch.length >>> 1)];
  return [Uint32Array.from(lists.slice(0, mid).flat()), Uint32Array.from(lists.slice(mid).flat())];
}

/** Put products that inherit from the same wholes next to each other. Only an order, so the start of a long list is enough. */
async function groupByLenders(products: Uint32Array, source: TileSource): Promise<Uint32Array> {
  const keys = new Map<number, string>();
  for (let start = 0; start < products.length; start += BATCH_SIZE) {
    const batch = products.subarray(start, start + BATCH_SIZE), lenders = await findLenders(batch, source.lookup);
    for (const id of batch) keys.set(id, lenderKey(lenders.get(id)?.slice(0, 16)));
  }
  const rank = new Map([...new Set(keys.values())].sort().map((key, i) => [key, i]));
  return Uint32Array.from([...products].sort((a, b) => rank.get(keys.get(a)!)! - rank.get(keys.get(b)!)!));
}

/** The meshes are too large for a tile, and openings of wholes have been cut. */
class CutTileTooLargeError extends RangeError {}

/** Produce a self-contained tile, including prototypes even on a cold GPU cache. */
export async function meshSparseTile(
  source: TileSource, frame: TileFrame, task: TileTask, maxBytes = MAX_TILE_BYTES,
): Promise<MeshResult> {
  try {
    return await meshTile(source, frame, task, maxBytes, false);
  } catch (error) {
    if (!(error instanceof CutTileTooLargeError)) throw error;
    // A tile without the openings of the wholes is better than no tile (#14136).
    return meshTile(source, frame, task, maxBytes, true);
  }
}

async function meshTile(
  source: TileSource, frame: TileFrame, task: TileTask, maxBytes: number, skipAll: boolean,
): Promise<MeshResult> {
  const { tileId, productIds, originYup } = task;
  if (productIds.length > 2048) throw new RangeError('IFC product count exceeds tile budget');
  const opaque: UnboundedTilePagePayload[] = [], transparent: UnboundedTilePagePayload[] = [];
  const products: number[] = [], colors: number[] = [], missing: number[] = [], failed: number[] = [];
  const uncut: number[] = [];
  const prototypes: UnboundedPrototypePayload[] = [];
  const hashes: number[] = [];
  const groups = new Map<string, InstancedBucket>();
  const min: Point = [Infinity, Infinity, Infinity], max: Point = [-Infinity, -Infinity, -Infinity];
  let remaining = maxBytes;
  let flatTriangles = 0, instanceCount = 0, missingDependencies = 0;

  /** Add the meshes to the tile. False if they do not fit, and then nothing is added. */
  function collect(out: MeshOutput): boolean {
    let bytes = 0;
    for (const pages of [out.opaquePages, out.transparentPages, out.prototypes]) {
      for (const page of pages) bytes += page.vertices.byteLength + page.indices.byteLength;
    }
    for (const group of out.instancedGroups) bytes += group.instances.byteLength;
    if (bytes > remaining) return false;
    remaining -= bytes;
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
    return true;
  }

  function meshProducts(
    ids: Uint32Array, hosts: Uint32Array, counts: Uint32Array, openings: Uint32Array, known: number[],
  ): MeshOutput {
    return api.meshUnboundedTileSparse(
      ids, frame.lengthScale, ...frame.rtcZup, frame.needsShift, ...originYup,
      hosts, counts, openings, [], [], frame.planeAngleToRadians, frame.repMapIds, known,
    );
  }

  /** Boxes of the uncut shapes. A tile has one origin, so each is needed only once. */
  const boxes = new Map<number, Box | undefined>();
  function boxesOf(ids: Uint32Array): ReadonlyMap<number, Box | undefined> {
    const none = new Uint32Array(), unknown = ids.filter(id => !boxes.has(id));
    for (let start = 0; start < unknown.length; start += MAX_MESH_CALL) {
      const chunk = unknown.subarray(start, start + MAX_MESH_CALL);
      const found = productBoxes(meshProducts(chunk, none, none, none, []));
      for (const id of chunk) boxes.set(id, found.get(id));
    }
    return boxes;
  }

  let cutByWholes = false;
  /**
   * Mesh one batch. Beyond a limit, nothing of it is in the tile. With
   * `skipped`, the openings of the wholes are left out, and what is drawn
   * without them is listed.
   */
  async function meshBatch(batch: Uint32Array, skipped?: Lenders): Promise<'drawn' | 'closure limit' | 'mesh limit'> {
    try {
      const { voids, missingCount } = await installTileClosure(api, source, batch, blockCache, !skipped);
      const cuts = limitOpenings(voids, boxesOf);
      const out = meshProducts(batch, cuts.keys, cuts.counts, cuts.values, hashes);
      // Only what is drawn can lack an opening. Look before `collect`, which renumbers the products in the pages.
      const drawn = skipped && productBoxes(out);
      if (!collect(out)) return 'mesh limit';
      missingDependencies += missingCount;
      uncut.push(...drawn ? batch.filter(id => drawn.has(id) && skipped.get(id)?.length) : cuts.uncut);
      cutByWholes ||= cuts.keys.some((id, i) => cuts.counts[i]! > new Set(voids.own.get(id)).size);
      return 'drawn';
    } catch (err) {
      if (!isRecoverableClosureLimitError(err)) throw err;
      return 'closure limit';
    } finally {
      api.sparseEndTile();
    }
  }
  function tileTooLarge(): never {
    const message = 'IFC tile mesh budget exceeded';
    throw cutByWholes ? new CutTileTooLargeError(message) : new RangeError(message);
  }

  /** Attempts with wholes that failed, and how many of them were for one part on its own. */
  let failedAttempts = 0, failedParts = 0;
  /** What is known about the parts that could only be drawn without their wholes. */
  const sameLenders = new Set<string>(), suspects = new Set<number>();
  let uncutParts = 0;
  /** Whether to leave out the wholes of a product at once. One without a whole has no lenders here, and is never concerned. */
  function skipsWholes(lenders: readonly number[] | undefined): boolean {
    if (!lenders) return false;
    return skipAll || failedAttempts >= MAX_FAILED_ATTEMPTS || failedParts >= ANY_LENDER_AFTER
      || sameLenders.has(lenderKey(lenders))
      || (uncutParts >= SHARED_LENDER_AFTER && lenders.some(whole => suspects.has(whole)));
  }

  async function processBatch(batch: Uint32Array, skipped?: Lenders): Promise<void> {
    if (batch.length === 0) return;
    let lenders: Lenders | undefined;
    if (!skipped && (skipAll || failedAttempts > 0)) {
      const found = lenders = await findLenders(batch, source.lookup);
      const known = new Set(batch.filter(id => skipsWholes(found.get(id))));
      if (known.size) {
        await processBatch(batch.filter(id => known.has(id)), found);
        await processBatch(batch.filter(id => !known.has(id)));
        return;
      }
    }
    const result = await meshBatch(batch, skipped);
    if (result === 'drawn') return;
    if (!skipped) lenders ??= await findLenders(batch, source.lookup);
    if (result === 'mesh limit') {
      // Cuts make meshes larger, so the batch may fit without those of the wholes.
      if (!lenders?.size) tileTooLarge();
      await processBatch(batch, lenders);
      return;
    }
    if (lenders?.size) failedAttempts++;
    if (batch.length > 1) {
      for (const half of halves(batch, lenders)) await processBatch(half, skipped);
      return;
    }
    const id = batch[0]!, wholes = lenders?.get(id);
    if (!wholes) {
      failed.push(id);
      return;
    }
    // A part without the openings of its wholes is better than no part (#14136).
    failedParts++;
    const retry = await meshBatch(batch, lenders);
    if (retry === 'mesh limit') tileTooLarge();
    if (retry === 'closure limit') {
      failed.push(id);
      return;
    }
    uncutParts++;
    sameLenders.add(lenderKey(wholes));
    for (const whole of wholes) suspects.add(whole);
  }

  const api = new IfcAPI();
  const blockCache = new TileBlockCache();
  try {
    api.sparseBegin(frame.preamble, 4 * 1024 * 1024);
    try {
      let rest = productIds, grouped = false;
      while (rest.length) {
        await processBatch(rest.subarray(0, BATCH_SIZE));
        rest = rest.subarray(BATCH_SIZE);
        // Batches with fewer wholes fit more often. A tile without a failed attempt keeps its order.
        if (failedAttempts > 0 && !grouped) {
          grouped = true;
          rest = await groupByLenders(rest, source);
        }
      }
    } finally {
      api.sparseEnd();
    }
  } finally {
    blockCache.clear();
    freeWasmInstanceQuietly(api);
  }
  return {
    missingDependencies, missingProducts: Uint32Array.from(missing), failedProducts: Uint32Array.from(failed),
    tile: {
      tileId, originYup, boundsMin: Number.isFinite(min[0]) ? min : originYup,
      boundsMax: Number.isFinite(max[0]) ? max : originYup,
      productIds: Uint32Array.from(products), productColors: Uint32Array.from(colors),
      opaquePages: packFlatPages(opaque), transparentPages: packFlatPages(transparent),
      prototypes, instancedGroups: mergeInstancedBuckets(groups.values()), flatTriangles, instanceCount,
      uncutProductIds: Uint32Array.from(uncut),
    },
  };
}
