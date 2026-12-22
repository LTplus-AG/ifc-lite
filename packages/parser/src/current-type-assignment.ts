/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { iterateEffectiveEntities, RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import { effectiveMetadataRecord, entityTypeMutation, hasViewAttributeValue, viewNewEntity, type MetadataReadView } from './effective-metadata-record.js';
import { inversePropertyRelationships, propertyReference, type PropertyReadView } from './current-property-record.js';
import { getInheritanceChain, normalizeIfcTypeName } from './ifc-schema.js';
import { selectionRelationshipEditIds } from './selection-relationship-edits.js';
import {
  CurrentQuantityRefusal,
  DEFAULT_TYPE_ASSIGNMENT_BOUNDS,
  RelationshipReadBudget,
  isResourceLimitRefusalMessage,
  type TypeAssignmentBounds,
} from './type-relationship-limits.js';

const TYPE_RELATION_BUCKETS = ['IFCRELDEFINESBYTYPE', 'IFCRELDEFINESBYPROPERTIES'] as const;
const TYPE_REL = TYPE_RELATION_BUCKETS[0];
const PROP_REL = TYPE_RELATION_BUCKETS[1];
const EXHAUSTED_RESOLVER = (): undefined => undefined;

function isTypeOrPropRel(type: string | undefined): boolean {
  return type === TYPE_REL || type === PROP_REL;
}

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

function hasMatchingKey(map: ReadonlyMap<number, unknown> | undefined, predicate: (id: number) => boolean): boolean {
  if (!map) return false;
  for (const id of map.keys()) if (predicate(id)) return true;
  return false;
}

function exceedsIndexedBounds(
  store: IfcDataStore,
  view: MetadataReadView,
  typeMutations: ReadonlyMap<number, { readonly newType: string }> | undefined,
  rowLimit: number,
  maxReferences: number,
): boolean {
  const selIndex = store.selectionRelationshipIndex;
  if (!selIndex) return false;
  // Any untouched active resource-limit refusal takes precedence without decoding.
  for (const [id, reason] of selIndex.typeRefusals) {
    if (!isResourceLimitRefusalMessage(reason)) continue;
    if (
      !view.isDeleted(id)
      && !typeMutations?.has(id)
      && !viewNewEntity(view, id)
      && view.getPositionalMutationsForEntity(id) === null
      && view.getAttributeMutationsForEntity(id).length === 0
    ) {
      return true;
    }
  }
  const tombstones = view.getTombstones?.();
  if (tombstones) {
    let effectiveRows = selIndex.typeRows;
    const isCreated = (id: number): boolean =>
      view.hasNewEntity ? view.hasNewEntity(id) : viewNewEntity(view, id) !== null;
    const changedSource = new Set<number>();
    for (const id of tombstones) changedSource.add(id);
    if (typeMutations) for (const id of typeMutations.keys()) changedSource.add(id);
    for (const id of changedSource) {
      if (isCreated(id)) continue;
      const baseType = sourceTypeUpper(store, id);
      const base = isTypeOrPropRel(baseType);
      const currentType = (typeMutations?.get(id)?.newType ?? baseType)?.toUpperCase();
      const current = !view.isDeleted(id) && isTypeOrPropRel(currentType);
      effectiveRows += Number(current) - Number(base);
    }
    const hasCreatedRetype = hasMatchingKey(typeMutations, isCreated);
    const addCreated = (rows: Iterable<{ readonly expressId: number; readonly type: string }>): boolean => {
      for (const row of rows) {
        if (view.isDeleted(row.expressId)) continue;
        const currentType = (typeMutations?.get(row.expressId)?.newType ?? row.type).toUpperCase();
        if (isTypeOrPropRel(currentType) && ++effectiveRows > rowLimit) return true;
      }
      return false;
    };
    if (view.readNewEntityKinds && view.hasNewEntity) {
      if (hasCreatedRetype) {
        if (addCreated(view.readNewEntityKinds())) return true;
      } else {
        if (addCreated(view.readNewEntityKinds(TYPE_REL))) return true;
        if (addCreated(view.readNewEntityKinds(PROP_REL))) return true;
      }
    } else if (view.getNewEntitiesOfType && !hasCreatedRetype) {
      if (addCreated(view.getNewEntitiesOfType(TYPE_REL))) return true;
      if (addCreated(view.getNewEntitiesOfType(PROP_REL))) return true;
    } else {
      if (addCreated(view.getNewEntities())) return true;
    }
    if (effectiveRows > rowLimit) return true;
  }
  if (selIndex.typeReferences > maxReferences && tombstones && (view.getAttributeOverrideEntityIds || view.getEffectiveChanges)) {
    const edits = selectionRelationshipEditIds(store, view);
    let reducible = false;
    for (const id of edits) {
      const baseType = sourceTypeUpper(store, id);
      if (isTypeOrPropRel(baseType) && !selIndex.typeRefusals.has(id)) {
        reducible = true;
        break;
      }
    }
    if (!reducible) {
      const defClasses = new Map<string, boolean>();
      const isDefClass = (type: string): boolean => {
        let cached = defClasses.get(type);
        if (cached === undefined) {
          cached = getInheritanceChain(normalizeIfcTypeName(type)).includes('IfcPropertySetDefinition');
          defClasses.set(type, cached);
        }
        return cached;
      };
      for (const id of tombstones) {
        const baseType = sourceTypeUpper(store, id);
        if (isTypeOrPropRel(baseType) || (baseType && isDefClass(baseType))) {
          reducible = true;
          break;
        }
      }
      if (!reducible && typeMutations) {
        for (const id of typeMutations.keys()) {
          const baseType = sourceTypeUpper(store, id);
          if (isTypeOrPropRel(baseType) || (baseType && isDefClass(baseType))) {
            reducible = true;
            break;
          }
        }
      }
    }
    if (!reducible) return true;
  }
  return false;
}

// An unassigned source row has no inverse edge. An explicit edit clearing
// RelatingType, however, must still suppress the previous assignment.
function assignmentTarget(view: MetadataReadView, id: number, value: unknown): number | null | undefined {
  const target = propertyReference(value);
  return target === null && !hasViewAttributeValue(view, id, 5, 'RelatingType') ? undefined : target;
}

function isEditedRow(view: MetadataReadView, id: number): boolean {
  return Boolean(viewNewEntity(view, id))
    || view.getPositionalMutationsForEntity(id) !== null
    || view.getAttributeMutationsForEntity(id).length > 0
    || entityTypeMutation(view, id) !== undefined;
}

/** Whether the parser linked `subject` to a source row. It records no edges for
 * a member list it cannot read cleanly. Decoded values cannot show that: `5` and
 * `#5` both decode to 5, and `*` to null like `$`. So an unedited row assigns only
 * what its edges say, as in a read without edits; an edited row, what it now holds. */
function recordedAssignments(store: IfcDataStore): (id: number, subject: number) => boolean {
  const rowsOf = new Map<number, Set<number>>();
  return (id, subject) => {
    let rows = rowsOf.get(subject);
    if (!rows) rowsOf.set(subject, rows = new Set(inversePropertyRelationships(store, subject, RelationshipType.DefinesByType)));
    return rows.has(id);
  };
}

/**
 * Revision-scoped eager `IfcRelDefinesByType` assignment index sharing the canonical
 * bucket/byte ordering across all stores and views. Used only for malformed-row recovery
 * when strict quantity coverage is refused (e.g. an unrelated malformed
 * `IfcRelDefinesByProperties` or a lenient `$` member). Enforces the row and reference
 * bounds up front and fails closed (`undefined`) before exposing any partial result.
 */
export function createTypeAssignmentResolver(
  store: IfcDataStore,
  view: MetadataReadView,
  bounds: TypeAssignmentBounds = DEFAULT_TYPE_ASSIGNMENT_BOUNDS,
): (entityId: number) => number | null | undefined {
  const rowLimit = store.relationshipsPending ? bounds.loadingRowLimit : bounds.maxRelationships;
  const typeMutations = view.getTypeMutations?.();
  if (exceedsIndexedBounds(store, view, typeMutations, rowLimit, bounds.maxReferences)) {
    return EXHAUSTED_RESOLVER;
  }

  let typeRelMutations: Map<number, { readonly newType: string }> | undefined;
  if (typeMutations?.size) {
    typeRelMutations = new Map();
    for (const [id, mutation] of typeMutations) {
      if (view.isDeleted(id) || mutation.newType.toUpperCase() !== TYPE_REL) continue;
      typeRelMutations.set(id, mutation);
      if (typeRelMutations.size > rowLimit) return EXHAUSTED_RESOLVER;
    }
  }

  const ids: number[] = [];
  const created: Array<{ readonly expressId: number }> = [];
  const createdIds = new Set<number>();
  for (const row of iterateEffectiveEntities(store, view, ['IfcRelDefinesByType'])) {
    ids.push(row.expressId);
    if (ids.length > rowLimit) return EXHAUSTED_RESOLVER;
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
  const budget = new RelationshipReadBudget(bounds.maxReferences);
  const isRecorded = recordedAssignments(store);
  for (const id of ids) {
    let record: ReturnType<typeof effectiveMetadataRecord>;
    try {
      record = effectiveMetadataRecord(store, id, view, undefined, budget.chargeReadableMembers);
    } catch (error) {
      if (error instanceof CurrentQuantityRefusal) return EXHAUSTED_RESOLVER;
      throw error;
    }
    if (!record || record.type.toUpperCase() !== TYPE_REL || !Array.isArray(record.attributes[4])) continue;
    const rawMembers = record.attributes[4];
    const target = assignmentTarget(view, id, record.attributes[5]);
    if (target === undefined) continue;
    const edited = isEditedRow(view, id);
    for (const value of rawMembers) {
      const ref = propertyReference(value);
      if (ref !== null && !firstBySubject.has(ref) && (edited || isRecorded(id, ref))) firstBySubject.set(ref, target);
    }
  }

  return (entityId: number): number | null => (view.isDeleted(entityId) ? null : (firstBySubject.get(entityId) ?? null));
}

/** A refused model inventory says nothing about an individual wall's type.
 * Use the inverse graph plus sparse edit indexes, never a second model scan. */
export function localPropertyTypeId(
  store: IfcDataStore, view: PropertyReadView, subject: number, bounds: TypeAssignmentBounds,
): number | null {
  const limit = store.relationshipsPending ? bounds.loadingRowLimit : bounds.maxRelationships;
  const candidates = new Set<number>();
  const retypes = view.getTypeMutations?.();
  const created = new Set<number>();
  for (const id of inversePropertyRelationships(store, subject, RelationshipType.DefinesByType)) {
    candidates.add(id);
    if (candidates.size > limit) return null;
  }
  const recorded = new Set(candidates);
  for (const id of store.selectionRelationshipIndex?.exceptionalSubjects.get(subject) ?? []) {
    if (sourceTypeUpper(store, id) === TYPE_REL) candidates.add(id);
    if (candidates.size > limit) return null;
  }
  for (const row of view.getNewEntitiesReferencing?.(subject) ?? view.getNewEntities()) {
    if ((retypes?.get(row.expressId)?.newType ?? row.type).toUpperCase() !== TYPE_REL) continue;
    candidates.add(row.expressId);
    created.add(row.expressId);
    if (candidates.size > limit) return null;
  }
  // Source membership edits can also contain numeric IDs, which are absent
  // from string-reference indexes. Include the same overrides as property sets.
  const overrides = view.getAttributeOverrideEntityIds?.([TYPE_REL], subject) ?? [];
  for (const id of overrides) {
    if (candidates.has(id) || view.isDeleted(id)) continue;
    const authored = viewNewEntity(view, id);
    if ((retypes?.get(id)?.newType ?? authored?.type ?? sourceTypeUpper(store, id))?.toUpperCase() !== TYPE_REL) continue;
    candidates.add(id);
    if (authored) created.add(id);
    if (candidates.size > limit) return null;
  }
  // Retyping can introduce a relationship without touching its member slot.
  for (const [id, change] of retypes ?? []) {
    if (change.newType.toUpperCase() !== TYPE_REL || sourceTypeUpper(store, id) === TYPE_REL) continue;
    candidates.add(id);
    if (viewNewEntity(view, id)) created.add(id);
    if (candidates.size > limit) return null;
  }
  const authored = [...created].sort((a, b) => a - b).map(expressId => ({ expressId }));
  const compare = candidates.size > 1 ? createTypeRelationshipComparator(store, retypes, authored, created) : undefined;
  const budget = new RelationshipReadBudget(bounds.maxReferences);
  for (const id of [...candidates].sort(compare)) {
    if (view.isDeleted(id) || !(recorded.has(id) || isEditedRow(view, id))) continue;
    try {
      const row = effectiveMetadataRecord(store, id, view, undefined, budget.chargeReadableMembers);
      if (row?.type.toUpperCase() !== TYPE_REL) continue;
      const members = row.attributes[4];
      if (Array.isArray(members) && members.some(value => propertyReference(value) === subject)) {
        const target = assignmentTarget(view, id, row.attributes[5]);
        if (target !== undefined) return target;
      }
    } catch (error) {
      if (error instanceof CurrentQuantityRefusal) return null;
      throw error;
    }
  }
  return null;
}
