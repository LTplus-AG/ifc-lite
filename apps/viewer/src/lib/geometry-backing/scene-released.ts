/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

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
