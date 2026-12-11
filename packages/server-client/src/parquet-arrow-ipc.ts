/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Parquet-to-Arrow IPC decoding helper for `@ifc-lite/server-client`.
 *
 * Keeps `readFlatTables` and `decodeOptimizedParquetGeometry` returning the
 * unmodified `apache-arrow` `Table` instances (preserving `numRows`, `schema`,
 * `batches`, and full column vectors) with typed `ArrowTableLike` access.
 */

import type { ArrowTableLike } from './parquet-tables.js';

type ParquetModule = typeof import('parquet-wasm');
type ArrowModule = typeof import('apache-arrow');

function isArrowTableLike(value: unknown): value is ArrowTableLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof Reflect.get(value, 'getChild') === 'function'
  );
}

/**
 * Decode a single Parquet byte section into its unmodified `apache-arrow` `Table`.
 */
export function decodeParquetSectionToArrowTable(
  parquet: ParquetModule,
  arrow: ArrowModule,
  sectionBytes: Uint8Array,
): ArrowTableLike {
  const parquetTable = parquet.readParquet(sectionBytes);
  const table: unknown = arrow.tableFromIPC(parquetTable.intoIPCStream());
  if (!isArrowTableLike(table)) {
    throw new TypeError('apache-arrow tableFromIPC returned an invalid table');
  }
  return table;
}
