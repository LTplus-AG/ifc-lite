/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The offset a cached model was meshed against, checked and changed when it is read (#14592).
 * An entry keeps the offset of the load that stored it. Added to another scene it has to be moved
 * before it registers: afterwards GPU-instanced geometry cannot be (`federationRtcRebase.ts`).
 */

import { decodeInstancedShard, NORMAL_COORD_THRESHOLD_M, type Vec3 } from '@ifc-lite/geometry';
import { rebaseCoordinateInfoOntoRtcAnchor, rtcRebaseDeltaFor } from '@ifc-lite/geometry/rtc-rebase';
import type { CacheResult } from '../../services/cacheService.js';
import type { DecodedCachedModel } from '../ifcCacheDecode.js';
import { moveGeometryParts } from './servedFederationFrame.js';

/**
 * Whether every occurrence sits beyond the large-coordinate threshold, where a shard's 32-bit
 * transforms no longer hold a millimetre. A model on its own offset has some near the origin.
 */
function outOfReach(shards: readonly ArrayBuffer[]): boolean {
  let any = false;
  for (const bytes of shards) {
    const { templates, instances } = decodeInstancedShard(new Uint8Array(bytes));
    for (const { templateIndex, transform: t } of instances) {
      const [x, y, z] = templates[templateIndex].origin;
      const at = [0, 4, 8].map((row) => t[row] * x + t[row + 1] * y + t[row + 2] * z + t[row + 3]);
      if (at.every((v) => Math.abs(v) <= NORMAL_COORD_THRESHOLD_M)) return false;
      any = true;
    }
  }
  return any;
}

/**
 * Throws for an entry stored, before #14592, while its model was added beside a far one: it is at
 * the other model's offset and its precision is gone. The callers drop it and the file is meshed again.
 */
export function assertCachedInOwnFrame(hit: Pick<CacheResult, 'ownFrame'>, shards: readonly ArrayBuffer[]): void {
  if (!hit.ownFrame && outOfReach(shards)) throw new Error('cache entry was meshed against a distant model\'s offset');
}

/**
 * Move a decoded entry onto the scene's offset, in place for the geometry. False when it would end up
 * too far out for its transforms: the entry stays good for other scenes, and this load meshes the file.
 * With no offset in the scene the model keeps its own, as a freshly meshed one does.
 */
export function joinSceneOffset(hit: DecodedCachedModel, offset: Readonly<Vec3> | undefined): boolean {
  if (!offset) return true;
  const { x, y, z } = rtcRebaseDeltaFor(hit.geometry.coordinateInfo, offset);
  if (x === 0 && y === 0 && z === 0) return true;
  const shards = moveGeometryParts(hit.geometry, hit.instancedShards, { x: -x, y: -y, z: -z });
  if (outOfReach(shards)) return false;
  hit.instancedShards = shards;
  hit.geometry.coordinateInfo = rebaseCoordinateInfoOntoRtcAnchor(hit.geometry.coordinateInfo, offset);
  return true;
}
