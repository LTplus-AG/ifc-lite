/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The overlay half of `bim.properties()` / `bim.quantities()` in the viewer.
 *
 * Once a session has a mutation view it is the whole answer, mutated entity
 * or not: `getForEntity` / `getQuantitiesForEntity` merge the wired
 * on-demand base with the SET/DELETE overlay — the same merge the export
 * reads. `undefined` means only "no mutation view yet" (a read-only
 * session), the one case that still falls through to the parsed store.
 *
 * Before this the adapter read `EntityNode` directly: `bim.mutate.setProperty()`
 * followed by `bim.properties()` returned the pre-edit value in the viewer
 * while the CLI (`packages/cli/src/query-overlay.ts`) had already been fixed
 * for the same defect; a flow graph that tabulated what it had just written
 * showed nulls (#5167).
 */

import { iterateEffectiveEntities, QuantityType, type Quantity } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import {
  quantityUnitNeed,
  readFileUnits,
  unitChoices,
  type IfcDataStore,
  type UnitChoices,
} from '@ifc-lite/parser';
import type { EntityRef, PropertySetData, QuantityData, QuantitySetData } from '@ifc-lite/sdk';

const QUANTITY_IFC_TYPE: Readonly<Record<number, string>> = {
  [QuantityType.Length]: 'IFCQUANTITYLENGTH',
  [QuantityType.Area]: 'IFCQUANTITYAREA',
  [QuantityType.Volume]: 'IFCQUANTITYVOLUME',
  [QuantityType.Count]: 'IFCQUANTITYCOUNT',
  [QuantityType.Weight]: 'IFCQUANTITYWEIGHT',
  [QuantityType.Time]: 'IFCQUANTITYTIME',
  [QuantityType.Number]: 'IFCQUANTITYNUMBER',
};

export function mapQuantityData(q: QuantityData): QuantityData {
  return {
    name: q.name,
    type: q.type,
    value: q.value,
    ...(q.explicitUnit !== undefined && { explicitUnit: q.explicitUnit }),
    ...(q.explicitUnitSiScale !== undefined && { explicitUnitSiScale: q.explicitUnitSiScale }),
    ...(q.explicitUnitUnresolved && { explicitUnitUnresolved: q.explicitUnitUnresolved }),
  };
}

export function overlayProperties(view: MutablePropertyView | null, ref: EntityRef): PropertySetData[] | undefined {
  if (!view) return undefined;
  if (view.isDeleted(ref.expressId)) return [];
  return view.getForEntity(ref.expressId).map((pset) => ({
    name: pset.name,
    globalId: pset.globalId,
    properties: pset.properties.map((p) => ({ name: p.name, type: p.type, value: p.value as string | number | boolean | null })),
  }));
}

export function overlayQuantities(
  store: IfcDataStore,
  view: MutablePropertyView | null,
  ref: EntityRef,
): QuantitySetData[] | undefined {
  if (!view) return undefined;
  if (view.isDeleted(ref.expressId)) return [];
  let choices: UnitChoices | undefined;
  let projects: number[] | undefined;
  const getChoices = (): UnitChoices => {
    if (choices) return choices;
    choices = unitChoices({
      store,
      view,
      projectIds: () => projects ??= Array.from(iterateEffectiveEntities(store, view, ['IfcProject']), row => row.expressId),
      idsOf: types => types.flatMap(type => Array.from(iterateEffectiveEntities(store, view, [type]), row => row.expressId)),
      isDeleted: id => view.isDeleted(id),
      canName: id => !view.isDeleted(id),
    });
    return choices;
  };
  const mapOverlayQuantity = (q: Quantity): QuantityData => {
    if (q.explicitUnit !== undefined || q.explicitUnitSiScale !== undefined || q.explicitUnitUnresolved) {
      return mapQuantityData(q);
    }
    if (q.unit === undefined) return { name: q.name, type: q.type, value: q.value };
    const ifcType = QUANTITY_IFC_TYPE[q.type];
    if (!ifcType) return { name: q.name, type: q.type, value: q.value, explicitUnitUnresolved: true };
    const choice = getChoices().choose(q.unit, quantityUnitNeed(ifcType, store.schemaVersion));
    if (choice.kind === 'project') return { name: q.name, type: q.type, value: q.value };
    if (choice.kind === 'standard') {
      return { name: q.name, type: q.type, value: q.value, explicitUnit: choice.unit.symbol, explicitUnitSiScale: choice.unit.siScale };
    }
    if (choice.kind === 'record') {
      const resolved = readFileUnits(store, [choice.id], view)[0];
      if (resolved && Number.isFinite(resolved.siScale) && resolved.siScale > 0 && resolved.siOffset === undefined) {
        return { name: q.name, type: q.type, value: q.value, explicitUnit: resolved.symbol, explicitUnitSiScale: resolved.siScale };
      }
    }
    return { name: q.name, type: q.type, value: q.value, explicitUnitUnresolved: true };
  };
  return view.getQuantitiesForEntity(ref.expressId).map((qset) => ({
    name: qset.name,
    quantities: qset.quantities.map(mapOverlayQuantity),
  }));
}
