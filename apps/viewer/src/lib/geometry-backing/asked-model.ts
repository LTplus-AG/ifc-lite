/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The model an export was asked for (#14812). An export waits until the one before it has finished, and a file loaded
 * in place of a model keeps its id: looked up by id after the wait, the new model would be saved under the old name.
 */

import type { GeometryResult } from '@ifc-lite/geometry';
import { getViewerState } from '@/store/viewerStoreHandle';
import { keepsFlatMeshesStored, ModelShapesChangedError } from './stored-flat-meshes';

/**
 * Call when the export is asked for. The returned check goes where the export starts to read the model, and throws when
 * that model was closed or replaced since. An id the store does not know (the legacy single model) is not checked.
 * A model loaded again to line up with others keeps its file and date too, so the parsed data decides; the shapes do
 * for a model that has none yet.
 *
 * It returns the geometry to write: the given one, except for a reopened model whose shapes came into memory meanwhile
 * because it was turned (#14787). What was given for that one lacks them.
 */
export function askedModel(modelId: string | undefined): <G extends GeometryResult | null | undefined>(given: G) => G | GeometryResult {
  const asked = modelId === undefined ? undefined : getViewerState().models.get(modelId);
  const stored = asked !== undefined && keepsFlatMeshesStored(asked);
  return (given) => {
    if (!asked) return given;
    const now = getViewerState().models.get(asked.id);
    const loadedAgain = asked.ifcDataStore ? now?.ifcDataStore !== asked.ifcDataStore : now?.geometryResult?.meshes !== asked.geometryResult?.meshes;
    if (!now || loadedAgain || now.loadedAt !== asked.loadedAt || now.sourceFile !== asked.sourceFile) throw new ModelShapesChangedError(asked);
    return stored && now.geometryResult && !keepsFlatMeshesStored(now) ? now.geometryResult : given;
  };
}
