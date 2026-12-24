/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Repeated (instanced) shapes that an appearance preview hides in the scene, where it draws a replacement (#14813).
 *
 * A clash run reads the scene model by model, so a preview could take a shape, and its clashes, out of the run. The
 * replacement of a preview is only in the scene; once it is applied, the model has it as an ordinary mesh.
 */

import { ModelShapesUnreadableError } from '@/lib/geometry-backing/stored-flat-meshes';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import type { FederatedModel, ViewerState } from '@/store';

function sceneInstances() {
  const scene = getGlobalRenderer()?.getScene();
  return typeof scene?.getInstancedClashSnapshot === 'function' ? scene.getInstancedClashSnapshot() : null;
}

/** The global ids whose repeated shapes are hidden now. Take it before the first wait of a run that reads the scene itself. */
export function hiddenInstances(): ReadonlySet<number> {
  const snap = sceneInstances();
  return new Set(snap && [...snap.entityMap.keys()].filter((id) => snap.isSuppressed(id)));
}

/**
 * Refuse a model of which one of the `hidden` shapes would be missing. The message asks to apply or cancel the preview.
 * An element with a mesh of its own is whole without the hidden shape, and a deleted one is meant to be gone.
 */
export function assertNoShapeHidden(state: ViewerState, model: FederatedModel, hidden: ReadonlySet<number> = hiddenInstances()): void {
  const snap = hidden.size > 0 ? sceneInstances() : null;
  if (!snap) return;
  const owner = modelIndices(state.models).get(model.id);
  const own = (id: number) => snap.entityMap.get(id)?.some(({ templateIndex }) => {
    const template = snap.templates[templateIndex];
    return template && (owner === undefined || (template.modelIndex ?? (state.models.size <= 1 ? 0 : undefined)) === owner);
  });
  const remeshed = new Set(model.geometryResult?.meshes.map((mesh) => mesh.expressId));
  const edits = state.getMutationView(model.id);
  for (const id of hidden) {
    const local = state.resolveGlobalIdInModel(model.id, id)?.expressId;
    if (local === undefined || remeshed.has(id) || edits?.isDeleted(local) || !own(id)) continue;
    throw new ModelShapesUnreadableError(model, new Error(`The repeated shape of element ${id} is hidden by an appearance preview`));
  }
}
