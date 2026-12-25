/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Project length, area and volume units for viewer `bim.model.units()`.
 */

import { declaredProjectUnits, projectUnitSiScale, ProjectUnits, readCurrentProjectUnits } from '@ifc-lite/parser';
import type { ProjectUnitData, ProjectUnitsData } from '@ifc-lite/sdk';
import { currentProjectUnitContext } from '../../lib/units/current-project-unit-context.js';
import type { StoreApi } from './types.js';
import { getModelForRef, LEGACY_MODEL_ID } from './model-compat.js';
import { getMutationViewForModel } from './mutation-view.js';

function resolveDimension(
  units: ProjectUnits,
  unitType: 'LENGTHUNIT' | 'AREAUNIT' | 'VOLUMEUNIT',
): ProjectUnitData {
  const siScale = projectUnitSiScale(units, unitType);
  if (!Number.isFinite(siScale)) return { unresolved: true };
  const declared = units.resolvedForUnitType(unitType);
  if (declared) return { symbol: declared.symbol, siScale: declared.siScale };
  if (unitType === 'LENGTHUNIT') return { symbol: 'm', siScale: 1 };
  const length = units.resolvedForUnitType('LENGTHUNIT');
  if (length && length.siScale !== 1 && length.symbol) {
    return { symbol: `${length.symbol}${unitType === 'AREAUNIT' ? '²' : '³'}`, siScale };
  }
  return { symbol: unitType === 'AREAUNIT' ? 'm²' : 'm³', siScale: 1 };
}

export function readModelUnits(store: StoreApi, modelId?: string): ProjectUnitsData | null {
  const state = store.getState();
  const resolvedId = modelId ?? state.activeModelId ?? (state.models.size === 0 && state.ifcDataStore ? LEGACY_MODEL_ID : null);
  if (!resolvedId) return null;
  const model = getModelForRef(state, resolvedId);
  if (!model?.ifcDataStore) return null;
  const dataStore = model.ifcDataStore;
  const view = getMutationViewForModel(store, resolvedId);
  const stated = declaredProjectUnits(dataStore.entityIndex);
  // Preserve stored declarations (including IFC5 shared rooms) and check live edits before SI default.
  const current = stated
    ? (view?.hasPendingChanges()
      ? readCurrentProjectUnits(dataStore, view)
      : { status: 'available' as const, value: stated })
    : dataStore.schemaVersion === 'IFC5'
      ? { status: 'available' as const, value: ProjectUnits.empty() }
      : view?.hasPendingChanges()
        ? readCurrentProjectUnits(dataStore, view)
        : currentProjectUnitContext(dataStore, null);
  if (current.status !== 'available' || !current.value) {
    return {
      length: { unresolved: true },
      area: { unresolved: true },
      volume: { unresolved: true },
    };
  }
  return {
    length: resolveDimension(current.value, 'LENGTHUNIT'),
    area: resolveDimension(current.value, 'AREAUNIT'),
    volume: resolveDimension(current.value, 'VOLUMEUNIT'),
  };
}
