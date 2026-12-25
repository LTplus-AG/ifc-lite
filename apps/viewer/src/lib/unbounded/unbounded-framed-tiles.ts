/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { OpfsStorageClient } from './opfs-storage-client.js';
import { isStorageLost } from './opfs-storage-error.js';
import type { UnboundedTileMeta } from './tile-codec.js';
import type { MeasuredBounds, ProductBounds } from './unbounded-bounds-probe.js';
import { DEFAULT_MIN_DEMAND_SSE } from './unbounded-demand-scheduler.js';
import type { TileDemand } from './unbounded-tile-demand.js';

/** The camera is there about a second after the elements were found. After this it went elsewhere. */
const ARRIVAL_MS = 5_000;

/** The tiles with the elements that the camera was sent to (#14930), and how long they stay before all others. */
export class FramedTiles {
  /** Around the elements. Unknown while they are measured. */
  box?: ProductBounds;
  private since?: number;
  private arrived = false;

  constructor(readonly tiles: ReadonlyMap<UnboundedTileMeta, readonly number[]>) {}

  /** Whether the camera left the elements: they are smaller in the picture now than a tile that is worth loading. */
  isOver(eye: readonly [number, number, number], height: number, now: number): boolean {
    if (!this.box) return false;
    const { min, max } = this.box, middle = min.map((v, i) => (v + max[i]!) / 2);
    const distance = Math.hypot(...middle.map((v, i) => v - eye[i]!)), radius = Math.hypot(...middle.map((v, i) => max[i]! - v));
    if (Math.max(2, radius) / Math.max(1, distance) * height >= DEFAULT_MIN_DEMAND_SSE) {
      this.arrived = true;
      return false;
    }
    this.since ??= now;
    return this.arrived || now - this.since > ARRIVAL_MS;
  }
}

/** Called with the elements of a request to frame them, and the box that is being measured. */
export type OnFrame = (productIds: Uint32Array, signal: AbortSignal, measured: Promise<MeasuredBounds>) => void;

/** The lookup of the tiles behind a zoom failed. The words of the worker stay on `cause`. */
export class FramedLookupError extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'FramedLookupError';
  }
}

/** Load the tiles with framed elements before the others in the picture. `onError` hears when their tiles can't be looked up. */
export function framedTilesFirst(
  demand: Pick<TileDemand, 'setFramed'>, tiles: readonly UnboundedTileMeta[], opfs: Pick<OpfsStorageClient, 'findTilesForProducts'>,
  session: AbortSignal, onError: (error: Error) => void,
): OnFrame {
  let latest: AbortSignal | undefined;
  const byId = new Map(tiles.map(tile => [tile.tileId, tile]));
  return (productIds, signal, measured) => {
    latest = signal;
    const overtaken = () => latest !== signal || session.aborted;
    const end = () => { if (!overtaken()) demand.setFramed(); };
    end();
    // Also after the measuring: without the flight the camera stays, and these tiles must not stay before those it sees.
    signal.addEventListener('abort', end, { once: true });
    const box = measured.then(found => found.box, () => null);
    void (async () => {
      const pairs = await opfs.findTilesForProducts(productIds), found = new Map<UnboundedTileMeta, number[]>();
      if (overtaken() || signal.aborted) return;
      for (let i = 0; i < pairs.length; i += 2) {
        const tile = byId.get(pairs[i]!);
        if (!tile) continue;
        const products = found.get(tile);
        if (products) products.push(pairs[i + 1]!);
        else found.set(tile, [pairs[i + 1]!]);
      }
      const framed = new FramedTiles(found);
      demand.setFramed(framed);
      const known = await box;
      if (known) framed.box = known;
      else end();
    })().catch(error => {
      if (!overtaken() && !signal.aborted) {
        onError(error instanceof Error && isStorageLost(error) ? error : new FramedLookupError(error));
      }
    });
  };
}
