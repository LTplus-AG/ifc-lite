/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { decodeInstancedShard } from '@ifc-lite/geometry';

/** Whether every GPU-instancing (IFNS) shard can be decoded. Reads the bytes, keeps nothing. */
export function instancedShardsReadable(shards: readonly ArrayBuffer[]): boolean {
  return shards.every((bytes) => {
    try { decodeInstancedShard(new Uint8Array(bytes)); return true; } catch (error) {
      console.error('[instancedShardsReadable] a part of the model could not be read:', error);
      return false;
    }
  });
}
