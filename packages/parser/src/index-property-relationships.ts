/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { RelationshipType, type RelationshipGraphBuilder } from '@ifc-lite/data';
import type { EntityRef } from './types.js';
import { extractPropertyRelFastFromSource } from './columnar-source-read.js';
import type { IfcSourceBytes } from './source-bytes.js';
import { indexTypeRelationship, type SelectionRelationshipIndex } from './selection-relationship-index.js';

const LINEAR_DEDUP_LIMIT = 8;

/** `refs` in file order, the order an element's sets are listed in on every load
 * path (#14624). A pre-pass index hands them over by record number instead. */
function inFileOrder(refs: EntityRef[]): EntityRef[] {
  for (let i = 1; i < refs.length; i++) {
    if (refs[i].byteOffset < refs[i - 1].byteOffset) return [...refs].sort((a, b) => a.byteOffset - b.byteOffset);
  }
  return refs;
}

function appendUniqueTarget(
  map: Map<number, number[]>,
  seenByMember: Map<number, Set<number>>,
  member: number,
  target: number,
): void {
  const list = map.get(member);
  if (list === undefined) {
    map.set(member, [target]);
    return;
  }
  if (list.length < LINEAR_DEDUP_LIMIT) {
    for (let i = 0; i < list.length; i++) {
      if (list[i] === target) return;
    }
    list.push(target);
    return;
  }
  let seen = seenByMember.get(member);
  if (seen === undefined) {
    seen = new Set(list);
    seenByMember.set(member, seen);
  }
  if (!seen.has(target)) {
    seen.add(target);
    list.push(target);
  }
}

function recordTypeDefinitions(
  relatedObjects: readonly number[],
  typeIds: ReadonlySet<number>,
  typeDefinitions: Map<number, number[]>,
  relExpressId: number,
): void {
  if (typeIds.size === 0) return;
  let hasFirst = false;
  let firstType = 0;
  let seenTypes: Set<number> | undefined;
  for (let i = 0; i < relatedObjects.length; i++) {
    const member = relatedObjects[i];
    if (!typeIds.has(member)) continue;
    if (!hasFirst) {
      hasFirst = true;
      firstType = member;
    } else if (member === firstType) {
      continue;
    } else {
      if (seenTypes === undefined) seenTypes = new Set([firstType]);
      if (seenTypes.has(member)) continue;
      seenTypes.add(member);
    }
    const rows = typeDefinitions.get(member);
    if (rows === undefined) typeDefinitions.set(member, [relExpressId]);
    else rows.push(relExpressId);
  }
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
  const onDemandPropertyMap = new Map<number, number[]>();
  const onDemandQuantityMap = new Map<number, number[]>();
  const seenPropertyTargets = new Map<number, Set<number>>();
  const seenQuantityTargets = new Map<number, Set<number>>();
  for (let i = 0; i < refs.length; i++) {
    if ((i & 0x3ff) === 0) await yieldIfNeeded();
    const ref = refs[i], result = extractPropertyRelFastFromSource(bytes, ref.byteOffset, ref.byteLength);
    let verified = true;
    let singleKind: 0 | 1 | 2 = 0;
    if (result) {
      const defs = result.relatingDefs;
      if (defs.length === 1) {
        const id = defs[0];
        if (propertySetIds.has(id)) singleKind = 1;
        else if (quantitySetIds.has(id)) singleKind = 2;
        else verified = false;
      } else {
        for (let j = 0; j < defs.length; j++) {
          const id = defs[j];
          if (!propertySetIds.has(id) && !quantitySetIds.has(id)) {
            verified = false;
            break;
          }
        }
      }
    }
    indexTypeRelationship(index, ref.expressId, result?.relatedObjects, result?.relatingDefs, verified);
    if (!result) continue;
    const related = result.relatedObjects;
    recordTypeDefinitions(related, typeIds, index.typeDefinitions, ref.expressId);
    const defs = result.relatingDefs;
    for (let d = 0; d < defs.length; d++) {
      const target = defs[d];
      const isPset = defs.length === 1 ? singleKind === 1 : propertySetIds.has(target);
      const isQset = defs.length === 1 ? singleKind === 2 : (!isPset && quantitySetIds.has(target));
      const map = isPset ? onDemandPropertyMap : isQset ? onDemandQuantityMap : null;
      const seenByMember = isPset ? seenPropertyTargets : isQset ? seenQuantityTargets : null;
      for (let m = 0; m < related.length; m++) {
        const member = related[m];
        graph.addEdge(target, member, RelationshipType.DefinesByProperties, ref.expressId);
        if (map && seenByMember) appendUniqueTarget(map, seenByMember, member, target);
      }
    }
  }
  return { onDemandPropertyMap, onDemandQuantityMap };
}
