/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Gets a loaded level onto the GPU in small steps, so the first frame that shows it costs nothing extra. */
import { Light, Material, Mesh, Object3D, Scene, Texture, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import type { Step } from './building.js';
import { drawAlone, drawFirst } from './first-draw.js';
import { indexTriangles } from './picking.js';
import type { LevelScene } from './scene.js';

const CHUNK = 12;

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

/** What is known about the shaders of a level while it is made ready. */
export interface News {
  /** Shaders that were new to the card and are ready, but nothing has been drawn with them. */
  fresh: Step[];
  /** All of them are ready. */
  complete: boolean;
}

/**
 * Yields after every step that costs time, and says when to go on: at once if there is time left in this frame, not
 * before the next picture, or when there is news of the shaders.
 */
export function* warm(renderer: WebGLRenderer, { scene, camera, level }: LevelScene, target: WebGLRenderTarget, news: News): Generator<'at once' | 'next picture' | 'news'> {
  for (const texture of texturesOf(scene)) {
    // Textures made on the GPU have nothing to upload.
    if (!texture.image || 'isRenderTargetTexture' in texture && texture.isRenderTargetTexture) continue;
    renderer.initTexture(texture);
    yield 'at once';
  }
  // The first look under the pointer should not have to do this.
  for (const object of level.pickables ?? []) {
    if (!(object instanceof Mesh)) continue;
    indexTriangles(object.geometry);
    yield 'at once';
  }
  // The card may finish a new shader only when something is drawn with it, so each gets a picture of its own.
  while (news.fresh.length > 0 || !news.complete) {
    const step = news.fresh.shift();
    if (step) drawFirst(renderer, step);
    yield step ? 'next picture' : 'news';
  }
  // Draw everything a dozen objects at a time: that uploads their buffers.
  const drawn: Object3D[] = [];
  scene.traverse((object) => { if ('geometry' in object) drawn.push(object); });
  for (let i = 0; i < drawn.length; i += CHUNK) {
    drawAlone(renderer, scene, camera, drawn.slice(i, i + CHUNK), target);
    yield 'at once';
  }
  // Shadows come last, when everything that throws one can be drawn: some are drawn once and then kept.
  let casts = false;
  scene.traverse((object) => { casts ||= object instanceof Light && object.castShadow; });
  if (casts) drawAlone(renderer, scene, camera, drawn, target, true);
}
