/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Invoked by prepublishOnly: wasm-free builds are valid, wasm-free npm artifacts are not. */
import { readFile, stat } from 'node:fs/promises';

const directory = new URL('../dist/metadata-wasm/', import.meta.url);
try {
  const wasmUrl = new URL('ifc_lite_context_bg.wasm', directory);
  const info = await stat(wasmUrl);
  if (!info.isFile() || info.size < 8 || info.size > 16 * 1024 * 1024) throw new Error('metadata WASM artifact is absent or outside the publication size bound');
  await stat(new URL('ifc_lite_context.d.ts', directory));
  const bytes = await readFile(wasmUrl);
  if (!WebAssembly.validate(bytes)) throw new Error('metadata WASM artifact is invalid');
  const module = await import(new URL('ifc_lite_context.js', directory).href);
  await module.default({ module_or_path: bytes });
  const result = JSON.parse(module.decode_context_metadata(JSON.stringify({
    schema: { classes: { publication: { properties: {} } } },
    propertyTables: [{ class: 'publication', count: 1, properties: {} }],
  }), new Uint8Array(), '[]'));
  if (result.complete !== true || result.tables?.length !== 1 || result.tables[0]?.class !== 'publication' || result.tables[0]?.rows?.length !== 1) {
    throw new Error('metadata WASM artifact failed its published decoder smoke check');
  }
  console.log('[tiles3d] metadata WASM publication artifact is present and runnable');
} catch (error) {
  console.error(`[tiles3d] publication refused: metadata WASM artifact is missing or not runnable. Run the package build on a Rust/wasm-pack host. ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
