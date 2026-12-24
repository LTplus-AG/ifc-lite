/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Gets a loaded level onto the GPU in small steps, so the first frame that shows it costs nothing extra. */
import { Light, Material, Mesh, Object3D, Scene, Texture, WebGLRenderer } from 'three';
import { indexTriangles } from './picking.js';
import { makeTarget } from './quad.js';
import type { LevelScene } from './scene.js';

const WARM_LAYER = 31;
const CHUNK = 12;
const patch = makeTarget('warm-up', { depth: true });
patch.setSize(8, 8);

const isTexture = (value: unknown): value is Texture => value instanceof Texture;

export function materialsOf(object: Object3D): Material[] {
  const material = (object as Object3D & { material?: Material | Material[] }).material;
  return material === undefined ? [] : Array.isArray(material) ? material : [material];
}

function texturesOf(scene: Scene): Set<Texture> {
  const found = new Set<Texture>();
  if (isTexture(scene.background)) found.add(scene.background);
  scene.traverse((object) => {
    for (const material of materialsOf(object)) {
      for (const value of Object.values(material)) if (isTexture(value)) found.add(value);
      const { uniforms } = material as Material & { uniforms?: Record<string, { value: unknown }> };
      for (const uniform of Object.values(uniforms ?? {})) if (isTexture(uniform?.value)) found.add(uniform.value);
    }
  });
  return found;
}

/** Yields after every step that costs time. The caller decides how many steps fit in a frame. */
export function* warm(renderer: WebGLRenderer, layer: LevelScene): Generator<void> {
  const { scene, camera } = layer;
  for (const texture of texturesOf(scene)) {
    // Textures made on the GPU have nothing to upload.
    if (!texture.image || 'isRenderTargetTexture' in texture && texture.isRenderTargetTexture) continue;
    renderer.initTexture(texture);
    yield;
  }
  // Draw the level a dozen objects at a time into a few pixels: that uploads its buffers.
  const drawn: Object3D[] = [];
  scene.traverse((object) => {
    if (object instanceof Light) object.layers.enable(WARM_LAYER);
    else if ('geometry' in object) drawn.push(object);
  });
  const mask = camera.layers.mask;
  for (let i = 0; i < drawn.length; i += CHUNK) {
    const chunk = drawn.slice(i, i + CHUNK);
    const culled = chunk.map((object) => object.frustumCulled);
    for (const object of chunk) {
      object.layers.enable(WARM_LAYER);
      object.frustumCulled = false;
    }
    camera.layers.set(WARM_LAYER);
    renderer.setRenderTarget(patch);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    camera.layers.mask = mask;
    chunk.forEach((object, n) => {
      object.layers.disable(WARM_LAYER);
      object.frustumCulled = culled[n];
    });
    yield;
  }
  // The first look under the pointer should not have to do this.
  for (const object of layer.level.pickables ?? []) {
    if (!(object instanceof Mesh)) continue;
    indexTriangles(object.geometry);
    yield;
  }
}
