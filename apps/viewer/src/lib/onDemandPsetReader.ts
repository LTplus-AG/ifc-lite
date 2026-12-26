/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { exactTypeName, type PropertySet } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import {
  extractPropertiesOnDemand,
  extractTypeEntityOwnProperties,
  getInheritanceChainAcrossSchemas,
  normalizeIfcTypeName,
  type IfcDataStore,
} from '@ifc-lite/parser';

/**
 * A view owns the current answer, including deletions. For source STEP reads,
 * cache shared occurrence sets by ID and read types through HasPropertySets
 * and IfcRelDefinesByProperties, even if the occurrence map is empty (#15360).
 */
export function createPerPsetPropertyReader(d: IfcDataStore, view?: MutablePropertyView | null): (id: number) => PropertySet[] {
  if (view) return id => view.getForEntity(id);
  const readOne = (id: number): PropertySet[] =>
    typeof d.getProperties === 'function' ? d.getProperties(id) : d.properties.getForEntity(id);
  if (!d.source?.length || d.sourceKind === 'tabular' || d.properties.count > 0) return readOne;

  // Decode individual pset IDs via a shallow view over `d` whose
  // `onDemandPropertyMap` carries only the single uncached pset ID. `d` itself
  // is never mutated, and key `0` is never an entity ID.
  const singleMap = new Map<number, number[]>();
  let singleStore: IfcDataStore | undefined;
  const byPsetId = new Map<number, PropertySet | null>();
  const isTypeClass = new Map<string, boolean>();
  const isTypeEntity = (id: number): boolean => {
    const typeName = exactTypeName(d.entities, id);
    if (!typeName) return false;
    let cached = isTypeClass.get(typeName);
    if (cached === undefined) {
      cached = getInheritanceChainAcrossSchemas(normalizeIfcTypeName(typeName)).includes('IfcTypeObject');
      isTypeClass.set(typeName, cached);
    }
    return cached;
  };
  const decodePset = (psetId: number): PropertySet | null => {
    let cached = byPsetId.get(psetId);
    if (cached === undefined) {
      singleStore ??= { ...d, onDemandPropertyMap: singleMap };
      singleMap.set(0, [psetId]);
      const [pset] = extractPropertiesOnDemand(singleStore, 0) as PropertySet[];
      cached = pset ?? null;
      byPsetId.set(psetId, cached);
    }
    return cached;
  };

  return (id: number): PropertySet[] => {
    if (isTypeEntity(id)) return extractTypeEntityOwnProperties(d, id) as PropertySet[];
    const onDemand = d.onDemandPropertyMap;
    if (!onDemand?.size) return readOne(id);
    const psetIds = onDemand.get(id);
    if (!psetIds || psetIds.length === 0) return [];
    const out: PropertySet[] = [];
    for (const psetId of psetIds) {
      const pset = decodePset(psetId);
      if (pset) out.push(pset);
    }
    return out;
  };
}
