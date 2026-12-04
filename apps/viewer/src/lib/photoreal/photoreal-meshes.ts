/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Collected Render-mode geometry → MuTracer meshes (#12386): one mesh per
 * merged material group, sharing one `OpenPBRMaterial` per appearance.
 */

import { Geometry, GeometryAttribute, Mesh, OpenPBRMaterial } from '@meimu/mutracer';
import { photorealMaterialKey, photorealMaterialParams } from './photoreal-materials.js';
import type { PhotorealSceneData } from './photoreal-scene.js';

export function photorealMeshes(data: PhotorealSceneData): Mesh[] {
  const materials = new Map<string, OpenPBRMaterial>();
  return data.groups.map((group) => {
    const key = photorealMaterialKey(group.material);
    let material = materials.get(key);
    if (!material) {
      material = new OpenPBRMaterial(photorealMaterialParams(group.material));
      materials.set(key, material);
    }
    const geometry = new Geometry({
      position: new GeometryAttribute(group.positions, 3),
      normal: new GeometryAttribute(group.normals, 3),
      indices: new GeometryAttribute(group.indices, 1),
    });
    return new Mesh(geometry, material);
  });
}
