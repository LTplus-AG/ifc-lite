/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { RelationshipType } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { effectiveMetadataRecord, SOURCE_ONLY_VIEW, viewNewEntity, type MetadataReadView } from './effective-metadata-record.js';
import { CurrentQuantityRefusal, MAX_RELATIONSHIPS, MAX_RELATION_REFERENCES, readRelation, type RelationRead, type CurrentTypeRelationships } from './current-type-relationships.js';
import { RelationshipReadBudget, isResourceLimitRefusal, isResourceLimitRefusalMessage } from './type-relationship-limits.js';
import { createTypeRelationshipComparator, sourceTypeUpper } from './current-type-assignment.js';
import { selectionRelationshipEditIds } from './selection-relationship-edits.js';
import { getInheritanceChain, normalizeIfcTypeName } from './ifc-schema.js';

const types = ['IFCRELDEFINESBYTYPE', 'IFCRELDEFINESBYPROPERTIES'];

/** The parser already counted the source rows while decoding their endpoints.
 * Only edits and exceptional unindexed rows can alter that aggregate coverage.
 * Ordinary selections follow incident edges, never enumerate the model. */
export function directCurrentTypeRelationships(store: IfcDataStore, view: MetadataReadView): CurrentTypeRelationships {
  const index = store.selectionRelationshipIndex!;
  let rows = index.typeRows, references = index.typeReferences;
  const unverified = new Set(index.retryTypeRows);
  const typeMutations = view.getTypeMutations?.();
  const changed = new Set([...selectionRelationshipEditIds(store, view), ...(view.getTombstones?.() ?? []), ...(typeMutations?.keys() ?? [])]);
  let created: ReadonlyArray<{ readonly expressId: number; readonly type: string }>;
  let createdIds: { has(id: number): boolean };
  if (view.readNewEntityKinds && view.hasNewEntity) {
    const isCreated = (id: number) => view.hasNewEntity!(id);
    const hasCreatedRetype = Boolean(typeMutations && [...typeMutations.keys()].some(isCreated));
    if (!hasCreatedRetype) {
      const byType = Array.from(view.readNewEntityKinds(types[0]));
      const byProps = Array.from(view.readNewEntityKinds(types[1]));
      created = byType.length > 0 && byProps.length > 0
        ? Array.from(view.readNewEntityKinds())
        : (byType.length > 0 ? byType : byProps);
    } else {
      created = Array.from(view.readNewEntityKinds());
    }
    createdIds = { has: isCreated };
    for (const [targetId, rels] of index.exceptionalDefinitionTargets) {
      if (isCreated(targetId)) for (const relationship of rels) changed.add(relationship);
    }
  } else {
    created = view.getNewEntities();
    createdIds = new Set(created.map(row => row.expressId));
    for (const row of created) {
      for (const relationship of index.exceptionalDefinitionTargets.get(row.expressId) ?? []) changed.add(relationship);
    }
  }
  const sourceType = (id: number) => sourceTypeUpper(store, id);
  const definitionClasses = new Map<string, boolean>();
  const dependencies = new Set<number>();
  for (const id of changed) {
    const type = sourceType(id);
    if (!type) continue;
    let definition = definitionClasses.get(type);
    if (definition === undefined) {
      definition = getInheritanceChain(normalizeIfcTypeName(type)).includes('IfcPropertySetDefinition');
      definitionClasses.set(type, definition);
    }
    const changedType = viewNewEntity(view, id)?.type ?? typeMutations?.get(id)?.newType;
    const currentDefinition = changedType && getInheritanceChain(normalizeIfcTypeName(changedType)).includes('IfcPropertySetDefinition');
    if ((definition || currentDefinition) && (view.isDeleted(id) || changedType)) {
      const affectedRows = !definition && currentDefinition ? changed : dependencies;
      for (const row of index.exceptionalDefinitionTargets.get(id) ?? []) affectedRows.add(row);
      for (const edge of store.relationships.forward.getEdges(id, RelationshipType.DefinesByProperties)) {
        affectedRows.add(edge.relationshipId);
        for (const other of edge.shadowedRelationshipIds ?? []) affectedRows.add(other);
      }
    }
  }
  const reads = new Map<number, RelationRead | CurrentQuantityRefusal>();
  const sourceRecords = new Map<number, NonNullable<ReturnType<typeof effectiveMetadataRecord>>>();
  const memberships = new Map<number, Set<number>>();
  const editedBySubject = new Map<number, Set<number>>();
  const sourceInventory = new RelationshipReadBudget();
  const inventory = new RelationshipReadBudget();
  const read = (id: number, budget: RelationshipReadBudget): RelationRead => {
    const cached = reads.get(id);
    if (cached instanceof CurrentQuantityRefusal) throw cached;
    if (reads.has(id)) return cached!;
    const type = typeMutations?.get(id)?.newType.toUpperCase() ?? viewNewEntity(view, id)?.type.toUpperCase() ?? sourceType(id);
    try {
      const value = !view.isDeleted(id) && type && types.includes(type) ? readRelation(store, id, view, sourceRecords.get(id), budget) : null;
      reads.set(id, value);
      if (value) {
        const members = new Set(value.members);
        memberships.set(id, members);
        if (changed.has(id) || unverified.has(id)) for (const member of members) {
          const ids = editedBySubject.get(member) ?? new Set<number>();
          ids.add(id); editedBySubject.set(member, ids);
        }
      }
      return value;
    } catch (error) {
      // A cumulative budget refusal belongs to the lookup, not the row.
      if (error instanceof CurrentQuantityRefusal && !isResourceLimitRefusal(error)) reads.set(id, error);
      throw error;
    }
  };
  for (const row of created) if (types.includes(row.type.toUpperCase()) || typeMutations?.has(row.expressId)) changed.add(row.expressId);
  const compare = createTypeRelationshipComparator(store, typeMutations, created, createdIds);
  const affected = new Set([...unverified, ...changed, ...index.typeRefusals.keys()]);
  const contributions = [...affected].sort(compare).map(id => {
    const baseType = sourceType(id), base = baseType !== undefined && types.includes(baseType) && !createdIds.has(id);
    const currentType = typeMutations?.get(id)?.newType.toUpperCase() ?? viewNewEntity(view, id)?.type.toUpperCase() ?? baseType;
    const current = !view.isDeleted(id) && currentType !== undefined && types.includes(currentType);
    rows += Number(current) - Number(base);
    return { id, base, current };
  });
  if (rows > MAX_RELATIONSHIPS) throw new CurrentQuantityRefusal(`Native type relationship inventory exceeds the read limit of ${MAX_RELATIONSHIPS} relationships`, 'resource-limit');
  // Hard resource limits take precedence over earlier malformed rows without decoding.
  for (const { id, base, current } of contributions) {
    if (!base && !current) continue;
    const refusal = index.typeRefusals.get(id);
    if (refusal && !changed.has(id) && !view.isDeleted(id) && isResourceLimitRefusalMessage(refusal)) {
      throw new CurrentQuantityRefusal(refusal, 'resource-limit');
    }
  }
  const canReduceReferences = dependencies.size > 0 || contributions.some(({ id, base }) => (
    base && !unverified.has(id) && (changed.has(id) || view.isDeleted(id))
    && (index.typeExceptionalReferences.has(id) || !index.typeRefusals.has(id))
  ));
  if (references > MAX_RELATION_REFERENCES && !canReduceReferences) {
    throw new CurrentQuantityRefusal(`Native type relationship references exceed the read limit of ${MAX_RELATION_REFERENCES} references`, 'resource-limit');
  }
  let firstMalformed: CurrentQuantityRefusal | undefined;
  const apply = ({ id, base, current }: { id: number; base: boolean; current: boolean }) => {
    if (!base && !current) return;
    const refusal = index.typeRefusals.get(id);
    if (refusal && !changed.has(id) && !view.isDeleted(id)) {
      firstMalformed ??= new CurrentQuantityRefusal(refusal, 'malformed');
      return;
    }
    if (base && !unverified.has(id)) {
      if (index.typeExceptionalReferences.has(id)) references -= index.typeExceptionalReferences.get(id)!;
      else if (!index.typeRefusals.has(id)) {
        try {
          const sourceRecord = effectiveMetadataRecord(store, id, SOURCE_ONLY_VIEW, undefined, sourceInventory.chargeMembers);
          if (sourceRecord) sourceRecords.set(id, sourceRecord);
          const old = readRelation(store, id, SOURCE_ONLY_VIEW, sourceRecord ?? undefined);
          if (old) references -= new Set(old.members).size * old.targets.length;
        } catch (error) {
          if (error instanceof CurrentQuantityRefusal && !isResourceLimitRefusal(error)) {
            firstMalformed ??= error;
          } else throw error;
        }
      }
    }
    try {
      const relation = read(id, inventory);
      if (relation) references += relation.members.length * relation.targets.length;
    } catch (error) {
      if (error instanceof CurrentQuantityRefusal && !isResourceLimitRefusal(error)) {
        firstMalformed ??= error;
        return;
      }
      throw error;
    }
  };
  for (const contribution of contributions) apply(contribution);
  // Deleted/retyped definitions can only reduce untouched source coverage.
  // Its upper bound is sufficient until it crosses the budget, as in the native reader.
  if (references > MAX_RELATION_REFERENCES) for (const id of dependencies) {
    if (references <= MAX_RELATION_REFERENCES) break;
    if (affected.has(id)) continue;
    apply({ id, base: true, current: !view.isDeleted(id) });
  }
  if (rows > MAX_RELATIONSHIPS) throw new CurrentQuantityRefusal(`Native type relationship inventory exceeds the read limit of ${MAX_RELATIONSHIPS} relationships`, 'resource-limit');
  if (references > MAX_RELATION_REFERENCES) throw new CurrentQuantityRefusal(`Native type relationship references exceed the read limit of ${MAX_RELATION_REFERENCES} references`, 'resource-limit');
  if (firstMalformed) throw firstMalformed;

  const hasGraph = Boolean(
    store.relationships?.inverse
    && store.relationships.forward?.edgeRelIds
    && typeof store.relationships.inverse.getEdges === 'function',
  );
  const lookup = (kind: RelationshipType, type: string) => {
    const memo = new Map<number, readonly number[] | CurrentQuantityRefusal>();
    return (subject: number): readonly number[] => {
      const old = memo.get(subject);
      if (old instanceof CurrentQuantityRefusal) throw old;
      if (old) return old;
      try {
        const candidates = new Set<number>();
        if (hasGraph) {
          for (const edge of store.relationships.inverse.getEdges(subject, kind)) {
            candidates.add(edge.relationshipId);
            for (const id of edge.shadowedRelationshipIds ?? []) candidates.add(id);
          }
          for (const id of editedBySubject.get(subject) ?? []) candidates.add(id);
          for (const id of index.exceptionalSubjects.get(subject) ?? []) {
            if (sourceType(id) === type) candidates.add(id);
          }
        }
        if (kind === RelationshipType.DefinesByProperties && store.relationshipsPending) {
          for (const id of index.typeDefinitions.get(subject) ?? []) candidates.add(id);
        }
        const ordered = candidates.size > 1 ? [...candidates].sort(compare) : candidates;
        const contributions: number[][] = [];
        const lookupBudget = new RelationshipReadBudget();
        for (const id of ordered) {
          const relation = read(id, lookupBudget);
          if (relation && relation.byType === (kind === RelationshipType.DefinesByType) && memberships.get(id)?.has(subject)) {
            contributions.push(relation.targets);
          }
        }
        const result = [...new Set(contributions.flat())];
        memo.set(subject, result);
        return result;
      } catch (error) {
        if (error instanceof CurrentQuantityRefusal) memo.set(subject, error);
        throw error;
      }
    };
  };
  return { typesOf: lookup(RelationshipType.DefinesByType, types[0]), definitionsOf: lookup(RelationshipType.DefinesByProperties, types[1]) };
}
