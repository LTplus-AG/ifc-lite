/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { UnboundedDataStore } from './unbounded-data-store.js';
import { isPermanentTileBudgetError, type MeasuredBounds, type ProductBounds, type TileDemand } from './unbounded-tile-demand.js';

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

const add = (a: MeasuredBounds, b: MeasuredBounds): MeasuredBounds => ({ box: union(a.box, b.box), unread: a.unread + b.unread });

/** Offer the bounds of elements on `store` for as long as `session` lives. */
export function bindProductBounds(
  store: Pick<UnboundedDataStore, 'productBounds'>, demand: Pick<TileDemand, 'meshProductBounds'>,
  originYup: readonly [number, number, number], session: AbortSignal,
): void {
  /** Elements too large to mesh together are tried in halves. One too large alone counts as unread. */
  async function mesh(products: Uint32Array, signal: AbortSignal): Promise<MeasuredBounds> {
    signal.throwIfAborted();
    try {
      return await demand.meshProductBounds(products, originYup, signal);
    } catch (error) {
      if (signal.aborted || !isPermanentTileBudgetError(error)) throw error;
      if (products.length === 1) return { box: null, unread: 1 };
      const half = products.length >>> 1;
      return add(await mesh(products.slice(0, half), signal), await mesh(products.slice(half), signal));
    }
  }
  // The demand queues one bounds job at a time, so a request waits for the one it replaces.
  let last: Promise<unknown> = Promise.resolve();
  const source: ProductBoundsSource = (ids, signal) => {
    const deadline = AbortSignal.timeout(DEADLINE_MS);
    const either = AbortSignal.any([signal, deadline]);
    const run = last.then(async () => {
      const unique = [...new Set(ids)];
      const products = pickProducts(unique);
      let found: MeasuredBounds = { box: null, unread: unique.length - products.length };
      for (let start = 0; start < products.length; start += CHUNK) {
        try {
          found = add(found, await mesh(products.slice(start, start + CHUNK), either));
        } catch (error) {
          if (signal.aborted || session.aborted || !deadline.aborted || !found.box) throw error;
          return { ...found, unread: found.unread + products.length - start };
        }
      }
      return found;
    });
    last = run.catch(() => { /* swallow-ok: the caller of this request handles its error */ });
    return run;
  };
  store.productBounds = source;
  session.addEventListener('abort', () => { if (store.productBounds === source) store.productBounds = null; }, { once: true });
}
