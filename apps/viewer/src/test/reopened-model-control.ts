/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What tests that turn or shift a reopened model (#14787) need on top of `reopened-model-fixture.ts`. */

import assert from 'node:assert/strict';
import type { Renderer } from '@ifc-lite/renderer';
import { reshapeSceneKeepingPresentInstanced } from '../components/viewer/geometry-rebuild.js';
import { subscribeModelRotationSync } from '../components/viewer/useModelRotationSync.js';
import { getGlobalRenderer } from '../lib/renderer-ref.js';
import { withStoredModelsInMemory } from '../lib/geometry-backing/stored-model-residency.js';
import { convergeFederationRtcFrame } from '../hooks/ingest/federationRtcRebase.js';
import { gatherClashElements } from '../lib/clash/gather-elements.js';
import { getOpfsAnalysisBacking, setOpfsAnalysisBacking } from '../services/opfs-cache/opfs-analysis-backing.js';
import { useViewerStore, type FederatedModel } from '../store/index.js';
import { device, pipeline } from './reopened-model-fixture.js';

export function modelNamed(id: string): FederatedModel {
  const model = useViewerStore.getState().models.get(id);
  assert.ok(model, `${id} is open`);
  return model;
}

/** Let the stand-in renderer turn its instanced shapes, as the real one does; it draws nothing by itself. */
export function turnInstancedShapes(): void {
  const renderer = getGlobalRenderer();
  assert.ok(renderer);
  const scene = renderer.getScene();
  Object.assign(renderer, { setModelRotation: (...args: Parameters<Renderer['setModelRotation']>) => scene.setModelRotation(...args) } satisfies Partial<Renderer>);
}

/** Turn a model with the store's own command, as the app does. */
export async function turnModel(modelId: string, angle: number, pivot: [number, number, number] = [0, 0, 0]): Promise<void> {
  turnInstancedShapes();
  const stop = subscribeModelRotationSync();
  try { await useViewerStore.getState().setModelRotation([modelId], { angle, pivot }); } finally { stop(); }
}

/** Every shape a reader finds, as [element, box] in millimetres: flat and instanced ones alike. */
export async function shapes(modelIds?: ReadonlySet<string>): Promise<Array<[number, number[]]>> {
  const { elements } = await gatherClashElements(modelIds);
  const mm = (value: number) => Math.round(value * 1000) || 0;
  return elements.map(({ ref, bounds }): [number, number[]] => [ref, [...bounds.min, ...bounds.max].map(mm)])
    .sort(([a, x], [b, y]) => a - b || x[0] - y[0] || x[2] - y[2]);
}

/** Hold back the next reads of a reopened model's stored shapes until `release`; `reads` counts them. */
export function holdReads(modelId: string): { release: () => void; readonly reads: number } {
  const store = modelNamed(modelId).ifcDataStore;
  const backing = store && getOpfsAnalysisBacking(store);
  assert.ok(store && backing, 'the model keeps its shapes in the stored copy');
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let reads = 0;
  setOpfsAnalysisBacking(store, { ...backing, async readMeshes(options) {
    reads++;
    await held;
    options?.signal?.throwIfAborted();
    return backing.readMeshes(options);
  } });
  return { release, get reads() { return reads; } };
}

/** Build the scene from the models' meshes, as the viewport does after their geometry changed. Returns the triangles drawn per element. */
export function rebuildScene(): Array<[number, number]> {
  const renderer = getGlobalRenderer();
  assert.ok(renderer);
  const scene = renderer.getScene();
  const models = [...useViewerStore.getState().models.values()];
  const meshes = models.flatMap((model) => model.geometryResult?.meshes ?? []);
  reshapeSceneKeepingPresentInstanced(scene, new Set(models.keys()), meshes);
  scene.queueMeshes(meshes);
  scene.flushPending(device, pipeline, 1000);
  return [...scene.getTriangleCounts?.() ?? []].sort(([a], [b]) => a - b);
}

/** Read the shapes of `modelId` into memory, as a change that rewrites them does first. */
export async function bringIntoMemory(modelId: string, commit = () => {}): Promise<void> {
  await withStoredModelsInMemory(useViewerStore, { modelIds: [modelId], rewrites: [modelId], commit });
}

/** Move `modelId` to the frame it shares with the others, as adding a second model does. */
export const moveToSharedFrame = (modelId: string): Promise<void> => bringIntoMemory(modelId, convergeFederationRtcFrame);
