/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs';
import { copyFile, mkdir, rm } from 'node:fs/promises';
const source = new URL('../src/metadata-wasm/', import.meta.url);
const target = new URL('../dist/metadata-wasm/', import.meta.url);
await mkdir(target, { recursive: true });
for (const name of ['ifc_lite_context.js', 'ifc_lite_context.d.ts', 'ifc_lite_context_bg.wasm']) {
  try { await copyFile(new URL(name, source), new URL(name, target)); }
  catch (error) {
    if (error.code !== 'ENOENT' || !name.endsWith('.wasm')) throw error;
    // An earlier build's copy would hide the missing source from every check on dist.
    await rm(new URL(name, target), { force: true });
  }
}

// CI and Vercel (which sets CI) also run lanes without any engine, and those may
// go without this one. A build that has the geometry engine is a real one: without
// the context WASM it would stay green and ship broken surroundings (#14696).
if (process.env.CI && !existsSync(new URL('ifc_lite_context_bg.wasm', target))
  && existsSync(new URL('../../wasm/pkg/ifc-lite_bg.wasm', import.meta.url))) {
  console.error('[tiles3d] dist has no context metadata WASM although this build has the geometry engine. '
    + 'Install wasm-pack, or run node scripts/fetch-prebuilt-wasm.mjs.');
  process.exit(1);
}
