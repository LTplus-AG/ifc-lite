/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What the renderer has really done to a model's repeated (GPU-instanced) shapes. That is what its placement declares,
 * except while the models are aligned again, and after memory ran out while they were placed: then some models are
 * placed and others not, until the next change places them all again (#14787).
 */

import type { Renderer } from '@ifc-lite/renderer';
import type { FederatedModel } from '@/store/types';
import type { ModelRotation } from './rotation';
import { ZERO_ROTATION } from './rotation';
import { fromRenderTranslation, toRenderTranslation, type Translation } from './translation';

type Scene = Partial<Pick<ReturnType<Renderer['getScene']>, 'getModelRotation' | 'getModelInstanceFrame' | 'getModelTranslation'>>;

/** Whether every heading has to be handed to the renderer again, also those that did not change. */
let owed = false;
/**
 * Renderer indices of models whose placing stopped halfway: the scene already names the new heading, frame or offset, but
 * not all of their shapes have it. It skips a value it already names, so they are placed again by way of another one.
 */
const halfPlaced = new Set<number>();
let revision = 0;
const listeners = new Set<() => void>();
function changed(): void {
  revision += 1;
  for (const listener of listeners) listener();
}

/** Goes up when headings that were owed have been handed over, and when a model is left halfway: what was read of the repeated shapes before may differ. */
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
    if (again) halfPlaced.clear(); // every open model was placed; what is left are closed ones
  } finally {
    if (again) changed(); // also after a failure: some models may stand right now
  }
}

export const instancesHalfPlaced = (index: number): boolean => halfPlaced.has(index);

/** Run `place`, which places the repeated shapes of one model. The scene stores the value (`named`) before it moves the first shape, so a failure after that leaves them halfway. */
export function placeInstances(index: number, named: () => unknown, place: () => void): void {
  const before = named();
  try {
    place();
  } catch (error) {
    if (named() !== before) {
      halfPlaced.add(index);
      owed = true;
      changed();
    }
    throw error;
  }
}

/** Turn the repeated shapes of one model. */
export function turnInstances(renderer: Pick<Renderer, 'setModelRotation' | 'getScene'>, index: number, rotation: ModelRotation): void {
  const yaw = () => (renderer.getScene?.() as Scene | undefined)?.getModelRotation?.(index);
  placeInstances(index, () => { const drawn = yaw(); return drawn && `${drawn.angle} ${drawn.px} ${drawn.pz}`; }, () => {
    if (halfPlaced.has(index)) renderer.setModelRotation(index, yaw()?.angle === 1 ? 2 : 1, [0, 0, 0]); // places them in the present frame and offset too
    renderer.setModelRotation(index, rotation.angle, toRenderTranslation(rotation.pivot));
    halfPlaced.delete(index);
  });
}

/** The turn the scene has applied to the repeated shapes of a model; `declared` where it cannot say. */
export function drawnInstanceRotation(scene: Scene, index: number | undefined, declared: ModelRotation): ModelRotation {
  if (index === undefined || !scene.getModelRotation) return declared;
  const yaw = scene.getModelRotation(index);
  return yaw ? { angle: yaw.angle, pivot: fromRenderTranslation({ x: yaw.px, y: 0, z: yaw.pz }) } : ZERO_ROTATION;
}

/** Whether all repeated shapes of a model stand in one known place, in the frame its record names. A re-alignment publishes the new frame before it draws it. */
export function instancesInPlace(scene: Scene, index: number | undefined, model: Pick<FederatedModel, 'instanceAlignment'>): boolean {
  if (index === undefined) return true;
  if (halfPlaced.has(index)) return false;
  return !scene.getModelInstanceFrame || scene.getModelInstanceFrame(index) === (model.instanceAlignment?.frame ?? null);
}

/** The offset the scene has applied to the repeated shapes of a model; `declared` where it cannot say. */
export function drawnInstanceTranslation(scene: Scene, index: number | undefined, declared: Translation): Translation {
  if (index === undefined || !scene.getModelTranslation) return declared;
  const [x, y, z] = scene.getModelTranslation(index);
  return fromRenderTranslation({ x, y, z });
}
