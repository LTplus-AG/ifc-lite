/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { UnboundedTileMeta, UnboundedTilePayload } from './tile-codec.js';

export type Bounds = Pick<UnboundedTilePayload, 'boundsMin' | 'boundsMax'>;

/**
 * Where the tiles are that the scan found no position for. Only their mesh tells.
 *
 * What is found out stays here. The tiles of the index are never changed: they outlive the renderer, and the next one
 * starts with none of the parts and meshes of this one.
 */
export class TilePlaces {
  /** The tiles of the index, those without a position as copies. */
  readonly tiles: readonly UnboundedTileMeta[];
  private readonly copies = new Map<number, UnboundedTileMeta>();
  /** Tiles, and parts of tiles, whose place is not known yet. */
  private open: UnboundedTileMeta[] = [];
  /** Those of them that could not be read. That may work the next time. */
  private readonly unread = new Set<number>();

  /** Each initially placed leaf still counts for the scan's framing until proven empty or undrawable. */
  private placed: number;
  /** Keep just the bounds while placed tiles finish. Null once delivered. */
  private first?: Bounds | null;

  constructor(tiles: readonly UnboundedTileMeta[]) {
    this.tiles = tiles.map(tile => {
      if (!tile.unplaced) return tile;
      const copy = { ...tile };
      this.copies.set(tile.tileId, copy);
      this.open.push(copy);
      return copy;
    });
    this.placed = tiles.length - this.open.length;
  }

  get hasUnplacedInIndex(): boolean { return this.copies.size > 0; }

  /** Discovery can finish before the last placed tile turns out to be empty. */
  takeFirst(): Bounds | undefined {
    if (this.placed || !this.first) return;
    const bounds = this.first;
    this.first = null;
    return bounds;
  }

  /** The tiles that can be ranked. Nobody knows how near one is while no part of it has a place. */
  get known(): readonly UnboundedTileMeta[] { return this.hasUnplacedInIndex ? this.tiles.filter(tile => !tile.unplaced) : this.tiles; }

  /** The tile as it is kept here, for one of the index. */
  own(tile: UnboundedTileMeta): UnboundedTileMeta { return this.copies.get(tile.tileId) ?? tile; }

  isOpen(tile: UnboundedTileMeta): boolean { return this.open.includes(tile); }

  next(ready: (tileId: number) => boolean): UnboundedTileMeta | undefined { return this.open.find(tile => ready(tile.tileId)); }

  /** The tiles whose place nobody knows, without those that could not be read. */
  get unplaced(): readonly UnboundedTileMeta[] { return this.open.filter(tile => !this.unread.has(tile.tileId)); }

  couldNotRead(tileId: number): void { this.unread.add(tileId); }

  /** `other` has some of the products of `tile` now. */
  split(tile: UnboundedTileMeta, other: UnboundedTileMeta, rootId: number): void {
    if (!this.copies.has(rootId)) this.placed++;
    this.unread.delete(tile.tileId);
    if (this.isOpen(tile)) this.open.push(other);
  }

  /** A placed leaf no longer contributes to framing. A discovery leaf leaves the search. */
  drop(tileId: number, rootId: number): void {
    if (!this.copies.has(rootId)) this.placed--;
    else this.open = this.open.filter(tile => tile.tileId !== tileId);
  }

  /** `part` is at these bounds. The parts of a tile rank by the first of them, so that one has the box of all. */
  set(part: UnboundedTileMeta, first: UnboundedTileMeta, { boundsMin, boundsMax }: Bounds): void {
    this.drop(part.tileId, first.tileId);
    if (this.first === undefined) this.first = { boundsMin, boundsMax };
    const known = !first.unplaced;
    first.min = known ? boundsMin.map((v, i) => Math.min(v, first.min[i]!)) as [number, number, number] : [...boundsMin];
    first.max = known ? boundsMax.map((v, i) => Math.max(v, first.max[i]!)) as [number, number, number] : [...boundsMax];
    first.unplaced = false;
  }
}
