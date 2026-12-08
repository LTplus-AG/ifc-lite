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
import type { IfcSourceBytes } from './source-bytes.js';
import type {
  ColumnsByTypeIndex,
  PackedIdListMap,
  PackedIndex,
  WorkerStorePayload,
} from './worker-index-types.js';

function unpackIdListMap(packed: PackedIdListMap | undefined): Map<number, number[]> | undefined {
  if (!packed) return undefined;
  return new LazyPackedIdListMap(packed);
}

/** One instance per parse request, never a federation/global cache. */
export class WorkerIndexReceiver {
  private seed?: PackedIndex | ColumnsByTypeIndex;

  capturePartial(payload: WorkerStorePayload): void {
    if ('format' in payload.entityIndex && (payload.entityIndex.format === 'packed-index-v1' || payload.entityIndex.format === 'columns-by-type-v1')) {
      this.seed = payload.entityIndex;
    }
  }

  hydrate(payload: WorkerStorePayload, source: IfcSourceBytes): IfcDataStore {
    const index = payload.entityIndex;
    const applyPackedMaps = (store: IfcDataStore): IfcDataStore => {
      const packed = payload.packedOnDemand;
      if (!packed) return store;
      if (packed.property) store.onDemandPropertyMap = unpackIdListMap(packed.property);
      if (packed.quantity) store.onDemandQuantityMap = unpackIdListMap(packed.quantity);
      if (packed.classification) store.onDemandClassificationMap = unpackIdListMap(packed.classification);
      if (packed.material) store.onDemandMaterialMap = unpackIdListMap(packed.material);
      if (packed.document) store.onDemandDocumentMap = unpackIdListMap(packed.document);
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
