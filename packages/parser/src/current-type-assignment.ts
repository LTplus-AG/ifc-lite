/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { iterateEffectiveEntities } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import { effectiveMetadataRecord, type MetadataReadView } from './effective-metadata-record.js';
import { propertyReference } from './current-property-record.js';

const TYPE_RELATION_BUCKETS = ['IFCRELDEFINESBYTYPE', 'IFCRELDEFINESBYPROPERTIES'] as const;
const TYPE_REL = TYPE_RELATION_BUCKETS[0];

export function sourceTypeUpper(store: IfcDataStore, id: number): string | undefined {
  const refType = getEntityRefFromStore(store, id)?.type;
  if (refType) return refType.toUpperCase();
  if (!store.source?.length) {
    const tableType = store.entities?.getTypeName(id);
    if (tableType && tableType !== 'Unknown') return tableType.toUpperCase();
  }
  return undefined;
}

/**
 * Single effective ordering for `IfcRelDefinesByType` and `IfcRelDefinesByProperties`
 * rows matching `iterateEffectiveEntities`: source `DefinesByType` bucket (byte order),
 * source `DefinesByProperties` bucket (byte order), other source retypes (retype order),
 * then overlay-created rows (creation order).
 */
export function createTypeRelationshipComparator(
  store: IfcDataStore,
  typeMutations: ReadonlyMap<number, { readonly newType: string }> | undefined,
  created: ReadonlyArray<{ readonly expressId: number }>,
  createdIds: { has(id: number): boolean },
): (a: number, b: number) => number {
  const retyped = new Map<number, number>();
  if (typeMutations) {
    let i = 0;
    for (const id of typeMutations.keys()) retyped.set(id, i++);
  }
  const authored = new Map<number, number>();
  for (let i = 0; i < created.length; i++) authored.set(created[i].expressId, i);
  const rank = (id: number): number => {
    if (createdIds.has(id)) return 3;
    const base = sourceTypeUpper(store, id);
    if (base === TYPE_RELATION_BUCKETS[0]) return 0;
    if (base === TYPE_RELATION_BUCKETS[1]) return 1;
    return 2;
  };
  const byteOffset = (id: number): number => getEntityRefFromStore(store, id)?.byteOffset ?? 0;
  const order = (id: number): number => authored.get(id) ?? retyped.get(id) ?? byteOffset(id);
  return (a: number, b: number): number => {
    const rankDiff = rank(a) - rank(b);
    if (rankDiff !== 0) return rankDiff;
    return rank(a) < 2 ? byteOffset(a) - byteOffset(b) : order(a) - order(b);
  };
}

/**
 * Revision-scoped eager `IfcRelDefinesByType` assignment index sharing the canonical
 * bucket/byte ordering across all stores and views. Used for malformed-row recovery
 * when strict quantity coverage is refused (e.g. an unrelated malformed
 * `IfcRelDefinesByProperties` or a lenient `$` member).
 */
export function createTypeAssignmentResolver(
  store: IfcDataStore,
  view: MetadataReadView,
): (entityId: number) => number | null {
  const typeMutations = view.getTypeMutations?.();
  let typeRelMutations: Map<number, { readonly newType: string }> | undefined;
  if (typeMutations?.size) {
    typeRelMutations = new Map();
    for (const [id, mutation] of typeMutations) {
      if (view.isDeleted(id) || mutation.newType.toUpperCase() !== TYPE_REL) continue;
      typeRelMutations.set(id, mutation);
    }
  }

  const ids: number[] = [];
  const created: Array<{ readonly expressId: number }> = [];
  const createdIds = new Set<number>();
  for (const row of iterateEffectiveEntities(store, view, ['IfcRelDefinesByType'])) {
    ids.push(row.expressId);
    if (row.overlayCreated) {
      created.push(row);
      createdIds.add(row.expressId);
    }
  }

  if (typeRelMutations?.size) {
    const compare = createTypeRelationshipComparator(store, typeRelMutations, created, createdIds);
    ids.sort(compare);
  }

  const firstBySubject = new Map<number, number | null>();
  for (const id of ids) {
    const record = effectiveMetadataRecord(store, id, view);
    if (!record || record.type.toUpperCase() !== TYPE_REL || !Array.isArray(record.attributes[4])) continue;
    const target = propertyReference(record.attributes[5]);
    for (const value of record.attributes[4]) {
      const ref = propertyReference(value);
      if (ref !== null && !firstBySubject.has(ref)) firstBySubject.set(ref, target);
    }
  }

  return (entityId: number): number | null => (view.isDeleted(entityId) ? null : (firstBySubject.get(entityId) ?? null));
}
