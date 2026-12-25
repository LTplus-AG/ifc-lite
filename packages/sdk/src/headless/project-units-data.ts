/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Project length, area and volume unit projection for `bim.model.units()`.
 */

import {
  declaredProjectUnits,
  extractProjectUnits,
  ProjectUnits,
  projectUnitSiScale,
  readCurrentProjectUnits,
  type IfcDataStore,
} from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { ProjectUnitData, ProjectUnitsData } from '../types.js';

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

/** Resolve the project's length, area and volume units from the store (and live overlay when edited). */
export function resolveModelProjectUnits(
  store: IfcDataStore,
  view?: MutablePropertyView | null,
): ProjectUnitsData {
  let units: ProjectUnits | null = null;
  const stated = declaredProjectUnits(store.entityIndex);
  if (stated) {
    units = stated;
  } else if (store.schemaVersion === 'IFC5') {
    units = ProjectUnits.empty();
  } else if (view?.hasPendingChanges()) {
    const current = readCurrentProjectUnits(store, view);
    units = current.status === 'available' ? current.value : null;
  } else if (store.source?.length) {
    units = extractProjectUnits(store.source, store.entityIndex);
  }
  if (!units) {
    return {
      length: { unresolved: true },
      area: { unresolved: true },
      volume: { unresolved: true },
    };
  }
  return {
    length: resolveDimension(units, 'LENGTHUNIT'),
    area: resolveDimension(units, 'AREAUNIT'),
    volume: resolveDimension(units, 'VOLUMEUNIT'),
  };
}
