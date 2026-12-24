/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { RelationshipType, type RelationshipGraphBuilder } from '@ifc-lite/data';
import type { EntityRef } from './types.js';
import { extractPropertyRelFastFromSource } from './columnar-source-read.js';
import type { IfcSourceBytes } from './source-bytes.js';
import { indexTypeRelationship, type SelectionRelationshipIndex } from './selection-relationship-index.js';

/** `refs` in file order, the order an element's sets are listed in on every load
 * path (#14624). A pre-pass index hands them over by record number instead. */
function inFileOrder(refs: EntityRef[]): EntityRef[] {
  for (let i = 1; i < refs.length; i++) {
    if (refs[i].byteOffset < refs[i - 1].byteOffset) return [...refs].sort((a, b) => a.byteOffset - b.byteOffset);
  }
  return refs;
}

/** Index definitions once, while source is resident in the parser worker.
 * This same pass used to run after spatial-ready. Early type lookups need its
 * graph edges; retaining the pass here avoids any source sweep on selection. */
export async function indexPropertyRelationships(bytes: Uint8Array | IfcSourceBytes, relationRefs: EntityRef[],
  containers: EntityRef[] | { propertySetIds: ReadonlySet<number>; quantitySetIds: ReadonlySet<number> },
  graph: RelationshipGraphBuilder, typeIds: ReadonlySet<number>, index: SelectionRelationshipIndex, yieldIfNeeded: () => Promise<void>) {
  const refs = inFileOrder(relationRefs);
  let propertySetIds: ReadonlySet<number>;
  let quantitySetIds: ReadonlySet<number>;
  if (Array.isArray(containers)) {
    const psets = new Set<number>(), qsets = new Set<number>();
    for (const ref of containers) {
      if (ref.type.toUpperCase() === 'IFCPROPERTYSET') psets.add(ref.expressId);
      else if (ref.type.toUpperCase() === 'IFCELEMENTQUANTITY') qsets.add(ref.expressId);
    }
    propertySetIds = psets;
    quantitySetIds = qsets;
  } else {
    propertySetIds = containers.propertySetIds;
    quantitySetIds = containers.quantitySetIds;
  }
  const onDemandPropertyMap = new Map<number, number[]>(), onDemandQuantityMap = new Map<number, number[]>();
  for (let i = 0; i < refs.length; i++) {
    if ((i & 0x3ff) === 0) await yieldIfNeeded();
    const ref = refs[i], result = extractPropertyRelFastFromSource(bytes, ref.byteOffset, ref.byteLength);
    indexTypeRelationship(index, ref.expressId, result?.relatedObjects, result?.relatingDefs,
      result?.relatingDefs.every(id => propertySetIds.has(id) || quantitySetIds.has(id)));
    if (!result) continue;
    for (const member of new Set(result.relatedObjects)) if (typeIds.has(member)) {
      const rows = index.typeDefinitions.get(member) ?? [];
      rows.push(ref.expressId); index.typeDefinitions.set(member, rows);
    }
    for (const target of result.relatingDefs) {
      const map = propertySetIds.has(target) ? onDemandPropertyMap : quantitySetIds.has(target) ? onDemandQuantityMap : null;
      for (const member of result.relatedObjects) {
        graph.addEdge(target, member, RelationshipType.DefinesByProperties, ref.expressId);
        if (map) {
          const list = map.get(member) ?? [];
          if (!list.includes(target)) list.push(target);
          map.set(member, list);
        }
      }
    }
  }
  return { onDemandPropertyMap, onDemandQuantityMap };
}
