/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { useIfc } from '@/hooks/useIfc';
import type { ViewerState } from '@/store';

type LoadFile = ReturnType<typeof useIfc>['loadFile'];

/**
 * Load `file` in place of the scene and return the figures of that file (#14917).
 *
 * The load gets a model id of its own, because the active model can be another one by the time it
 * returns: a load that a newer one replaces returns like any other. Its model is gone then, and it rejects.
 */
export async function loadAndCount(
  loadFile: LoadFile,
  getState: () => Pick<ViewerState, 'models'>,
  file: File,
): Promise<{ entities: number; triangles: number; vertices: number }> {
  const modelId = crypto.randomUUID();
  let failure: string | undefined;
  await loadFile(file, { kind: 'primary', modelId }, { onLoadError: (message) => { failure = message; } });
  const model = getState().models.get(modelId);
  if (!model) throw new Error(failure ?? 'This load was replaced by a newer one');
  return {
    entities: model.ifcDataStore?.entities?.count ?? 0,
    triangles: model.geometryResult?.totalTriangles ?? 0,
    vertices: model.geometryResult?.totalVertices ?? 0,
  };
}
