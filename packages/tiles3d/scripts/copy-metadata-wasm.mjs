/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { copyFile, mkdir } from 'node:fs/promises';
const source = new URL('../src/metadata-wasm/', import.meta.url);
const target = new URL('../dist/metadata-wasm/', import.meta.url);
await mkdir(target, { recursive: true });
for (const name of ['ifc_lite_context.js', 'ifc_lite_context.d.ts', 'ifc_lite_context_bg.wasm']) {
  try { await copyFile(new URL(name, source), new URL(name, target)); }
  catch (error) { if (error.code !== 'ENOENT' || !name.endsWith('.wasm')) throw error; }
}
