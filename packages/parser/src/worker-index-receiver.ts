/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Main-thread receiver for compact parser worker store payloads.
 * Hydrates `columns-by-type-v1`, `packed-index-v1`, and CSR `packedOnDemand`
 * maps into lazy views without pulling worker serialization code onto the main
 * thread.
 */

import type { IfcDataStore } from './columnar-parser.js';
import { fromTransport } from './data-store-transport.js';
import { LazyByTypeMap } from './lazy-by-type-map.js';
import { LazyPackedIdListMap } from './packed-id-list-map.js';
import { defineOnFirstRead } from './packed-id-pairs.js';
import { sharePropertyReports, type PropertyReport } from './property-reports.js';
import type { IfcSourceBytes } from './source-bytes.js';
import type {
  ColumnsByTypeIndex,
  PackedIdListMap,
  PackedIndex,
  WorkerStorePayload,
} from './worker-index-types.js';

/** The plain `Map` the columns stand for, in its original insertion order. */
function unpackIdListMap({ keys, offsets, values, order }: PackedIdListMap): Map<number, number[]> {
  if (offsets.length !== keys.length + 1 || offsets[0] !== 0 || offsets[keys.length] !== values.length) {
    throw new Error('Invalid packed id list columns');
  }
  const map = new Map<number, number[]>();
  for (let i = 0; i < keys.length; i++) {
    const row = order ? order[i] : i;
    const start = offsets[row];
    const list = new Array<number>(offsets[row + 1] - start);
    for (let at = 0; at < list.length; at++) list[at] = values[start + at];
    map.set(keys[row], list);
  }
  return map;
}

const ON_DEMAND_MAPS = [
  ['property', 'onDemandPropertyMap'],
  ['quantity', 'onDemandQuantityMap'],
  ['classification', 'onDemandClassificationMap'],
  ['material', 'onDemandMaterialMap'],
  ['document', 'onDemandDocumentMap'],
] as const;

/** A function of its own: a closure made inside `hydrate` would keep the whole payload until every map has been read. */
function deferIdListMap(store: IfcDataStore, field: typeof ON_DEMAND_MAPS[number][1], packed: Parameters<typeof unpackIdListMap>[0]): void {
  defineOnFirstRead(store, field, () => unpackIdListMap(packed));
}

/** One instance per parse request, never a federation/global cache. */
export class WorkerIndexReceiver {
  private seed?: PackedIndex | ColumnsByTypeIndex;
  private readonly report: PropertyReport;

  constructor(onDiagnostic?: (message: string) => void) {
    this.report = { onDiagnostic };
  }

  capturePartial(payload: WorkerStorePayload): void {
    if ('format' in payload.entityIndex && (payload.entityIndex.format === 'packed-index-v1' || payload.entityIndex.format === 'columns-by-type-v1')) {
      this.seed = payload.entityIndex;
    }
  }

  hydrate(payload: WorkerStorePayload, source: IfcSourceBytes): IfcDataStore {
    const index = payload.entityIndex;
    // The `lazyIndexes` opt-in keeps its on-demand maps as lazy views for good. An
    // ordinary load promises plain `Map`s, built when something first reads them.
    const applyPackedMaps = (store: IfcDataStore): IfcDataStore => {
      for (const [name, field] of ON_DEMAND_MAPS) {
        const packed = payload.packedOnDemand?.[name];
        if (!packed) continue;
        if (payload.plainOnDemand) deferIdListMap(store, field, packed);
        else store[field] = new LazyPackedIdListMap(packed);
      }
      sharePropertyReports(store, this.report);
      return store;
    };
    if (!('format' in index)) return applyPackedMaps(fromTransport({ ...payload, entityIndex: index }, source));
    const packed = index.format === 'published-index-v1' ? this.seed : index;
    if (!packed) throw new Error('Final parser index references a missing partial publication');
    if (packed.format === 'columns-by-type-v1') {
      const n = packed.byId.expressIds.length;
      if (
        packed.byId.byteOffsets.length !== n
        || packed.byId.byteLengths.length !== n
        || packed.byId.typeIndices.length !== n
      ) {
        throw new Error('Invalid columns-by-type parser index column lengths');
      }
      const typeLen = packed.byId.typeStrings.length;
      const typeIndices = packed.byId.typeIndices;
      for (let i = 0; i < n; i++) {
        if (typeIndices[i] >= typeLen) {
          throw new Error('Invalid columns-by-type parser index typeIndices out of range');
        }
      }
      const byType = new LazyByTypeMap(packed.byId, packed.names);
      return applyPackedMaps(fromTransport({ ...payload, entityIndex: { byId: packed.byId, byType: [] } }, source, byType));
    }
    if (packed.offsets.length !== packed.names.length + 1 || packed.offsets[0] !== 0
      || packed.offsets[packed.names.length] !== packed.ids.length) {
      throw new Error('Invalid packed parser index offsets');
    }
    const byType = new Map<string, number[]>();
    for (let i = 0; i < packed.names.length; i++) {
      const start = packed.offsets[i], end = packed.offsets[i + 1];
      if (end < start || end > packed.ids.length || byType.has(packed.names[i])) {
        throw new Error('Invalid packed parser index range or duplicate type');
      }
      const values = new Array<number>(end - start);
      for (let row = start; row < end; row++) values[row - start] = packed.ids[row];
      byType.set(packed.names[i], values);
    }
    return applyPackedMaps(fromTransport({ ...payload, entityIndex: { byId: packed.byId, byType: [] } }, source, byType));
  }

  clear(): void { this.seed = undefined; }
}
