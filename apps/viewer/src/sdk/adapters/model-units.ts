/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Project length, area and volume units for viewer `bim.model.units()`.
 *
 * Delegates to the shared SDK resolver (`resolveModelProjectUnits`) so viewer
 * and headless sessions apply identical single-project, multi-project, IFC5,
 * and live-edit unit rules.
 */

import { resolveModelProjectUnits, type ProjectUnitsData } from '@ifc-lite/sdk';
import type { StoreApi } from './types.js';
import { getModelForRef, LEGACY_MODEL_ID } from './model-compat.js';
import { getMutationViewForModel } from './mutation-view.js';

export function readModelUnits(store: StoreApi, modelId?: string): ProjectUnitsData | null {
  const state = store.getState();
  const resolvedId = modelId ?? state.activeModelId ?? (state.models.size === 0 && state.ifcDataStore ? LEGACY_MODEL_ID : null);
  if (!resolvedId) return null;
  const model = getModelForRef(state, resolvedId);
  if (!model?.ifcDataStore) return null;
  return resolveModelProjectUnits(model.ifcDataStore, getMutationViewForModel(store, resolvedId));
}
