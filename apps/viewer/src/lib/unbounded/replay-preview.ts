/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { compileSharedWasmModule } from '@ifc-lite/geometry';
import type { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import type { OpfsStorageClient } from './opfs-storage-client.js';
import { decodePreviewTile } from './unbounded-layer-binding.js';
import { RecyclingMesherPool, type EncodedTile } from './unbounded-mesher-pool.js';
import type { ScanCompletePayload, ScoutResult } from './unbounded-scan-protocol.js';
import type { TileFrame } from './unbounded-sparse-tile.js';
import { center, completeTile } from './unbounded-tile-mesh.js';

interface ReplayPreviewOptions {
  file: File;
  scout: ScoutResult;
  frame: TileFrame;
  result: ScanCompletePayload;
  session: { previewBuffer: ArrayBuffer | null };
  opfs: Pick<OpfsStorageClient, 'lookupTileSideData' | 'writeCachedTile'>;
  signal: AbortSignal;
  liveLayer: () => Pick<UnboundedTileLayer, 'uploadTile' | 'evictTile'> | undefined;
  onWarning: (error: Error) => void;
}

function awaitWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener('abort', onAbort); resolve(value); },
      (error) => { signal.removeEventListener('abort', onAbort); reject(error); },
    );
  });
}

function isSharedWasmFailure(err: unknown): boolean {
  if (err instanceof WebAssembly.LinkError || err instanceof WebAssembly.CompileError) return true;
  if (err instanceof DOMException && err.name === 'DataCloneError') return true;
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return /\b(?:DataCloneError|LinkError|CompileError|WebAssembly)\b|Could not deserialize IFC mesh request/i.test(text);
}

/** Rebuild the same preview products against the committed inverse index. */
export async function refreshReplayPreview(options: ReplayPreviewOptions): Promise<void> {
  const { file, scout, frame, result, session, opfs, signal, liveLayer, onWarning } = options;
  const { shadowedRecords, blocks, knownRepMapIds } = result;
  const preview = session.previewBuffer;
  if (!preview || !scout.firstProductIds.length) return;
  function clearPreview() {
    session.previewBuffer = null;
    liveLayer()?.evictTile(0);
  }
  if (!result.tiles.length) { clearPreview(); return; }
  signal.throwIfAborted();
  const wasmModule = await awaitWithAbort(compileSharedWasmModule(), signal);
  signal.throwIfAborted();
  const meshTask = {
    tileId: 0,
    productIds: scout.firstProductIds,
    originYup: center(scout.window0BoundsMin, scout.window0BoundsMax),
    discoverOrigin: true,
  };
  const meshOnce = async (mod: WebAssembly.Module | null): Promise<EncodedTile> => {
    const meshers = new RecyclingMesherPool({
      file, blocks, shadowedRecords, frame: { ...frame, repMapIds: knownRepMapIds }, wasmModule: mod,
    }, ids => opfs.lookupTileSideData(ids));
    try {
      return await meshers.mesh(meshTask, signal);
    } finally {
      meshers.dispose();
    }
  };
  let corrected: EncodedTile;
  try {
    try {
      corrected = await meshOnce(wasmModule);
    } catch (err) {
      signal.throwIfAborted();
      if (!wasmModule || !isSharedWasmFailure(err)) throw err;
      // RecyclingMesherPool has no built-in fallback if cloning or linking the
      // shared WebAssembly.Module fails; retry once with worker self-init.
      corrected = await meshOnce(null);
    }
    signal.throwIfAborted();
    const { buffer } = corrected;
    const payload = decodePreviewTile(buffer);
    if (!payload) { clearPreview(); return; }
    const oldBytes = new Uint8Array(preview);
    const newBytes = new Uint8Array(buffer);
    const same = oldBytes.length === newBytes.length && oldBytes.every((byte, i) => byte === newBytes[i]);
    const layer = liveLayer();
    if (!same && layer) {
      // Upload can accept a tile whose GPU product buffer fails verification later.
      // Remove the old geometry now so it cannot survive that failure.
      layer.evictTile(0);
      if (!layer.uploadTile(payload)) { session.previewBuffer = null; return; }
    }
    session.previewBuffer = buffer;
  } catch (err) {
    signal.throwIfAborted();
    clearPreview();
    onWarning(err instanceof Error ? err : new Error(String(err)));
    return;
  }
  if (completeTile(corrected)) {
    try {
      // The cache worker takes ownership of the supplied bytes. Keep the preview for a remount.
      await opfs.writeCachedTile(0, corrected.buffer.slice(0), true);
    } catch (err) {
      signal.throwIfAborted();
      onWarning(err instanceof Error ? err : new Error(String(err)));
    }
  }
}
