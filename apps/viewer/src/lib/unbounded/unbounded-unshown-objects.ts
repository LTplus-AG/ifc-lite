/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { UnboundedTileMeta } from './tile-codec.js';
import type { EncodedTile } from './unbounded-mesher-pool.js';

/** Objects of a streamed file that stay out of the picture wherever the camera goes. */
export interface UnshownCounts {
  /** Found so far: the record can't be read, or the mesh of this one object is too large. */
  undrawable: number;
  /** Nobody knows where they are, and the search for them rests until the view changes. */
  unplaced: number;
  /** Tiles show nothing at all because the file lacks records they refer to. Nobody knows which of their objects should show something. */
  uncertain: boolean;
}

/**
 * Counts the objects that can't be shown (#14800). Those left out for the camera or for a lack of GPU memory never
 * count, nor do tiles whose reading may work the next time.
 *
 * It lives as long as the index, not as long as a renderer: a new renderer loads the same tiles again and finds the
 * same objects again, so they are kept by their ids.
 */
export class UnshownObjects {
  private readonly undrawable = new Set<number>();
  /** The same objects by their tile in the index. */
  private readonly byTile = new Map<number, Set<number>>();
  private uncertain = false;
  private told: UnshownCounts = { undrawable: 0, unplaced: 0, uncertain: false };

  constructor(private readonly onChange?: (counts: UnshownCounts) => void) {}

  /** `tile` is the one in the index, or the first part of it. */
  cannotDraw({ tileId }: UnboundedTileMeta, productIds: Iterable<number>): void {
    for (const id of productIds) {
      this.undrawable.add(id);
      const ids = this.byTile.get(tileId);
      if (ids) ids.add(id);
      else this.byTile.set(tileId, new Set([id]));
    }
  }

  /** A tile that is not complete. `hidden` is the number of its objects when it shows none of them, and 0 otherwise. */
  incomplete(tile: UnboundedTileMeta, { missingDependencies, missingProducts, failedProducts }: EncodedTile, hidden: number): void {
    this.cannotDraw(tile, missingProducts);
    this.cannotDraw(tile, failedProducts);
    // One missing record alone can be harmless, so a tile that shows something is no reason to warn.
    if (missingDependencies && hidden > missingProducts.length + failedProducts.length) this.uncertain = true;
  }

  /**
   * `unplaced` are the tiles and parts without a position, `parts` the products of each part. Nothing is certain while
   * tiles are still being loaded, so until `atRest` the counts only change when objects got their place.
   */
  judge(unplaced: readonly UnboundedTileMeta[], parts: ReadonlyMap<number, Uint32Array>, atRest: boolean): void {
    if (!this.onChange || (!atRest && !this.told.unplaced)) return;
    let open = 0;
    for (const { tileId, productCount } of unplaced) {
      const ids = parts.get(tileId);
      // What an earlier renderer found out about them still holds: these can't be drawn, wherever they are.
      open += ids ? ids.reduce((sum, id) => sum + Number(!this.undrawable.has(id)), 0) : productCount - (this.byTile.get(tileId)?.size ?? 0);
    }
    if (!atRest && open >= this.told.unplaced) return;
    if (open === this.told.unplaced && this.undrawable.size === this.told.undrawable && this.uncertain === this.told.uncertain) return;
    this.told = { undrawable: this.undrawable.size, unplaced: open, uncertain: this.uncertain };
    this.onChange(this.told);
  }
}
