/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Serialized RPC command dispatcher for the dedicated OPFS storage worker.
 *
 * Chains every incoming worker command through completion so overlapping opens,
 * appends, flushes, and closes can never interleave or leak sync handles.
 */

import type { AppendScanPayload, FinalizeColdPayload } from './opfs-storage-host.js';
import type { OpfsStorageController } from './opfs-storage-session.js';

export type OpfsWorkerRequest =
  | { id: number; kind: 'probeSyncAccessHandle' }
  | { id: number; kind: 'checkWarm'; key: string; fileSize: number; lastModified: number }
  | { id: number; kind: 'beginCold'; key: string }
  | ({ id: number; kind: 'appendScan' } & AppendScanPayload)
  | ({ id: number; kind: 'finalizeCold' } & FinalizeColdPayload)
  | { id: number; kind: 'invalidate'; key: string }
  | { id: number; kind: 'lookupGuid'; hashHi: number; hashLo: number }
  | { id: number; kind: 'lookupEntityRels'; expressId: number }
  | { id: number; kind: 'readTileProducts'; tileId: number }
  | { id: number; kind: 'findTileForProduct'; productId: number; hintTileId?: number }
  | { id: number; kind: 'findTilesForProducts'; productIds: Uint32Array }
  | { id: number; kind: 'lookupTileSideData'; sortedIds: Uint32Array }
  | { id: number; kind: 'readCachedTile'; tileId: number }
  | { id: number; kind: 'writeCachedTile'; tileId: number; buffer: ArrayBuffer; flushManifest?: boolean }
  | { id: number; kind: 'flushManifest' }
  | { id: number; kind: 'close' };

/**
 * Serialize worker RPC commands through completion so overlapping opens and closes never race.
 *
 * `'unreadable'` stands for a request the browser could not deserialize. The client numbers its requests without gaps,
 * so its id is the next one, and it gets its error reply in turn like any other failed request.
 */
export function createSerializedOpfsDispatcher(
  controller: OpfsStorageController,
  post: (msg: Record<string, unknown>, transfers?: Transferable[]) => void,
): (msg: OpfsWorkerRequest | 'unreadable') => Promise<void> {
  let chain: Promise<void> = Promise.resolve();
  let lastId = 0;
  const dispatchOne = async (msg: OpfsWorkerRequest): Promise<void> => {
    const { id } = msg;
    try {
      if (msg.kind === 'probeSyncAccessHandle') post({ id, ok: true, ...(await controller.probeSyncAccessHandle()) });
      else if (msg.kind === 'checkWarm') {
        const { transfers, ...rest } = await controller.checkWarm(msg);
        post({ id, ok: true, ...rest }, transfers);
      } else if (msg.kind === 'beginCold') post({ id, ok: true, ...(await controller.beginCold(msg)) });
      else if (msg.kind === 'appendScan') { controller.appendScan(msg); post({ id, ok: true }); }
      else if (msg.kind === 'finalizeCold') post({ id, ...(await controller.finalizeCold(msg)) });
      else if (msg.kind === 'invalidate') { await controller.invalidate(msg.key); post({ id, ok: true }); }
      else if (msg.kind === 'lookupGuid') post({ id, ok: true, ids: controller.lookupGuid(msg.hashHi, msg.hashLo) });
      else if (msg.kind === 'lookupEntityRels') post({ id, ok: true, ...controller.lookupEntityRels(msg.expressId) });
      else if (msg.kind === 'readTileProducts') {
        const productIds = controller.readTileProducts(msg.tileId);
        post({ id, ok: true, productIds }, [productIds.buffer]);
      } else if (msg.kind === 'findTileForProduct') {
        post({ id, ok: true, tileId: controller.findTileForProduct(msg.productId, msg.hintTileId) });
      } else if (msg.kind === 'findTilesForProducts') {
        const pairs = controller.findTilesForProducts(msg.productIds);
        post({ id, ok: true, pairs }, [pairs.buffer]);
      } else if (msg.kind === 'lookupTileSideData') {
        const side = controller.lookupTileSideData(msg.sortedIds);
        post({ id, ok: true, ...side }, [
          side.voidKeys.buffer, side.voidVals.buffer, side.styleKeys.buffer, side.styleVals.buffer,
          side.matKeys.buffer, side.matVals.buffer, side.typeKeys.buffer, side.typeVals.buffer,
        ]);
      } else if (msg.kind === 'readCachedTile') {
        const buf = controller.readCachedTile(msg.tileId);
        post({ id, ok: true, buffer: buf }, buf ? [buf] : []);
      } else if (msg.kind === 'writeCachedTile') {
        post({ id, ok: true, written: await controller.writeCachedTile(msg.tileId, msg.buffer, Boolean(msg.flushManifest)) });
      } else if (msg.kind === 'flushManifest') { await controller.flushManifest(); post({ id, ok: true }); }
      else if (msg.kind === 'close') { controller.close(); post({ id, ok: true }); }
      else throw new Error(`opfs-storage: unknown command ${String((msg as { kind?: unknown }).kind)}`);
    } catch (err) {
      post({ id, ok: false, error: err instanceof Error ? err.message : String(err), name: (err as { name?: unknown } | null)?.name });
    }
  };
  return (msg) => {
    const id = lastId = msg === 'unreadable' ? lastId + 1 : msg.id;
    const next = chain.then(() => (msg === 'unreadable'
      ? post({ id, ok: false, error: 'The OPFS worker could not read a request' })
      : dispatchOne(msg)));
    chain = next.catch(() => { /* swallow-ok: dispatchOne reports errors via post */ });
    return next;
  };
}
