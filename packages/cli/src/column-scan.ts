/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lets the parser read a large file's records as number columns from the WASM
 * engine instead of one JavaScript object per record.
 *
 * Only `scanEntityIndexShard` is handed over: for a file whose columns the
 * parser refuses, its own tokenizer then reads the file, with the same records
 * and the same messages as without the engine. `@ifc-lite/mcp` has the
 * same helper; a shared one would be a public export.
 */

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { WasmScanApi } from '@ifc-lite/parser';
import type { IfcAPI } from '@ifc-lite/wasm';

/** Below this, starting the engine costs more than the columns save. */
export const COLUMN_SCAN_MIN_BYTES = 2 * 1024 * 1024;

type ColumnScanApi = WasmScanApi & Pick<IfcAPI, 'scanEntityIndexShard'>;

/** Run `parse` with the engine's column scan, or without one for a small file or an engine that does not start. */
export async function withColumnScan<T>(byteLength: number, parse: (wasmApi?: WasmScanApi) => Promise<T>): Promise<T> {
  const engine = byteLength < COLUMN_SCAN_MIN_BYTES ? undefined : await startEngine();
  if (!engine) return parse();
  try {
    const wasmApi: ColumnScanApi = { scanEntityIndexShard: engine.scanEntityIndexShard.bind(engine) };
    return await parse(wasmApi);
  } finally {
    engine.free();
  }
}

async function startEngine(): Promise<IfcAPI | undefined> {
  try {
    const wasm = await import('@ifc-lite/wasm');
    wasm.initSync({ module: await readFile(createRequire(import.meta.url).resolve('@ifc-lite/wasm/ifc-lite_bg.wasm')) });
    return new wasm.IfcAPI();
  } catch (error) {
    console.warn('[column-scan] WASM engine not available, reading the file without it:', error);
    return undefined;
  }
}
