/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { PropertySet } from '@ifc-lite/data';
import {
  extractPropertiesOnDemand,
  getInheritanceChainAcrossSchemas,
  normalizeIfcTypeName,
  type IfcDataStore,
} from '@ifc-lite/parser';

/**
 * Per-operation on-demand property reader that decodes each shared
 * `IfcPropertySet` ID at most once, even when elements combine a shared set
 * with distinct per-element sets (#15360).
 *
 * Skips unpropertied non-type entities in O(1), keeps type objects routed
 * through `d.getProperties(id)`, and falls back to `d.getProperties` /
 * `d.properties.getForEntity` for stores without an active on-demand STEP map.
 */
export function createPerPsetPropertyReader(d: IfcDataStore): (id: number) => PropertySet[] {
  const readOne = (id: number): PropertySet[] =>
    typeof d.getProperties === 'function' ? d.getProperties(id) : d.properties.getForEntity(id);
  const onDemand = d.onDemandPropertyMap;
  if (
    typeof d.getProperties !== 'function'
    || !onDemand
    || onDemand.size === 0
    || !d.source?.length
    || d.properties.count > 0
  ) {
    return readOne;
  }

  // Decode individual pset IDs via a shallow view over `d` whose
  // `onDemandPropertyMap` carries only the single uncached pset ID. `d` itself
  // is never mutated, and key `0` is never an entity ID.
  const singleMap = new Map<number, number[]>();
  const singleStore: IfcDataStore = { ...d, onDemandPropertyMap: singleMap };
  const byPsetId = new Map<number, PropertySet | null>();
  const isTypeClass = new Map<string, boolean>();
  const isTypeEntity = (id: number): boolean => {
    const typeName = d.entities.getTypeName(id);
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
      singleMap.set(0, [psetId]);
      const [pset] = extractPropertiesOnDemand(singleStore, 0) as PropertySet[];
      cached = pset ?? null;
      byPsetId.set(psetId, cached);
    }
    return cached;
  };

  return (id: number): PropertySet[] => {
    if (isTypeEntity(id)) return readOne(id);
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
