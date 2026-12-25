/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { RelationshipType } from '@ifc-lite/data';
import { extractTypePropertiesOnDemand, extractTypeQuantitiesOnDemand } from '@ifc-lite/parser';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { EntityRef, QuantityData, TypePropertiesData } from '../types.js';

/**
 * A quantity as `bim` returns it. Its own `Unit` rides along when it declares
 * one, also one that cannot be read: without it, a sum would take the number
 * for one in the project's unit (#14775). Unitless rows keep their shape.
 */
export function quantityData({ name, type, value, explicitUnit, explicitUnitSiScale, explicitUnitUnresolved }: QuantityData): QuantityData {
  return {
    name, type, value,
    ...(explicitUnit !== undefined && { explicitUnit }),
    ...(explicitUnitSiScale !== undefined && { explicitUnitSiScale }),
    ...(explicitUnitUnresolved && { explicitUnitUnresolved }),
  };
}

/**
 * `typeProperties(ref)` for the headless query adapter: the property sets and
 * the quantity sets (`IfcElementQuantity`) the element's `IfcTypeProduct`
 * carries. `liveView` is the mutation view once it holds edits, else
 * `undefined`.
 *
 * Many elements share one type and reading it re-extracts its sets. With no
 * queued edit the answer is a pure function of the type, so it is read once
 * per type; with edits queued it is read fresh, so an edit of the type shows.
 */
export function createTypePropertiesReader(
  store: IfcDataStore,
  liveView: () => MutablePropertyView | undefined,
  normalizeValue: (value: unknown) => string | number | boolean | null,
): (ref: EntityRef) => TypePropertiesData | null {
  const byType = new Map<number, TypePropertiesData | null>();

  function read(ref: EntityRef, view: MutablePropertyView | undefined): TypePropertiesData | null {
    const info = extractTypePropertiesOnDemand(store, ref.expressId, view);
    // The type's quantity sets sit in the same `HasPropertySets` list as its
    // property sets, so a type holding only quantities still has type-level
    // data to report.
    const typeQuantities = extractTypeQuantitiesOnDemand(store, ref.expressId, view);
    const head = info ?? typeQuantities;
    if (!head) return null;
    const result: TypePropertiesData = {
      typeName: head.typeName,
      typeId: head.typeId,
      properties: (info?.properties ?? []).map((pset) => ({
        name: pset.name,
        globalId: pset.globalId,
        properties: pset.properties.map((p) => ({ name: p.name, type: p.type, value: normalizeValue(p.value) })),
      })),
    };
    if (typeQuantities) {
      result.quantities = typeQuantities.quantities.map((qset) => ({
        name: qset.name,
        quantities: qset.quantities.map(quantityData),
      }));
    }
    return result;
  }

  return (ref) => {
    const view = liveView();
    const typeId = view
      ? undefined
      : store.relationships?.getRelated(ref.expressId, RelationshipType.DefinesByType, 'inverse')[0];
    if (typeId !== undefined && byType.has(typeId)) return byType.get(typeId) ?? null;
    const result = read(ref, view);
    if (typeId !== undefined) byType.set(typeId, result);
    return result;
  };
}
