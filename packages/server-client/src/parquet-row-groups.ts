// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Read a Parquet file into an Arrow-JS table one row group at a time.
 *
 * `readParquet` on the whole file decodes every row group into wasm memory
 * before any of it reaches JS. On a 16.8M-entity data model (a 127 MiB
 * entities table in 17 row groups) that pushed the wasm32 heap past 4 GiB and
 * trapped with `RuntimeError: unreachable`, so the viewer lost every IFC type
 * and property.
 *
 * `ParquetFile` over a `Blob` copies only the byte ranges each read needs into
 * wasm, so the heap holds one decoded row group at a time. `readParquet` with
 * `rowGroups` would also decode one group, but copies the whole file into wasm
 * on every call. `ParquetFile.fromFile` exists in every parquet-wasm version
 * the peer range allows (0.7, 0.8, 0.9).
 *
 * The Blob is one JS-heap copy of the section, freed after the read. It is not
 * wasm memory, so it does not count toward the 4 GiB wasm32 limit.
 */

type ParquetModule = typeof import('parquet-wasm');

/** The slice of an Arrow-JS table the data-model decoder reads. */
export interface DecodedTable {
  batches: unknown[];
  getChild(
    name: string,
  ): { length: number; toArray(): unknown; get(index: number): unknown; [Symbol.iterator](): Iterator<unknown> } | null;
}

interface ArrowModule {
  tableFromIPC(ipc: Uint8Array): DecodedTable;
  Table: new (batches: unknown[]) => DecodedTable;
}

/** Rows per IPC batch. The upstream default of 1024 turns a 1M-row group into
 *  a thousand Arrow-JS batches; one batch per group keeps `toArray` cheap. */
const BATCH_SIZE = 1 << 20;

export async function readParquetToArrow(
  parquet: ParquetModule,
  arrow: ArrowModule,
  data: Uint8Array<ArrayBuffer>,
): Promise<DecodedTable> {
  const file = await parquet.ParquetFile.fromFile(new Blob([data]));
  try {
    const metadata = file.metadata();
    let groups: number;
    try {
      groups = metadata.numRowGroups();
    } finally {
      metadata.free();
    }
    const batches: unknown[] = [];
    for (let i = 0; i < groups; i++) {
      const group = await file.read({ rowGroups: [i], batchSize: BATCH_SIZE });
      batches.push(...arrow.tableFromIPC(group.intoIPCStream()).batches);
    }
    // A Table built from no batches has no schema, so every column would read
    // as missing. A file with no rows is small: read it whole to keep its schema.
    if (batches.length === 0) return arrow.tableFromIPC((await file.read()).intoIPCStream());
    return new arrow.Table(batches);
  } finally {
    file.free();
  }
}
