/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { DecodedInstancedShard } from '@ifc-lite/geometry';
import { measureInstance, readInstanceSource, type InstanceExtent, type InstancePointMap } from './instance-frame.js';
import { prepareInstancedRender } from './instanced-render.js';
import { templateLocalBox } from './scene-instance-upload.js';

/** Add a decoded shard that is not on the GPU yet to `extent`, as `Scene.measureModelInstances` measures one that is. */
export function measureShardInstances(extent: InstanceExtent, shard: DecodedInstancedShard, map: InstancePointMap, toleranceM: number): void {
  for (const template of prepareInstancedRender(shard)) {
    if (template.positions.length === 0 || template.indices.length === 0) continue; // never uploaded
    const box = templateLocalBox(template.positions), source = readInstanceSource(template.instanceBuffer, template.canonicalAnchors);
    for (let i = 0; i < template.instanceCount; i++) measureInstance(extent, map, source, i, box, template.entityIds[i], toleranceM);
  }
}
