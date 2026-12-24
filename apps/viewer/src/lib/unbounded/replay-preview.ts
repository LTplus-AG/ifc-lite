/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { UnboundedTileLayer } from '@ifc-lite/renderer/unbounded';
import type { OpfsStorageClient } from './opfs-storage-client.js';
import { uploadPreviewTile } from './unbounded-layer-binding.js';
import { RecyclingMesherPool } from './unbounded-mesher-pool.js';
import type { ScanCompletePayload, ScoutResult } from './unbounded-scan-protocol.js';
import type { TileFrame } from './unbounded-sparse-tile.js';
import { center, completeTile } from './unbounded-tile-mesh.js';

interface ReplayPreviewOptions {
  file: File;
  scout: ScoutResult;
  frame: TileFrame;
  result: ScanCompletePayload;
  preview: ArrayBuffer | undefined;
  opfs: Pick<OpfsStorageClient, 'lookupTileSideData' | 'writeCachedTile'>;
  signal: AbortSignal;
  liveLayer: () => UnboundedTileLayer | undefined;
  onWarning: (error: Error) => void;
}

/** Rebuild the same preview products against the committed inverse index.
 * The existing tile stays visible until a changed replacement is drawable. */
export async function refreshReplayPreview(options: ReplayPreviewOptions): Promise<void> {
  const { file, scout, frame, result, preview, opfs, signal, liveLayer, onWarning } = options;
  const { shadowedRecords, blocks, knownRepMapIds } = result;
  if (!shadowedRecords || !preview || !scout.firstProductIds.length) return;
  if (!result.tiles.length) { liveLayer()?.evictTile(0); return; }
  const meshers = new RecyclingMesherPool({
    file, blocks, shadowedRecords, frame: { ...frame, repMapIds: knownRepMapIds }, wasmModule: null,
  }, ids => opfs.lookupTileSideData(ids));
  try {
    const corrected = await meshers.mesh({
      tileId: 0,
      productIds: scout.firstProductIds,
      originYup: center(scout.window0BoundsMin, scout.window0BoundsMax),
    }, signal);
    signal.throwIfAborted();
    const { buffer } = corrected;
    const oldBytes = new Uint8Array(preview);
    const newBytes = new Uint8Array(buffer);
    const same = oldBytes.length === newBytes.length && oldBytes.every((byte, i) => byte === newBytes[i]);
    const layer = liveLayer();
    const drawable = same || (layer !== undefined && uploadPreviewTile(layer, buffer));
    if (drawable && completeTile(corrected)) await opfs.writeCachedTile(0, buffer, true);
  } catch (err) {
    signal.throwIfAborted();
    onWarning(err instanceof Error ? err : new Error(String(err)));
  } finally {
    meshers.dispose();
  }
}
