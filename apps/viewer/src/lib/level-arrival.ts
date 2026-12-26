/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Exploded lifts for arriving GPU-instanced shards (#14862). Loaded only by lazy
 * viewport/replay code; startup code reads level state from `level-state.ts` so
 * `sourceDisplacement` and the renderer's instancing modules stay off startup.
 */

import type { DecodedInstancedShard } from '@ifc-lite/geometry';
import { sourceDisplacement, type InstanceFrame } from '@ifc-lite/renderer/core';

export { currentLevelYForModels, placeNewMeshesAtCurrentLevel } from './level-state.js';

/** What lifts `instance` by `dy` metres on screen, before `frame`, the alignment it is drawn in. In the render frame (Y up). */
export function liftInShard({ transform: t }: DecodedInstancedShard['instances'][number], dy: number, frame?: InstanceFrame | null): [number, number, number] {
  return frame ? sourceDisplacement(frame.map, [t[3], t[11], -t[7]], [0, dy, 0]) : [0, dy, 0];
}

/** Apply Exploded lifts to instances in a newly decoded shard. They go into `offset` (IFC Z-up), beside the f32
 * transform: far from the origin that has no room for them, and the stored copy keeps the exact lift.
 * IDs must be globalized before this is called. Instances of `except` are left where they are.
 * `frame`: the alignment the shard is about to be drawn in, which is applied after the lift; the lift is
 * written so that it still shows as `dy` metres (#14862).
 */
export function liftNewInstancedOccurrences(
  shard: DecodedInstancedShard,
  currentLevelY: ReadonlyMap<number, number>,
  frame?: InstanceFrame | null,
  except?: { has(id: number): boolean },
): void {
  if (currentLevelY.size === 0) return;
  for (const instance of shard.instances) {
    if (except?.has(instance.entityId)) continue;
    const dy = currentLevelY.get(instance.entityId);
    if (dy === undefined || dy === 0) continue;
    const [x, y, z] = liftInShard(instance, dy, frame), [ox, oy, oz] = instance.offset ?? [0, 0, 0];
    instance.offset = [ox + x, oy - z, oz + y];
  }
}
