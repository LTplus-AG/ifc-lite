/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Incrementally cached mutation-log reverse-reference and retype index, plus
 * schema slot-kind lookup (#15403).
 *
 * Stores raw `(targetId -> holderId -> attrKeys)` and `(entityId -> seenTypes)`
 * without type-dependent filtering at index time, so query results are
 * identical whether the cache was warmed before or after a retype.
 * Uses `journalRewriteCount(view)` + `overlayRestoreCount(view)` +
 * `getMutationRevision()` so append-only edits advance in O(delta) while ANY
 * non-append journal rewrite (`erase`, `replaceRow`, `reinstate`, `splice`,
 * `clear`, or `restoreOverlay`) triggers a full rebuild on both main and
 * forked atomic draft paths.
 */

import {
  getInheritanceChainAcrossSchemas,
  getSchemaRegistryForVersion,
  resolveEntityNameAlias,
  type IfcDataStore,
  type SchemaRegistry,
  type SchemaVersionWithRegistry,
} from '@ifc-lite/parser';
import {
  forgottenCreatedEntities,
  journalRewriteCount,
  overlayRestoreCount,
  type MutablePropertyView,
  type Mutation,
} from '@ifc-lite/mutations';

export type SlotKind = 'ref' | 'enum' | 'select' | 'other';
export interface EntitySlotSchema {
  readonly registry: SchemaRegistry;
  readonly slots: readonly SlotKind[];
  readonly names: readonly string[];
}

const SCHEMA_VERSIONS: readonly SchemaVersionWithRegistry[] = ['IFC4X3', 'IFC4', 'IFC2X3'];
const LOGICAL_BASE_TYPES = new Set(['BOOLEAN', 'LOGICAL']);
const slotSchemaCache = new Map<string, EntitySlotSchema | null>();

function isRefType(registry: SchemaRegistry, typeName: string, seen = new Set<string>()): boolean {
  if (registry.entities[typeName]) return true;
  if (seen.has(typeName)) return false;
  seen.add(typeName);
  const members = registry.selects[typeName];
  return Boolean(members?.some((m) => isRefType(registry, m, new Set(seen))));
}

function isEnumType(registry: SchemaRegistry, typeName: string): boolean {
  if (registry.enums[typeName]) return true;
  if (LOGICAL_BASE_TYPES.has(typeName.toUpperCase())) return true;
  const underlying = registry.types[typeName];
  return typeof underlying === 'string' && LOGICAL_BASE_TYPES.has(underlying.toUpperCase());
}

export function slotSchemaOf(schemaVersion: string | undefined, typeName: string): EntitySlotSchema | null {
  const key = `${schemaVersion ?? 'IFC4'}:${typeName.toUpperCase()}`;
  if (slotSchemaCache.has(key)) return slotSchemaCache.get(key)!;
  const order: SchemaVersionWithRegistry[] = schemaVersion && SCHEMA_VERSIONS.includes(schemaVersion as SchemaVersionWithRegistry)
    ? [schemaVersion as SchemaVersionWithRegistry, ...SCHEMA_VERSIONS.filter((v) => v !== schemaVersion)]
    : [...SCHEMA_VERSIONS];
  const candidates = new Set([typeName.toUpperCase(), resolveEntityNameAlias(typeName).toUpperCase()]);
  for (const version of order) {
    const registry = getSchemaRegistryForVersion(version);
    const entity = Object.values(registry.entities).find((c) => candidates.has(c.name.toUpperCase()));
    if (entity?.allAttributes) {
      const slots: SlotKind[] = entity.allAttributes.map((attr) => {
        if (isRefType(registry, attr.type)) return 'ref';
        if (isEnumType(registry, attr.type)) return 'enum';
        if (registry.selects[attr.type]) return 'select';
        return 'other';
      });
      const entry = { registry, slots, names: entity.allAttributes.map((attr) => attr.name) };
      slotSchemaCache.set(key, entry);
      return entry;
    }
  }
  slotSchemaCache.set(key, null);
  return null;
}

/** True for any schema subtype of `IfcObjectPlacement` (`IfcLocalPlacement`, `IfcLinearPlacement`, `IfcGridPlacement`). */
export function isObjectPlacementType(type: string): boolean {
  return Boolean(type) && getInheritanceChainAcrossSchemas(type).includes('IfcObjectPlacement');
}

/** True when `type` is a known schema class inheriting from `IfcProduct`. */
export function isKnownProductType(type: string): boolean {
  return Boolean(type) && getInheritanceChainAcrossSchemas(type).includes('IfcProduct');
}

/** True only when `type` is a known schema class that does NOT inherit from `IfcProduct` (unknown/vendor classes stay protected). */
export function isKnownNonProductType(type: string): boolean {
  if (!type) return false;
  const chain = getInheritanceChainAcrossSchemas(type);
  return chain.length > 0 && !chain.includes('IfcProduct');
}

type RefEntryMap = Map<number, Map<number, Set<string>>>;
type TypeHistoryMap = Map<number, Set<string>>;

interface LogRefCache {
  revision: number;
  restores: number;
  rewrites: number;
  count: number;
  refs: RefEntryMap;
  types: TypeHistoryMap;
  forgottenRefs: RefEntryMap;
  forgottenTypes: TypeHistoryMap;
}

export interface LogRefIndex {
  readonly entriesFor: (id: number) => ReadonlyMap<number, ReadonlySet<string>> | null;
  readonly loggedTypesFor: (entityId: number) => ReadonlySet<string> | null;
  readonly forgottenEntriesFor: (id: number) => ReadonlyMap<number, ReadonlySet<string>> | null;
  readonly forgottenTypesFor: (entityId: number) => ReadonlySet<string> | null;
}

const logRefCache = new WeakMap<MutablePropertyView, LogRefCache>();
const STRICT_STEP_REF = /^#([1-9]\d*)$/;

function parseStrictRef(value: string): number | null {
  const match = STRICT_STEP_REF.exec(value.trim());
  if (!match) return null;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function collectValueRefs(value: unknown, holderId: number, attrKey: string, refs: RefEntryMap): void {
  if (typeof value === 'string') {
    const ref = parseStrictRef(value);
    if (ref !== null) {
      let byHolder = refs.get(ref);
      if (!byHolder) { byHolder = new Map(); refs.set(ref, byHolder); }
      let attrs = byHolder.get(holderId);
      if (!attrs) { attrs = new Set(); byHolder.set(holderId, attrs); }
      attrs.add(attrKey);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectValueRefs(item, holderId, attrKey, refs);
  }
}

function recordType(entityId: number, value: unknown, types: TypeHistoryMap): void {
  if (typeof value !== 'string' || !value) return;
  let set = types.get(entityId);
  if (!set) { set = new Set(); types.set(entityId, set); }
  set.add(value);
}

function indexMutations(rows: readonly Mutation[], refs: RefEntryMap, types: TypeHistoryMap): void {
  for (const m of rows) {
    if (m.type === 'UPDATE_ENTITY_TYPE') {
      recordType(m.entityId, m.oldValue, types);
      recordType(m.entityId, m.newValue, types);
      continue;
    }
    if (m.type !== 'UPDATE_POSITIONAL_ATTRIBUTE' && m.type !== 'UPDATE_ATTRIBUTE') continue;
    const attrKey = m.attributeName ?? '';
    collectValueRefs(m.oldValue, m.entityId, attrKey, refs);
    collectValueRefs(m.newValue, m.entityId, attrKey, refs);
  }
}

function indexForgotten(view: MutablePropertyView, refs: RefEntryMap, types: TypeHistoryMap): void {
  for (const snap of forgottenCreatedEntities(view)) {
    recordType(snap.expressId, snap.entity?.type, types);
    recordType(snap.expressId, snap.typeMutation?.oldType, types);
    recordType(snap.expressId, snap.typeMutation?.newType, types);
    if (snap.entity) {
      for (let i = 0; i < snap.entity.attributes.length; i++) {
        collectValueRefs(snap.entity.attributes[i], snap.expressId, `@${i}`, refs);
      }
    }
    indexMutations(snap.history, refs, types);
    if (snap.positionalAttrs) {
      for (const [slot, val] of snap.positionalAttrs) collectValueRefs(val, snap.expressId, `@${slot}`, refs);
    }
    for (const { name, value } of snap.attributeMutations) collectValueRefs(value, snap.expressId, name, refs);
  }
}

function originOf(view: MutablePropertyView): { view: MutablePropertyView; revision: number } | undefined {
  if (typeof view.trackEntityChanges !== 'function') return undefined;
  const tracker = view.trackEntityChanges();
  const origin = tracker.origin;
  tracker.dispose();
  return origin;
}

function syncedLogCache(view: MutablePropertyView): LogRefCache {
  const count = view.getMutationCount?.() ?? 0;
  const revision = view.getMutationRevision?.() ?? -1;
  const restores = overlayRestoreCount(view);
  const rewrites = journalRewriteCount(view);
  const existing = logRefCache.get(view);
  if (rewrites >= 0 && existing && existing.revision === revision && existing.restores === restores && existing.rewrites === rewrites && existing.count === count) {
    return existing;
  }
  // Append-only fast path: matching `restores` and `rewrites` proves no prior row was erased, replaced, or reordered,
  // and no creation was deleted or restored into/out of `forgottenEntityOverlay` (#15403).
  if (rewrites >= 0 && existing && existing.restores === restores && existing.rewrites === rewrites && count >= existing.count) {
    if (count > existing.count) {
      const added = view.getMutations?.(existing.count) ?? [];
      indexMutations(added, existing.refs, existing.types);
      existing.count = count;
    }
    existing.revision = revision;
    return existing;
  }
  const all = view.getMutations?.(0) ?? [];
  const refs: RefEntryMap = new Map();
  const types: TypeHistoryMap = new Map();
  const forgottenRefs: RefEntryMap = new Map();
  const forgottenTypes: TypeHistoryMap = new Map();
  indexMutations(all, refs, types);
  indexForgotten(view, forgottenRefs, forgottenTypes);
  const fresh: LogRefCache = { revision, restores, rewrites, count: all.length, refs, types, forgottenRefs, forgottenTypes };
  if (rewrites >= 0) logRefCache.set(view, fresh);
  return fresh;
}

function mergeHolderMaps(
  base: ReadonlyMap<number, ReadonlySet<string>> | undefined,
  extra: ReadonlyMap<number, ReadonlySet<string>> | undefined,
): ReadonlyMap<number, ReadonlySet<string>> | null {
  if (!base && !extra) return null;
  if (!extra) return base!;
  if (!base) return extra;
  const merged = new Map<number, Set<string>>();
  for (const [holderId, attrs] of base) merged.set(holderId, new Set(attrs));
  for (const [holderId, attrs] of extra) {
    let target = merged.get(holderId);
    if (!target) { target = new Set(); merged.set(holderId, target); }
    for (const key of attrs) target.add(key);
  }
  return merged;
}

function mergeSets(base: ReadonlySet<string> | undefined, extra: ReadonlySet<string> | undefined): ReadonlySet<string> | null {
  if (!base && !extra) return null;
  if (!extra) return base!;
  if (!base) return extra;
  return new Set([...base, ...extra]);
}

/** Return an unfiltered, warm-order-independent index of log references and retypes for `view`. */
export function logRefIndexFor(view: MutablePropertyView): LogRefIndex {
  const origin = originOf(view);
  const rewrites = journalRewriteCount(view);
  if (
    rewrites >= 0
    && origin
    && origin.view.getMutationRevision?.() === origin.revision
    && overlayRestoreCount(view) === overlayRestoreCount(origin.view)
    && rewrites === journalRewriteCount(origin.view)
  ) {
    const parent = syncedLogCache(origin.view);
    const count = view.getMutationCount?.() ?? 0;
    if (count >= parent.count) {
      let extraRefs: RefEntryMap | null = null;
      let extraTypes: TypeHistoryMap | null = null;
      if (count > parent.count) {
        const added = view.getMutations?.(parent.count) ?? [];
        if (added.length > 0) {
          extraRefs = new Map();
          extraTypes = new Map();
          indexMutations(added, extraRefs, extraTypes);
        }
      }
      return {
        entriesFor: (id) => mergeHolderMaps(parent.refs.get(id), extraRefs?.get(id)),
        loggedTypesFor: (entityId) => mergeSets(parent.types.get(entityId), extraTypes?.get(entityId)),
        forgottenEntriesFor: (id) => parent.forgottenRefs.get(id) ?? null,
        forgottenTypesFor: (entityId) => parent.forgottenTypes.get(entityId) ?? null,
      };
    }
  }
  const cache = syncedLogCache(view);
  return {
    entriesFor: (id) => cache.refs.get(id) ?? null,
    loggedTypesFor: (entityId) => cache.types.get(entityId) ?? null,
    forgottenEntriesFor: (id) => cache.forgottenRefs.get(id) ?? null,
    forgottenTypesFor: (entityId) => cache.forgottenTypes.get(entityId) ?? null,
  };
}

export function allEntityTypes(
  dataStore: IfcDataStore,
  view: MutablePropertyView,
  entityId: number,
  loggedTypes: ReadonlySet<string> | null,
): string[] {
  const types = new Set<string>();
  const add = (t: string | null | undefined): void => { if (t) types.add(t); };
  add(view.getNewEntity(entityId)?.type);
  // @raw-entity-enumeration-ok point lookup of entity type to distinguish reference vs string slots
  add(dataStore.entityIndex?.byId.get(entityId)?.type);
  add(dataStore.deferredEntityIndex?.get(entityId)?.type);
  const retype = view.getEntityTypeMutation?.(entityId);
  add(retype?.oldType);
  add(retype?.newType);
  if (loggedTypes) for (const t of loggedTypes) add(t);
  return [...types];
}

function canAttrHoldRef(schemaVersion: string | undefined, types: readonly string[], attrKey: string): boolean {
  if (!attrKey || types.length === 0) return true;
  if (attrKey.startsWith('@')) {
    const idx = Number(attrKey.slice(1));
    if (!Number.isInteger(idx) || idx < 0) return true;
    let inRange = false;
    for (const t of types) {
      const schema = slotSchemaOf(schemaVersion, t);
      if (!schema) return true;
      if (idx < schema.slots.length) {
        inRange = true;
        if (schema.slots[idx] === 'ref' || schema.slots[idx] === 'select') return true;
      }
    }
    return !inRange;
  }
  let found = false;
  for (const t of types) {
    const schema = slotSchemaOf(schemaVersion, t);
    if (!schema) return true;
    const idx = schema.names.indexOf(attrKey);
    if (idx >= 0) {
      found = true;
      if (schema.slots[idx] === 'ref' || schema.slots[idx] === 'select') return true;
    }
  }
  return !found;
}

export function canAttrsHoldRef(schemaVersion: string | undefined, types: readonly string[], attrKeys: ReadonlySet<string>): boolean {
  for (const key of attrKeys) if (canAttrHoldRef(schemaVersion, types, key)) return true;
  return false;
}

export function authoredEntityHoldsRef(dataStore: IfcDataStore, entity: { type: string; attributes: readonly unknown[] }, targetId: number): boolean {
  const schema = slotSchemaOf(dataStore.schemaVersion, entity.type);
  const target = `#${targetId}`;
  const hasRef = (v: unknown): boolean => typeof v === 'string' ? v.trim() === target : Array.isArray(v) && v.some(hasRef);
  for (let i = 0; i < entity.attributes.length; i++) {
    if (schema && i < schema.slots.length && schema.slots[i] !== 'ref' && schema.slots[i] !== 'select') continue;
    if (hasRef(entity.attributes[i])) return true;
  }
  return false;
}
