/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** With the GPU memory full, a view gives a tile up after this many that were not much larger found no room. */
const MAX_WITHOUT_ROOM = 8;
const NOT_MUCH_LARGER = 2;

/**
 * Which tiles are worth meshing when the GPU memory is full.
 *
 * Most tiles of a large model are about equally large. When eight of them found no room, the next will not either, and it
 * would be meshed for nothing. A smaller one may still fit, so only those count that were not much larger than it is.
 */
export class TileSizes {
  private readonly known = new Map<number, number>();
  private bytes = 0;
  private products = 0;

  /** The size of a mesh, once it is there. */
  set(tileId: number, products: number, bytes: number): void {
    if (this.known.has(tileId)) return;
    this.known.set(tileId, bytes);
    this.bytes += bytes;
    this.products += products;
  }

  /** What the number of its products lets expect, as long as the mesh is not there. */
  of(tileId: number, products: number): number {
    return this.known.get(tileId) ?? (this.products ? products * this.bytes / this.products : 0);
  }

  hopeless(size: number, withoutRoom: readonly number[]): boolean {
    return withoutRoom.length >= MAX_WITHOUT_ROOM && withoutRoom.filter(other => other <= NOT_MUCH_LARGER * size).length >= MAX_WITHOUT_ROOM;
  }
}
