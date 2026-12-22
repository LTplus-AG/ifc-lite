/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from './columnar-parser.js';
import { matchesSourceIndexScope, sourceIndexScope, type MetadataReadView, type SourceIndexScope } from './effective-metadata-record.js';
import { createTypeAssignmentResolver, localPropertyTypeId, lookupWork, newLocalTypeWork, type LocalTypeWork } from './current-type-assignment.js';
import {
  DEFAULT_TYPE_ASSIGNMENT_BOUNDS,
  isResourceLimitRefusal,
  type TypeAssignmentBounds,
} from './type-relationship-limits.js';

interface TypeRelationshipCacheSnapshot extends SourceIndexScope {
  revision: number;
  relationshipsGraph: IfcDataStore['relationships'];
  selectionRelationshipIndex: IfcDataStore['selectionRelationshipIndex'];
  relationshipsPending: boolean;
}

function snapshotTypeRelationshipCache(store: IfcDataStore, revision: number): TypeRelationshipCacheSnapshot {
  return {
    revision,
    ...sourceIndexScope(store),
    relationshipsGraph: store.relationships,
    selectionRelationshipIndex: store.selectionRelationshipIndex,
    relationshipsPending: Boolean(store.relationshipsPending),
  };
}

function matchesTypeRelationshipCache(
  cached: TypeRelationshipCacheSnapshot | undefined,
  store: IfcDataStore,
  revision: number,
): boolean {
  return cached !== undefined
    && cached.revision === revision
    && matchesSourceIndexScope(cached, store)
    && cached.relationshipsGraph === store.relationships
    && cached.selectionRelationshipIndex === store.selectionRelationshipIndex
    && cached.relationshipsPending === Boolean(store.relationshipsPending);
}

export interface TypeRelationshipsLike {
  typesOf(entityId: number): readonly number[];
  definitionsOf(typeId: number): readonly number[];
}

type GlobalRefusalKind = 'none' | 'malformed' | 'resource-limit';

interface CachedTypeRelationships<R extends TypeRelationshipsLike> extends TypeRelationshipCacheSnapshot {
  relationships: R;
  globalRefusal: GlobalRefusalKind;
  localAssignments?: Map<number, number | null>;
  localWork?: LocalTypeWork;
  typeAssignment?: (entityId: number) => number | null | undefined;
}

/** Quantities accept a member list the parser recorded no edges for when each
 * value could be an id, such as `(#1,5)`. A read without edits ignores that row,
 * so properties must not take its type. The index names every such subject. */
function onlyRecordedRows(store: IfcDataStore, entityId: number): boolean {
  const index = store.selectionRelationshipIndex;
  return index !== undefined && index.retryTypeRows.length === 0 && !index.exceptionalSubjects.has(entityId);
}

/**
 * Revision- and store-graph-scoped cache shared by `currentTypeRelationships`,
 * `resolveCurrentTypeId`, and `readTypeProperties`.
 */
export function createTypeRelationshipCache<R extends TypeRelationshipsLike>(
  resolveStrict: (store: IfcDataStore, view: MetadataReadView) => R,
  isRefusal: (error: unknown) => boolean,
  makeRefused: (error: unknown) => R,
  isResourceLimit: (error: unknown) => boolean = isResourceLimitRefusal,
  bounds: TypeAssignmentBounds = DEFAULT_TYPE_ASSIGNMENT_BOUNDS,
) {
  const cached = new WeakMap<IfcDataStore, WeakMap<MetadataReadView, CachedTypeRelationships<R>>>();

  const getEntry = (store: IfcDataStore, view: MetadataReadView): CachedTypeRelationships<R> => {
    let views = cached.get(store);
    if (!views) { views = new WeakMap(); cached.set(store, views); }
    const revision = view.getMutationRevision();
    const old = views.get(view);
    if (matchesTypeRelationshipCache(old, store, revision)) return old!;
    let relationships: R;
    let globalRefusal: GlobalRefusalKind = 'none';
    try {
      relationships = resolveStrict(store, view);
    } catch (error) {
      if (!isRefusal(error)) throw error;
      globalRefusal = isResourceLimit(error) ? 'resource-limit' : 'malformed';
      relationships = makeRefused(error);
    }
    const entry: CachedTypeRelationships<R> = { ...snapshotTypeRelationshipCache(store, revision), relationships, globalRefusal };
    views.set(view, entry);
    return entry;
  };

  const lenientTypeId = (store: IfcDataStore, view: MetadataReadView, entry: CachedTypeRelationships<R>, entityId: number): number | null | undefined =>
    (entry.typeAssignment ??= createTypeAssignmentResolver(store, view, bounds))(entityId);

  return {
    currentTypeRelationships(store: IfcDataStore, view: MetadataReadView): R {
      return getEntry(store, view).relationships;
    },
    resolveCurrentTypeId(store: IfcDataStore, entityId: number, view: MetadataReadView): number | null | undefined {
      if (view.isDeleted(entityId)) return null;
      const entry = getEntry(store, view);
      if (entry.globalRefusal === 'resource-limit') return undefined;
      if (entry.globalRefusal === 'malformed') return lenientTypeId(store, view, entry, entityId);
      try { return entry.relationships.typesOf(entityId)[0] ?? null; } catch (error) {
        if (isRefusal(error)) return undefined;
        throw error;
      }
    },
    resolveCurrentTypeIdForProperties(store: IfcDataStore, entityId: number, view: MetadataReadView): number | null {
      if (view.isDeleted(entityId)) return null;
      const entry = getEntry(store, view);
      if (entry.globalRefusal === 'none' && onlyRecordedRows(store, entityId)) {
        try { return entry.relationships.typesOf(entityId)[0] ?? null; } catch (error) {
          if (!isRefusal(error)) throw error;
        }
      }
      const memo = entry.localAssignments ??= new Map();
      const prior = memo.get(entityId);
      if (prior !== undefined) return prior;
      // The element's own rows answer this. A model-wide index decodes every assignment
      // again after each edit, so build it only once local reads would cost as much. A view
      // that cannot name its edited rows needs the index to find them.
      const work = entry.localWork ??= newLocalTypeWork(store, view);
      const walk = entry.typeAssignment || entry.globalRefusal === 'resource-limit' ? 0 : lookupWork(view);
      if (entry.globalRefusal !== 'resource-limit'
        && (entry.typeAssignment || !view.getAttributeOverrideEntityIds || work.spent + walk > work.limit)) {
        const indexed = lenientTypeId(store, view, entry, entityId);
        if (indexed !== undefined) return indexed;
      }
      work.spent += walk;
      const result = localPropertyTypeId(store, view, entityId, bounds, work);
      memo.set(entityId, result);
      return result;
    },
  };
}
