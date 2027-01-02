/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ViewerState } from '@/store';

/** Whether the terrain of the surroundings is drawn with an image, such as aerial photos, whatever the style. */
export function terrainShowsImage({ siteContextCategories, models }: Pick<ViewerState, 'siteContextCategories' | 'models'>): boolean {
  const terrainId = siteContextCategories.terrain?.modelId;
  const meshes = terrainId ? models.get(terrainId)?.geometryResult?.meshes : undefined;
  return meshes?.some(mesh => mesh.textureRef || mesh.textureBitmap || mesh.texture) ?? false;
}
