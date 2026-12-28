/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The shapes the daylight and Trace work from, with those a reopened model keeps in its stored copy (#14932).
 *
 * Such a model is drawn from stored graphics data: the renderer's scene has only its instanced shapes, so a walk of
 * the scene alone lights a house without walls. The flat ones are read here when a light or a picture is worked out,
 * and go when it is done. All of them or none: what cannot be read whole is refused with a `ModelShapesUnreadableError`.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer/core';
import {
  assertBoundInPlace, assertModelShapesComplete, bindStoredModels, drawsStoredMeshes, keepsFlatMeshesStored, ModelShapesChangedError,
  readStoredModels, shapeEdits, withStoredFlatMeshes, type StoredMeshes,
} from '@/lib/geometry-backing/stored-flat-meshes';
import { storedModelChangesSettled } from '@/lib/geometry-backing/stored-model-residency';
import { storedSceneRead } from '@/lib/geometry-backing/stored-scene-read';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { viewerEntityStore, viewerEntityType } from '@/components/viewer/walk/walkEntityType.js';
import { hasOpfsFlatEntity } from '@/services/opfs-cache/opfs-analysis-backing';
import type { FederatedModel } from '@/store';
import { getViewerState } from '@/store/viewerStoreHandle';
import { objectIdentity } from '@/utils/objectIdentity.js';
import { isPhotorealExcludedType } from './photoreal-merged-mesh.js';
import type { PhotorealSceneSource } from './photoreal-scene.js';
import { photorealPresetKey } from './photoreal-viewer-lookups.js';

type Scene = ReturnType<Renderer['getScene']>;

const reopenedModels = (): FederatedModel[] => [...getViewerState().models.values()].filter(keepsFlatMeshesStored);

/**
 * Waits for the data of a model that is drawn before it is read (#14752): until then its instanced shapes are all that
 * is known of it. A drawing that is withdrawn ends the wait for that model alone. Undefined when no model waits, so that
 * nobody yields for nothing.
 */
export function drawnModelsRead(signal: AbortSignal): Promise<unknown> | undefined {
  return storedSceneRead(signal)?.catch(() => { signal.throwIfAborted(); }).then(() => drawnModelsRead(signal));
}

/**
 * Everything the picture shows, in the place where it shows it. Reads the stored copies of the visible reopened
 * models; without a reopened model it is `scene` itself. Hold it only while collecting: it keeps what was read.
 */
export async function readDrawnShapes(scene: Scene, signal: AbortSignal): Promise<PhotorealSceneSource> {
  for (;;) {
    // A turn or move that waits for a reopened model's shapes comes first (#14787). Of a model closed meanwhile nothing is shown.
    try { (await storedModelChangesSettled(undefined, signal))?.(); } catch (error) { if (!(error instanceof ModelShapesChangedError)) throw error; continue; }
    signal.throwIfAborted();
    const reopened = reopenedModels();
    if (reopened.length === 0) return scene;
    // Edits do not refuse it: the daylight and Trace start again by themselves when one changes what is shown.
    const bound = bindStoredModels(reopened.filter(drawsStoredMeshes).map(({ id }) => id), true);
    if (!bound) return drawnShapes(scene, undefined);
    try {
      assertBoundInPlace(bound); // before anything is read
      const stored = await readStoredModels(bound);
      signal.throwIfAborted();
      assertBoundInPlace(bound);
      return drawnShapes(scene, stored);
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof ModelShapesChangedError)) throw error;
      // Closed, meshed again or moved while it was read: take the models as they are now.
    }
  }
}

function drawnShapes(scene: Scene, stored: StoredMeshes | undefined): PhotorealSceneSource {
  // A hidden reopened model leaves the picture whole, but its instances stay in the scene.
  const shown = function* <T extends { modelIndex?: number }>(pieces: Iterable<T> = []): Iterable<T> {
    const indices = modelIndices(getViewerState().models);
    const hidden = new Set(reopenedModels().filter((model) => model.visible === false).map(({ id }) => indices.get(id)));
    for (const piece of pieces) if (!hidden.has(piece.modelIndex ?? 0)) yield piece;
  };
  const flat = function* (): Iterable<MeshData> { if (stored) yield* placedStoredMeshes(scene, stored); };
  const { iterateFlatMeshData, iterateInstancedPieces } = scene;
  return {
    *iterateMeshData() { yield* shown(scene.iterateMeshData?.()); yield* flat(); },
    ...(iterateFlatMeshData && iterateInstancedPieces ? {
      *iterateFlatMeshData() { yield* iterateFlatMeshData.call(scene); yield* flat(); },
      iterateInstancedPieces: () => shown(iterateInstancedPieces.call(scene)),
    } : {}),
  };
}

/** The stored meshes that nothing in the scene replaces, in global ids. Placed as the walk starts: one that starts again has the place of then. */
function* placedStoredMeshes(scene: Scene, stored: StoredMeshes): Iterable<MeshData> {
  const state = getViewerState();
  for (const id of stored.flat.keys()) {
    const model = state.models.get(id);
    if (!model?.geometryResult) throw new ModelShapesChangedError(model ?? { id, name: '' });
    if (model.visible === false) continue;
    const { meshes } = withStoredFlatMeshes(model.geometryResult, stored, id);
    // An element with an appearance preview has its shape in the scene alone.
    assertModelShapesComplete(state, model, [...meshes, ...scene.iterateFlatMeshData?.() ?? []], meshes.length);
    if (!scene.placeAppearanceSource) throw new Error('The scene cannot place the stored shapes of a reopened model');
    const inMemory = new Set(model.geometryResult.meshes);
    for (const mesh of meshes) {
      if (inMemory.has(mesh) || scene.hasMeshData(mesh.expressId)) continue; // the scene gives it
      yield scene.placeAppearanceSource(mesh);
    }
  }
}

/**
 * Changes when the stored shapes, their place or their material presets may have changed; empty without a reopened
 * model. Nothing is read for it. What is shown of them (hidden and isolated elements, colours) is the caller's part.
 */
export function storedShapesKey(scene: Scene): string {
  const state = getViewerState(), indices = modelIndices(state.models);
  return reopenedModels().map((model) => {
    const { id, ifcDataStore: store, geometryResult } = model, index = indices.get(id) ?? 0;
    return JSON.stringify([
      id, model.visible !== false, objectIdentity(store), objectIdentity(geometryResult?.meshes), geometryResult?.meshes.length,
      objectIdentity(geometryResult?.coordinateInfo), scene.getModelTranslation?.(index), scene.getModelRotation?.(index),
      shapeEdits(state, id).count, store && photorealPresetKey(store, state.getMutationView(id)),
    ]);
  }).join('|');
}

/** Whether a stored copy has a shape of the element that Trace shows: `hasPhotorealEntity` for what the scene does not list. */
export function isStoredPhotorealEntity(globalId: number): boolean {
  const entity = viewerEntityStore(globalId);
  return Boolean(entity && hasOpfsFlatEntity(entity.dataStore, entity.expressId) && !isPhotorealExcludedType(viewerEntityType(globalId)));
}
