/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EffectiveEntityOverlay, IfcAttributeValue } from '@ifc-lite/data';
import { carryNominalTarget } from './decoded-step-kind.js';
import type { IfcDataStore } from './columnar-parser.js';
import { convertedValues, resolveEffectiveEntityRecord, type EffectiveEntityRecord, type MaterializationGuard } from './effective-entity-record.js';
import { getEntityRefFromStore } from './columnar-parser-root-attributes.js';
import { normalizeIfcTypeName, resolveAttributeNamesForSchema } from './ifc-schema.js';
import { CompactEntityIndex } from './compact-entity-index.js';
import { isStepEntityAccessor } from './entity-source.js';
import { isNativeSourceBytes } from './source-bytes.js';
import { createLiveSchemaEntityNameSnapshot, type SchemaEntityNameSnapshot } from './schema-entity-name.js';
import { getSchemaRegistryForVersion, type SchemaRegistry, type SchemaVersionWithRegistry } from './generated/schema-registry-by-version.js';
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
  getEntityTypeMutation?(expressId: number): { readonly newType: string; readonly predefinedType?: string | null } | null | undefined;
  getTypeMutations?(): ReadonlyMap<number, { readonly newType: string; readonly predefinedType?: string | null }>;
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
  rows: Map<number, EffectiveEntityRecord>;
  names: SchemaEntityNameSnapshot;
  sourceScope?: MetadataSourceScope;
  /** Only clean records read this revision can seed the next memo. */
  sourceRows: Map<number, EffectiveEntityRecord>;
  previousSource?: { rows: Map<number, EffectiveEntityRecord>; misses: number };
}

const records = new WeakMap<IfcDataStore, WeakMap<MetadataReadView, EffectiveMetadataMemo>>();

/** Release the previous query's rows when the new revision reads other entities. */
const MAX_SOURCE_REUSE_MISSES = 256;

const cachedSchemaNames = new Map<SchemaVersionWithRegistry, {
  registry: SchemaRegistry;
  snapshot: SchemaEntityNameSnapshot;
}>();

/** Share a live name resolver across revisions. It reads the current entity
 * map even if a caller has replaced it since the last edit. */
function schemaNames(schemaVersion: string | undefined): SchemaEntityNameSnapshot {
  const version: SchemaVersionWithRegistry =
    schemaVersion === 'IFC2X3' ? 'IFC2X3' : schemaVersion === 'IFC4X3' || schemaVersion === 'IFC5' ? 'IFC4X3' : 'IFC4';
  const registry = getSchemaRegistryForVersion(version);
  const cached = cachedSchemaNames.get(version);
  if (cached && cached.registry === registry) return cached.snapshot;
  const snapshot = createLiveSchemaEntityNameSnapshot(registry);
  cachedSchemaNames.set(version, { registry, snapshot });
  return snapshot;
}

interface MetadataSourceScope {
  byId: IfcDataStore['entityIndex']['byId'];
  schema: IfcDataStore['schemaVersion'];
  getEntity: IfcDataStore['getEntity'];
  entities: IfcDataStore['entities'];
  properties: IfcDataStore['properties'];
  quantities: IfcDataStore['quantities'];
  relationships: IfcDataStore['relationships'];
  decodeUtf8: IfcDataStore['source']['decodeUtf8'];
  byteLength: number;
}

function metadataSourceScope(store: IfcDataStore): MetadataSourceScope | undefined {
  if (store.sourceKind !== 'step' || !store.source?.byteLength || store.relationshipsPending
    || !isNativeSourceBytes(store.source) || !isStepEntityAccessor(store.getEntity)) return undefined;
  // @raw-entity-enumeration-ok keeps the identity of the index, reads no entity
  const byId = store.entityIndex.byId;
  if (!(byId instanceof CompactEntityIndex)
    || (store.deferredEntityIndex && !(store.deferredEntityIndex instanceof CompactEntityIndex))) return undefined;
  return {
    byId, schema: store.schemaVersion, getEntity: store.getEntity,
    entities: store.entities, properties: store.properties, quantities: store.quantities,
    relationships: store.relationships, decodeUtf8: store.source.decodeUtf8, byteLength: store.source.byteLength,
  };
}

function matchesMetadataSource(scope: MetadataSourceScope, store: IfcDataStore): boolean {
  if (store.sourceKind !== 'step' || store.relationshipsPending) return false;
  // @raw-entity-enumeration-ok compares the identity of the index, reads no entity
  const byId = store.entityIndex.byId;
  return scope.byId === byId && scope.schema === store.schemaVersion
    && scope.getEntity === store.getEntity && scope.entities === store.entities
    && scope.properties === store.properties && scope.quantities === store.quantities
    && scope.relationships === store.relationships && scope.decodeUtf8 === store.source.decodeUtf8
    && scope.byteLength === store.source.byteLength;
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

/** Read-only borrow of an effective record, including its names and nested
 * attribute values. sourceRecord is the immutable source snapshot already
 * decoded during coverage accounting, avoiding a second fetch of those bytes. */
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
      const previousSourceRows = memo?.sourceScope && matchesSourceIndexScope(memo, store)
        && matchesMetadataSource(memo.sourceScope, store) ? memo.sourceRows : undefined;
      memo = {
        revision, ...sourceIndexScope(store), rows: new Map(), names: schemaNames(store.schemaVersion),
        sourceScope: metadataSourceScope(store), sourceRows: new Map(),
        previousSource: previousSourceRows?.size ? { rows: previousSourceRows, misses: 0 } : undefined,
      };
      modelRecords.set(cacheableView, memo);
    }
    const record = memo.sourceRows.get(expressId) ?? memo.rows.get(expressId);
    if (record) {
      if (beforeMaterialize) checkCachedAggregates(record.attributes, beforeMaterialize);
      return record;
    }
    if (memo.sourceScope && !matchesMetadataSource(memo.sourceScope, store)) {
      memo.sourceScope = undefined;
      memo.previousSource = undefined;
    }
    const previousSource = memo.previousSource;
    const previous = previousSource?.rows.get(expressId);
    if (previous) {
      previousSource?.rows.delete(expressId);
      // The first guarded read of a revision can refuse or omit an aggregate.
      // Let it build a fresh row, including the original guard order and charges.
      if (!sourceRecord && !beforeMaterialize && !isEditedRecord(cacheableView, expressId)) {
        const sourceType = previous.type.toUpperCase();
        const names = resolveAttributeNamesForSchema(sourceType, store.schemaVersion, memo.names) ?? [];
        const carried = {
          type: normalizeIfcTypeName(sourceType), attributes: previous.attributes,
          names,
        };
        (carried.type.toUpperCase() === sourceType ? memo.sourceRows : memo.rows).set(expressId, carried);
        return carried;
      }
    }
  }
  const created = view && viewNewEntity(view, expressId);
  // Source-empty stores cannot reveal source attributes through a stale accessor closure.
  // Named/positional edits may still supply a known field on an otherwise unreadable row.
  const row = created || (sourceRecord ?? (store.source?.length ? store.getEntity(expressId) : {
    type: sourceFreeMetadataType(store, expressId), attributes: [],
  }));
  if (!row) return null;
  const retypeMutation = view
    ? (view.getEntityTypeMutation ? view.getEntityTypeMutation(expressId) : view.getTypeMutations?.().get(expressId))
    : undefined;
  const retype = retypeMutation?.newType;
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
  const named = view?.getAttributeMutationsForEntity(expressId).map(row => [row.name, namedMetadataValue(row.value, retype ?? base.type, row.name, store.schemaVersion)] as const) ?? [];
  const positionalEdits = view?.getPositionalMutationsForEntity(expressId);
  const positional = [...(positionalEdits ?? [])].map(([index, value]) => [index, readValue(value)] as const);
  const result = resolveEffectiveEntityRecord(base, {
    retype,
    predefinedType: retypeMutation?.predefinedType,
    named,
    positional,
  }, store.schemaVersion, memo?.names, guard);
  if (!created && base.type.toUpperCase() === 'IFCPROPERTYSINGLEVALUE') {
    carryNominalTarget(base.attributes, result.attributes, named, positional);
  }
  const normalized = { ...result, type: normalizeIfcTypeName(result.type) };
  // A row with a skipped aggregate is one caller's view, not the shared record.
  if (complete && memo) {
    const fromSource = memo.sourceScope && !created && !sourceRecord && retype === undefined
      && named.length === 0 && !positionalEdits && normalized.type.toUpperCase() === row.type;
    // A complete, unguarded file row could have been reused. Only its absence
    // from the previous memo signals that the reader has shifted to other rows.
    if (fromSource && !beforeMaterialize && memo.previousSource
      && ++memo.previousSource.misses >= MAX_SOURCE_REUSE_MISSES) {
      memo.previousSource = undefined;
    }
    (fromSource ? memo.sourceRows : memo.rows).set(expressId, normalized);
  }
  return normalized;
}

