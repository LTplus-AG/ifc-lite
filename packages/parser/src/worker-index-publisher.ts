/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worker-side publisher for compact parser store transport.
 *
 * Intentionally avoids importing `fromTransport`, `WorkerIndexReceiver`, or
 * `LazyPackedIdListMap` so main-thread hydration code never enters the parser
 * worker bundle.
 */

import type { IfcDataStore } from './columnar-parser.js';
import { CompactEntityIndex } from './compact-entity-index.js';
import { compactEntityIndexToColumns, type CompactEntityIndexColumns } from './compact-entity-index-transport.js';
import { packedLookupBuffers, toTransport, transportByteSize } from './data-store-transport.js';
import { LazyByTypeMap } from './lazy-by-type-map.js';
export { addGeoreference } from './worker-georeference.js';
import {
  PACKED_ID_LIST_BRAND,
  type ColumnsByTypeIndex,
  type IndexReference,
  type IndexTransportMode,
  type PackedIdListMap,
  type PackedIndex,
  type PackedOnDemandMaps,
  type PristinePackedIdListLike,
  type WorkerStorePayload,
} from './worker-index-types.js';

function isU32(v: number): boolean {
  return Number.isInteger(v) && v >= 0 && v <= 0xffff_ffff && !Object.is(v, -0);
}

function isPristinePackedIdListMap(
  map: Map<number, number[]>,
): map is Map<number, number[]> & PristinePackedIdListLike {
  if (!(PACKED_ID_LIST_BRAND in map)) return false;
  const candidate = map as Partial<PristinePackedIdListLike>;
  return candidate.isPristine === true
    && candidate.materializedCount === 0
    && candidate.packedColumns !== undefined;
}

function packIdListMap(map: Map<number, number[]> | undefined, transfers: Transferable[]): PackedIdListMap | undefined {
  if (!map || map.size === 0) return undefined;
  if (isPristinePackedIdListMap(map)) {
    const src = map.packedColumns;
    const keys = src.keys.slice();
    const offsets = src.offsets.slice();
    const values = src.values.slice();
    const order = src.order ? src.order.slice() : undefined;
    transfers.push(keys.buffer, offsets.buffer, values.buffer);
    if (order) transfers.push(order.buffer);
    return order ? { keys, offsets, values, order } : { keys, offsets, values };
  }
  const entries: Array<[number, number[], number]> = [];
  let totalValues = 0;
  let sorted = true;
  let prevKey = -1;
  let insertPos = 0;
  for (const [k, list] of map) {
    if (!isU32(k)) return undefined;
    for (let i = 0; i < list.length; i++) if (!isU32(list[i])) return undefined;
    if (k <= prevKey) sorted = false;
    prevKey = k;
    entries.push([k, list, insertPos++]);
    totalValues += list.length;
    if (totalValues > 0xffff_ffff) return undefined;
  }
  if (!sorted) entries.sort((a, b) => a[0] - b[0]);
  const keys = new Uint32Array(entries.length);
  const offsets = new Uint32Array(entries.length + 1);
  const values = new Uint32Array(totalValues);
  const order = sorted ? undefined : new Uint32Array(entries.length);
  let at = 0;
  for (let row = 0; row < entries.length; row++) {
    const [k, list, origPos] = entries[row];
    keys[row] = k;
    offsets[row] = at;
    if (order) order[origPos] = row;
    for (let i = 0; i < list.length; i++) values[at++] = list[i];
  }
  offsets[entries.length] = at;
  transfers.push(keys.buffer, offsets.buffer, values.buffer);
  if (order) transfers.push(order.buffer);
  return order ? { keys, offsets, values, order } : { keys, offsets, values };
}

function isMatchingLazyByType(byType: Map<string, number[]>, byId: CompactEntityIndexColumns): byType is LazyByTypeMap {
  if (!(byType instanceof LazyByTypeMap)) return false;
  const cols = byType.sourceColumns;
  if (
    cols.expressIds !== byId.expressIds
    || cols.typeIndices !== byId.typeIndices
    || cols.typeStrings.length !== byId.typeStrings.length
    || !cols.typeStrings.every((name, i) => name === byId.typeStrings[i])
  ) {
    return false;
  }
  return byType.isPristineColumnsView;
}

function packIndex(
  store: IfcDataStore,
  byId: CompactEntityIndexColumns,
  preferColumnsByType: boolean,
  lazyByType: LazyByTypeMap | null,
): PackedIndex | ColumnsByTypeIndex {
  if (preferColumnsByType && lazyByType) {
    return { format: 'columns-by-type-v1', byId, names: lazyByType.getOrderedKeys() };
  }
  // @raw-entity-enumeration-ok Parser worker packs its source index before any session overlay exists.
  const byType = store.entityIndex.byType;
  if (byType instanceof LazyByTypeMap) {
    byType.materializeAll();
  }
  const entries = [...byType];
  let count = 0;
  let u32 = true;
  for (const [, values] of entries) {
    count += values.length;
    for (const id of values) {
      if (!isU32(id)) u32 = false;
    }
  }
  if (count > 0xffff_ffff) throw new Error('Packed byType index exceeds u32 offset capacity');
  // Arbitrary number[] producers retain their numbers, including NaN/-0 and
  // IDs above u32. Canonical parser IDs use the compact representation.
  const ids = u32 ? new Uint32Array(count) : new Float64Array(count);
  const offsets = new Uint32Array(entries.length + 1);
  let offset = 0;
  for (let i = 0; i < entries.length; i++) {
    offsets[i] = offset;
    ids.set(entries[i][1], offset);
    offset += entries[i][1].length;
  }
  offsets[entries.length] = offset;
  return { format: 'packed-index-v1', byId, names: entries.map(([name]) => name), offsets, ids };
}

function packedMapBytes(packed: PackedIdListMap | undefined): number {
  return packed
    ? packed.keys.byteLength + packed.offsets.byteLength + packed.values.byteLength + (packed.order?.byteLength ?? 0)
    : 0;
}

/** #3985: canonical parser primary columns/byType are immutable after the
 * spatial callback. Deferred atoms get a separate final index. This publisher
 * must not be used by a producer that edits published numeric columns in place.
 * Public receiver arrays and LRU entries are never the retained wire seed.
 */
export class WorkerIndexPublisher {
  private published?: {
    index: IfcDataStore['entityIndex'];
    columns: CompactEntityIndexColumns;
    lazyKeys?: string[];
    entries?: Array<[string, number[], number]>;
  };

  private readonly enabled: boolean;
  private readonly preferColumnsByType: boolean;

  /**
   * `packLookups`: the receiver understands packed lookup columns (`ParserWorkerInputMessage.packedLookups`),
   * so whole-model maps go as transferred typed columns whichever index `mode` was asked for.
   */
  constructor(mode: boolean | IndexTransportMode, private readonly packLookups = false) {
    this.enabled = Boolean(mode);
    this.preferColumnsByType = mode === 'columns-by-type-v1';
  }

  serialize(store: IfcDataStore, final: boolean): { payload: WorkerStorePayload; transfers: Transferable[]; transportBytes: number } {
    // TODO(remove-by: all supported parser-worker clients negotiate packed-index-v1, parser maintainers), #3985.
    if (!this.enabled) {
      const envelope = toTransport(store);
      return { ...envelope, transfers: final ? envelope.transfers : [], transportBytes: transportByteSize(envelope.payload) };
    }
    // @raw-entity-enumeration-ok Worker publication requires the parsed compact source index.
    if (!(store.entityIndex.byId instanceof CompactEntityIndex)) {
      throw new Error('Worker publication requires CompactEntityIndex');
    }
    // @raw-entity-enumeration-ok Worker publication copies source index columns to the transport payload.
    const byId = compactEntityIndexToColumns(store.entityIndex.byId);
    const previous = this.published;
    // @raw-entity-enumeration-ok Worker publication compares the immutable source type index with its prior payload.
    const byType = store.entityIndex.byType;
    const lazyByType = isMatchingLazyByType(byType, byId) ? byType : null;
    let reference = false;
    if (final && previous && previous.index === store.entityIndex
      && previous.columns.expressIds === byId.expressIds
      && previous.columns.byteOffsets === byId.byteOffsets
      && previous.columns.byteLengths === byId.byteLengths
      && previous.columns.typeIndices === byId.typeIndices
      && previous.columns.typeStrings.length === byId.typeStrings.length
      && previous.columns.typeStrings.every((name, i) => name === byId.typeStrings[i])) {
      if (lazyByType && previous.lazyKeys) {
        const currentKeys = lazyByType.getOrderedKeys();
        reference = currentKeys.length === previous.lazyKeys.length
          && currentKeys.every((k, i) => k === previous.lazyKeys![i]);
      } else if (!lazyByType && previous.entries) {
        if (byType instanceof LazyByTypeMap) byType.materializeAll();
        const entries = [...byType];
        reference = previous.entries.length === byType.size
          && previous.entries.every(([name, values, length], i) => entries[i][0] === name && entries[i][1] === values && values.length === length);
      }
    }

    const packedTransfers: Transferable[] = [];
    let packedOnDemand: PackedOnDemandMaps | undefined;
    let allMapsPacked = false;
    if (this.preferColumnsByType || this.packLookups) {
      packedOnDemand = {
        property: packIdListMap(store.onDemandPropertyMap, packedTransfers),
        quantity: packIdListMap(store.onDemandQuantityMap, packedTransfers),
        classification: packIdListMap(store.onDemandClassificationMap, packedTransfers),
        material: packIdListMap(store.onDemandMaterialMap, packedTransfers),
        document: packIdListMap(store.onDemandDocumentMap, packedTransfers),
      };
      allMapsPacked = (!store.onDemandPropertyMap?.size || !!packedOnDemand.property)
        && (!store.onDemandQuantityMap?.size || !!packedOnDemand.quantity)
        && (!store.onDemandClassificationMap?.size || !!packedOnDemand.classification)
        && (!store.onDemandMaterialMap?.size || !!packedOnDemand.material)
        && (!store.onDemandDocumentMap?.size || !!packedOnDemand.document);
    }

    const envelope = toTransport(store, { byId, byType: [] }, allMapsPacked, this.packLookups);
    const entityIndex: PackedIndex | ColumnsByTypeIndex | IndexReference = reference
      ? { format: 'published-index-v1' } : packIndex(store, byId, this.preferColumnsByType, lazyByType);
    const primaryBuffers = new Set<ArrayBufferLike>([
      byId.expressIds.buffer, byId.byteOffsets.buffer, byId.byteLengths.buffer, byId.typeIndices.buffer,
    ]);
    // #3985: even a referenced index keeps its original ABs in this final
    // transfer list. Unreachable transfers detach/dispose worker ownership at
    // successful publication, without adding another main-thread index.
    const transfers = final ? envelope.transfers : packedLookupBuffers(envelope.payload);
    if (allMapsPacked) transfers.push(...packedTransfers);
    if (entityIndex.format === 'packed-index-v1') {
      transfers.push(entityIndex.ids.buffer as ArrayBuffer, entityIndex.offsets.buffer as ArrayBuffer);
    }
    const packedBytes = allMapsPacked && packedOnDemand
      ? packedMapBytes(packedOnDemand.property) + packedMapBytes(packedOnDemand.quantity)
        + packedMapBytes(packedOnDemand.classification) + packedMapBytes(packedOnDemand.material)
        + packedMapBytes(packedOnDemand.document)
      : 0;
    const transportBytes = transportByteSize(envelope.payload)
      - (reference ? [...primaryBuffers].reduce((sum, buffer) => sum + (buffer instanceof ArrayBuffer ? buffer.byteLength : 0), 0) : 0)
      + (entityIndex.format === 'packed-index-v1' ? entityIndex.ids.byteLength + entityIndex.offsets.byteLength : 0)
      + packedBytes;
    return {
      payload: { ...envelope.payload, entityIndex, ...(allMapsPacked && packedOnDemand
        ? { packedOnDemand, ...(this.preferColumnsByType ? {} : { plainOnDemand: true as const }) } : {}) },
      transfers,
      transportBytes,
    };
  }

  /** Call only after the partial postMessage succeeds. */
  publishedPartial(store: IfcDataStore): void {
    // @raw-entity-enumeration-ok Published partial records only parser source-index columns.
    if (!this.enabled || !(store.entityIndex.byId instanceof CompactEntityIndex)) return;
    // @raw-entity-enumeration-ok Published partial retains the immutable parsed index for final transfer.
    const columns = compactEntityIndexToColumns(store.entityIndex.byId);
    // @raw-entity-enumeration-ok Published partial records the immutable source type index snapshot.
    const byType = store.entityIndex.byType;
    if (isMatchingLazyByType(byType, columns)) {
      this.published = {
        index: store.entityIndex,
        columns,
        lazyKeys: byType.getOrderedKeys(),
      };
      return;
    }
    if (byType instanceof LazyByTypeMap) {
      byType.materializeAll();
    }
    this.published = {
      index: store.entityIndex,
      columns,
      entries: [...byType].map(([name, values]) => [name, values, values.length]),
    };
  }
}
