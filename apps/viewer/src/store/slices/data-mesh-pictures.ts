/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The picture of an image texture is not in the model file, so a re-meshed
 * mesh arrives without it and takes it from the meshes the model shows. The
 * mesh it replaces may be the last to hold that picture, and an undo asks for
 * it again: the pictures of replaced meshes stay known while the model does.
 */

import type { MeshData, MeshTextureRef } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';

/** Per model, decoded pictures by texture record and file name. */
const known = new WeakMap<IfcDataStore, Map<string, ImageBitmap>>();
const keyOf = (ref: MeshTextureRef) => `${ref.textureId} ${ref.url}`;

/**
 * Collects pictures for `incoming` in the walk that prunes the old meshes, so
 * a replacement walks the model's meshes once. `visit` each mesh of that walk,
 * then `attach`.
 */
export function pictureHandover(store: IfcDataStore | null | undefined, incoming: Iterable<readonly MeshData[]>) {
  const bare = new Map<MeshData, string>();
  for (const meshes of incoming) {
    for (const mesh of meshes) if (mesh.textureRef && !mesh.textureBitmap) bare.set(mesh, keyOf(mesh.textureRef));
  }
  const wanted = new Set(bare.values());
  const pictures = (store && known.get(store)) ?? new Map<string, ImageBitmap>();
  return {
    visit({ textureRef, textureBitmap }: MeshData, removed: boolean): void {
      // A picture that was closed since has no size and cannot be drawn.
      if (!textureRef || !textureBitmap?.width || !(removed || wanted.size > 0)) return;
      const key = keyOf(textureRef);
      if (!removed && !wanted.has(key)) return;
      pictures.set(key, textureBitmap);
      if (store) known.set(store, pictures);
    },
    attach(): void {
      for (const [mesh, key] of bare) {
        const picture = pictures.get(key);
        if (picture?.width) mesh.textureBitmap = picture;
      }
    },
  };
}
