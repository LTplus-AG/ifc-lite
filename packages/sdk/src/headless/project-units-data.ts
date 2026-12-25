/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Project length, area and volume unit projection for `bim.model.units()`,
 * plus resolution of session-edited quantity units (`q.unit` -> `explicitUnit*`).
 */

import { iterateEffectiveEntities, QuantityType, type Quantity } from '@ifc-lite/data';
import {
  declaredProjectUnits,
  extractProjectUnits,
  ProjectUnits,
  projectUnitSiScale,
  quantityUnitNeed,
  readCurrentProjectUnits,
  readFileUnits,
  unitChoices,
  type IfcDataStore,
  type UnitChoices,
} from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { ProjectUnitData, ProjectUnitsData, QuantityData } from '../types.js';

const QUANTITY_IFC_TYPE: Readonly<Record<number, string>> = {
  [QuantityType.Length]: 'IFCQUANTITYLENGTH',
  [QuantityType.Area]: 'IFCQUANTITYAREA',
  [QuantityType.Volume]: 'IFCQUANTITYVOLUME',
  [QuantityType.Count]: 'IFCQUANTITYCOUNT',
  [QuantityType.Weight]: 'IFCQUANTITYWEIGHT',
  [QuantityType.Time]: 'IFCQUANTITYTIME',
  [QuantityType.Number]: 'IFCQUANTITYNUMBER',
};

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
    if (view?.hasPendingChanges()) {
      const current = readCurrentProjectUnits(store, view);
      units = current.status === 'available' ? current.value : null;
    } else {
      units = stated;
    }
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

/**
 * Project a `MutablePropertyView` quantity into `QuantityData`, resolving any
 * session-edited named `unit` (`q.unit`) against the store and overlay.
 */
export function createOverlayQuantityMapper(
  store: IfcDataStore,
  view: MutablePropertyView | undefined,
): (q: Quantity) => QuantityData {
  let choices: UnitChoices | undefined;
  let projects: number[] | undefined;
  const getChoices = (): UnitChoices => {
    if (choices) return choices;
    choices = unitChoices({
      store,
      view,
      projectIds: () => projects ??= Array.from(iterateEffectiveEntities(store, view, ['IfcProject']), row => row.expressId),
      idsOf: types => types.flatMap(type => Array.from(iterateEffectiveEntities(store, view, [type]), row => row.expressId)),
      isDeleted: id => view?.isDeleted(id) ?? false,
      canName: id => !(view?.isDeleted(id) ?? false),
    });
    return choices;
  };

  return (q: Quantity): QuantityData => {
    const base: QuantityData = { name: q.name, type: q.type, value: q.value };
    if (q.explicitUnit !== undefined || q.explicitUnitSiScale !== undefined || q.explicitUnitUnresolved) {
      return {
        ...base,
        ...(q.explicitUnit !== undefined && { explicitUnit: q.explicitUnit }),
        ...(q.explicitUnitSiScale !== undefined && { explicitUnitSiScale: q.explicitUnitSiScale }),
        ...(q.explicitUnitUnresolved && { explicitUnitUnresolved: q.explicitUnitUnresolved }),
      };
    }
    if (q.unit === undefined) return base;
    const ifcType = QUANTITY_IFC_TYPE[q.type];
    if (!ifcType) return { ...base, explicitUnitUnresolved: true };
    const choice = getChoices().choose(q.unit, quantityUnitNeed(ifcType, store.schemaVersion));
    if (choice.kind === 'project') return base;
    if (choice.kind === 'standard') {
      return { ...base, explicitUnit: choice.unit.symbol, explicitUnitSiScale: choice.unit.siScale };
    }
    if (choice.kind === 'record') {
      const resolved = readFileUnits(store, [choice.id], view)[0];
      if (resolved && Number.isFinite(resolved.siScale) && resolved.siScale > 0 && resolved.siOffset === undefined) {
        return { ...base, explicitUnit: resolved.symbol, explicitUnitSiScale: resolved.siScale };
      }
    }
    return { ...base, explicitUnitUnresolved: true };
  };
}
