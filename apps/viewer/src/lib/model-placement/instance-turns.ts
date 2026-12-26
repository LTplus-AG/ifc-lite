/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the renderer has really done to a model's repeated (GPU-instanced) shapes. That is what its placement declares,
 * except while the models are aligned again, and after memory ran out while they were turned: then some models are
 * turned and others not, until the next change turns them all again (#14787).
 */

import type { Renderer } from '@ifc-lite/renderer';
import type { FederatedModel } from '@/store/types';
import type { ModelRotation } from './rotation';
import { ZERO_ROTATION } from './rotation';
import { fromRenderTranslation, toRenderTranslation } from './translation';

type Scene = Partial<Pick<ReturnType<Renderer['getScene']>, 'getModelRotation' | 'getModelInstanceFrame'>>;

/** Whether every heading has to be handed to the renderer again, also those that did not change. */
let owed = false;
/** Models whose turn stopped halfway: the scene already names the new heading, but not all of their shapes have it. */
const halfTurned = new Set<string>();
let revision = 0;
const listeners = new Set<() => void>();

/** Goes up when headings that were owed have been handed over: what was read of the repeated shapes before may differ. */
export const instanceTurnsRevision = (): number => revision;
export function subscribeInstanceTurns(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const instanceTurnsOwed = (): boolean => owed;
export function oweInstanceTurns(): void { owed = true; }

/** Run `turnAll`, which hands every heading that may be missing to the renderer. They stay owed if it fails. */
export function payInstanceTurns(turnAll: () => void): void {
  const again = owed;
  owed = true;
  try {
    turnAll();
    owed = false;
  } finally {
    if (again) { // also after a failure: some models may stand right now
      revision += 1;
      for (const listener of listeners) listener();
    }
  }
}

/** Turn the repeated shapes of one model, and remember it if that stops halfway. */
export function turnInstances(renderer: Pick<Renderer, 'setModelRotation' | 'getScene'>, modelId: string, index: number, rotation: ModelRotation): void {
  const drawn = () => { const yaw = (renderer.getScene?.() as Scene | undefined)?.getModelRotation?.(index); return yaw && `${yaw.angle} ${yaw.px} ${yaw.pz}`; };
  const before = drawn();
  try {
    // The scene skips a heading it already names, so a model that stopped halfway gets another one first.
    if (halfTurned.has(modelId)) renderer.setModelRotation(index, rotation.angle === 0 ? 1 : 0, [0, 0, 0]);
    renderer.setModelRotation(index, rotation.angle, toRenderTranslation(rotation.pivot));
    halfTurned.delete(modelId);
  } catch (error) {
    if (drawn() !== before) halfTurned.add(modelId); // it stores the heading before it turns the first shape
    throw error;
  }
}

/** The turn the scene has applied to the repeated shapes of a model; `declared` where it cannot say. */
export function drawnInstanceRotation(scene: Scene, index: number | undefined, declared: ModelRotation): ModelRotation {
  if (index === undefined || !scene.getModelRotation) return declared;
  const yaw = scene.getModelRotation(index);
  return yaw ? { angle: yaw.angle, pivot: fromRenderTranslation({ x: yaw.px, y: 0, z: yaw.pz }) } : ZERO_ROTATION;
}

/** Whether all repeated shapes of a model stand in one known place, in the frame its record names. A re-alignment publishes the new frame before it draws it. */
export function instancesInPlace(scene: Scene, index: number | undefined, modelId: string, model: Pick<FederatedModel, 'instanceAlignment'>): boolean {
  if (halfTurned.has(modelId)) return false;
  return index === undefined || !scene.getModelInstanceFrame || scene.getModelInstanceFrame(index) === (model.instanceAlignment?.frame ?? null);
}
