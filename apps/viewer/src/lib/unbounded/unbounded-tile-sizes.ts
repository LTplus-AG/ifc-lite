/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';

/** After this many in a row that turned out to be too large, tiles that will hardly fit are not meshed any more. */
const MAX_TOO_LARGE = 8;

/** What tiles take from the GPU memory for tiles. Only the mesh of a tile tells. Until then the number of its products gives an idea. */
export class TileSizes {
  private readonly known = new Map<number, number>();
  /** The more important tiles beside which a tile found no room in full memory, by its id. */
  private readonly refusedBeside = new Map<number, readonly number[]>();
  private bytes = 0;
  private products = 0;
  /** The least that a product took in any tile so far. */
  private leanest = Infinity;

  /** The size of a tile, once its mesh is there. */
  set(tileId: number, products: number, bytes: number): void {
    if (this.known.has(tileId)) return;
    this.known.set(tileId, bytes);
    this.bytes += bytes;
    this.products += products;
    if (products) this.leanest = Math.min(this.leanest, bytes / products);
  }

  refuse(tileId: number, beside: readonly number[]): void { this.refusedBeside.set(tileId, beside); }

  /** The tile came in. If it was there before, it may lie elsewhere in the memory now, and leave a longer gap. */
  entered(tileId: number): void {
    for (const [refused, beside] of this.refusedBeside) if (beside.includes(tileId)) this.refusedBeside.delete(refused);
  }

  /**
   * Tells for the tiles of a view, asked from the most important one on, which of them are worth loading.
   *
   * Every tile needs the GPU memory for tiles. One whose mesh was there before is left out when it certainly has no room
   * beside the more important ones. Of the others, eight in a row that hardly fit may still be tried. Only a tile that
   * proved too large counts, not a failed read. One that is small enough starts the count again, also when it only lacks
   * room for shapes.
   *
   * A tile that was refused stays out while the tiles that kept it out all stay and are still more important, whichever
   * memory was full. More tiles beside them never make room. So a moving camera does not load it again for nothing.
   */
  inOrder(layer: Pick<UnboundedTileLayer, 'hasTile' | 'fitsBeside'>, attempted: ReadonlySet<number>): (tileId: number, products: number) => boolean {
    const there = new Set<number>();
    let kept = 0, tooLarge = 0;
    return (tileId, products) => {
      const size = this.atLeast(tileId, products), known = this.known.has(tileId);
      if (layer.hasTile(tileId)) {
        there.add(tileId);
        kept += size;
        tooLarge = 0;
        return false;
      }
      const fits = layer.fitsBeside(kept, size);
      if (known && fits) tooLarge = 0;
      if (!attempted.has(tileId) && this.refusedBeside.get(tileId)?.every(id => there.has(id))) return false;
      if (!attempted.has(tileId)) return fits || (!known && tooLarge < MAX_TOO_LARGE);
      tooLarge += Number(known && !fits);
      return false;
    };
  }

  /** No more than it will take. Without its mesh that is a guess: half of what is usual for so many products, or more when no tile was that small so far. */
  private atLeast(tileId: number, products: number): number {
    return this.known.get(tileId) ?? (this.products ? products * Math.max(this.leanest, this.bytes / this.products / 2) : 0);
  }
}
