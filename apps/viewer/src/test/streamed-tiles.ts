/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Tile demand on a storage client: real scheduler and mesher pool, a mesher that only asks for its side data, no GPU. */

import type { OpfsStorageClient } from '../lib/unbounded/opfs-storage-client.js';
import { encodeTilePayload, type UnboundedTileMeta } from '../lib/unbounded/tile-codec.js';
import { RecyclingMesherPool, type MeshReply, type MeshRequest } from '../lib/unbounded/unbounded-mesher-pool.js';
import { TileDemand } from '../lib/unbounded/unbounded-tile-demand.js';

function encodedTile(tileId: number): ArrayBuffer {
  return encodeTilePayload({
    tileId, originYup: [0, 0, 0], boundsMin: [0, 0, 0], boundsMax: [1, 1, 1],
    productIds: Uint32Array.of(tileId + 1000), productColors: Uint32Array.of(1),
    opaquePages: [], transparentPages: [], prototypes: [], instancedGroups: [], flatTriangles: 1, instanceCount: 0,
  });
}

/** Two rounds of side data per tile, like a small dependency closure. */
class LookupMesher {
  onmessage: ((event: MessageEvent<MeshReply>) => void) | null = null;
  private tileId = 0;
  private rounds = 0;
  terminate() {}
  postMessage(request: MeshRequest) {
    if (request.kind === 'mesh') { this.tileId = request.task.tileId; this.rounds = 0; }
    const none = new Uint32Array();
    const data: MeshReply = this.rounds++ < 2
      ? { kind: 'lookup', ids: Uint32Array.of(this.tileId) }
      : { kind: 'tile', heapBytes: 0, result: { buffer: encodedTile(this.tileId), missingDependencies: 0, missingProducts: none, failedProducts: none } };
    queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data })));
  }
}

/** A row of `tileCount` tiles of 10 m along x. Pair with `indexStreamed(client, tileCount)`. */
export function streamTiles(client: OpfsStorageClient, tileCount: number) {
  Object.defineProperty(globalThis, 'Worker', { configurable: true, value: LookupMesher });
  const meshers = new RecyclingMesherPool({
    file: new File([], 'streamed.ifc'), blocks: {} as never, frame: {} as never, wasmModule: null,
  }, ids => client.lookupTileSideData(ids, [ids.buffer]));
  const tiles: UnboundedTileMeta[] = Array.from({ length: tileCount }, (_, i) => ({
    tileId: i + 1, min: [i * 10, 0, 0], max: [i * 10 + 10, 10, 10], productCount: 1, sampleProductId: i + 1001, rgba8: 0,
  }));
  const shown = new Set<number>();
  const warnings: string[] = [];
  const abort = new AbortController();
  const demand = new TileDemand(tiles, {
    cache: client, meshers, signal: abort.signal,
    layer: { hasTile: id => shown.has(id), evictTile: id => { shown.delete(id); }, uploadTile: tile => { shown.add(tile.tileId); return true; }, fitsBeside: () => true, isFull: () => false, memoryFreed: async () => false },
    onWarning: error => { warnings.push(error.message); },
    onUpload: () => {},
  });
  let at = 0;
  return {
    shown, warnings,
    lookAt: (x: number) => demand.update([x, 5, 5], 800, at += 1000),
    stop: () => { abort.abort(); meshers.dispose(); },
  };
}
