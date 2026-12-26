/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Arriving-shard placement and lift capture for moved shapes (#14895, #14862).
 * Loaded only by lazy viewport/recovery code; startup callers use `shape-moves.ts`
 * so `level-arrival.ts` and the renderer's instancing modules stay off startup.
 */

import type { DecodedInstancedShard } from '@ifc-lite/geometry';
import type { InstanceFrame } from '@ifc-lite/renderer/core';
import { liftInShard, liftNewInstancedOccurrences } from '@/lib/level-arrival';
import { hasShapeMoveListeners, instanceMovesOf, movedShard, type Move } from './shape-moves';

export { moveShapes, noteInstancesLifted, subscribeShapeMoves, writeShapes, type Move } from './shape-moves';

/** Add to `lifts` how far `shard`'s instances are lifted when they are drawn in `frame`. */
export function collectInstanceLifts(
  shard: DecodedInstancedShard, currentLevelY: ReadonlyMap<number, number> | undefined, frame: InstanceFrame | null, lifts = new Map<number, Move>(),
): Map<number, Move> {
  if (hasShapeMoveListeners() && currentLevelY?.size) for (const instance of shard.instances) {
    const y = currentLevelY.get(instance.entityId);
    if (y && !lifts.has(instance.entityId)) lifts.set(instance.entityId, liftInShard(instance, y, frame));
  }
  return lifts;
}

/**
 * Put a newly decoded `shard` where its elements are: at their storey lift, and a later part of an element that was
 * moved before at the place of the other parts. The stored copy has one move per element, so both must agree.
 * `frame` is the alignment it is about to be drawn in (`liftNewInstancedOccurrences`).
 */
export function placeArrivingShard(modelId: string, shard: DecodedInstancedShard, currentLevelY: ReadonlyMap<number, number>, frame?: InstanceFrame | null): DecodedInstancedShard {
  const moves = instanceMovesOf(modelId);
  liftNewInstancedOccurrences(shard, currentLevelY, frame, moves);
  return movedShard(shard, moves);
}
