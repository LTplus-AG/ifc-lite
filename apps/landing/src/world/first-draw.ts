/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Draws things where nobody sees them, before they are shown. A shader that is ready may still cost a good part of a
 * second when something is drawn with it for the first time: some cards finish it only then, for the kind of target it
 * is drawn into. A few of those in one picture, and the page stands still.
 */
import { type Camera, Light, type Object3D, type Scene, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import type { Step } from './building.js';

const LAYER = 31;
const patches = new WeakMap<WebGLRenderTarget, WebGLRenderTarget>();

/** A few pixels of the same kind as this target: format, samples and depth. */
function patchOf(target: WebGLRenderTarget): WebGLRenderTarget {
  let patch = patches.get(target);
  if (!patch) {
    const made = target.clone();
    made.setSize(8, 8);
    // It goes with the target. Where that one only changes its size, the patch is back with the next draw.
    target.addEventListener('dispose', () => made.dispose());
    patches.set(target, (patch = made));
  }
  return patch;
}

/**
 * Draws these objects of `scene` and nothing else of it, whether the camera sees them or not. Shadows are left as they
 * are unless `shadows` says otherwise: one that is drawn once only would keep nothing but these objects, and be drawn
 * with a shader that may not be ready yet.
 */
export function drawAlone(renderer: WebGLRenderer, scene: Object3D, camera: Camera, objects: readonly Object3D[], target: WebGLRenderTarget, shadows = false): void {
  scene.traverse((object) => { if (object instanceof Light) object.layers.enable(LAYER); });
  const { shadowMap } = renderer;
  const [before, { mask }, { autoUpdate }] = [renderer.getRenderTarget(), camera.layers, shadowMap];
  const culled = objects.map((object) => object.frustumCulled);
  for (const object of objects) {
    object.layers.enable(LAYER);
    object.frustumCulled = false;
  }
  camera.layers.set(LAYER);
  shadowMap.autoUpdate = shadows && autoUpdate;
  try {
    renderer.setRenderTarget(patchOf(target));
    renderer.clear();
    renderer.render(scene as Scene, camera); // A pass draws a mesh alone, and three takes that as well.
  } catch (error) {
    // Nobody misses this picture. What it was to get ready is made when the thing is shown.
    console.warn('[world] something could not be drawn out of sight', error);
  } finally {
    renderer.setRenderTarget(before);
    camera.layers.mask = mask;
    shadowMap.autoUpdate = autoUpdate;
    objects.forEach((object, n) => {
      object.layers.disable(LAYER);
      object.frustumCulled = culled[n];
    });
  }
}

/** Uses the shader of this step once. What is drawn to the canvas itself has no such rehearsal. */
export function drawFirst(renderer: WebGLRenderer, { object, material, scene, camera, target }: Step): void {
  if (!target) return;
  const own = object.material;
  // Its other materials may not be ready yet.
  Object.assign(object, { material });
  try {
    drawAlone(renderer, scene, camera, [object], target);
  } finally {
    Object.assign(object, { material: own });
  }
}
