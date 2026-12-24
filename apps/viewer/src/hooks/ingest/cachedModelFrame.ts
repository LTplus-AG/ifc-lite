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
 * How far from its offset, on any axis, a stored occurrence may sit. A shard's transforms are 32-bit
 * floats, whose steps are about 1 mm here (2^-10 m from 8,192 to 16,384 m) and 0.25 m at map
 * coordinates. The one limit for writing an entry, for moving one and for recognising old ones.
 */
const INSTANCE_REACH_M = NORMAL_COORD_THRESHOLD_M;

/** Whether an occurrence sits beyond {@link INSTANCE_REACH_M}, by its stored position: a long model reaches further than its origin. */
export function beyondInstanceReach(shards: readonly ArrayBuffer[]): boolean {
  return shards.some((bytes) => {
    const { templates, instances } = decodeInstancedShard(new Uint8Array(bytes));
    return instances.some(({ templateIndex, transform: t }) => {
      const [x, y, z] = templates[templateIndex].origin;
      return [0, 4, 8].some((row) => Math.abs(t[row] * x + t[row + 1] * y + t[row + 2] * z + t[row + 3]) > INSTANCE_REACH_M);
    });
  });
}

/**
 * Throws for an entry stored, before #14592, while its model was added beside a far one: it is at
 * the other model's offset and its precision is gone. The callers drop it and the file is meshed again.
 * An entry on its own offset says so and always serves: a model longer than the limit cannot do better.
 */
export function assertCachedInOwnFrame(hit: Pick<CacheResult, 'ownFrame'>, shards: readonly ArrayBuffer[]): void {
  if (!hit.ownFrame && beyondInstanceReach(shards)) throw new Error('cache entry was meshed against a distant model\'s offset');
}

/**
 * Move a decoded entry onto the scene's offset, in place for the geometry; the moved copy is never
 * stored, so rounding does not add up. False when it would end up beyond the limit: the entry stays
 * good for other scenes, and this load meshes the file.
 * With no offset in the scene the model keeps its own, as a freshly meshed one does.
 */
export function joinSceneOffset(hit: DecodedCachedModel, offset: Readonly<Vec3> | undefined): boolean {
  if (!offset) return true;
  const { x, y, z } = rtcRebaseDeltaFor(hit.geometry.coordinateInfo, offset);
  if (x === 0 && y === 0 && z === 0) return true;
  const shards = moveGeometryParts(hit.geometry, hit.instancedShards, { x: -x, y: -y, z: -z });
  if (beyondInstanceReach(shards)) return false;
  hit.instancedShards = shards;
  hit.geometry.coordinateInfo = rebaseCoordinateInfoOntoRtcAnchor(hit.geometry.coordinateInfo, offset);
  return true;
}
