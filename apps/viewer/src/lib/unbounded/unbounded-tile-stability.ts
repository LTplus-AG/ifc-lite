/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * View-local residency stability for streamed tiles:
 * - Keeps LOADED_BONUS local to the view where a tile loaded so large camera jumps do not pin stale tiles over foreground ones.
 * - Tracks tiles well outside the picture and tiles evicted during the current continuous move to prevent off-screen churn.
 * - Serializes lower-ranked uploads while a higher-ranked tile awaits deferred GPU memory release.
 */

import type { UnboundedTileMeta } from './tile-codec.js';
import { OUTSIDE_PICTURE_WEIGHT, pictureWeight, type DemandLens } from './unbounded-demand-scheduler.js';
import type { DemandView } from './unbounded-missing-tiles.js';

type Point = readonly [number, number, number];
interface StickyAnchor { readonly eye: Point; readonly forward?: Point; readonly orthoHalfHeight?: number }

const samePoint = (a?: Point, b?: Point) => a === b || !!a && !!b && a.every((v, i) => Object.is(v, b[i]));
const sameLens = (a?: DemandLens, b?: DemandLens) => a === b || !!a && !!b && samePoint(a.up, b.up)
  && Object.is(a.fovY, b.fovY) && Object.is(a.aspect, b.aspect) && Object.is(a.orthoHalfHeight, b.orthoHalfHeight);

export function sameDemandView(a: DemandView | undefined, eye: Point, height: number, forward?: Point, lens?: DemandLens): boolean {
  return !!a && a.height === height && samePoint(eye, a.eye) && samePoint(forward, a.forward) && sameLens(lens, a.lens);
}

/** Waits for the GPU, but not longer than for the end of the session. `false` when there is nothing to wait for. */
export function awaitMemoryFreed(memoryFreed: () => Promise<boolean>, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const stop = () => resolve(false);
    signal.addEventListener('abort', stop, { once: true });
    memoryFreed().then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** Beyond 30 degrees of turn from where a tile loaded, its loaded bonus no longer applies. */
const COS_MAX_STICKY_TURN = Math.cos(Math.PI / 6);
/** Beyond half a tile's distance of eye travel from where it loaded, its loaded bonus expires. */
const MAX_STICKY_MOVE_RATIO = 0.5;
const OUTSIDE_EPSILON = 1e-9;

function normalize(v: Point | undefined): Point | undefined {
  if (!v) return undefined;
  const len = Math.hypot(v[0], v[1], v[2]);
  return len > 1e-6 && Number.isFinite(len) ? [v[0] / len, v[1] / len, v[2] / len] : undefined;
}

function tileDist(eye: Point, tile: UnboundedTileMeta): number {
  const cx = (tile.min[0] + tile.max[0]) * 0.5;
  const cy = (tile.min[1] + tile.max[1]) * 0.5;
  const cz = (tile.min[2] + tile.max[2]) * 0.5;
  return Math.max(1, Math.hypot(cx - eye[0], cy - eye[1], cz - eye[2]));
}

function viewJumped(prev: StickyAnchor, next: DemandView, scaleDist: number): boolean {
  const aOrtho = prev.orthoHalfHeight, bOrtho = next.lens?.orthoHalfHeight;
  if ((aOrtho === undefined) !== (bOrtho === undefined)) return true;
  if (aOrtho !== undefined && bOrtho !== undefined && (bOrtho > aOrtho * 2 || aOrtho > bOrtho * 2)) return true;
  const nextFwd = normalize(next.forward);
  if (prev.forward && nextFwd) {
    const dot = prev.forward[0] * nextFwd[0] + prev.forward[1] * nextFwd[1] + prev.forward[2] * nextFwd[2];
    if (dot < COS_MAX_STICKY_TURN) return true;
  }
  const move = Math.hypot(next.eye[0] - prev.eye[0], next.eye[1] - prev.eye[1], next.eye[2] - prev.eye[2]);
  return move > scaleDist * MAX_STICKY_MOVE_RATIO;
}

export class TileStability {
  private readonly stickyAt = new Map<number, StickyAnchor>();
  private readonly evictedInMove = new Set<number>();
  private readonly outside = new Set<number>();
  private readonly waitingRoom = new Set<number>();
  private readonly roomWaiters = new Set<() => void>();
  hasPicture = false;

  onViewChange(prev: DemandView | undefined, next: DemandView, targets: readonly UnboundedTileMeta[]): void {
    if (!prev) return;
    let nearest = Infinity;
    for (const tile of targets) nearest = Math.min(nearest, tileDist(next.eye, tile));
    const scale = Number.isFinite(nearest) ? nearest : 1;
    const anchor: StickyAnchor = { eye: prev.eye, forward: normalize(prev.forward), orthoHalfHeight: prev.lens?.orthoHalfHeight };
    if (!viewJumped(anchor, next, scale)) return;
    this.stickyAt.clear();
    this.evictedInMove.clear();
  }

  markLoaded(tileId: number, view?: DemandView): void {
    this.evictedInMove.delete(tileId);
    if (view) this.stickyAt.set(tileId, { eye: [...view.eye], forward: normalize(view.forward), orthoHalfHeight: view.lens?.orthoHalfHeight });
  }

  /** Returns true when the evicted tile held a sticky bonus and active picture ranking may need refreshing. */
  markEvicted(tileId: number): boolean {
    this.evictedInMove.add(tileId);
    return this.stickyAt.delete(tileId) && this.hasPicture;
  }

  stickyCheck(
    view: DemandView,
    resident: ReadonlySet<number>,
    parts: ReadonlyMap<number, readonly UnboundedTileMeta[]>,
    known: readonly UnboundedTileMeta[],
  ): (tileId: number) => boolean {
    const byId = new Map<number, UnboundedTileMeta>();
    for (const tile of known) byId.set(tile.tileId, tile);
    const isPartSticky = (part: UnboundedTileMeta): boolean => {
      if (!resident.has(part.tileId)) return false;
      const anchor = this.stickyAt.get(part.tileId);
      return !!anchor && !viewJumped(anchor, view, tileDist(view.eye, part));
    };
    return id => {
      const group = parts.get(id);
      if (group) return group.some(isPartSticky);
      const tile = byId.get(id);
      return !!tile && isPartSticky(tile);
    };
  }

  updateOutside(view: DemandView, ranked: readonly UnboundedTileMeta[], parts: ReadonlyMap<number, readonly UnboundedTileMeta[]>): void {
    this.outside.clear();
    const fwd = normalize(view.forward);
    const weight = fwd ? pictureWeight(fwd, view.lens) : undefined;
    this.hasPicture = !!weight;
    if (!weight) return;
    const [ex, ey, ez] = view.eye;
    for (const tile of ranked) {
      const cx = (tile.min[0] + tile.max[0]) * 0.5;
      const cy = (tile.min[1] + tile.max[1]) * 0.5;
      const cz = (tile.min[2] + tile.max[2]) * 0.5;
      const radius = Math.max(2, Math.hypot(tile.max[0] - cx, tile.max[1] - cy, tile.max[2] - cz));
      const dx = cx - ex, dy = cy - ey, dz = cz - ez;
      const dist = Math.max(1, Math.hypot(dx, dy, dz));
      if (weight(dx, dy, dz, dist, radius) <= OUTSIDE_PICTURE_WEIGHT + OUTSIDE_EPSILON) {
        this.outside.add(tile.tileId);
        for (const part of parts.get(tile.tileId) ?? []) this.outside.add(part.tileId);
      }
    }
  }

  isOutside(tileId: number): boolean { return this.outside.has(tileId); }
  wasEvictedOffscreen(tileId: number): boolean { return this.outside.has(tileId) && this.evictedInMove.has(tileId); }

  enterWaitingRoom(tileId: number): void { this.waitingRoom.add(tileId); }
  leaveWaitingRoom(tileId: number): void { if (this.waitingRoom.delete(tileId)) this.notifyRoomWaiters(); }

  firstWaitingRank(targets: readonly UnboundedTileMeta[]): number {
    if (!this.waitingRoom.size) return Infinity;
    for (let i = 0; i < targets.length; i++) if (this.waitingRoom.has(targets[i]!.tileId)) return i;
    return Infinity;
  }

  hasHigherWaiting(tileId: number, targets: readonly UnboundedTileMeta[]): boolean {
    if (!this.waitingRoom.size) return false;
    for (const target of targets) {
      if (target.tileId === tileId) return false;
      if (this.waitingRoom.has(target.tileId)) return true;
    }
    return false;
  }

  waitForRoomTurn(): Promise<void> {
    return new Promise(resolve => { this.roomWaiters.add(resolve); });
  }

  notifyRoomWaiters(): void {
    for (const resolve of this.roomWaiters) resolve();
    this.roomWaiters.clear();
  }

  /** Resident tiles that may leave for `id`, least important first. Off-screen tiles only displace tiles outside `targets`. */
  spareFor(id: number, targets: readonly UnboundedTileMeta[], resident: ReadonlySet<number>, hasPreview: boolean, offscreen: boolean): number[] {
    const order = new Map(targets.map((tile, i) => [tile.tileId, i])), rank = (tileId: number) => order.get(tileId) ?? Infinity;
    const less = [...resident].filter(key => offscreen ? rank(key) === Infinity : rank(key) > rank(id)).sort((a, b) => rank(a) === rank(b) ? 0 : rank(b) - rank(a));
    return hasPreview ? [0, ...less] : less;
  }

  /** Sync `resident` and sticky/off-screen tracking after an upload attempt may have evicted tiles from `spare`. */
  syncEvicted(spare: readonly number[], hasTile: (id: number) => boolean, resident: Set<number>): { evicted: boolean; stickyLost: boolean } {
    let evicted = false, stickyLost = false;
    for (const key of spare) {
      if (hasTile(key)) continue;
      resident.delete(key);
      if (this.markEvicted(key)) stickyLost = true;
      evicted = true;
    }
    return { evicted, stickyLost };
  }
}
