/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import { resolveEffectiveRelationshipOverlay, normalizeIfcTypeName, type EffectiveRelationshipOverlay, type IfcDataStore } from '@ifc-lite/parser';

function isRelationship(type: string | undefined): boolean {
  return type?.toUpperCase().startsWith('IFCREL') ?? false;
}

function isSourceRelationship(store: IfcDataStore, view: MutablePropertyView, id: number): boolean {
  if (isRelationship(view.getEntityTypeMutation(id)?.newType)) return true;
  // @raw-entity-enumeration-ok Use the parsed record kind from the same two indexes as getEntity; current retypes are checked separately.
  const ref = store.entityIndex?.byId?.get(id) ?? store.deferredEntityIndex?.get(id);
  return isRelationship(ref?.type ?? store.getEntity(id)?.type);
}

function isOpaqueRelationship(store: IfcDataStore, view: MutablePropertyView, id: number): boolean {
  if (view.getNewEntity(id)) return false;
  // @raw-entity-enumeration-ok Immutable indexed kind identifies superseded original graph edges when source bytes are absent; it does not resolve current endpoints.
  return isRelationship(store.entityIndex.byId.get(id)?.type)
    || isRelationship(store.entities.getTypeName(id))
    || isRelationship(view.getEntityTypeMutation(id)?.newType);
}

function editedRelationshipIds(view: MutablePropertyView, isCandidate: (id: number) => boolean): number[] {
  const edited = view.getEditedEntityIds?.();
  if (!edited) return view.getEffectiveChanges().map(change => change.entityId);
  // Candidate ids can include edits restored to their base values or
  // forgotten entities. Only net changes used to reach the resolver.
  // The full change list used to deliver source relationship ids in this order.
  return [...edited].filter(id => isCandidate(id) && view.getEffectiveChanges(id).length > 0).sort((a, b) => a - b);
}

interface CachedRelationshipOverlay {
  revision: number;
  hasSource: boolean;
  overlay: EffectiveRelationshipOverlay;
}

const relationshipOverlayCache = new WeakMap<
  MutablePropertyView,
  WeakMap<IfcDataStore, CachedRelationshipOverlay>
>();

export function effectiveMutationRelationships(
  store: IfcDataStore,
  view: MutablePropertyView,
): EffectiveRelationshipOverlay {
  // A transported source-empty store must not read an original byte closure.
  // Complete authored records remain available; source membership is unknown
  // and read-only viewer folds explicitly retain source-origin rows (#7179).
  const hasSource = Boolean(store.source?.length);
  const revision = typeof view.getMutationRevision === 'function' ? view.getMutationRevision() : null;
  if (revision !== null) {
    const cached = relationshipOverlayCache.get(view)?.get(store);
    if (cached && cached.revision === revision && cached.hasSource === hasSource) {
      return cached.overlay;
    }
  }
  const readable = hasSource ? store : { ...store, getEntity: () => null };
  const isCandidate = hasSource
    ? (id: number) => isSourceRelationship(store, view, id)
    : (id: number) => isOpaqueRelationship(store, view, id);
  const ids = editedRelationshipIds(view, isCandidate);
  const result = resolveEffectiveRelationshipOverlay(readable, {
    createdEntities: () => view.readNewEntities?.() ?? view.getNewEntities(),
    mutatedEntityIds: () => ids,
    namedAttributes: expressId => view.getAttributeMutationsForEntity(expressId)
      .map(({ name, value }) => [name, value] as const),
    positionalAttributes: expressId => view.getPositionalMutationsForEntity(expressId) ?? [],
    entityType: expressId => view.getEntityTypeMutation(expressId)?.newType,
    isDeleted: expressId => view.isDeleted(expressId),
  });
  let overlay = result;
  if (!hasSource) {
    // Opaque source records cannot be reconstructed, but the indexed original
    // relationship kind proves its immutable graph edges are superseded. Native
    // authoring must not use those original endpoints as current membership.
    const supersededSourceIds = new Set(result.supersededSourceIds);
    for (const id of ids) {
      if (isOpaqueRelationship(store, view, id)) supersededSourceIds.add(id);
    }
    overlay = { ...result, supersededSourceIds };
  }
  if (revision !== null) {
    let byStore = relationshipOverlayCache.get(view);
    if (!byStore) {
      byStore = new WeakMap<IfcDataStore, CachedRelationshipOverlay>();
      relationshipOverlayCache.set(view, byStore);
    }
    byStore.set(store, { revision, hasSource, overlay });
  }
  return overlay;
}


/** Source, retyped and authored IFC classes share the same effective view. */
export function effectiveContextType(store: IfcDataStore, view: MutablePropertyView | null, expressId: number): string {
  const type = view?.getEntityTypeMutation(expressId)?.newType
    ?? view?.getNewEntity(expressId)?.type
    ?? store.entities.getTypeName(expressId);
  return type ? normalizeIfcTypeName(type) : '';
}
