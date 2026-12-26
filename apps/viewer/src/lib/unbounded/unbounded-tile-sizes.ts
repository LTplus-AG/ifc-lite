/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import type { UnboundedTileMeta } from './tile-codec.js';

/** After this many in a row that turned out to be too large, tiles that will hardly fit are not meshed any more. */
const MAX_TOO_LARGE = 8;

/** What tiles take from the GPU memory for tiles. Only the mesh of a tile tells. Until then the number of its products gives an idea. */
export class TileSizes {
  private readonly known = new Map<number, number>();
  /** The more important tiles beside which a tile found no room in full memory, by its id. Holds only for the memory as it is. */
  private readonly refusedBeside = new Map<number, readonly number[]>();
  /** How often a tile came in or left. */
  changes = 0;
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

  /** `changes` is from when the tile was refused. If the memory changed since then, nothing is certain any more. */
  refuse(tileId: number, beside: readonly number[], changes: number): void {
    if (changes === this.changes) this.refusedBeside.set(tileId, beside);
  }

  /** A tile came in or left, for whatever reason. The gaps and the shared shapes may be others now, so each tile gets a new try. */
  memoryChanged(): void {
    this.changes++;
    this.refusedBeside.clear();
  }

  /** Estimated GPU tile bytes currently held or in flight for wanted tiles. */
  totalBytes(
    tiles: readonly UnboundedTileMeta[],
    occupied: (tileId: number) => boolean,
    productsOf: (tile: UnboundedTileMeta) => number,
  ): number {
    let total = 0;
    for (const tile of tiles) if (occupied(tile.tileId)) total += this.atLeast(tile.tileId, productsOf(tile));
    return total;
  }

  /**
   * Tells for the tiles of a view, asked from the most important one on, which of them are worth loading.
   *
   * Every tile needs the GPU memory for tiles. One whose mesh was there before is left out when it certainly has no room
   * beside the more important ones. Of the others, eight in a row that hardly fit may still be tried. Only a tile that
   * proved too large counts, not a failed read. One that is small enough starts the count again, also when it only lacks
   * room for shapes.
   *
   * A tile that was refused stays out while no tile comes in or leaves, and those that kept it out are still more
   * important, whichever memory was full. So small moves of the camera do not load it again for nothing.
   */
  inOrder(
    layer: Pick<UnboundedTileLayer, 'hasTile' | 'fitsBeside'>,
    attempted: ReadonlySet<number>,
    running?: ReadonlySet<number>,
    noEvictWanted?: (tileId: number) => boolean,
    occupiedWantedBytes = 0,
    wantedResidents?: ReadonlySet<number>,
  ): (tileId: number, products: number) => boolean {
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
      if (running?.has(tileId)) {
        if (layer.fitsBeside(kept, size)) {
          kept += size;
          tooLarge = 0;
        } else {
          tooLarge += Number(known);
        }
        return false;
      }
      const noEvict = !!noEvictWanted?.(tileId);
      const base = noEvict ? Math.max(kept, occupiedWantedBytes) : kept;
      const fits = layer.fitsBeside(base, size);
      if (known && fits) tooLarge = 0;
      const blockers = noEvict && wantedResidents ? wantedResidents : there;
      if (!attempted.has(tileId) && this.refusedBeside.get(tileId)?.every(id => blockers.has(id))) return false;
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
