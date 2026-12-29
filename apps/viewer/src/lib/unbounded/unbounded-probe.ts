/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Renderer } from '@ifc-lite/renderer';
import type { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import { activeLoadTrace } from '../perf/activeLoadTrace.js';
import type { OpfsStorageClient } from './opfs-storage-client.js';
import type { TileDemand } from './unbounded-tile-demand.js';
import type { UnboundedTileMeta } from './tile-codec.js';
import type { UnboundedDataStore } from './unbounded-data-store.js';

type Point = readonly [number, number, number];
const xyz = ([x, y, z]: Point) => ({ x, y, z });
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

/** Find a real pick pixel for hollow or off-center geometry without changing selection. */
async function findProductPixel(
  renderer: Pick<Renderer, 'pick' | 'pickRect'>, id: number, width: number, height: number, signal: AbortSignal,
) {
  if (width < 1 || height < 1) return null;
  const screenX = width / 2, screenY = height / 2;
  if ((await renderer.pick(screenX, screenY))?.expressId === id) return { screenX, screenY };
  let x = 0, y = 0, right = Math.floor(width), bottom = Math.floor(height);
  if (!(await renderer.pickRect(x, y, right, bottom)).has(id)) return null;
  while (right - x > 1 || bottom - y > 1) {
    signal.throwIfAborted();
    if (right - x >= bottom - y) {
      const mid = Math.floor((x + right) / 2);
      if ((await renderer.pickRect(x, y, mid, bottom)).has(id)) right = mid;
      else x = mid;
    } else {
      const mid = Math.floor((y + bottom) / 2);
      if ((await renderer.pickRect(x, y, right, mid)).has(id)) bottom = mid;
      else y = mid;
    }
  }
  const point = { screenX: (x + right) / 2, screenY: (y + bottom) / 2 };
  signal.throwIfAborted();
  return (await renderer.pick(point.screenX, point.screenY))?.expressId === id ? point : null;
}

/** Bridge the gigabyte probe's init script to this session only. Camera changes
 * go through normal demand scheduling. The harness performs the actual pick. */
type ProbeDemand = Pick<TileDemand, 'setProbeTile' | 'partWith' | 'hasFailed' | 'probeProductBounds'>;

export function attachStreamingProbe(
  signal: AbortSignal, warmHit: boolean,
  store: Pick<UnboundedDataStore, 'isIndexReady' | 'whenIndexReady' | 'entityCount'>,
  renderer: Pick<Renderer, 'pick' | 'pickRect' | 'requestRender'> & {
    getCamera(): Pick<ReturnType<Renderer['getCamera']>, 'fitToBounds'>;
  },
  layer: Pick<UnboundedTileLayer, 'getTileBounds'> & { getStats(): object },
  opfs: Pick<OpfsStorageClient, 'findTileForProduct' | 'flushManifest'>,
  verified?: () => boolean,
) {
  if (signal.aborted || !('__hgProbe' in globalThis)) return;
  let tiles: readonly UnboundedTileMeta[] = [];
  let demand: ProbeDemand | undefined;
  let focusing = false;
  const host: typeof globalThis & { __ifc_lite_unbounded__?: object } = globalThis;
  // Publication finishes the load root before the benchmark observes a visible frame.
  const trace = activeLoadTrace();
  const isPreviewValidated = () => !signal.aborted && (!warmHit || verified?.() === true);
  const handle = {
    isPreviewValidated,
    recordFirstVisible(modelId: string, at: number) {
      if (isPreviewValidated() && trace.enabled && trace.loadId === modelId && at >= trace.start) {
        trace.milestone('streaming.firstVisible', at - trace.start);
      }
    },
    isIndexReady: () => store.isIndexReady(),
    whenIndexReady: () => store.whenIndexReady(),
    flushManifest: () => opfs.flushManifest(),
    getStats: () => ({
      warmHit, totalEntities: store.entityCount, tileCount: tiles.length, renderer: layer.getStats(),
    }),
    async focusEntityForPick(id: number) {
      await store.whenIndexReady();
      if (signal.aborted || !store.isIndexReady()) return null;
      const hint = tiles.find(t => t.sampleProductId === id);
      const tileId = await opfs.findTileForProduct(id, hint?.tileId);
      const tile = tiles.find(t => t.tileId === tileId);
      if (signal.aborted) return null;
      if (!tile) {
        throw new Error(tileId == null
          ? 'Streaming product ' + id + ' has no indexed tile'
          : 'Streaming tile ' + tileId + ' has no metadata for product ' + id);
      }
      const activeDemand = demand;
      if (!activeDemand || focusing) throw new Error('Streaming focus is unavailable');
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
      focusing = true;
      activeDemand.setProbeTile(tile, id);
      let ready = false;
      try {
        const camera = renderer.getCamera();
        camera.fitToBounds(xyz(tile.min), xyz(tile.max));
        renderer.requestRender();
        // A tile with too much mesh is split while this waits.
        const part = () => activeDemand.partWith(tile, id).tileId;
        while (!layer.getTileBounds(part()) && !deadline.aborted) {
          if (activeDemand.hasFailed(part())) throw new Error('Streaming tile ' + part() + ' cannot be shown for product ' + id);
          await frame();
        }
        if (deadline.aborted) throw new Error('Streaming tile ' + part() + ' did not become resident for product ' + id);
        const bounds = await activeDemand.probeProductBounds(tile, id, deadline);
        camera.fitToBounds(xyz(bounds.min), xyz(bounds.max));
        renderer.requestRender();
        await frame();
        await frame();
        deadline.throwIfAborted();
        const rect = document.querySelector('canvas')?.getBoundingClientRect();
        if (!rect) throw new Error('Streaming tile ' + tile.tileId + ' has no canvas for picking');
        const point = await findProductPixel(renderer, id, rect.width, rect.height, deadline);
        if (!point) throw new Error('No visible pixel for streaming product ' + id + ' in tile ' + tile.tileId);
        ready = true;
        return { tileId: part(), ...point };
      } finally {
        if (!ready) {
          focusing = false;
          activeDemand.setProbeTile();
        }
      }
    },
    releasePickFocus() {
      focusing = false;
      demand?.setProbeTile();
    },
  };
  host.__ifc_lite_unbounded__ = handle;
  signal.addEventListener('abort', () => {
    if (host.__ifc_lite_unbounded__ === handle) delete host.__ifc_lite_unbounded__;
  }, { once: true });
  return (index: readonly UnboundedTileMeta[], activeDemand: ProbeDemand) => {
    tiles = index;
    demand = activeDemand;
  };
}
