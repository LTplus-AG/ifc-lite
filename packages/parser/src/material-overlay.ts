/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Effective native material records and assignments, shared by all material readers (#7119). */
import { RelationshipType, type IfcAttributeValue, type EffectiveEntityOverlay, type IfcEntity } from '@ifc-lite/data';
import { EntityExtractor } from './entity-extractor.js';
import { positionalMetadataValue } from './metadata-edit-value.js';
import { parsedWriteValue } from './property-value-parser.js';
import { resolveOwnMaterialDefIds } from './material-associations.js';
import { carryNominalTarget } from './decoded-step-kind.js';
import type { IfcDataStore } from './columnar-parser.js';
import { resolveEffectiveEntityRecord, type EffectiveEntityRecord } from './effective-entity-record.js';
import { cacheableReadView, SOURCE_ONLY_VIEW } from './effective-metadata-record.js';
import { selectionRelationshipIds, selectionRelationshipCacheKey } from './selection-relationship-ids.js';
import { selectionRelationshipOverlay, selectedRelationshipMembers } from './selection-relationship-overlay.js';

export interface MaterialReadView extends EffectiveEntityOverlay {
  getNewEntities(): ReadonlyArray<{ readonly expressId: number; readonly type: string; readonly attributes?: readonly unknown[] }>;
  getNewEntity?(id: number): { readonly type: string; readonly attributes?: readonly unknown[] } | null;
  getPositionalMutationsForEntity?(id: number): ReadonlyMap<number, unknown> | null;
  getAttributeMutationsForEntity?(id: number): ReadonlyArray<{ name: string; value: string }>;
  getMutationRevision?(): number;
  getAttributeOverrideEntityIds?(): number[];
  getEffectiveChanges?(): ReadonlyArray<{ entityId: number; kind: string }>;
  resolveBaseEntityId?(id: number): number;
}
export type MaterialRecordReader = (id: number) => EffectiveEntityRecord | null;
const records = new WeakMap<IfcDataStore, WeakMap<MaterialReadView, { revision: number; rows: Map<number, EffectiveEntityRecord | null> }>>();

/** STEP write markers are different from already-parsed literal source strings. */
function writtenMarker(value: unknown): unknown {
  return typeof value === 'string' ? positionalMetadataValue(value) : value;
}

/** Tabular stores (IFCX) leave `getEntity().attributes` empty and keep `IfcMaterial` identity in the entity table. */
function tabularMaterialAttributes(
  store: IfcDataStore,
  id: number,
  type: string,
  attributes: readonly unknown[],
): readonly unknown[] {
  if (attributes.length > 0 || store.sourceKind !== 'tabular' || type.toUpperCase() !== 'IFCMATERIAL') {
    return attributes;
  }
  const name = store.entities?.getName(id);
  const description = store.entities?.getDescription(id);
  return name || description ? [name || null, description || null] : attributes;
}

/** Source-empty accessors may retain closures over bytes the transport did not supply. */
export function materialRecordReader(store: IfcDataStore, view?: MaterialReadView | null): MaterialRecordReader {
  const extractor = new EntityExtractor(store.source);
  const cacheableView = cacheableReadView(view);
  const revision = cacheableView?.getMutationRevision?.();
  let memo: { revision: number; rows: Map<number, EffectiveEntityRecord | null> } | undefined;
  if (cacheableView && revision !== undefined) {
    let model = records.get(store);
    if (!model) { model = new WeakMap(); records.set(store, model); }
    memo = model.get(cacheableView);
    if (memo?.revision !== revision) {
      memo = { revision, rows: new Map() };
      model.set(cacheableView, memo);
    }
  }
  let snapshot: Map<number, ReturnType<MaterialReadView['getNewEntities']>[number]> | undefined;
  return id => {
    if (view?.isDeleted(id)) return null;
    if (memo?.rows.has(id)) return memo.rows.get(id) ?? null;
    // A snapshot has no point lookup. Index it once for the whole material
    // walk, preserving the first matching row if an id occurs twice.
    if (view && !view.getNewEntity && !snapshot) {
      snapshot = new Map();
      for (const row of view.getNewEntities()) {
        const key = row.expressId;
        if (!snapshot.has(key)) snapshot.set(key, row);
      }
    }
    const created = view?.getNewEntity ? view.getNewEntity(id) : snapshot?.get(id);
    // Old source-backed store facades expose indexed bytes without a getEntity accessor.
    // @raw-entity-enumeration-ok point lookup of one requested material/property record
    const ref = store.entityIndex.byId.get(id) ?? store.deferredEntityIndex?.get(id);
    const source = !store.source?.length && store.sourceKind !== 'tabular' ? null : typeof store.getEntity === 'function'
      ? store.getEntity(id) : ref ? extractor.extractEntity(ref) : null;
    const base = created ?? source;
    if (!base?.attributes) return null;
    const named = view?.getAttributeMutationsForEntity?.(id).map(edit => [edit.name, edit.value === '$' ? null : edit.value] as const) ?? [];
    const positional = [...(view?.getPositionalMutationsForEntity?.(id) ?? [])].map(([index, value]) => [index, writtenMarker(value)] as const);
    const attributes = created
      ? base.attributes.map(writtenMarker)
      : tabularMaterialAttributes(store, id, base.type, base.attributes);
    const row = resolveEffectiveEntityRecord({ type: base.type, attributes }, {
      retype: view?.getTypeMutations?.().get(id)?.newType, named, positional,
    }, store.schemaVersion);
    row.attributes = row.attributes.map(value => Array.isArray(value) ? value.map(member => parsedWriteValue(member as IfcAttributeValue)) : parsedWriteValue(value as IfcAttributeValue));
    if (!created && base.type.toUpperCase() === 'IFCPROPERTYSINGLEVALUE') {
      carryNominalTarget(base.attributes, row.attributes, named, positional);
    }
    memo?.rows.set(id, row);
    return row;
  };
}

interface Edges { own: Map<number, number[]>; types: Map<number, number[]>; unavailable: boolean }
const edgesCache = new WeakMap<IfcDataStore, WeakMap<MaterialReadView, { revision: number; data: Map<number, Edges> }>>();
const relTypes = ['IFCRELASSOCIATESMATERIAL', 'IFCRELDEFINESBYTYPE'];
function materialEdges(store: IfcDataStore, view: MaterialReadView, entityId: number, primaryId = entityId): Edges {
  const cacheableView = cacheableReadView(view);
  const revision = cacheableView?.getMutationRevision?.();
  const cached = cacheableView ? edgesCache.get(store)?.get(cacheableView) : undefined;
  const cacheKey = selectionRelationshipCacheKey(store, view, entityId, cached && cached.revision === revision ? cached.data : undefined, primaryId);
  if (revision !== undefined && cached?.revision === revision && cached.data.has(cacheKey)) return cached.data.get(cacheKey)!;
  // Source relationship records feed the canonical schema-derived endpoint reader.
  // @raw-entity-enumeration-ok canonical effective relationship inventory once per model/view revision
  const ids = (cacheKey === -1 ? null : selectionRelationshipIds(store, view, entityId, [RelationshipType.AssociatesMaterial, RelationshipType.DefinesByType], relTypes))
    ?? relTypes.flatMap(type => store.entityIndex.byType.get(type) ?? []);
  for (const [id, mutation] of view.getTypeMutations?.() ?? []) {
    const sourceType = store.entityIndex.byId.get(id)?.type ?? store.deferredEntityIndex?.get(id)?.type;
    if (relTypes.includes(mutation.newType.toUpperCase()) || (sourceType && relTypes.includes(sourceType.toUpperCase()))) ids.push(id);
  }
  const sourceAvailable = Boolean(store.source?.length);
  const overlay = selectionRelationshipOverlay(sourceAvailable ? store : { ...store, getEntity: () => null }, view, {
    createdEntities: () => view.getNewEntities().filter(row => row.attributes !== undefined)
      .map(row => ({ ...row, attributes: [...row.attributes!] } as IfcEntity)),
    mutatedEntityIds: () => ids,
    namedAttributes: id => view.getAttributeMutationsForEntity?.(id).map(edit => [edit.name, edit.value] as const) ?? [],
    positionalAttributes: id => view.getPositionalMutationsForEntity?.(id) as ReadonlyMap<number, IfcEntity['attributes'][number]> ?? [],
    entityType: id => view.getTypeMutations?.().get(id)?.newType,
    isDeleted: id => view.isDeleted(id),
  });
  const own = new Map<number, number[]>(), types = new Map<number, number[]>();
  for (const relation of [...overlay.relationships].sort((a, b) => a.relationshipId - b.relationshipId)) {
    const target = relation.relationshipType.toUpperCase() === relTypes[0] ? own
      : relation.relationshipType.toUpperCase() === relTypes[1] ? types : null;
    if (!target) continue;
    for (const recipient of selectedRelationshipMembers(relation, entityId, cacheKey === -1)) {
      if (view.isDeleted(recipient)) continue;
      const values = target.get(recipient) ?? [];
      for (const id of relation.relating) if (!view.isDeleted(id) && !values.includes(id)) values.push(id);
      target.set(recipient, values);
    }
  }
  const relevant = new Set(ids);
  const unavailable = !sourceAvailable && (view.getEffectiveChanges?.().some(edit => relevant.has(edit.entityId))
    ?? ids.some(id => view.isDeleted(id) || Boolean(view.getAttributeMutationsForEntity?.(id).length) || Boolean(view.getPositionalMutationsForEntity?.(id)?.size)));
  const data = { own, types, unavailable };
  if (cacheableView && revision !== undefined) {
    let model = edgesCache.get(store); if (!model) { model = new WeakMap(); edgesCache.set(store, model); }
    const rows = cached?.revision === revision ? cached.data : new Map<number, Edges>();
    rows.set(cacheKey, data);
    model.set(cacheableView, { revision, data: rows });
  }
  return data;
}

/** Known full membership requires a graph, or a proven overriding occurrence list. */
export function materialAssignmentState(store: IfcDataStore, entityId: number, view?: MaterialReadView | null) {
  const baseId = view?.resolveBaseEntityId?.(entityId) ?? entityId;
  const subjects = [...new Set([baseId, entityId])];
  const hasSource = Boolean(store.source?.length);
  // SOURCE_ONLY_VIEW carries no edits; when selectionRelationshipCacheKey falls back
  // to a full inventory (-1), use the original graph path instead of scanning byType.
  const skipOverlay = view === SOURCE_ONLY_VIEW
    && selectionRelationshipCacheKey(store, view, 0, undefined, 0) === -1;
  // The graph is partial while relationships are pending, so it cannot prove membership.
  let unavailable = skipOverlay && Boolean(store.relationshipsPending);
  const original = (id: number, kind: 'own' | 'types'): number[] => {
    return kind === 'own' ? resolveOwnMaterialDefIds(store, id)
      : store.relationships?.getRelated(id, RelationshipType.DefinesByType, 'inverse') ?? [];
  };
  const read = (id: number, kind: 'own' | 'types') => {
    if (skipOverlay) return original(id, kind);
    const current = view ? materialEdges(store, view, id, entityId) : null;
    unavailable ||= current?.unavailable ?? false;
    const edited = current?.[kind].get(id) ?? [];
    if (current && hasSource) return edited;
    return [...new Set([...original(id, kind), ...edited])];
  };
  let ownerId = baseId, defIds = [...new Set(subjects.flatMap(id => read(id, 'own')))];
  if (!defIds.length) {
    const current = read(entityId, 'types');
    const types = current.length || entityId === baseId ? current : read(baseId, 'types');
    for (const typeId of types) {
      const associated = read(typeId, 'own');
      if (associated.length) { ownerId = typeId; defIds = associated; break; }
    }
  }
  const known = Boolean(store.relationships) || subjects.some(id => (store.onDemandMaterialMap?.get(id)?.length ?? 0) > 0)
    || Boolean(view && !skipOverlay && hasSource);
  return { ownerId, defIds, complete: known && !unavailable };
}

/** Whether the supplied model can prove the selected element’s complete material membership. */
export function materialAssignmentsAvailable(store: IfcDataStore, entityId: number, view?: MaterialReadView | null): boolean {
  return materialAssignmentState(store, entityId, view).complete;
}
