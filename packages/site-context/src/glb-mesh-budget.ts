/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { GltfContainerJson } from './glb-format.js';
import { SiteContextFormatError } from './glb-validation.js';

/** Charge occurrences, not just unique buffers: each decoded feature owns a copy. */
export function validateMeshBudget(json: GltfContainerJson, scalarLimit = 100_000_000): void {
  let remaining = scalarLimit;
  for (const node of json.nodes ?? []) {
    if (node.mesh === undefined) continue;
    if (!Number.isSafeInteger(node.mesh) || node.mesh < 0 || !Array.isArray(json.meshes)) throw new SiteContextFormatError('invalid mesh reference');
    const mesh = json.meshes[node.mesh];
    if (!mesh || !Array.isArray(mesh.primitives) || mesh.primitives.length !== 1) throw new SiteContextFormatError('context meshes require exactly one primitive');
    const primitive = mesh.primitives[0];
    if (!primitive || !primitive.attributes || (primitive.mode !== undefined && primitive.mode !== 4)) throw new SiteContextFormatError('context meshes require triangle primitives');
    if (Object.keys(primitive.attributes).some((name) => name !== 'POSITION' && name !== 'NORMAL' && name !== 'TEXCOORD_0')) throw new SiteContextFormatError('unsupported context vertex attribute');
    if (Reflect.has(mesh, 'weights') || Reflect.has(primitive, 'targets') || Reflect.has(primitive, 'extensions')) throw new SiteContextFormatError('context meshes do not support morph targets or primitive extensions');
    for (const [index, width] of [
      [primitive.attributes.POSITION, 3], [primitive.attributes.NORMAL, 3], [primitive.indices, 1],
      ...(primitive.attributes.TEXCOORD_0 === undefined ? [] : [[primitive.attributes.TEXCOORD_0, 2]]),
    ]) {
      if (!Number.isSafeInteger(index) || index < 0 || !Array.isArray(json.accessors)) throw new SiteContextFormatError('invalid accessor reference');
      const accessor = json.accessors[index];
      if (!accessor || !Number.isSafeInteger(accessor.count) || accessor.count < 0) throw new SiteContextFormatError('invalid accessor count');
      remaining -= accessor.count * width;
      if (remaining < 0) throw new SiteContextFormatError('context exceeds decoded geometry budget');
    }
  }
}
