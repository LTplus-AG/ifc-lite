/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Renderer } from '@ifc-lite/renderer';
import type { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import type { OpfsStorageClient } from './opfs-storage-client.js';
import type { UnboundedTileMeta } from './tile-codec.js';
import type { UnboundedDataStore } from './unbounded-data-store.js';

type Point = readonly [number, number, number];
const xyz = ([x, y, z]: Point) => ({ x, y, z });
const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

/** Bridge the gigabyte probe's init script to this session only. Camera changes
 * go through normal demand scheduling. The harness performs the actual pick. */
export function attachStreamingProbe(
  signal: AbortSignal, warmHit: boolean,
  store: Pick<UnboundedDataStore, 'isIndexReady' | 'whenIndexReady' | 'entityCount'>,
  renderer: { getCamera(): Pick<ReturnType<Renderer['getCamera']>, 'fitToBounds'>; requestRender(): void },
  layer: Pick<UnboundedTileLayer, 'getTileBounds'> & { getStats(): object },
  opfs: Pick<OpfsStorageClient, 'findTileForProduct' | 'flushManifest'>,
) {
  if (signal.aborted || !('__hgProbe' in globalThis)) return;
  let tiles: readonly UnboundedTileMeta[] = [];
  const host: typeof globalThis & { __ifc_lite_unbounded__?: object } = globalThis;
  const handle = {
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
      if (!tile || signal.aborted) return null;
      const camera = renderer.getCamera();
      camera.fitToBounds(xyz(tile.min), xyz(tile.max));
      renderer.requestRender();
      const deadline = performance.now() + 15_000;
      while (!signal.aborted && performance.now() < deadline) {
        const bounds = layer.getTileBounds(tile.tileId);
        if (bounds) {
          camera.fitToBounds(xyz(bounds.min), xyz(bounds.max));
          renderer.requestRender();
          await frame();
          await frame();
          const rect = document.querySelector('canvas')?.getBoundingClientRect();
          if (!rect || signal.aborted || !layer.getTileBounds(tile.tileId)) return null;
          return { tileId: tile.tileId, screenX: rect.width / 2, screenY: rect.height / 2 };
        }
        await frame();
      }
      return null;
    },
  };
  host.__ifc_lite_unbounded__ = handle;
  signal.addEventListener('abort', () => {
    if (host.__ifc_lite_unbounded__ === handle) delete host.__ifc_lite_unbounded__;
  }, { once: true });
  return (index: readonly UnboundedTileMeta[]) => { tiles = index; };
}
