/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { UnboundedDataStore } from './unbounded-data-store.js';
import { isPermanentTileBudgetError, type ProductBounds, type TileDemand } from './unbounded-tile-demand.js';

/** Products per mesh job. Between two jobs the tiles of the view get their turn. */
const CHUNK = 128;
/** Above this, evenly spaced elements stand for the set, so that a filter result
 * with a hundred thousand walls does not keep a mesher busy for minutes. */
const MAX_PRODUCTS = 1024;

/** The world box (Y-up, the frame of the tiles) around elements given by Express ID, null when
 * none has geometry. Reads only the records of these elements, never the whole file. */
export type ProductBoundsSource = (ids: readonly number[], signal: AbortSignal) => Promise<ProductBounds | null>;

function pickProducts(ids: readonly number[]): Uint32Array {
  const unique = [...new Set(ids)];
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

/** Offer the bounds of elements on `store` for as long as `session` lives. */
export function bindProductBounds(
  store: Pick<UnboundedDataStore, 'productBounds'>, demand: Pick<TileDemand, 'meshProductBounds'>,
  originYup: readonly [number, number, number], session: AbortSignal,
): void {
  /** Elements too large to mesh together are tried in halves. One too large alone counts as unknown. */
  async function mesh(products: Uint32Array, signal: AbortSignal, onUnknown: (error: unknown) => void): Promise<ProductBounds | null> {
    signal.throwIfAborted();
    try {
      return await demand.meshProductBounds(products, originYup, signal);
    } catch (error) {
      if (signal.aborted || !isPermanentTileBudgetError(error)) throw error;
      if (products.length === 1) { onUnknown(error); return null; }
      const half = products.length >>> 1;
      return union(await mesh(products.slice(0, half), signal, onUnknown), await mesh(products.slice(half), signal, onUnknown));
    }
  }
  // The demand queues one bounds job at a time, so a request waits for the one it replaces.
  let last: Promise<unknown> = Promise.resolve();
  const source: ProductBoundsSource = (ids, signal) => {
    const run = last.then(async () => {
      const products = pickProducts(ids);
      let box: ProductBounds | null = null;
      let unknown: unknown;
      for (let start = 0; start < products.length; start += CHUNK) {
        box = union(box, await mesh(products.slice(start, start + CHUNK), signal, error => { unknown = error; }));
      }
      if (!box && unknown) throw unknown;
      return box;
    });
    last = run.catch(() => { /* swallow-ok: the caller of this request handles its error */ });
    return run;
  };
  store.productBounds = source;
  session.addEventListener('abort', () => { if (store.productBounds === source) store.productBounds = null; }, { once: true });
}
