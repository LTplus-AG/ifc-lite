/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Per-store GlobalId -> expressId(s) index for MCP lookups (`findByGlobalId`,
 * `resolveGlobalIds`, `model_diff`).
 *
 * Lifecycle & staleness:
 * - Held in a WeakMap keyed on `IfcDataStore`, so unloading/reloading a model
 *   drops the index with the store.
 * - Validated against the store's source, entityIndex, deferredEntityIndex,
 *   entities table, counts, and (for tabular stores) `typeRevision`. Replacing
 *   those objects or changing their sizes rebuilds the index; unversioned
 *   retypeable tabular tables are not cached (mirroring `bucketsOf`). Note:
 *   `entityIndex.byType` is assumed not to be reordered in place at the same
 *   size — no production code in the repository mutates `byType` after parse.
 * - Mutation overlays (creates, tombstones, retypes, undo) are applied live on
 *   every lookup rather than baked into the index.
 * - Records whose full read returned `null` during index build (e.g., a
 *   transient read failure) are remembered in `unresolved` and re-read at each
 *   lookup with their original rank so an element is never hidden permanently.
 */

import { extractRootAttributesFromEntity, type IfcDataStore } from '@ifc-lite/parser';
import { EntityNode } from '@ifc-lite/query';
import { iterateEffectiveEntityIds, type MutablePropertyView } from '@ifc-lite/mutations';
import type { PendingOverlay } from '@ifc-lite/sdk/headless';
import type { LoadedModel } from '../context.js';
import { fastExtractAttr0, getGlobalIdSlot, hasRepeatedRecordIds, type GlobalIdSlot } from './step-global-id-scan.js';

const PACK_STRIDE = 0x1_0000_0000;
const MAX_PACKED_RANK = 0x1f_ffff; // 2^21 - 1: keeps rank * 2^32 + uint32 <= Number.MAX_SAFE_INTEGER

interface MultiCarrierEntry { readonly ids: number[]; readonly ranks: number[] }
type CarrierEntry = number | MultiCarrierEntry;
interface UnresolvedEntry { readonly expressId: number; readonly rank: number }

const unpackId = (packed: number): number => packed >>> 0;
const unpackRank = (packed: number): number => Math.floor(packed / PACK_STRIDE);

interface StoreSnapshot {
  readonly source: IfcDataStore['source'];
  readonly entityIndex: IfcDataStore['entityIndex'];
  readonly byType: IfcDataStore['entityIndex']['byType'];
  readonly byTypeSize: number;
  readonly byId: IfcDataStore['entityIndex']['byId'];
  readonly byIdSize: number;
  readonly deferredEntityIndex: IfcDataStore['deferredEntityIndex'];
  readonly deferredSize: number;
  readonly entities: IfcDataStore['entities'];
  readonly entityCount: number;
  readonly typeRevision: number;
}

interface StoreGlobalIdIndex extends StoreSnapshot {
  readonly isTabular: boolean;
  readonly hasDuplicates: boolean;
  readonly byGlobalId: Map<string, CarrierEntry>;
  readonly unresolved: readonly UnresolvedEntry[];
}

const storeIndexCache = new WeakMap<IfcDataStore, StoreGlobalIdIndex>();

function isTabularDomain(store: IfcDataStore): boolean {
  // @raw-entity-enumeration-ok mirrors effective-entities.ts tabularDomain check for index domain selection
  if (store.entityIndex.byType.size > 0) return false;
  const tabular = store.sourceKind === undefined
    ? store.schemaVersion === 'IFC5'
    : store.sourceKind === 'tabular';
  return tabular && Boolean(store.entities?.expressId);
}

function recordCarrier(map: Map<string, CarrierEntry>, globalId: string, expressId: number, rank: number): boolean {
  const existing = map.get(globalId);
  if (existing === undefined) {
    if (rank <= MAX_PACKED_RANK) map.set(globalId, rank * PACK_STRIDE + expressId);
    else map.set(globalId, { ids: [expressId], ranks: [rank] });
    return false;
  }
  if (typeof existing === 'number') {
    map.set(globalId, { ids: [unpackId(existing), expressId], ranks: [unpackRank(existing), rank] });
  } else {
    existing.ids.push(expressId);
    existing.ranks.push(rank);
  }
  return true;
}

function findTableNonRootTypes(store: IfcDataStore): Set<string> | null {
  const { entities, strings } = store;
  // @raw-entity-enumeration-ok scans immutable parsed entity table columns to find any non-root GlobalIds
  const count = entities.count;
  if (count === 0) return null;
  const hasColumns = Boolean(strings && entities.globalId instanceof Uint32Array);
  let nonRootTypes: Set<string> | null = null;
  for (let i = 0; i < count; i++) {
    const gid = hasColumns ? strings.get(entities.globalId[i]) : entities.getGlobalId(entities.expressId[i]);
    if (!gid) continue;
    const rawName = hasColumns && entities.rawTypeName ? strings.get(entities.rawTypeName[i]) : '';
    const typeUpper = (rawName || entities.getTypeName(entities.expressId[i])).toUpperCase();
    const slot = getGlobalIdSlot(typeUpper);
    if (slot.known && slot.index < 0) (nonRootTypes ??= new Set()).add(typeUpper);
  }
  return nonRootTypes;
}

/** Returns string GlobalId, or `null` when the full reader returned `null` for an existing record. */
function readOnDemandGlobalId(
  store: IfcDataStore, residentBytes: Uint8Array | null, expressId: number, typeUpper: string, slot: GlobalIdSlot,
): string | null {
  if ((!slot.known || slot.index === 0) && store.source && store.source.byteLength > 0) {
    // @raw-entity-enumeration-ok point lookup of one source byte range while building the per-store GlobalId index
    const ref = store.entityIndex.byId.get(expressId) ?? store.deferredEntityIndex?.get(expressId);
    if (ref && ref.byteLength > 0) {
      const rec = residentBytes ? residentBytes : store.source.slice(ref.byteOffset, ref.byteOffset + ref.byteLength);
      const fast = fastExtractAttr0(rec, residentBytes ? ref.byteOffset : 0, residentBytes ? ref.byteLength : rec.byteLength, expressId, typeUpper);
      if (fast !== undefined) return fast;
    }
  }
  const entity = store.getEntity(expressId);
  return entity ? extractRootAttributesFromEntity(entity).globalId : null;
}

function storeSnapshot(store: IfcDataStore): StoreSnapshot {
  const { entityIndex, entities, deferredEntityIndex } = store;
  // @raw-entity-enumeration-ok reads immutable parsed index references and sizes for per-store cache invalidation
  const byType = entityIndex.byType;
  // @raw-entity-enumeration-ok reads immutable parsed id index reference and size for per-store cache invalidation
  const byId = entityIndex.byId;
  // @raw-entity-enumeration-ok reads parsed entity table row count for per-store cache invalidation
  const entityCount = entities.count;
  return {
    source: store.source, entityIndex, byType, byTypeSize: byType.size,
    byId, byIdSize: typeof byId?.size === 'number' ? byId.size : -1,
    deferredEntityIndex, deferredSize: typeof deferredEntityIndex?.size === 'number' ? deferredEntityIndex.size : -1,
    entities, entityCount, typeRevision: entities.typeRevision ?? 0,
  };
}

function buildStoreGlobalIdIndex(store: IfcDataStore, isTabular: boolean): StoreGlobalIdIndex {
  const byGlobalId = new Map<string, CarrierEntry>();
  const unresolved: UnresolvedEntry[] = [];
  const snap = storeSnapshot(store);
  const { entities, byId, byType, deferredEntityIndex: deferred } = snap;
  let rank = 0;
  let hasDuplicates = false;

  const indexFullRecord = (expressId: number): void => {
    const currentRank = rank++;
    const stored = entities.getGlobalId(expressId);
    if (stored) {
      if (recordCarrier(byGlobalId, stored, expressId, currentRank)) hasDuplicates = true;
      return;
    }
    const entity = store.getEntity(expressId);
    if (entity === null) unresolved.push({ expressId, rank: currentRank });
    else {
      const gid = extractRootAttributesFromEntity(entity).globalId;
      if (gid && recordCarrier(byGlobalId, gid, expressId, currentRank)) hasDuplicates = true;
    }
  };

  if (isTabular) {
    const ids = entities.expressId;
    for (let i = 0; i < ids.length; i++) {
      const expressId = ids[i];
      if (expressId === 0) continue;
      const sourceType = (byId.get(expressId) ?? deferred?.get(expressId))?.type ?? entities.getTypeName(expressId);
      if (!sourceType || sourceType === 'Unknown') continue;
      indexFullRecord(expressId);
    }
  } else if (hasRepeatedRecordIds(byType, byId, deferred)) {
    for (const [, ids] of byType) {
      for (let i = 0; i < ids.length; i++) {
        if (ids[i] !== 0) indexFullRecord(ids[i]);
      }
    }
  } else {
    const tableNonRootTypes = findTableNonRootTypes(store);
    const residentBytes = store.source?.isResident && store.source.byteLength > 0
      ? store.source.materialize()
      : null;
    for (const [type, ids] of byType) {
      const slot = getGlobalIdSlot(type);
      const skipOnDemand = slot.known && slot.index < 0;
      if (skipOnDemand && !tableNonRootTypes?.has(type)) continue;
      for (let i = 0; i < ids.length; i++) {
        const expressId = ids[i];
        if (expressId === 0) continue;
        const currentRank = rank++;
        const stored = entities.getGlobalId(expressId);
        if (stored) {
          if (recordCarrier(byGlobalId, stored, expressId, currentRank)) hasDuplicates = true;
        } else if (!skipOnDemand) {
          const gid = readOnDemandGlobalId(store, residentBytes, expressId, type, slot);
          if (gid === null) unresolved.push({ expressId, rank: currentRank });
          else if (gid && recordCarrier(byGlobalId, gid, expressId, currentRank)) hasDuplicates = true;
        }
      }
    }
  }

  return { ...snap, isTabular, hasDuplicates, byGlobalId, unresolved };
}

function getStoreGlobalIdIndex(store: IfcDataStore): { index: StoreGlobalIdIndex; freshlyBuilt: boolean } {
  const isTabular = isTabularDomain(store);
  const { entities } = store;
  const cacheable = !isTabular || entities.typeRevision !== undefined || !('setTypeOverride' in entities);
  if (cacheable) {
    const cached = storeIndexCache.get(store);
    if (cached) {
      const snap = storeSnapshot(store);
      if (
        cached.source === snap.source && cached.entityIndex === snap.entityIndex
        && cached.byType === snap.byType && cached.byTypeSize === snap.byTypeSize
        && cached.byId === snap.byId && cached.byIdSize === snap.byIdSize
        && cached.deferredEntityIndex === snap.deferredEntityIndex && cached.deferredSize === snap.deferredSize
        && cached.entities === snap.entities && cached.entityCount === snap.entityCount
        && cached.typeRevision === snap.typeRevision && cached.isTabular === isTabular
      ) {
        return { index: cached, freshlyBuilt: false };
      }
    }
  }
  const built = buildStoreGlobalIdIndex(store, isTabular);
  if (cacheable) storeIndexCache.set(store, built);
  return { index: built, freshlyBuilt: true };
}

function isLiveStoreCarrier(expressId: number, isTabular: boolean, view: MutablePropertyView | null | undefined): boolean {
  if (!view) return true;
  if (view.isDeleted(expressId)) return false;
  if (isTabular && (view.hasNewEntity?.(expressId) ?? view.getNewEntity(expressId) !== null)) return false;
  return true;
}

/** First live store expressId carrying `globalId` (after overlay creates have been checked). */
export function findStoreExpressIdByGlobalId(model: LoadedModel, globalId: string): number | null {
  const view = model.backend.getMutationView();
  if (globalId === '') {
    for (const { expressId, overlayCreated } of iterateEffectiveEntityIds(model.store, view)) {
      if (overlayCreated) continue;
      if (new EntityNode(model.store, expressId).globalId === '') return expressId;
    }
    return null;
  }
  const { index, freshlyBuilt } = getStoreGlobalIdIndex(model.store);
  let bestId: number | null = null;
  let bestRank = Infinity;
  const entry = index.byGlobalId.get(globalId);
  if (entry !== undefined) {
    if (typeof entry === 'number') {
      const id = unpackId(entry);
      if (isLiveStoreCarrier(id, index.isTabular, view)) { bestId = id; bestRank = unpackRank(entry); }
    } else {
      for (let i = 0; i < entry.ids.length; i++) {
        if (isLiveStoreCarrier(entry.ids[i], index.isTabular, view)) {
          bestId = entry.ids[i];
          bestRank = entry.ranks[i];
          break;
        }
      }
    }
  }
  if (!freshlyBuilt) {
    for (let i = 0; i < index.unresolved.length; i++) {
      const item = index.unresolved[i];
      if (item.rank >= bestRank) break;
      if (!isLiveStoreCarrier(item.expressId, index.isTabular, view)) continue;
      if (new EntityNode(model.store, item.expressId).globalId === globalId) return item.expressId;
    }
  }
  return bestId;
}

/** Append live store carriers for `wanted` GlobalIds into `carriers`, in source order. */
export function collectStoreCarriersByGlobalIds(
  model: LoadedModel, wanted: ReadonlySet<string>, note: (globalId: string, expressId: number) => void,
): void {
  const view = model.backend.getMutationView();
  if (wanted.has('')) {
    for (const { expressId, overlayCreated } of iterateEffectiveEntityIds(model.store, view)) {
      if (overlayCreated) continue;
      const gid = new EntityNode(model.store, expressId).globalId;
      if (wanted.has(gid)) note(gid, expressId);
    }
    return;
  }
  const { index, freshlyBuilt } = getStoreGlobalIdIndex(model.store);
  const hitsByGid = new Map<string, Array<{ id: number; rank: number }>>();
  for (const gid of wanted) {
    const entry = index.byGlobalId.get(gid);
    if (entry === undefined) continue;
    if (typeof entry === 'number') {
      const id = unpackId(entry);
      if (isLiveStoreCarrier(id, index.isTabular, view)) hitsByGid.set(gid, [{ id, rank: unpackRank(entry) }]);
    } else {
      const list: Array<{ id: number; rank: number }> = [];
      for (let i = 0; i < entry.ids.length; i++) {
        if (isLiveStoreCarrier(entry.ids[i], index.isTabular, view)) list.push({ id: entry.ids[i], rank: entry.ranks[i] });
      }
      if (list.length > 0) hitsByGid.set(gid, list);
    }
  }
  if (!freshlyBuilt && index.unresolved.length > 0) {
    const touched = new Set<string>();
    for (let i = 0; i < index.unresolved.length; i++) {
      const item = index.unresolved[i];
      if (!isLiveStoreCarrier(item.expressId, index.isTabular, view)) continue;
      const gid = new EntityNode(model.store, item.expressId).globalId;
      if (!gid || !wanted.has(gid)) continue;
      let list = hitsByGid.get(gid);
      if (!list) { list = []; hitsByGid.set(gid, list); }
      list.push({ id: item.expressId, rank: item.rank });
      touched.add(gid);
    }
    for (const gid of touched) hitsByGid.get(gid)!.sort((a, b) => a.rank - b.rank);
  }
  const ordered = [...hitsByGid.entries()];
  if (ordered.length > 1) ordered.sort((a, b) => a[1][0].rank - b[1][0].rank);
  for (let i = 0; i < ordered.length; i++) {
    const [gid, carriers] = ordered[i];
    for (let j = 0; j < carriers.length; j++) note(gid, carriers[j].id);
  }
}

/** Every live GlobalId in the session (queued creates and tombstones applied), in source order. */
export function collectEffectiveGlobalIds(model: LoadedModel, overlay: PendingOverlay | null): Set<string> {
  const view = model.backend.getMutationView();
  const { index, freshlyBuilt } = getStoreGlobalIdIndex(model.store);
  const retryUnresolved = !freshlyBuilt && index.unresolved.length > 0;
  const gids = new Set<string>();
  const needsFilter = Boolean(view) && (
    !view!.getTombstones
    || view!.getTombstones().size > 0
    || (index.isTabular && (overlay?.createdAll.length ?? 0) > 0)
  );
  if (!needsFilter && !retryUnresolved) {
    for (const gid of index.byGlobalId.keys()) gids.add(gid);
  } else if (!index.hasDuplicates && !retryUnresolved) {
    for (const [gid, entry] of index.byGlobalId) {
      if (typeof entry === 'number') {
        if (isLiveStoreCarrier(unpackId(entry), index.isTabular, view)) gids.add(gid);
      } else if (isLiveStoreCarrier(entry.ids[0], index.isTabular, view)) {
        gids.add(gid);
      }
    }
  } else {
    const firstRankByGid = new Map<string, number>();
    for (const [gid, entry] of index.byGlobalId) {
      if (typeof entry === 'number') {
        if (isLiveStoreCarrier(unpackId(entry), index.isTabular, view)) firstRankByGid.set(gid, unpackRank(entry));
      } else {
        for (let i = 0; i < entry.ids.length; i++) {
          if (isLiveStoreCarrier(entry.ids[i], index.isTabular, view)) { firstRankByGid.set(gid, entry.ranks[i]); break; }
        }
      }
    }
    if (retryUnresolved) {
      for (let i = 0; i < index.unresolved.length; i++) {
        const item = index.unresolved[i];
        if (!isLiveStoreCarrier(item.expressId, index.isTabular, view)) continue;
        const gid = new EntityNode(model.store, item.expressId).globalId;
        if (!gid) continue;
        const prev = firstRankByGid.get(gid);
        if (prev === undefined || item.rank < prev) firstRankByGid.set(gid, item.rank);
      }
    }
    const ordered = [...firstRankByGid.entries()].sort((a, b) => a[1] - b[1]);
    for (let i = 0; i < ordered.length; i++) gids.add(ordered[i][0]);
  }
  for (const entity of overlay?.created ?? []) gids.add(entity.globalId);
  return gids;
}
