/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Tracks true drawn-point bounds during an unbounded scan so opening and Home
 * cameras frame models whose placements do not match their geometry (#14545).
 *
 * Existing `SpatialTileBinner` tile assignment, streaming OPFS writes, and
 * tile residency order stay unchanged (zero post-scan regrouping). When more
 * than one in ten resolved products has a box extending over 16 m from its placement,
 * the model bounds use the transformed point-list extents and displaced tiles
 * inherit those bounds (with `suppressHlod: true`) so demand selection keeps
 * loading them in exact `tileId` order from the framed whole-model camera.
 */

import type { UnboundedTileMeta } from './tile-codec.js';
import type { ProductColumns } from './unbounded-late-placements.js';
import type { ScanFrame } from './unbounded-scan-protocol.js';
import { PRODUCT_HALF_EXTENT_M, type SpatialTileBinner } from './unbounded-tile-binning.js';

export type Point3 = [number, number, number];
interface Box3 { min: Point3; max: Point3 }

/** Use the cell size of the smallest grid as the displacement threshold. */
const FAR_M = 16;
/** Placements are not trusted for model bounds if more than one in this many products is displaced. */
const FAR_SHARE = 10;

/** Where the points of a product are, IFC Z-up axes in metres, and whether they lie far from its placement. */
export function drawnAt(
  { prodPoints, prodWorldXyz }: Pick<ProductColumns, 'prodPoints' | 'prodWorldXyz'>,
  row: number,
  lengthScale: number,
): (Box3 & { far: boolean }) | null {
  if (!prodPoints) return null;
  const point = (from: number): Point3 => [
    prodPoints[from]! * lengthScale,
    prodPoints[from + 1]! * lengthScale,
    prodPoints[from + 2]! * lengthScale,
  ];
  const min = point(9 * row + 3), max = point(9 * row + 6);
  if (!min.every(Number.isFinite) || !max.every(Number.isFinite)) return null;
  // The farthest box corner bounds every vertex, even if the first is the placement itself.
  const reach = (axis: 0 | 1 | 2) => {
    const origin = prodWorldXyz[3 * row + axis]! * lengthScale;
    return Math.max(origin - min[axis], max[axis] - origin);
  };
  const far = Math.hypot(reach(0), reach(1), reach(2)) > FAR_M;
  return { min, max, far };
}

/** Whether a file's placements do not reflect where its drawn geometry actually sits. */
export const placementsMislead = (far: number, products: number): boolean => far * FAR_SHARE > products;

/** The smallest axis-aligned box containing every added point or box. */
export class GrowingBox implements Box3 {
  readonly min: Point3 = [Infinity, Infinity, Infinity];
  readonly max: Point3 = [-Infinity, -Infinity, -Infinity];

  get valid(): boolean {
    return Number.isFinite(this.min[0]) && Number.isFinite(this.max[0]);
  }

  add(min: ArrayLike<number>, max: ArrayLike<number> = min, margin = 0): this {
    for (let axis = 0; axis < 3; axis++) {
      this.min[axis] = Math.min(this.min[axis]!, min[axis]! - margin);
      this.max[axis] = Math.max(this.max[axis]!, max[axis]! + margin);
    }
    return this;
  }
}

/** O(1)-memory drawn-bounds tracker paired with `SpatialTileBinner`. */
export class DrawnBoundsTracker {
  private readonly drawn = new GrowingBox();
  private readonly displacedTiles = new Set<number>();
  private readonly rtc: Point3;
  private resolved = 0;
  private far = 0;

  constructor(private readonly frame: Pick<ScanFrame, 'lengthScale' | 'needsShift' | 'rtcZup'>) {
    this.rtc = frame.needsShift ? [...frame.rtcZup] : [0, 0, 0];
  }

  /** Inspect one already-binned batch without retaining product rows. */
  observeBatch(products: ProductColumns, tileKeys: Uint32Array): void {
    const { prodIds, prodWorldXyz, prodUnresolvedParent } = products;
    const { lengthScale } = this.frame, [x, y, z] = this.rtc;
    for (let row = 0; row < prodIds.length; row++) {
      if (prodUnresolvedParent[row]) continue;
      this.resolved++;
      const points = drawnAt(products, row, lengthScale);
      if (!points) {
        const wx = prodWorldXyz[3 * row]! * lengthScale - x;
        const wy = prodWorldXyz[3 * row + 1]! * lengthScale - y;
        const wz = prodWorldXyz[3 * row + 2]! * lengthScale - z;
        const at: Point3 = [Number.isFinite(wx) ? wx : 0, Number.isFinite(wz) ? wz : 0, Number.isFinite(wy) ? -wy : 0];
        this.drawn.add(at, at, PRODUCT_HALF_EXTENT_M);
        continue;
      }
      const { min, max, far } = points;
      this.drawn.add([min[0] - x, min[2] - z, y - max[1]], [max[0] - x, max[2] - z, y - min[1]]);
      if (far) {
        this.far++;
        this.displacedTiles.add(tileKeys[row]!);
      }
    }
  }

  /** Return final tiles and model bounds, leaving valid-placement models identical to `binner`. */
  resolve(binner: Pick<SpatialTileBinner, 'tiles' | 'getBoundsMinYup' | 'getBoundsMaxYup'>): {
    tiles: UnboundedTileMeta[];
    boundsMinYup: Point3;
    boundsMaxYup: Point3;
  } {
    const tiles = binner.tiles;
    if (!placementsMislead(this.far, this.resolved) || !this.drawn.valid) {
      return { tiles, boundsMinYup: binner.getBoundsMinYup(), boundsMaxYup: binner.getBoundsMaxYup() };
    }
    const boundsMinYup: Point3 = [...this.drawn.min];
    const boundsMaxYup: Point3 = [...this.drawn.max];
    for (const tile of tiles) {
      if (this.displacedTiles.has(tile.tileId)) {
        tile.min = [...boundsMinYup];
        tile.max = [...boundsMaxYup];
        tile.suppressHlod = true;
      } else if (tile.unplaced) {
        tile.min = [...boundsMinYup];
        tile.max = [...boundsMaxYup];
      }
    }
    return { tiles, boundsMinYup, boundsMaxYup };
  }
}
