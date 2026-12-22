/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { iterateEffectiveEntities, RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import type { EffectiveEntityRecord } from './effective-entity-record.js';
import { entityTypeMutation, guardedMetadataRecord, hasViewAttributeValue, isEditedRecord, viewNewEntity, type MetadataReadView } from './effective-metadata-record.js';
import { inversePropertyRelationships, type PropertyReadView } from './current-property-record.js';
import { getInheritanceChain, normalizeIfcTypeName } from './ifc-schema.js';
import { namesMember, relatingTypeId, relationMembers } from './relation-members.js';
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
      && !isEditedRecord(view, id, typeMutations)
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
function assignmentTarget(store: IfcDataStore, view: MetadataReadView, id: number, record: EffectiveEntityRecord): number | null | undefined {
  const target = relatingTypeId(store, view, id, record);
  return target === null && !hasViewAttributeValue(view, id, 5, 'RelatingType') ? undefined : target;
}

/** Whether the view decides what this row assigns. Renaming a row does not. */
function hasEditedAssignment(view: MetadataReadView, id: number): boolean {
  return hasViewAttributeValue(view, id, 4, 'RelatedObjects')
    || hasViewAttributeValue(view, id, 5, 'RelatingType')
    || entityTypeMutation(view, id) !== undefined;
}

/** Whether the parser linked `subject` to a source row. It records no edges for
 * a member list it cannot read cleanly. Decoded values cannot show that: `5` and
 * `#5` both decode to 5, and `*` to null like `$`. So an unedited row assigns only
 * what its edges say, as in a read without edits. A row whose members, type or class
 * were edited assigns what it now holds. */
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
 * bucket/byte ordering across all stores and views. Quantities use it when strict coverage is
 * refused for any malformed row (e.g. an unrelated `IfcRelDefinesByProperties` or a lenient `$`
 * member). Properties use it in place of many `localPropertyTypeId` reads, so both must give
 * the same type, row order included. Enforces the row and reference bounds up front and fails
 * closed (`undefined`) before exposing any partial result.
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

  // A store reopened from the cache lists its rows by id, not in file order.
  ids.sort(createTypeRelationshipComparator(store, typeMutations, created, createdIds));

  const firstBySubject = new Map<number, number | null>();
  const budget = new RelationshipReadBudget(bounds.maxReferences);
  const isRecorded = recordedAssignments(store);
  for (const id of ids) {
    let record: ReturnType<typeof guardedMetadataRecord>;
    try {
      record = guardedMetadataRecord(store, id, view, undefined, budget.chargeReadableMembers);
    } catch (error) {
      if (error instanceof CurrentQuantityRefusal) return EXHAUSTED_RESOLVER;
      throw error;
    }
    if (!record || record.type.toUpperCase() !== TYPE_REL) continue;
    const members = relationMembers(view, id, record);
    if (!members) continue;
    const target = assignmentTarget(store, view, id, record);
    if (target === undefined) continue;
    const edited = hasEditedAssignment(view, id);
    for (const ref of members) {
      if (ref !== null && !firstBySubject.has(ref) && (edited || isRecorded(id, ref))) firstBySubject.set(ref, target);
    }
  }

  return (entityId: number): number | null => (view.isDeleted(entityId) ? null : (firstBySubject.get(entityId) ?? null));
}

/** Work is counted in member reads. Decoding a row costs about as much as reading
 * this many members, and finding an element's rows about as much as two rows. Each
 * edited or added row looked at on the way counts as one, on top of `lookupWork`. */
const ROW_WORK = 24;
const LOOKUP_WORK = 2 * ROW_WORK;

/** What `localPropertyTypeId` has read for one view and revision, and the point from
 * which an index is cheaper. */
export interface LocalTypeWork {
  spent: number;
  readonly limit: number;
  /** Position of each added row, once an element has more than one of them. */
  creationOrder?: ReadonlyMap<number, number>;
}

/** The limit is roughly what `createTypeAssignmentResolver` would read. The reference count
 * also covers property relationships, so many of those keep reads local for longer. What the
 * view walks is left out, because one local read walks that as well. */
export function newLocalTypeWork(store: IfcDataStore, view: MetadataReadView): LocalTypeWork {
  // @raw-entity-enumeration-ok a size estimate; no row is read from this bucket
  let rows = store.entityIndex.byType.get(TYPE_REL)?.length ?? 0;
  for (const row of view.readNewEntityKinds?.(TYPE_REL) ?? view.getNewEntities()) if (row.type.toUpperCase() === TYPE_REL) rows++;
  return { spent: 0, limit: rows * ROW_WORK + (store.selectionRelationshipIndex?.typeReferences ?? 0) };
}

/** What the view walks to find any element's added and edited rows, however few it has.
 * The caller of `localPropertyTypeId` adds it to the work spent. */
export function lookupWork(view: PropertyReadView): number {
  return (view.getTypeMutations?.()?.size ?? 0) + (view.getReferenceLookupSize?.() ?? 0);
}

/** A refused model inventory says nothing about an individual wall's type.
 * Use the inverse graph plus sparse edit indexes, never a second model scan. */
export function localPropertyTypeId(
  store: IfcDataStore, view: PropertyReadView, subject: number, bounds: TypeAssignmentBounds, work: LocalTypeWork,
): number | null {
  const limit = store.relationshipsPending ? bounds.loadingRowLimit : bounds.maxRelationships;
  const candidates = new Set<number>();
  const retypes = view.getTypeMutations?.();
  work.spent += LOOKUP_WORK;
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
    work.spent++;
    if ((retypes?.get(row.expressId)?.newType ?? row.type).toUpperCase() !== TYPE_REL) continue;
    candidates.add(row.expressId);
    created.add(row.expressId);
    if (candidates.size > limit) return null;
  }
  // Source membership edits can also contain numeric IDs, which are absent
  // from string-reference indexes. Include the same overrides as property sets.
  const overrides = view.getAttributeOverrideEntityIds?.([TYPE_REL], subject) ?? [];
  work.spent += overrides.length;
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
  // Ids do not give creation order: a restored row keeps its id. The view lists rows in that order.
  const authored = [...created].map(expressId => ({ expressId }));
  if (created.size > 1) {
    if (!work.creationOrder) {
      work.creationOrder = new Map(Array.from(view.readNewEntityKinds?.() ?? view.getNewEntities(), (row, i) => [row.expressId, i]));
      work.spent += work.creationOrder.size;
    }
    const order = work.creationOrder;
    authored.sort((a, b) => (order.get(a.expressId) ?? 0) - (order.get(b.expressId) ?? 0));
  }
  const compare = candidates.size > 1 ? createTypeRelationshipComparator(store, retypes, authored, created) : undefined;
  const budget = new RelationshipReadBudget(bounds.maxReferences);
  for (const id of [...candidates].sort(compare)) {
    if (view.isDeleted(id) || !(recorded.has(id) || hasEditedAssignment(view, id))) continue;
    try {
      const row = guardedMetadataRecord(store, id, view, undefined, budget.chargeReadableMembers);
      const members = row?.attributes[4];
      work.spent += ROW_WORK + (Array.isArray(members) ? members.length : 0);
      if (row?.type.toUpperCase() !== TYPE_REL) continue;
      if (namesMember(view, id, row, subject)) {
        const target = assignmentTarget(store, view, id, row);
        if (target !== undefined) return target;
      }
    } catch (error) {
      if (error instanceof CurrentQuantityRefusal) return null;
      throw error;
    }
  }
  return null;
}
