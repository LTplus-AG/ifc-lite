#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard: the secondary `@ifc-lite/wasm/extras` payload (`ifc-lite-extras_bg.wasm`,
 * holding exporters, LandXML, clash, scan operations, appearance planning, and
 * 2D/zone helpers) loads only on demand via `initExtras()`, never at viewer startup.
 *
 * Uses the same startup-chunk walk as `check-rhino3dm-lazy.mjs`: no startup chunk
 * may carry extras glue or wasm asset references, `index.html` may not preload
 * `ifc-lite-extras_bg*.wasm`, and at least one lazy chunk must carry it so the
 * check never passes vacuously.
 */

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from '../../../scripts/lib/is-main-entry.mjs';
import { checkLazyOnly, readIndexHtml } from './startup-chunks.mjs';

/** Signatures present only in the `@ifc-lite/wasm/extras` glue chunk. */
export const WASM_EXTRAS_SIGNATURES = [
  'ifc-lite-extras_bg',
  'clashsession_free',
  'spaceplatehandle_free',
];

const GROUPS = [
  {
    name: 'the @ifc-lite/wasm/extras wasm',
    signatures: WASM_EXTRAS_SIGNATURES,
    wasm: /ifc-lite-extras_bg[^"'\s]*\.wasm/,
  },
];

const REMEDY =
  'Keep `@ifc-lite/wasm/extras` behind the dynamic import in `initExtras()` ' +
  '(scripts/lib/stitch-wasm-extras.mjs): never add a static import of ' +
  '`@ifc-lite/wasm/extras` or `pkg-extras` into viewer startup modules.';

export async function checkWasmExtrasLazy(directory) {
  const html = await readIndexHtml(directory);
  for (const { name, wasm } of GROUPS) {
    if (wasm.test(html)) throw new Error(`index.html preloads ${name}. ${REMEDY}`);
  }
  return checkLazyOnly(
    directory,
    GROUPS,
    REMEDY,
    'Was the lazy extras bridge removed from pkg/ifc-lite.js, or did the wasm-bindgen signatures change?',
  );
}

if (isMainEntry(import.meta.url)) {
  const directory = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist'));
  const { eager, lazy } = await checkWasmExtrasLazy(directory);
  console.log(
    `wasm-extras lazy: ${eager.length} startup chunks free of ifc-lite-extras; ` +
      `lazy chunks carrying it: ${lazy.join(', ')}`,
  );
}
