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
 *   entities table, counts, and (for tabular stores) `typeRevision`. Any
 *   in-place replacement or growth rebuilds the index; unversioned retypeable
 *   tabular tables are not cached (mirroring `@ifc-lite/data`'s `bucketsOf`).
 * - Mutation overlays (creates, tombstones, retypes, undo) are never baked into
 *   the index: queued creates are checked first and tombstones are filtered
 *   live on every lookup.
 */

import {
  extractRootAttributesFromEntity,
  getAttributeNames,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { EntityNode } from '@ifc-lite/query';
import { iterateEffectiveEntityIds, type MutablePropertyView } from '@ifc-lite/mutations';
import type { PendingOverlay } from '@ifc-lite/sdk/headless';
import type { LoadedModel } from '../context.js';

const PACK_STRIDE = 0x1_0000_0000;
const MAX_PACKED_RANK = 0x1f_ffff; // 2^21 - 1: keeps rank * 2^32 + uint32 <= Number.MAX_SAFE_INTEGER

interface MultiCarrierEntry { readonly ids: number[]; readonly ranks: number[] }
type CarrierEntry = number | MultiCarrierEntry;
interface GlobalIdSlot { readonly known: boolean; readonly index: number }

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
  readonly byGlobalId: Map<string, CarrierEntry>;
}

const storeIndexCache = new WeakMap<IfcDataStore, StoreGlobalIdIndex>();
const globalIdSlotCache = new Map<string, GlobalIdSlot>();
const utf8Decoder = new TextDecoder('utf-8');

function getGlobalIdSlot(typeUpper: string): GlobalIdSlot {
  let slot = globalIdSlotCache.get(typeUpper);
  if (!slot) {
    const names = getAttributeNames(typeUpper);
    slot = { known: names.length > 0, index: names.indexOf('GlobalId') };
    globalIdSlotCache.set(typeUpper, slot);
  }
  return slot;
}

function isTabularDomain(store: IfcDataStore): boolean {
  // @raw-entity-enumeration-ok mirrors effective-entities.ts tabularDomain check for index domain selection
  if (store.entityIndex.byType.size > 0) return false;
  const tabular = store.sourceKind === undefined
    ? store.schemaVersion === 'IFC5'
    : store.sourceKind === 'tabular';
  return tabular && Boolean(store.entities?.expressId);
}

function asciiFromBytes(buf: Uint8Array, s: number, e: number): string {
  const len = e - s;
  if (len === 0) return '';
  if (len === 22) {
    return String.fromCharCode(
      buf[s], buf[s + 1], buf[s + 2], buf[s + 3], buf[s + 4], buf[s + 5], buf[s + 6], buf[s + 7],
      buf[s + 8], buf[s + 9], buf[s + 10], buf[s + 11], buf[s + 12], buf[s + 13], buf[s + 14],
      buf[s + 15], buf[s + 16], buf[s + 17], buf[s + 18], buf[s + 19], buf[s + 20], buf[s + 21],
    );
  }
  return utf8Decoder.decode(buf.subarray(s, e));
}

const isSpace = (b: number): boolean => b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;

/**
 * Extract plain printable-ASCII attribute 0 from a STEP record when proven
 * identical to `EntityExtractor.extractEntity` + `extractRootAttributesFromEntity`.
 * Returns `undefined` to request the `store.getEntity` fallback on any comment,
 * escape, non-ASCII byte, non-string token, wide or malformed record.
 */
function fastExtractAttr0(
  buf: Uint8Array, offset: number, length: number, expectedId: number, expectedTypeUpper: string,
): string | undefined {
  if (length === 0 || length >= 65536) return undefined;
  const end = offset + length;
  let i = offset;
  if (buf[i++] !== 0x23) return undefined;
  let id = 0, digits = 0;
  while (i < end && buf[i] >= 0x30 && buf[i] <= 0x39) { id = id * 10 + (buf[i++] - 0x30); digits++; }
  if (digits === 0 || id !== expectedId || id <= 0 || id > 0xffffffff) return undefined;
  while (i < end && isSpace(buf[i])) i++;
  if (i >= end || buf[i++] !== 0x3d) return undefined;
  while (i < end && isSpace(buf[i])) i++;
  const typeLen = expectedTypeUpper.length;
  if (i + typeLen > end) return undefined;
  for (let k = 0; k < typeLen; k++) {
    let b = buf[i + k];
    if (b >= 0x61 && b <= 0x7a) b -= 32;
    if (b !== expectedTypeUpper.charCodeAt(k)) return undefined;
  }
  i += typeLen;
  while (i < end && isSpace(buf[i])) i++;
  if (i >= end || buf[i++] !== 0x28) return undefined;
  while (i < end && isSpace(buf[i])) i++;
  if (i >= end || buf[i] !== 0x27) return undefined;
  const strStart = ++i;
  while (i < end && buf[i] !== 0x27) {
    const b = buf[i++];
    if (b === 0x5c || b < 0x20 || b > 0x7e) return undefined;
  }
  if (i >= end) return undefined;
  const strEnd = i++;
  if (i < end && buf[i] === 0x27) return undefined;
  while (i < end && isSpace(buf[i])) i++;
  if (i >= end || (buf[i] !== 0x2c && buf[i] !== 0x29)) return undefined;

  let depth = 1, topCommas = 0;
  while (i < end) {
    const b = buf[i];
    if (b === 0x27) {
      for (i++; i < end; i++) {
        if (buf[i] === 0x5c) return undefined;
        if (buf[i] === 0x27) {
          if (i + 1 < end && buf[i + 1] === 0x27) { i++; continue; }
          break;
        }
      }
      if (i >= end) return undefined;
      i++;
      continue;
    }
    if (b === 0x2f && i + 1 < end && buf[i + 1] === 0x2a) return undefined;
    if (b === 0x28) depth++;
    else if (b === 0x29) { if (--depth === 0) return asciiFromBytes(buf, strStart, strEnd); }
    else if (b === 0x2c && depth === 1 && ++topCommas >= 255) return undefined;
    i++;
  }
  return undefined;
}

function recordCarrier(map: Map<string, CarrierEntry>, globalId: string, expressId: number, rank: number): void {
  const existing = map.get(globalId);
  if (existing === undefined) {
    if (rank <= MAX_PACKED_RANK) map.set(globalId, rank * PACK_STRIDE + expressId);
    else map.set(globalId, { ids: [expressId], ranks: [rank] });
  } else if (typeof existing === 'number') {
    map.set(globalId, { ids: [unpackId(existing), expressId], ranks: [unpackRank(existing), rank] });
  } else {
    existing.ids.push(expressId);
    existing.ranks.push(rank);
  }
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

function readOnDemandGlobalId(
  store: IfcDataStore, residentBytes: Uint8Array | null, expressId: number, typeUpper: string, slot: GlobalIdSlot,
): string {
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
  return entity ? extractRootAttributesFromEntity(entity).globalId : '';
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
  const snap = storeSnapshot(store);
  const { entities, byId, byType, deferredEntityIndex: deferred } = snap;

  let rank = 0;

  if (isTabular) {
    const ids = entities.expressId;
    for (let i = 0; i < ids.length; i++) {
      const expressId = ids[i];
      if (expressId === 0) continue;
      const sourceType = (byId.get(expressId) ?? deferred?.get(expressId))?.type ?? entities.getTypeName(expressId);
      if (!sourceType || sourceType === 'Unknown') continue;
      let gid = entities.getGlobalId(expressId);
      if (!gid) {
        const entity = store.getEntity(expressId);
        gid = entity ? extractRootAttributesFromEntity(entity).globalId : '';
      }
      if (gid) recordCarrier(byGlobalId, gid, expressId, rank++);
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
        let gid = entities.getGlobalId(expressId);
        if (!gid && !skipOnDemand) {
          gid = readOnDemandGlobalId(store, residentBytes, expressId, type, slot);
        }
        if (gid) recordCarrier(byGlobalId, gid, expressId, rank++);
      }
    }
  }

  return { ...snap, isTabular, byGlobalId };
}

function getStoreGlobalIdIndex(store: IfcDataStore): StoreGlobalIdIndex {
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
        return cached;
      }
    }
  }
  const built = buildStoreGlobalIdIndex(store, isTabular);
  if (cacheable) storeIndexCache.set(store, built);
  return built;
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
  const index = getStoreGlobalIdIndex(model.store);
  const entry = index.byGlobalId.get(globalId);
  if (entry === undefined) return null;
  if (typeof entry === 'number') {
    const id = unpackId(entry);
    return isLiveStoreCarrier(id, index.isTabular, view) ? id : null;
  }
  for (let i = 0; i < entry.ids.length; i++) {
    if (isLiveStoreCarrier(entry.ids[i], index.isTabular, view)) return entry.ids[i];
  }
  return null;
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
  const index = getStoreGlobalIdIndex(model.store);
  const hits: Array<{ gid: string; rank: number; ids: number[] }> = [];
  for (const gid of wanted) {
    const entry = index.byGlobalId.get(gid);
    if (entry === undefined) continue;
    if (typeof entry === 'number') {
      const id = unpackId(entry);
      if (isLiveStoreCarrier(id, index.isTabular, view)) hits.push({ gid, rank: unpackRank(entry), ids: [id] });
    } else {
      let firstRank = -1;
      const liveIds: number[] = [];
      for (let i = 0; i < entry.ids.length; i++) {
        if (!isLiveStoreCarrier(entry.ids[i], index.isTabular, view)) continue;
        if (firstRank < 0) firstRank = entry.ranks[i];
        liveIds.push(entry.ids[i]);
      }
      if (liveIds.length > 0) hits.push({ gid, rank: firstRank, ids: liveIds });
    }
  }
  if (hits.length > 1) hits.sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < hits.length; i++) {
    for (let j = 0; j < hits[i].ids.length; j++) note(hits[i].gid, hits[i].ids[j]);
  }
}

/** Every live GlobalId in the session (queued creates and tombstones applied). */
export function collectEffectiveGlobalIds(model: LoadedModel, overlay: PendingOverlay | null): Set<string> {
  const view = model.backend.getMutationView();
  const index = getStoreGlobalIdIndex(model.store);
  const gids = new Set<string>();
  const needsFilter = Boolean(view) && (
    !view!.getTombstones
    || view!.getTombstones().size > 0
    || (index.isTabular && (overlay?.createdAll.length ?? 0) > 0)
  );
  if (!needsFilter) {
    for (const gid of index.byGlobalId.keys()) gids.add(gid);
  } else {
    for (const [gid, entry] of index.byGlobalId) {
      if (typeof entry === 'number') {
        if (isLiveStoreCarrier(unpackId(entry), index.isTabular, view)) gids.add(gid);
      } else {
        for (let i = 0; i < entry.ids.length; i++) {
          if (isLiveStoreCarrier(entry.ids[i], index.isTabular, view)) { gids.add(gid); break; }
        }
      }
    }
  }
  for (const entity of overlay?.created ?? []) gids.add(entity.globalId);
  return gids;
}
