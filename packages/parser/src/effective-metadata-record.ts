/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EffectiveEntityOverlay, IfcAttributeValue } from '@ifc-lite/data';
import type { IfcDataStore } from './columnar-parser.js';
import { convertedValues, resolveEffectiveEntityRecord, type EffectiveEntityRecord, type MaterializationGuard } from './effective-entity-record.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import { normalizeIfcTypeName } from './ifc-schema.js';
import { createSchemaEntityNameSnapshot, type SchemaEntityNameSnapshot } from './schema-entity-name.js';
import { getSchemaRegistryForVersion, isBundledEntityMap, type SchemaRegistry, type SchemaVersionWithRegistry } from './generated/schema-registry-by-version.js';
import { namedMetadataValue, positionalMetadataValue } from './metadata-edit-value.js';

export interface MetadataReadView extends EffectiveEntityOverlay {
  getNewEntities(): ReadonlyArray<{ readonly expressId: number; readonly type: string; readonly attributes: IfcAttributeValue[] }>;
  getNewEntity(expressId: number): { readonly type: string; readonly attributes: IfcAttributeValue[] } | null;
  /** Read-only borrow; preferred so a metadata read never exposes a mutable row. */
  readNewEntity?(expressId: number): { readonly type: string; readonly attributes: readonly IfcAttributeValue[] } | null;
  getPositionalMutationsForEntity(expressId: number): ReadonlyMap<number, IfcAttributeValue> | null;
  getAttributeMutationsForEntity(expressId: number): ReadonlyArray<{ name: string; value: string }>;
  getMutationRevision(): number;
  getAttributeOverrideEntityIds?(): number[];
  getEffectiveChanges?(): ReadonlyArray<{ entityId: number; kind: string }>;
  resolveBaseEntityId?(expressId: number): number;
  getEntityTypeMutation?(expressId: number): { readonly newType: string } | null | undefined;
}

const EMPTY_TOMBSTONES: ReadonlySet<number> = new Set();

export const SOURCE_ONLY_VIEW: MetadataReadView = {
  isDeleted: () => false,
  getNewEntities: () => [],
  getNewEntity: () => null,
  getPositionalMutationsForEntity: () => null,
  getAttributeMutationsForEntity: () => [],
  getMutationRevision: () => 0,
  getAttributeOverrideEntityIds: () => [],
  getTombstones: () => EMPTY_TOMBSTONES,
};

/** SOURCE_ONLY_VIEW stays at revision 0 for the store's lifetime, so long-lived per-view caches must skip it. */
export function cacheableReadView<V>(view: V | null | undefined): V | undefined {
  return view && (view as unknown) !== SOURCE_ONLY_VIEW ? view : undefined;
}

export interface SourceIndexScope {
  source: IfcDataStore['source'];
  entityIndex: IfcDataStore['entityIndex'];
  deferredEntityIndex: IfcDataStore['deferredEntityIndex'];
}

export function sourceIndexScope(store: IfcDataStore): SourceIndexScope {
  return {
    source: store.source,
    entityIndex: store.entityIndex,
    deferredEntityIndex: store.deferredEntityIndex,
  };
}

export function matchesSourceIndexScope(scope: SourceIndexScope | undefined, store: IfcDataStore): boolean {
  return scope !== undefined
    && scope.source === store.source
    && scope.entityIndex === store.entityIndex
    && scope.deferredEntityIndex === store.deferredEntityIndex;
}

interface EffectiveMetadataMemo extends SourceIndexScope {
  revision: number;
  rows: Map<number, EffectiveEntityRecord | null>;
  names: SchemaEntityNameSnapshot;
}

const records = new WeakMap<IfcDataStore, WeakMap<MetadataReadView, EffectiveMetadataMemo>>();

const cachedSchemaNames = new Map<SchemaVersionWithRegistry, {
  registry: SchemaRegistry;
  entities: SchemaRegistry['entities'];
  snapshot: SchemaEntityNameSnapshot;
}>();

/** Reuse one snapshot per schema version across overlay revisions while the
 * registry's entity key set is sealed and unchanged; any replaced or unsealed
 * registry builds a fresh snapshot so key mutations are observed immediately. */
function schemaNames(schemaVersion: string | undefined): SchemaEntityNameSnapshot {
  const version: SchemaVersionWithRegistry =
    schemaVersion === 'IFC2X3' ? 'IFC2X3' : schemaVersion === 'IFC4X3' || schemaVersion === 'IFC5' ? 'IFC4X3' : 'IFC4';
  const registry = getSchemaRegistryForVersion(version);
  const cached = cachedSchemaNames.get(version);
  if (cached && cached.registry === registry && cached.entities === registry.entities) {
    return cached.snapshot;
  }
  const snapshot = createSchemaEntityNameSnapshot(registry);
  if (isBundledEntityMap(registry.entities) || Object.isSealed(registry.entities)) {
    cachedSchemaNames.set(version, { registry, entities: registry.entities, snapshot });
  } else {
    cachedSchemaNames.delete(version);
  }
  return snapshot;
}

/** Retained native indexes provide resource types absent from the entity table.
 * Only the type is read: source-free attributes must still come from current edits. */
function sourceFreeMetadataType(store: IfcDataStore, expressId: number): string {
  const tableType = store.entities.getTypeName(expressId);
  return tableType && tableType !== 'Unknown' ? tableType
    : getEntityRefFromStore(store, expressId)?.type ?? tableType;
}

export function entityTypeMutation(
  view: MetadataReadView,
  expressId: number,
  retypes?: ReadonlyMap<number, { readonly newType: string }>,
): string | undefined {
  return view.getEntityTypeMutation
    ? view.getEntityTypeMutation(expressId)?.newType
    : (retypes ?? view.getTypeMutations?.())?.get(expressId)?.newType;
}

/** Read-only borrow of an entity created in the view, if any. */
export function viewNewEntity(view: MetadataReadView, expressId: number) {
  return view.readNewEntity ? view.readNewEntity(expressId) : view.getNewEntity(expressId);
}

/** True when the view creates, retypes or changes any attribute of `expressId`. */
export function isEditedRecord(
  view: MetadataReadView,
  expressId: number,
  retypes?: ReadonlyMap<number, { readonly newType: string }>,
): boolean {
  return entityTypeMutation(view, expressId, retypes) !== undefined
    || Boolean(viewNewEntity(view, expressId))
    || view.getPositionalMutationsForEntity(expressId) !== null
    || view.getAttributeMutationsForEntity(expressId).length > 0;
}

/** True when `slot` / `attrName` on `expressId` comes from a view edit or created row rather than source bytes. */
export function hasViewAttributeValue(
  view: MetadataReadView,
  expressId: number,
  slot: number,
  attrName: string,
): boolean {
  if (viewNewEntity(view, expressId)) return true;
  if (view.getPositionalMutationsForEntity(expressId)?.has(slot)) return true;
  return view.getAttributeMutationsForEntity(expressId).some(edit => edit.name === attrName);
}

/** True when an edit replaces the `RelatingPropertyDefinition` of a defines-by-properties relationship. */
export function hasDefinitionTargetEdit(
  store: IfcDataStore,
  relId: number,
  view: MetadataReadView,
  retypes?: ReadonlyMap<number, { readonly newType: string }>,
): boolean {
  if (viewNewEntity(view, relId) || !getEntityRefFromStore(store, relId)) return true;
  if (entityTypeMutation(view, relId, retypes) !== undefined) return true;
  if (view.getPositionalMutationsForEntity(relId)?.has(5)) return true;
  return view.getAttributeMutationsForEntity(relId).some(edit => edit.name === 'RelatingPropertyDefinition');
}

/** Current IFC type of a source entity: a pending retype wins over the indexed type. */
export function retypedSourceType(store: IfcDataStore, expressId: number, view: MetadataReadView): string | undefined {
  const ref = getEntityRefFromStore(store, expressId);
  if (!ref) return undefined;
  return entityTypeMutation(view, expressId) ?? ref.type;
}

/** Give a cached row the aggregate checks an uncached read applies while
 * copying, so an answer never depends on which reader decoded the row first. */
function checkCachedAggregates(attributes: readonly unknown[], guard: MaterializationGuard): void {
  const check = guard(attributes);
  const seen = new Set<readonly unknown[]>([attributes]);
  // Set iteration also visits the lists added here. Only checked lists are scanned.
  for (const values of seen) {
    for (const value of values) if (Array.isArray(value) && !seen.has(value) && check(value)) seen.add(value);
  }
}

/** `positionalMetadataValue`, noting a `{ typed }` that turned into a list. */
function relationshipValue(value: unknown): unknown {
  const read = positionalMetadataValue(value);
  if (read !== value && Array.isArray(read)) convertedValues.set(read, new Set(read.keys()));
  return read;
}

/** sourceRecord is the immutable source snapshot already decoded during
 * coverage accounting; applying the view must not fetch those bytes twice. */
export function effectiveMetadataRecord(
  store: IfcDataStore,
  expressId: number,
  view?: MetadataReadView,
  sourceRecord?: EffectiveEntityRecord,
): EffectiveEntityRecord | null {
  return guardedMetadataRecord(store, expressId, view, sourceRecord);
}

/** `effectiveMetadataRecord` for relationship readers that limit which lists they
 * accept. The guard may throw, or skip a list: a fresh read then returns that list
 * empty, while a row already cached keeps it, so callers must not rely on either. */
export function guardedMetadataRecord(
  store: IfcDataStore,
  expressId: number,
  view?: MetadataReadView,
  sourceRecord?: EffectiveEntityRecord,
  beforeMaterialize?: MaterializationGuard,
): EffectiveEntityRecord | null {
  if (view?.isDeleted(expressId)) return null;
  const cacheableView = cacheableReadView(view);
  let memo: EffectiveMetadataMemo | undefined;
  if (cacheableView) {
    let modelRecords = records.get(store);
    if (!modelRecords) { modelRecords = new WeakMap(); records.set(store, modelRecords); }
    const revision = cacheableView.getMutationRevision();
    memo = modelRecords.get(cacheableView);
    if (!memo || memo.revision !== revision || !matchesSourceIndexScope(memo, store)) {
      memo = { revision, ...sourceIndexScope(store), rows: new Map(), names: schemaNames(store.schemaVersion) };
      modelRecords.set(cacheableView, memo);
    }
    if (memo.rows.has(expressId)) {
      const record = memo.rows.get(expressId) ?? null;
      if (record && beforeMaterialize) checkCachedAggregates(record.attributes, beforeMaterialize);
      return record;
    }
  }
  const created = view && viewNewEntity(view, expressId);
  // Source-empty stores cannot reveal source attributes through a stale accessor closure.
  // Named/positional edits may still supply a known field on an otherwise unreadable row.
  const row = created || (sourceRecord ?? (store.source?.length ? store.getEntity(expressId) : {
    type: sourceFreeMetadataType(store, expressId), attributes: [],
  }));
  if (!row) return null;
  const retype = view ? entityTypeMutation(view, expressId) : undefined;
  const readValue = /^IFCREL/i.test(retype ?? row.type) ? relationshipValue : positionalMetadataValue;
  const base = created ? { ...created, attributes: created.attributes.map(readValue) } : row;
  let complete = true;
  const guard: MaterializationGuard | undefined = beforeMaterialize && ((attributes) => {
    const check = beforeMaterialize(attributes);
    return (array) => {
      const kept = check(array);
      complete &&= kept;
      return kept;
    };
  });
  const result = resolveEffectiveEntityRecord(base, {
    retype,
    named: view?.getAttributeMutationsForEntity(expressId).map(row => [row.name, namedMetadataValue(row.value, retype ?? base.type, row.name, store.schemaVersion)] as const) ?? [],
    positional: [...(view?.getPositionalMutationsForEntity(expressId) ?? [])].map(([index, value]) => [index, readValue(value)] as const),
  }, store.schemaVersion, memo?.names, guard);
  const normalized = { ...result, type: normalizeIfcTypeName(result.type) };
  // A row with a skipped aggregate is one caller's view, not the shared record.
  if (complete) memo?.rows.set(expressId, normalized);
  return normalized;
}

