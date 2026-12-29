/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { UnboundedTileMeta, UnboundedTilePayload } from './tile-codec.js';
import { selectDemandTiles } from './unbounded-demand-scheduler.js';
import type { DemandView } from './unbounded-missing-tiles.js';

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
  private placedDrawable = false;
  /** The first leaf shares the root id, but its measured box must never grow with its siblings. */
  private readonly leaves = new Map<number, UnboundedTileMeta>();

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

  /** A camera move cancels the initial fit, even while a read is in flight. */
  cancelFit(): void { this.first = null; }

  /** When only boxes below the demand threshold stand between a discovered mesh and the initial fit,
   * check them one at a time under the same idle budget as discovery. */
  private nextBox(partsOf: (root: UnboundedTileMeta) => UnboundedTileMeta[], ready: (id: number) => boolean) {
    if (!this.first || !this.placed || this.placedDrawable) return;
    for (const root of this.tiles) {
      if (this.copies.has(root.tileId)) continue;
      const next = partsOf(root).find(part => ready(part.tileId));
      if (next) return next;
    }
    return undefined;
  }

  /** A placed mesh rules out a box-only scan. Return true on the first
   * measurement of a split leaf so its siblings can be ranked again. Demand
   * records that measurement after the upload attempt. Otherwise a small
   * leaf can lose its own slot to an unknown sibling before it ever draws. */
  drawable(tile: UnboundedTileMeta, parts: readonly UnboundedTileMeta[] | undefined, bounds: Bounds): boolean {
    if (!this.copies.has(parts?.[0]?.tileId ?? tile.tileId)) this.placedDrawable = true;
    if (!parts || this.leaves.has(tile.tileId)) return false;
    this.leaves.set(tile.tileId, { ...tile, min: [...bounds.boundsMin], max: [...bounds.boundsMax], unplaced: false });
    return true;
  }

  /** Rank within the root before sharing the pool. Never use the root union as
   * the first leaf's score. Check unknown siblings before distant measured ones. */
  rankParts(parts: UnboundedTileMeta[], view: DemandView): UnboundedTileMeta[] {
    if (parts.length < 2) return parts;
    const measured = new Map<number, UnboundedTileMeta>(), unknown: UnboundedTileMeta[] = [];
    for (const part of parts) {
      if (this.leaves.has(part.tileId)) measured.set(part.tileId, part);
      else unknown.push(part);
    }
    if (!measured.size) return parts;
    const near = selectDemandTiles({
      tiles: Array.from(measured.keys(), id => this.leaves.get(id)!),
      eye: view.eye, forward: view.forward, lens: view.lens, vpH: view.height,
      residentTiles: 0, inFlightCount: 0, maxConcurrent: measured.size, maxResidentTiles: measured.size,
      // Once every sibling is measured, even a distant part can win a place
      // when the root spans kilometres and the camera is still zoomed out.
      minSse: unknown.length ? undefined : 0,
      hasTile: () => false, isInFlight: () => false,
    });
    const ordered = near.map(({ tileId }) => measured.get(tileId)!);
    for (const part of ordered) measured.delete(part.tileId);
    return [...ordered, ...unknown, ...measured.values()];
  }

  /** A sibling split can displace a part even before its first measurement.
   * Retry only when it returns. An in-flight attempt may still fail. */
  retryReturningParts(
    previous: readonly UnboundedTileMeta[], next: readonly UnboundedTileMeta[],
    attempted: Set<number>, unread: ReadonlySet<number>, split: ReadonlyMap<number, Uint32Array>, running: ReadonlySet<number>,
  ): void {
    if (!split.size) return;
    const before = new Set(previous.map(part => part.tileId));
    for (const { tileId } of next) {
      if (split.has(tileId) && !before.has(tileId) && !running.has(tileId) && !unread.has(tileId)) attempted.delete(tileId);
    }
  }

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

  next(ready: (tileId: number) => boolean, boxes?: (root: UnboundedTileMeta) => UnboundedTileMeta[]): UnboundedTileMeta | undefined {
    const box = boxes && this.nextBox(boxes, ready);
    return box ?? this.open.find(tile => ready(tile.tileId));
  }

  /** The tiles whose place nobody knows, without those that could not be read. */
  get unplaced(): readonly UnboundedTileMeta[] { return this.open.filter(tile => !this.unread.has(tile.tileId)); }

  couldNotRead(tileId: number): void { this.unread.add(tileId); }

  /** `other` has some of the products of `tile` now. */
  split(tile: UnboundedTileMeta, other: UnboundedTileMeta, rootId: number): void {
    if (!this.copies.has(rootId)) this.placed++;
    this.leaves.delete(tile.tileId);
    this.unread.delete(tile.tileId);
    if (this.isOpen(tile)) this.open.push(other);
  }

  /** A placed leaf no longer contributes to framing. A discovery leaf leaves the search. */
  drop(tileId: number, rootId: number): void {
    if (!this.copies.has(rootId)) this.placed--;
    else this.open = this.open.filter(tile => tile.tileId !== tileId);
  }

  /** Expand the root union used to rank this group against other roots. */
  set(part: UnboundedTileMeta, first: UnboundedTileMeta, { boundsMin, boundsMax }: Bounds): void {
    this.drop(part.tileId, first.tileId);
    if (this.first === undefined) this.first = { boundsMin, boundsMax };
    const known = !first.unplaced;
    first.min = known ? boundsMin.map((v, i) => Math.min(v, first.min[i]!)) as [number, number, number] : [...boundsMin];
    first.max = known ? boundsMax.map((v, i) => Math.max(v, first.max[i]!)) as [number, number, number] : [...boundsMax];
    first.unplaced = false;
  }
}
