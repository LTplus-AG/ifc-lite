/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Collected Render-mode geometry → MuTracer meshes (#12386): one mesh per
 * merged material group, sharing one `OpenPBRMaterial` per appearance.
 *
 * A rebuild sends only the groups that changed (#12593). The others keep
 * their `Mesh` from the previous scene, so MuTracer keeps their BLASes and
 * the main thread neither copies nor transfers them again.
 */

import { Geometry, GeometryAttribute, Mesh, OpenPBRMaterial } from '@meimu/mutracer';
import { photorealMaterialKey, photorealMaterialParams } from './photoreal-materials.js';
import { isFreshGroup, type PhotorealSceneData } from './photoreal-scene.js';

export class PhotorealMeshes {
  private held = new Map<string, Mesh>();
  private readonly materials = new Map<string, OpenPBRMaterial>();

  /** The meshes of `data`, reusing held meshes for its retained groups. */
  update(data: PhotorealSceneData): Mesh[] {
    const next = new Map<string, Mesh>();
    for (const group of data.groups) {
      let mesh = this.held.get(group.id);
      if (isFreshGroup(group)) {
        const key = photorealMaterialKey(group.material);
        let material = this.materials.get(key);
        if (!material) {
          material = new OpenPBRMaterial(photorealMaterialParams(group.material));
          this.materials.set(key, material);
        }
        const geometry = new Geometry({
          position: new GeometryAttribute(group.positions, 3),
          normal: new GeometryAttribute(group.normals, 3),
          indices: new GeometryAttribute(group.indices, 1),
        });
        mesh = new Mesh(geometry, material);
      } else if (!mesh) {
        throw new Error(`Render scene retains group ${group.id}, which the worker does not hold`);
      }
      next.set(group.id, mesh);
    }
    this.held = next;
    const used = new Set(Array.from(next.values(), (mesh) => mesh.materials[0]));
    for (const [key, material] of this.materials) if (!used.has(material)) this.materials.delete(key);
    return [...next.values()];
  }
}
