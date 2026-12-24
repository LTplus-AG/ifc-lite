/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * On-demand property / quantity / material map rebuild for cache loads.
 */

import {
  IfcTypeEnum,
  RelationshipType,
  type EntityTable,
  type RelationshipGraph,
} from '@ifc-lite/data';
import { MATERIAL_DEF_TYPES } from './materialDefinitionTypes';

/**
 * Entity index type for property/quantity set lookup
 */
export interface EntityIndex {
  byId: { get(expressId: number): unknown; has(expressId: number): boolean; readonly size: number };
  byType: Map<string, number[]>;
}

/**
 * Result of rebuilding on-demand maps
 */
export interface OnDemandMaps {
  onDemandPropertyMap: Map<number, number[]>;
  onDemandQuantityMap: Map<number, number[]>;
  /** element/type expressId -> associated material definition expressIds.
   *  A list so multiple IfcRelAssociatesMaterial on one element are preserved,
   *  matching the columnar parser's map shape. */
  onDemandMaterialMap: Map<number, number[]>;
}

/**
 * Put each element's sets in the order the parser linked them. The rebuild visits
 * the sets by their own record number, a fresh parse the relations in file order.
 * The cache stores the inverse edges as the parser added them, in that order (#14624).
 */
function orderAsLinked(map: Map<number, number[]>, relationships: RelationshipGraph): void {
  for (const [entityId, list] of map) {
    if (list.length < 2) continue;
    const sets = new Set(list);
    const linked = relationships.getRelated(entityId, RelationshipType.DefinesByProperties, 'inverse');
    map.set(entityId, linked.filter((id) => sets.delete(id)));
  }
}

/**
 * Rebuild on-demand property/quantity maps from relationships and entity types
 * Uses FORWARD direction: pset -> elements (more efficient than inverse lookup)
 * OPTIMIZED: Uses entityIndex.byType for property/quantity set lookup since
 * the entity table may not include these types (filtered during fresh parse)
 *
 * @param entities - Entity table from parsed IFC
 * @param relationships - Relationship graph from parsed IFC
 * @param entityIndex - Optional entity index with byType map for cache loads
 * @returns Maps from entity ID to property/quantity set IDs
 */
export function rebuildOnDemandMaps(
  entities: EntityTable,
  relationships: RelationshipGraph,
  entityIndex?: EntityIndex
): OnDemandMaps {
  const onDemandPropertyMap = new Map<number, number[]>();
  const onDemandQuantityMap = new Map<number, number[]>();
  const onDemandMaterialMap = new Map<number, number[]>();

  // Cache loads may omit property sets from the entity table.
  let propertySets: number[];
  let quantitySets: number[];

  // @raw-entity-enumeration-ok cache hydration tests the source index before rebuilding parsed associations
  if (entityIndex?.byType) {
    // byType keys are upper case: the parser, the v4 cache columns and the v3
    // rebuild in useIfcCache all normalise them (#4712).
    // @raw-entity-enumeration-ok cache hydration rebuilds source-only property associations before a mutation view exists
    propertySets = entityIndex.byType.get('IFCPROPERTYSET') ?? [];
    // @raw-entity-enumeration-ok cache hydration rebuilds source-only quantity associations before a mutation view exists
    quantitySets = entityIndex.byType.get('IFCELEMENTQUANTITY') ?? [];
  } else {
    // @raw-entity-enumeration-ok source-only fallback while hydrating a parsed cache with no entity index
    propertySets = entities.getByType(IfcTypeEnum.IfcPropertySet);
    // @raw-entity-enumeration-ok source-only fallback while hydrating a parsed cache with no entity index
    quantitySets = entities.getByType(IfcTypeEnum.IfcElementQuantity);
  }

  // Process property sets
  for (const psetId of propertySets) {
    // Get elements defined by this pset (FORWARD: pset -> elements)
    const definedElements = relationships.getRelated(
      psetId,
      RelationshipType.DefinesByProperties,
      'forward'
    );

    for (const entityId of definedElements) {
      let list = onDemandPropertyMap.get(entityId);
      if (!list) {
        list = [];
        onDemandPropertyMap.set(entityId, list);
      }
      list.push(psetId);
    }
  }

  // Process quantity sets
  for (const qsetId of quantitySets) {
    // Get elements defined by this qset (FORWARD: qset -> elements)
    const definedElements = relationships.getRelated(
      qsetId,
      RelationshipType.DefinesByProperties,
      'forward'
    );

    for (const entityId of definedElements) {
      let list = onDemandQuantityMap.get(entityId);
      if (!list) {
        list = [];
        onDemandQuantityMap.set(entityId, list);
      }
      list.push(qsetId);
    }
  }

  orderAsLinked(onDemandPropertyMap, relationships);
  orderAsLinked(onDemandQuantityMap, relationships);

  // Process material associations (FORWARD: material definition -> elements),
  // mirroring the columnar parser's onDemandMaterialMap. Needed so cache-loaded
  // models populate the Materials tab + per-material totals, which read this map
  // (the relationship-graph fallback only covers single-element lookups, not the
  // model-wide usage index). Requires entityIndex.byType to enumerate material
  // definitions — the cached graph preserves AssociatesMaterial edges.
  let materialDefCount = 0;
  // @raw-entity-enumeration-ok cache hydration tests the source index before rebuilding material associations
  if (entityIndex?.byType) {
    // Determinism parity with the columnar parser: the map preserves EVERY
    // association (multiple IfcRelAssociatesMaterial on one element are
    // valid), list-valued and ordered by rel express id so list[0] is the
    // deterministic primary. The enumeration order here (byType buckets)
    // differs from the parser's file-order scan, so ordering must come from
    // edge relationshipId — which the cached CSR columns preserve — or a
    // cache load could disagree with a fresh parse of the same file.
    const materialRelIds = new Map<number, number[]>();
    // @raw-entity-enumeration-ok source-only cache hydration before any live mutation view exists
    const byType = entityIndex.byType;
    for (const typeKey of byType.keys()) {
      // Every class an IfcMaterialSelect can resolve to; omitting one drops associations on cache rebuild.
      if (!MATERIAL_DEF_TYPES.has(typeKey.toUpperCase())) continue;
      for (const materialId of byType.get(typeKey) ?? []) {
        materialDefCount += 1;
        const edges = relationships.forward.getEdges(
          materialId,
          RelationshipType.AssociatesMaterial
        );
        for (const edge of edges) {
          let list = onDemandMaterialMap.get(edge.target);
          let relIds = materialRelIds.get(edge.target);
          if (!list || !relIds) {
            list = []; onDemandMaterialMap.set(edge.target, list);
            relIds = []; materialRelIds.set(edge.target, relIds);
          }
          // Insert in rel-express-id order (lists are tiny).
          let at = relIds.length;
          while (at > 0 && relIds[at - 1] > edge.relationshipId) at--;
          relIds.splice(at, 0, edge.relationshipId);
          list.splice(at, 0, materialId);
        }
      }
    }
  }

  console.log(
    `[spatialHierarchy] Rebuilt on-demand maps: ${propertySets.length} psets, ${quantitySets.length} qsets, ${materialDefCount} material defs -> ${onDemandPropertyMap.size} entities with properties, ${onDemandQuantityMap.size} with quantities, ${onDemandMaterialMap.size} with materials`
  );
  return { onDemandPropertyMap, onDemandQuantityMap, onDemandMaterialMap };
}
