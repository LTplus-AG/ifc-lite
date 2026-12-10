/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import {
  type IfcDataStore,
  extractQuantitiesOnDemand,
  extractTypeEntityOwnQuantities,
} from '@ifc-lite/parser';

import type { PropertySetInfo } from '../types.js';
import { idsDataTypeForQuantity } from './data-types.js';
import { projectProperty, type RawProp } from './project-property.js';
import type { EntityMeasureScales } from './units.js';

/** The quantity-set shape both the parser's on-demand readers and the
 *  prebuilt `QuantityTable` return. */
export interface QuantitySetRecord {
  name: string;
  quantities?: ReadonlyArray<{ name: string; type: number; value: number }>;
}

/**
 * `IfcPhysicalQuantity` (Qto_*) values are stored in the project's raw
 * author unit exactly like `IfcPropertySingleValue` (Pset_*) — an
 * `IfcQuantityLength`/`IfcQuantityArea`/`IfcQuantityVolume` is just as
 * much an IFC measure as a length/area/volume-typed property, so it
 * needs the same base-SI conversion `projectProperty` already applies
 * there. Route through it here too rather than building the value
 * inline, so the two paths can't drift again — see `applyUnitConversion`
 * in `units.ts` for the length/area/volume exponents.
 */
export function appendQuantitySets(
  store: IfcDataStore,
  expressId: number,
  scales: EntityMeasureScales,
  out: PropertySetInfo[]
): void {
  let quantities = store.quantities?.getForEntity?.(expressId);
  if (!quantities || quantities.length === 0) {
    quantities = extractQuantitiesOnDemand(store, expressId);
  }
  if (!quantities || quantities.length === 0) return;

  for (const qset of quantities) out.push(quantitySetInfo(qset, scales));
}

/** One `IfcElementQuantity` as a property set, its values in base SI. */
export function quantitySetInfo(qset: QuantitySetRecord, scales: EntityMeasureScales): PropertySetInfo {
  return {
    name: qset.name,
    properties: (qset.quantities || []).map((q) =>
      projectProperty(
        {
          name: q.name,
          value: q.value,
          type: undefined,
          dataType: idsDataTypeForQuantity(q.type),
          ...quantityOwnUnit(q),
        },
        scales
      )
    ),
  };
}

/**
 * A quantity's own `Unit`, in the `unit`/`unitSiScale` shape property records
 * use. The parser's `CollectedQuantity` reports a resolved unit as
 * `explicitUnitSiScale` and an unreadable one as `explicitUnitUnresolved`;
 * quantity-table rows carry neither and fall through to the project unit.
 */
function quantityOwnUnit(quantity: object): Pick<RawProp, 'unit' | 'unitSiScale'> {
  const q = quantity as {
    explicitUnitSiScale?: number;
    explicitUnitUnresolved?: true;
    explicitUnit?: string;
  };
  if (q.explicitUnitSiScale !== undefined) {
    return { unit: q.explicitUnit ?? '', unitSiScale: q.explicitUnitSiScale };
  }
  if (q.explicitUnitUnresolved) return { unit: '#?' };
  return {};
}

type TypeOwnQuantitySets = ReturnType<typeof extractTypeEntityOwnQuantities>;
const typeOwnQuantityCache = new WeakMap<IfcDataStore, Map<number, TypeOwnQuantitySets>>();

/**
 * The quantity sets an occurrence inherits from its type, read from the source
 * once per store and type (#7542). Every occurrence of the type asks, so
 * without the memo each one would decode the type entity again, also when the
 * type holds no quantity set. Only a type reached through `IfcRelDefinesByType`
 * gets an entry. Safe to share: the reader derives only from the immutable
 * source and entity index, and `quantitySetInfo` copies what it projects.
 */
export function typeOwnQuantitySets(store: IfcDataStore, typeId: number): TypeOwnQuantitySets {
  let byType = typeOwnQuantityCache.get(store);
  if (!byType) {
    byType = new Map();
    typeOwnQuantityCache.set(store, byType);
  }
  let sets = byType.get(typeId);
  if (!sets) {
    sets = extractTypeEntityOwnQuantities(store, typeId);
    byType.set(typeId, sets);
  }
  return sets;
}

/** Read a type entity's own quantity sets without populating the inheritance memo. */
export function typeEntityOwnQuantitySetInfos(
  store: IfcDataStore,
  expressId: number,
  scales: EntityMeasureScales
): PropertySetInfo[] {
  return extractTypeEntityOwnQuantities(store, expressId).map((qset) => quantitySetInfo(qset, scales));
}
