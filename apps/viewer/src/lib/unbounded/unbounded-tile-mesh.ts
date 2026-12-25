/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the answer of the mesher for one tile means. */

import { UNBOUNDED_INSTANCE_STRIDE } from '@ifc-lite/renderer/unbounded';
import type { UnboundedTilePayload } from './tile-codec.js';
import type { EncodedTile } from './unbounded-mesher-pool.js';

type Point = readonly [number, number, number];

const PERMANENT_TILE_BUDGET_PATTERN = /^(?:RangeError:\s*)?(?:IFC tile mesh budget exceeded|IFC product count exceeds tile budget)$/;

export function center(min: Point, max: Point): [number, number, number] {
  return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];
}

export function completeTile(result: EncodedTile): boolean {
  return !result.missingDependencies && !result.missingProducts.length && !result.failedProducts.length;
}

/** What to say about a tile that is not complete. */
export function incompleteTile(id: number, { missingDependencies, missingProducts, failedProducts }: EncodedTile): Error {
  return new Error(`Incomplete IFC tile ${id} (${missingDependencies} missing references, ${missingProducts.length} missing products, ${failedProducts.length} failed products)`);
}

export function isPermanentTileBudgetError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return PERMANENT_TILE_BUDGET_PATTERN.test(message);
}

/** The diagnostic mesh has one requested root. Flat pages use the product
 * table, but mapped occurrences carry their own little-endian u32 Express ID
 * after the transform and colour. A shared prototype cannot identify a pick. */
export function hasProductGeometry(tile: UnboundedTilePayload, id: number): boolean {
  if (tile.flatTriangles && tile.productIds.includes(id)) return true;
  if (!tile.instanceCount) return false;
  let count = 0;
  for (const { instances } of tile.instancedGroups) {
    if (instances.byteLength % UNBOUNDED_INSTANCE_STRIDE !== 0) return false;
    const view = new DataView(instances.buffer, instances.byteOffset, instances.byteLength);
    for (let end = UNBOUNDED_INSTANCE_STRIDE; end <= view.byteLength; end += UNBOUNDED_INSTANCE_STRIDE) {
      if (view.getUint32(end - Uint32Array.BYTES_PER_ELEMENT, true) !== id) return false;
      count++;
    }
  }
  return count === tile.instanceCount;
}
