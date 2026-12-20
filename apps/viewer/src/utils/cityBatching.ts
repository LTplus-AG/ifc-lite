/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { Bounds } from '../components/viewer/streamingBounds.js';
import type { Renderer } from '@ifc-lite/renderer/core';
import { getGlobalRenderer, isGlobalRendererConfigured, subscribeGlobalRenderer } from '../lib/renderer-ref.js';
import { readPerfFlag } from '../lib/perf/flags.js';

type Scene = ReturnType<Renderer['getScene']>;
type ConfigurableScene = Scene & {
  getSpatialChunking(): Parameters<Scene['setSpatialChunking']>[0];
  setQuantizedBatches(value: boolean): void;
};
function configurable(scene: Scene): scene is ConfigurableScene {
  return 'getSpatialChunking' in scene && typeof scene.getSpatialChunking === 'function'
    && 'setQuantizedBatches' in scene && typeof scene.setQuantizedBatches === 'function';
}
const overrides = new WeakMap<Scene, ReturnType<ConfigurableScene['getSpatialChunking']>>();
// A bounded hint for editable, georeferenced tessellation exports. The early
// scout can upload before the first React mesh effect. Choose the policy at
// admission using the existing format probe, without reading more file bytes.
export function isTiledCity(bytes: number, head: ArrayBuffer): boolean {
  if (bytes < 1024 ** 3) return false;
  const sample = new TextDecoder().decode(new Uint8Array(head, 0, Math.min(head.byteLength, 4096))).toUpperCase();
  return sample.includes('IFCMAPCONVERSION(')
    && (sample.match(/IFCCARTESIANPOINTLIST3D\s*\(/g)?.length ?? 0) >= 4
    && (sample.match(/IFCTRIANGULATEDFACESET\s*\(/g)?.length ?? 0) >= 4;
}

// A primary file can arrive before the viewport mounts. Keep only the decision,
// never the file or header, until the configured renderer takes ownership.
let unsubscribe: (() => void) | undefined;

export function resetCityBatching(renderer: Renderer | null | undefined): void {
  unsubscribe?.();
  unsubscribe = undefined;
  const scene = renderer?.getScene();
  if (!renderer || !scene || !overrides.has(scene)) return;
  scene.setSpatialChunking(overrides.get(scene) ?? null);
  overrides.delete(scene);
  void renderer.enableQuantizedBatches();
}

export function configureCityBatching(renderer: Renderer | null, bytes: number, head: ArrayBuffer): void {
  if (!isTiledCity(bytes, head)
    || readPerfFlag('chunks') !== undefined || readPerfFlag('quantized') !== undefined) return;
  if (renderer && isGlobalRendererConfigured(renderer)) {
    applyCityBatching(renderer);
    return;
  }
  // Applying earlier would let configureInitializedRenderer overwrite the
  // spatial policy and would save the wrong defaults for the next primary.
  unsubscribe?.();
  unsubscribe = subscribeGlobalRenderer(() => {
    const current = getGlobalRenderer();
    if (!current || !isGlobalRendererConfigured(current)) return;
    unsubscribe?.();
    unsubscribe = undefined;
    applyCityBatching(current);
  });
}

function applyCityBatching(renderer: Renderer): void {
  const scene = renderer.getScene();
  if (!scene || overrides.has(scene) || !configurable(scene)) return;
  overrides.set(scene, scene.getSpatialChunking());
  scene.setSpatialChunking(null);
  scene.setQuantizedBatches(false);
}

export function usesCityBatching(scene: Scene): scene is ConfigurableScene { return overrides.has(scene); }

/** A flat tiled surface is a map. Fitting it as a long corridor puts the
 * camera almost in the plane, often with every scout triangle off screen. */
export function fitStreamingBounds(renderer: Renderer, bounds: Bounds, shortPx: number) {
  const camera = renderer.getCamera();
  if (usesCityBatching(renderer.getScene())) {
    camera.fitToBounds(bounds.min, bounds.max);
    return 'compact';
  }
  return camera.fitBoundsAdaptive(bounds, { viewportShortPx: shortPx > 0 ? shortPx : undefined }).kind;
}
