/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The store editor and mutation view behind every `mutationSlice` write and
 * chain read, plus the zustand `set` / `get` / `api` types its action
 * factories take.
 */

import type { StateCreator } from 'zustand';
import type { ViewerState } from '../index.js';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { StoreEditor } from '@ifc-lite/mutations';
import { getModelLengthUnitScale } from '@/lib/length-unit-scale.js';
import { modelEditTarget } from './mutation-modelling-records.js';
import type { MutationSlice } from './mutationSlice.types.js';

type MutationSliceArgs = Parameters<StateCreator<ViewerState, [], [], MutationSlice>>;
/** The zustand setter `createMutationSlice` receives. */
export type MutationSet = MutationSliceArgs[0];
/** The zustand getter `createMutationSlice` receives. */
export type MutationGet = MutationSliceArgs[1];
/** The store api `createMutationSlice` receives. */
export type MutationApi = MutationSliceArgs[2];

export function getOrCreateStoreEditor(
  get: () => ViewerState,
  // Editors are cached in-place on the (non-reactive) `storeEditors`
  // Map below, so the Zustand setter is intentionally unused here.
  _set: (partial: Partial<ViewerState>) => void,
  modelId: string,
): StoreEditor | null {
  const state = get();
  const cached = state.storeEditors.get(modelId);
  if (cached) return cached;

  const view = state.mutationViews.get(modelId);
  if (!view) return null;

  const model = state.models.get(modelId);
  const dataStore = model?.ifcDataStore;
  if (!dataStore) return null;

  const editor = new StoreEditor(dataStore, view);
  // `storeEditors` is an internal, non-reactive cache (no component
  // subscribes to it). Mutate the existing Map in place rather than
  // `set({...})` — the read functions (readSlabFootprint, etc.) call
  // this during render via GeometryEditCard's `readSplitTarget` memo, and a
  // reactive `set()` there triggers React's "cannot update a component
  // while rendering a different component" warning. In-place caching
  // keeps the editor memoised without scheduling a render-phase update.
  state.storeEditors.set(modelId, editor);
  return editor;
}

/** `start + axis · t`. */
export function alongAxis(start: readonly number[], axis: readonly number[], t: number): [number, number, number] {
  return [start[0] + axis[0] * t, start[1] + axis[1] * t, start[2] + axis[2] * t];
}

/**
 * The (view, editor, dataStore, metre scale) every read-only chain reader
 * needs, created lazily so handles surface on first selection. Null while
 * the model has no editable view.
 */
export function resolveEditReadContext(
  get: () => ViewerState,
  set: (partial: Partial<ViewerState>) => void,
  modelId: string,
) {
  const view = get().mutationViews.get(modelId);
  const editor = view ? getOrCreateStoreEditor(get, set, modelId) : null;
  const dataStore = get().models.get(modelId)?.ifcDataStore;
  if (!view || !editor || !dataStore) return null;
  return { view, editor, dataStore, scale: getModelLengthUnitScale(dataStore) };
}

/**
 * The view a WRITE goes through: the registered one, else created and
 * registered now, as `modelEditTarget` does for every modelling command.
 * These actions used to find a view only because markup restore registered
 * one for every active model; since #9621 skips sources without markup, a
 * blank model's first wall found none and was reverted (#9848). Read paths
 * keep `mutationViews.get`: inspection must not register edit state (#8947).
 */
export function writeView(get: () => ViewerState, modelId: string): MutablePropertyView | null {
  const state = get();
  return state.mutationViews.get(modelId) ?? modelEditTarget(state, modelId)?.view ?? null;
}
