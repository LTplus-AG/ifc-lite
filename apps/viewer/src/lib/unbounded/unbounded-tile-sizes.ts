/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';

/** After this many in a row that turned out to be too large, tiles that will hardly fit are not meshed any more. */
const MAX_TOO_LARGE = 8;

/** What tiles take from the GPU memory for tiles. Only the mesh of a tile tells. Until then the number of its products gives an idea. */
export class TileSizes {
  private readonly known = new Map<number, number>();
  private bytes = 0;
  private products = 0;

  /** The size of a tile, once its mesh is there. */
  set(tileId: number, products: number, bytes: number): void {
    if (this.known.has(tileId)) return;
    this.known.set(tileId, bytes);
    this.bytes += bytes;
    this.products += products;
  }

  /**
   * Tells for the tiles of a view, asked from the most important one on, which of them are worth loading.
   *
   * Every tile needs the GPU memory for tiles. One whose mesh was there before is left out when it certainly has no room
   * beside the more important ones. Of the others, eight in a row that hardly fit may still be tried. Only a tile that
   * proved too large counts: neither a failed read nor a lack of room for shapes tells anything about the next one.
   */
  inOrder(layer: Pick<UnboundedTileLayer, 'hasTile' | 'fitsBeside'>, attempted: ReadonlySet<number>): (tileId: number, products: number) => boolean {
    let kept = 0, tooLarge = 0;
    return (tileId, products) => {
      const size = this.atLeast(tileId, products), known = this.known.has(tileId);
      if (layer.hasTile(tileId)) {
        kept += size;
        tooLarge = 0;
        return false;
      }
      const fits = layer.fitsBeside(kept, size);
      if (!attempted.has(tileId)) return fits || (!known && tooLarge < MAX_TOO_LARGE);
      tooLarge += Number(known && !fits);
      return false;
    };
  }

  /** No more than it will take. Without its mesh that is a guess: half of what is usual for so many products. */
  private atLeast(tileId: number, products: number): number {
    return this.known.get(tileId) ?? (this.products ? products * this.bytes / this.products / 2 : 0);
  }
}
