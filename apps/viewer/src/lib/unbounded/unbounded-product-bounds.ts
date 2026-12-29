/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isStorageLost } from './opfs-storage-error.js';
import type { MeasuredBounds, ProductBounds } from './unbounded-bounds-probe.js';
import type { UnboundedDataStore } from './unbounded-data-store.js';
import type { OnFrame } from './unbounded-framed-tiles.js';
import type { TileDemand } from './unbounded-tile-demand.js';
import { isPermanentTileBudgetError } from './unbounded-tile-mesh.js';

/** Products per mesh job. Between two jobs the tiles of the view get their turn. */
const CHUNK = 128;
/** Above this, evenly spaced elements stand for the set, so that a filter result
 * with a hundred thousand walls does not keep a mesher busy for minutes. */
const MAX_PRODUCTS = 1024;
/** After this the elements read so far have to do, and the mesher is free again. */
const DEADLINE_MS = 30_000;

/** The world box (Y-up, the frame of the tiles) around elements given by Express ID. `unread` counts
 * the elements that are not in it because they were left out or could not be read: only when it is 0
 * does a missing box mean that there is no geometry. Reads only these records, never the whole file. */
export type ProductBoundsSource = (ids: readonly number[], signal: AbortSignal) => Promise<MeasuredBounds>;

function pickProducts(unique: readonly number[]): Uint32Array {
  if (unique.length <= MAX_PRODUCTS) return Uint32Array.from(unique);
  return Uint32Array.from({ length: MAX_PRODUCTS }, (_, i) => unique[Math.floor(i * unique.length / MAX_PRODUCTS)]!);
}

function union(a: ProductBounds | null, b: ProductBounds | null): ProductBounds | null {
  if (!a || !b) return a ?? b;
  const [ax, ay, az] = a.min, [bx, by, bz] = b.min, [cx, cy, cz] = a.max, [dx, dy, dz] = b.max;
  return {
    min: [Math.min(ax, bx), Math.min(ay, by), Math.min(az, bz)],
    max: [Math.max(cx, dx), Math.max(cy, dy), Math.max(cz, dz)],
  };
}

/** Offer the bounds of elements on `store` for as long as `session` lives. Measuring looks up references in
 * the stored index, so it can be the first to find that gone: `onStorageLost` then has to end `session`. */
export function bindProductBounds(
  store: Pick<UnboundedDataStore, 'productBounds'>, demand: Pick<TileDemand, 'meshProductBounds'>,
  originYup: readonly [number, number, number], session: AbortSignal,
  onStorageLost: (error: Error) => void, onFrame?: OnFrame,
): void {
  // The demand queues one bounds job at a time, so a request waits for the one it replaces.
  let last: Promise<unknown> = Promise.resolve();
  const source: ProductBoundsSource = (ids, signal) => {
    const deadline = AbortSignal.timeout(DEADLINE_MS);
    const either = AbortSignal.any([signal, deadline]);
    const unique = [...new Set(ids)];
    const products = pickProducts(unique);
    const run = last.then(async () => {
      let found: MeasuredBounds = { box: null, unread: unique.length - products.length };
      const parts: Uint32Array[] = [];
      for (let start = 0; start < products.length; start += CHUNK) parts.push(products.slice(start, start + CHUNK));
      let left = products.length;
      for (let part = parts.shift(); part; part = parts.shift()) {
        let measured: MeasuredBounds;
        try {
          measured = await demand.meshProductBounds(part, originYup, either);
        } catch (error) {
          if (signal.aborted || session.aborted) throw error;
          if (error instanceof Error && isStorageLost(error)) {
            // The session names the reason. Until it has ended, the caller would take this for a fault of the selection.
            const ended = new Promise(resolve => { session.addEventListener('abort', resolve, { once: true }); });
            onStorageLost(error);
            await ended;
            throw session.reason;
          }
          if (deadline.aborted) {
            if (!found.box) throw error;
            return { ...found, unread: found.unread + left };
          }
          if (!isPermanentTileBudgetError(error)) throw error;
          if (part.length > 1) {
            // Too large to mesh together: try the halves. One too large alone counts as unread.
            const half = part.length >>> 1;
            parts.unshift(part.slice(0, half), part.slice(half));
            continue;
          }
          measured = { box: null, unread: 1 };
        }
        found = { box: union(found.box, measured.box), unread: found.unread + measured.unread };
        left -= part.length;
      }
      return found;
    });
    onFrame?.(products, signal, run);
    last = run.catch(() => { /* swallow-ok: the caller of this request handles its error */ });
    return run;
  };
  store.productBounds = source;
  session.addEventListener('abort', () => { if (store.productBounds === source) store.productBounds = null; }, { once: true });
}
