/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared wire types and lightweight runtime brand for worker index publication.
 * Kept free of runtime class implementations so worker and main-thread halves
 * stay strictly separated during bundling.
 */

import type { CompactEntityIndexColumns } from './compact-entity-index-transport.js';
import type { DataStoreTransport } from './data-store-transport.js';
import type { PackedIdListColumns } from './packed-id-list-map.js';

export const PACKED_ID_LIST_BRAND = Symbol('ifc-lite.LazyPackedIdListMap');

export interface PristinePackedIdListLike {
  readonly [PACKED_ID_LIST_BRAND]: true;
  readonly isPristine: boolean;
  readonly materializedCount: number;
  readonly packedColumns: PackedIdListColumns;
}

export type IndexTransportMode = 'packed-index-v1' | 'columns-by-type-v1';

export interface PackedIndex {
  format: 'packed-index-v1';
  byId: CompactEntityIndexColumns;
  names: string[];
  offsets: Uint32Array;
  ids: Uint32Array | Float64Array;
}

/** Lazy byType derived directly from `byId`'s columns without duplicating 16M+ entity IDs. */
export interface ColumnsByTypeIndex {
  format: 'columns-by-type-v1';
  byId: CompactEntityIndexColumns;
  names: string[];
}

export interface IndexReference {
  format: 'published-index-v1';
}

/** Flat CSR encoding for `Map<number, number[]>` (expressId -> related expressIds, keys sorted ascending). */
export type PackedIdListMap = PackedIdListColumns;

export interface PackedOnDemandMaps {
  property?: PackedIdListMap;
  quantity?: PackedIdListMap;
  classification?: PackedIdListMap;
  material?: PackedIdListMap;
  document?: PackedIdListMap;
}

export type WorkerStorePayload = Omit<DataStoreTransport, 'entityIndex'> & {
  entityIndex: DataStoreTransport['entityIndex'] | PackedIndex | ColumnsByTypeIndex | IndexReference;
  packedOnDemand?: PackedOnDemandMaps;
  /** The host did not opt in to lazy views: build a plain `Map` from each packed on-demand map. */
  plainOnDemand?: true;
};
