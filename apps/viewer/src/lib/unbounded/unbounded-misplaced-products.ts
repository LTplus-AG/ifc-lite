/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Sets products aside whose placement says nothing about where they are drawn,
 * and puts neighbours into the same tile once enough of them are known (#14545).
 *
 * A city model can place every object at the origin and keep the real coordinates
 * in the point lists. A grid cell cannot hold them: over a city, most cells of
 * 16 m have one object, and only 96 tiles are resident. So the products are put
 * in the order of a curve through the plan, which keeps neighbours together, and
 * cut into full tiles.
 */

import { pick, type ProductColumns } from './unbounded-late-placements.js';
import type { SpatialTileBinner } from './unbounded-tile-binning.js';
import { drawnBoxYup, GrowingBox, type DrawnFrame } from './unbounded-drawn-bounds.js';

/** Products set aside at a time, about 60 bytes each. More are grouped in several rounds. */
export const MAX_ASIDE = 2 ** 19;
/** A curve through steps finer than this would tell apart what is in the same place for the camera. */
const STEP_M = 16;
/** Steps along one side of the curve. */
const STEPS = 2 ** 16;
/** Ground and water that span many blocks get tiles of their own. They would widen the box of their neighbours. */
const WIDE_M = 512;

/** Every second bit of the result is a bit of `n`, which has 16. */
function spread(n: number): number {
  let bits = n & 0xffff;
  bits = (bits | bits << 8) & 0x00ff00ff;
  bits = (bits | bits << 4) & 0x0f0f0f0f;
  bits = (bits | bits << 2) & 0x33333333;
  return (bits | bits << 1) & 0x55555555;
}

export class MisplacedProducts {
  private aside: ProductColumns[] = [];
  private count = 0;

  constructor(private readonly frame: DrawnFrame, private readonly limit = MAX_ASIDE) {}

  /** Whether they have to be grouped before more are set aside. */
  get full(): boolean { return this.count >= this.limit; }

  /** Set these rows aside. Returns the other products. */
  take(products: ProductColumns, rows: readonly number[]): ProductColumns {
    if (!rows.length) return products;
    this.aside.push(pick(products, rows, 0));
    this.count += rows.length;
    const taken = new Set(rows);
    return pick(products, Array.from(products.prodIds.keys()).filter(row => !taken.has(row)), 0);
  }

  /** The products set aside, in the order of the file. They are no longer set aside then. */
  release(): ProductColumns[] {
    const products = this.aside;
    this.aside = [];
    this.count = 0;
    return products;
  }

  /** Put the products set aside into tiles with their neighbours. They are no longer set aside then. */
  group(binner: Pick<SpatialTileBinner, 'addGroup' | 'maxProductsPerTile'>): { tileKeys: Uint32Array; tileProductIds: Uint32Array } {
    const n = this.count, groups = this.release();
    const ids = new Uint32Array(n), colours = new Uint32Array(n), boxes = new Float64Array(6 * n), all = new GrowingBox();
    let at = 0;
    for (const products of groups) {
      for (let row = 0; row < products.prodIds.length; row++, at++) {
        const box = drawnBoxYup(products, row, this.frame)!;
        ids[at] = products.prodIds[row]!;
        colours[at] = products.prodRgba8[row]!;
        boxes.set(box.min, 6 * at);
        boxes.set(box.max, 6 * at + 3);
        all.add(box.min, box.max);
      }
    }
    const step = Math.max(STEP_M, (all.max[0] - all.min[0]) / (STEPS - 1), (all.max[2] - all.min[2]) / (STEPS - 1));
    const along = (i: number, axis: 0 | 2) => spread(Math.floor(((boxes[6 * i + axis]! + boxes[6 * i + axis + 3]!) / 2 - all.min[axis]) / step));
    const place = Float64Array.from({ length: n }, (_, i) => {
      const wide = Math.hypot(...[0, 1, 2].map(axis => boxes[6 * i + axis + 3]! - boxes[6 * i + axis]!)) > WIDE_M;
      return (wide ? 2 ** 32 : 0) + 2 * along(i, 2) + along(i, 0);
    });
    // Products in the same place stay in the order of the file.
    const order = Uint32Array.from({ length: n }, (_, i) => i).sort((a, b) => place[a]! - place[b]! || a - b);
    const firstWide = order.findIndex(i => place[i]! >= 2 ** 32), wideFrom = firstWide < 0 ? n : firstWide;

    const tileKeys = new Uint32Array(n), tileProductIds = Uint32Array.from(order, i => ids[i]!);
    for (let start = 0, end = 0; start < n; start = end) {
      end = Math.min(start + binner.maxProductsPerTile, start < wideFrom ? wideFrom : n);
      const box = new GrowingBox();
      for (const i of order.subarray(start, end)) box.add(boxes.subarray(6 * i, 6 * i + 3), boxes.subarray(6 * i + 3, 6 * i + 6));
      tileKeys.fill(binner.addGroup(tileProductIds.subarray(start, end), colours[order[start]!]!, box), start, end);
    }
    return { tileKeys, tileProductIds };
  }
}
