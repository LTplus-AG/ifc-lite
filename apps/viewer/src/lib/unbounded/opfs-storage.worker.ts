/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Dedicated OPFS Storage Worker for unbounded local IFC streaming.
 *
 * Thin DedicatedWorker RPC wrapper around `OpfsStorageController` so all
 * `FileSystemSyncAccessHandle` ownership stays pinned to one worker while all
 * persistence, table-fence restoration, and handle-leak cleanup logic remains
 * directly unit-testable in Node.
 */

import {
  createBrowserOpfsHost,
  OpfsStorageController,
  type AppendScanPayload,
  type FinalizeColdPayload,
} from './opfs-storage-session.js';
import { postWorkerMessage } from './worker-post.js';

export type { UnboundedManifest } from './opfs-storage-session.js';

type OpfsWorkerRequest =
  | { id: number; kind: 'probeSyncAccessHandle' }
  | { id: number; kind: 'checkWarm'; key: string; fileSize: number; lastModified: number }
  | { id: number; kind: 'beginCold'; key: string }
  | ({ id: number; kind: 'appendScan' } & AppendScanPayload)
  | ({ id: number; kind: 'finalizeCold' } & FinalizeColdPayload)
  | { id: number; kind: 'invalidate'; key: string }
  | { id: number; kind: 'lookupGuid'; hashHi: number; hashLo: number }
  | { id: number; kind: 'lookupEntityRels'; expressId: number }
  | { id: number; kind: 'readTileProducts'; tileId: number }
  | { id: number; kind: 'lookupTileSideData'; sortedIds: Uint32Array }
  | { id: number; kind: 'readCachedTile'; tileId: number }
  | { id: number; kind: 'writeCachedTile'; tileId: number; buffer: ArrayBuffer; flushManifest?: boolean }
  | { id: number; kind: 'flushManifest' }
  | { id: number; kind: 'close' };

const controller = new OpfsStorageController(createBrowserOpfsHost());

self.onmessage = async (ev: MessageEvent<OpfsWorkerRequest>) => {
  const msg = ev.data;
  const { id } = msg;
  try {
    if (msg.kind === 'probeSyncAccessHandle') {
      const res = await controller.probeSyncAccessHandle();
      postWorkerMessage({ id, ok: true, ...res });
    } else if (msg.kind === 'checkWarm') {
      const res = await controller.checkWarm(msg);
      const { transfers, ...rest } = res;
      postWorkerMessage({ id, ok: true, ...rest }, transfers);
    } else if (msg.kind === 'beginCold') {
      const res = await controller.beginCold(msg);
      postWorkerMessage({ id, ok: true, ...res });
    } else if (msg.kind === 'appendScan') {
      controller.appendScan(msg);
      postWorkerMessage({ id, ok: true });
    } else if (msg.kind === 'finalizeCold') {
      const res = await controller.finalizeCold(msg);
      postWorkerMessage({ id, ...res });
    } else if (msg.kind === 'invalidate') {
      await controller.invalidate(msg.key);
      postWorkerMessage({ id, ok: true });
    } else if (msg.kind === 'lookupGuid') {
      const ids = controller.lookupGuid(msg.hashHi, msg.hashLo);
      postWorkerMessage({ id, ok: true, ids });
    } else if (msg.kind === 'lookupEntityRels') {
      const res = controller.lookupEntityRels(msg.expressId);
      postWorkerMessage({ id, ok: true, ...res });
    } else if (msg.kind === 'readTileProducts') {
      const productIds = controller.readTileProducts(msg.tileId);
      postWorkerMessage({ id, ok: true, productIds }, [productIds.buffer]);
    } else if (msg.kind === 'lookupTileSideData') {
      const side = controller.lookupTileSideData(msg.sortedIds);
      postWorkerMessage(
        { id, ok: true, ...side },
        [side.voidKeys.buffer, side.voidVals.buffer, side.styleKeys.buffer, side.styleVals.buffer, side.matKeys.buffer, side.matVals.buffer],
      );
    } else if (msg.kind === 'readCachedTile') {
      const buf = controller.readCachedTile(msg.tileId);
      postWorkerMessage({ id, ok: true, buffer: buf }, buf ? [buf] : []);
    } else if (msg.kind === 'writeCachedTile') {
      const written = await controller.writeCachedTile(msg.tileId, msg.buffer, Boolean(msg.flushManifest));
      postWorkerMessage({ id, ok: true, written });
    } else if (msg.kind === 'flushManifest') {
      await controller.flushManifest();
      postWorkerMessage({ id, ok: true });
    } else if (msg.kind === 'close') {
      controller.close();
      postWorkerMessage({ id, ok: true });
    } else {
      throw new Error(`opfs-storage: unknown command ${String((msg as { kind?: unknown }).kind)}`);
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};
