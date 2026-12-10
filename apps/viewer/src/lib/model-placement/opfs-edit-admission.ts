/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ViewerState } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { hasOpfsFlatEntity } from '@/services/opfs-cache/opfs-analysis-backing';
import { meshIsResident } from '@/lib/geometry-backing/geometry-readback';

/** Synchronous placement actions require editable flat meshes. Opening in
 * Edit mode follows the standard loader, which supplies those meshes. */
export function opfsPlacementRefusal(models: ViewerState['models'], modelId: string, localId: number): string | null {
  const model = models.get(modelId);
  const store = model?.ifcDataStore;
  if (!store || !hasOpfsFlatEntity(store, localId)) return null;
  const globalId = toGlobalIdFromModels(models, modelId, localId);
  return model.geometryResult?.meshes.some(mesh => mesh.expressId === globalId && meshIsResident(mesh))
    ? null : 'Reopen this IFC with Edit mode on to load editable geometry.';
}
