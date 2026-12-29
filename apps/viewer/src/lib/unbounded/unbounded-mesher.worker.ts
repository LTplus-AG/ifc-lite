/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import initWasm from '@ifc-lite/wasm';
import { EntityBlockIndex } from './entity-block-index.js';
import { ShadowedRecordMask } from './shadowed-record-file.js';
import { scoutLookup, type SideData, type TileSource } from './sparse-tile-closure.js';
import { encodeTilePayload } from './tile-codec.js';
import type { MeshReply, MeshRequest } from './unbounded-mesher-pool.js';
import { meshSparseTile, type TileFrame } from './unbounded-sparse-tile.js';
import { scanTransfers } from './unbounded-scan-protocol.js';
import { postWorkerMessage } from './worker-post.js';

let session: { source: TileSource; frame: TileFrame; memory: WebAssembly.Memory } | undefined;
let pending: { resolve: (sides: SideData) => void; reject: (err: Error) => void } | undefined;
let busy = false;

function send(reply: MeshReply, transfers?: Transferable[]) {
  postWorkerMessage(reply, transfers);
}

function lookup(ids: Uint32Array): Promise<SideData> {
  // The closure walk still needs the frontier, so never transfer its buffer.
  return new Promise((resolve, reject) => {
    pending = { resolve, reject };
    send({ kind: 'lookup', ids });
  });
}

async function handle(request: MeshRequest): Promise<void> {
  if (request.kind === 'lookupDone') {
    if (!pending) throw new Error('Unexpected IFC side data');
    const p = pending;
    pending = undefined;
    p.resolve(request.sides);
    return;
  }
  if (request.kind === 'lookupError') {
    if (!pending) throw new Error('Unexpected IFC side-data error');
    const p = pending;
    pending = undefined;
    p.reject(request.rangeError ? new RangeError(request.message) : new Error(request.message));
    return;
  }
  if (busy) throw new Error('Concurrent IFC mesh request');
  busy = true;
  if (request.source) {
    const { wasmModule, frame, file, blocks, scout, shadowedRecords } = request.source;
    const { memory } = wasmModule ? await initWasm({ module_or_path: wasmModule }) : await initWasm();
    const index = EntityBlockIndex.fromSerialized(blocks);
    const mask = shadowedRecords ? new ShadowedRecordMask(shadowedRecords, file.size) : undefined;
    session = { source: { file, index, mask, lookup: scout ? scoutLookup(scout) : lookup }, frame, memory };
  }
  if (!session) throw new Error('Missing IFC mesh source');
  const { tile, ...diagnostics } = await meshSparseTile(session.source, session.frame, request.task);
  const buffer = encodeTilePayload(tile);
  busy = false;
  send({ kind: 'tile', result: { ...diagnostics, buffer }, heapBytes: session.memory.buffer.byteLength },
    [buffer, ...scanTransfers(diagnostics)]);
}

self.onmessage = ({ data }: MessageEvent<MeshRequest>) => {
  void handle(data).catch(error => send({ kind: 'error', message: String(error) }));
};
self.onmessageerror = () => send({ kind: 'error', message: 'Could not deserialize IFC mesh request' });
