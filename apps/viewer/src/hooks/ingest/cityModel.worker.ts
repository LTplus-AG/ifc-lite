/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { decodeCityModelSource } from './cityModelDecode';

const scope = self as typeof self & {
  onmessage: ((event: MessageEvent<{ file: File }>) => void) | null;
  postMessage(message: unknown, transfer: Transferable[]): void;
};

scope.onmessage = async ({ data }): Promise<void> => {
  try {
    if (data.file.size > 64 * 1024 * 1024) throw new Error('City model input exceeds the 64 MiB snapshot import limit');
    const bytes = new Uint8Array(await data.file.arrayBuffer());
    const snapshot = await decodeCityModelSource(bytes, data.file.name);
    const transfer: Transferable[] = [bytes.buffer];
    for (const layer of snapshot.layers) for (const feature of layer.features) if (feature.mesh) {
      transfer.push(feature.mesh.positions.buffer, feature.mesh.normals.buffer, feature.mesh.indices.buffer);
    }
    scope.postMessage({ ok: true, snapshot, source: bytes.buffer }, transfer);
  } catch (error) {
    scope.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) }, []);
  }
};
