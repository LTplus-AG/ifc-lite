/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Project length, area and volume units for viewer `bim.model.units()`.
 */

import {
  declaredProjectUnits,
  projectUnitSiScale,
  ProjectUnits,
  readCurrentProjectUnits,
  type CurrentProjectUnitResult,
  type IfcDataStore,
} from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { ProjectUnitData, ProjectUnitsData } from '@ifc-lite/sdk';
import { currentProjectUnitContext } from '../../lib/units/current-project-unit-context.js';
import type { StoreApi } from './types.js';
import { getModelForRef, LEGACY_MODEL_ID } from './model-compat.js';
import { getMutationViewForModel } from './mutation-view.js';

const LENGTH_UNIT_TYPES = new Set(['LENGTHUNIT']);
const AREA_UNIT_TYPES = new Set(['AREAUNIT']);
const VOLUME_UNIT_TYPES = new Set(['VOLUMEUNIT']);

function allUnresolved(): ProjectUnitsData {
  return {
    length: { unresolved: true },
    area: { unresolved: true },
    volume: { unresolved: true },
  };
}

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

function resolveAllDimensions(units: ProjectUnits): ProjectUnitsData {
  return {
    length: resolveDimension(units, 'LENGTHUNIT'),
    area: resolveDimension(units, 'AREAUNIT'),
    volume: resolveDimension(units, 'VOLUMEUNIT'),
  };
}

function resolveDerivedCurrentDimension(
  store: IfcDataStore,
  view: MutablePropertyView,
  unitType: 'AREAUNIT' | 'VOLUMEUNIT',
  unitTypes: ReadonlySet<string>,
  lengthCurrent: CurrentProjectUnitResult,
): ProjectUnitData {
  const current = readCurrentProjectUnits(store, view, undefined, unitTypes);
  if (current.status !== 'available' || !current.value) return { unresolved: true };
  if (current.value.resolvedForUnitType(unitType) !== undefined) {
    return resolveDimension(current.value, unitType);
  }
  return lengthCurrent.status === 'available' && lengthCurrent.value
    ? resolveDimension(lengthCurrent.value, unitType)
    : { unresolved: true };
}

function resolveCurrentByDimension(store: IfcDataStore, view: MutablePropertyView): ProjectUnitsData {
  const lengthCurrent = readCurrentProjectUnits(store, view, undefined, LENGTH_UNIT_TYPES);
  return {
    length: lengthCurrent.status === 'available' && lengthCurrent.value
      ? resolveDimension(lengthCurrent.value, 'LENGTHUNIT')
      : { unresolved: true },
    area: resolveDerivedCurrentDimension(store, view, 'AREAUNIT', AREA_UNIT_TYPES, lengthCurrent),
    volume: resolveDerivedCurrentDimension(store, view, 'VOLUMEUNIT', VOLUME_UNIT_TYPES, lengthCurrent),
  };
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
  if (stated) {
    if (view?.hasPendingChanges()) {
      const current = readCurrentProjectUnits(dataStore, view);
      return current.status === 'available' && current.value
        ? resolveAllDimensions(current.value)
        : allUnresolved();
    }
    return resolveAllDimensions(stated);
  }
  if (dataStore.schemaVersion === 'IFC5') {
    return resolveAllDimensions(ProjectUnits.empty());
  }
  if (view?.hasPendingChanges()) {
    return resolveCurrentByDimension(dataStore, view);
  }
  const current = currentProjectUnitContext(dataStore, null);
  return current.status === 'available' && current.value
    ? resolveAllDimensions(current.value)
    : allUnresolved();
}
