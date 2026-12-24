/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isSeededSnapshot } from '@/lib/object-count';
import { getOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { peekViewerStore } from '@/store/viewerStoreHandle';
import { storedSceneRead } from './stored-scene-read';

/** What is asked for its scene: the renderer, or a part of it. */
type SceneHost = { getScene?: () => object | null | undefined };

/** Whether the scene's CPU pieces were released (feature-detected: `SceneContents` does not publish it). */
export function sceneGeometryReleased(renderer: SceneHost): boolean {
  // A host stub without a scene (or none yet) has released nothing.
  if (typeof renderer.getScene !== 'function') return false;
  const scene: object | null | undefined = renderer.getScene();
  if (!scene) return false;
  return 'isGeometryDataReleased' in scene && typeof scene.isGeometryDataReleased === 'function'
    && scene.isGeometryDataReleased() === true;
}

/**
 * Whether the scene holds any released shapes: all of them, or only the instances of some model. Another model
 * that joins after a release makes the scene as a whole resident again, but not the instances released before (#14894).
 */
export function sceneHoldsReleasedShapes(renderer: SceneHost): boolean {
  if (sceneGeometryReleased(renderer)) return true;
  const scene = renderer.getScene?.() as { getReleasedInstanceModelIndices?: () => number[] } | null | undefined;
  return (scene?.getReleasedInstanceModelIndices?.().length ?? 0) > 0;
}

/** Whether any visible model keeps its flat meshes in a browser-stored copy (#14770). */
export function hasVisibleStoredFlatModels(): boolean {
  const state = peekViewerStore()?.getState();
  if (!state) return false;
  for (const model of state.models.values()) {
    if (model.visible === false || !model.geometryResult) continue;
    if ((model.ifcDataStore && getOpfsAnalysisBacking(model.ifcDataStore)) || isSeededSnapshot(model.geometryResult)) {
      return true;
    }
  }
  return false;
}

/** Whether measuring and snapping must read shapes back asynchronously (released, reopened stored copy, or draw-first reopen in flight). */
export function sceneNeedsMeasureReadback(renderer: SceneHost): boolean {
  return sceneHoldsReleasedShapes(renderer) || hasVisibleStoredFlatModels() || Boolean(storedSceneRead());
}
