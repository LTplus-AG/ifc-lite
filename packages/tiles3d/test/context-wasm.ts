/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Test support for every suite that runs the real context WASM: tiles3d, site-context and the CLI. */

import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The build output, not `src/metadata-wasm`: CI test jobs receive only `dist`. */
export const contextWasmPath = fileURLToPath(new URL('../dist/metadata-wasm/ifc_lite_context_bg.wasm', import.meta.url));

/**
 * Whether tests that need the context WASM may skip. True only when the file is
 * missing and IFC_LITE_ALLOW_MISSING_CONTEXT_WASM=1 says that is expected.
 * A missing file without the variable throws, so the gap is never silent (#14445).
 */
export function skipWithoutContextWasm(path = contextWasmPath, allowMissing = process.env.IFC_LITE_ALLOW_MISSING_CONTEXT_WASM): boolean {
  if (existsSync(path)) return false;
  if (allowMissing === '1') return true;
  throw new Error(
    `The tiles3d context WASM is not built (${path}). Install wasm-pack and run \`pnpm build\`, `
    + 'or set IFC_LITE_ALLOW_MISSING_CONTEXT_WASM=1 to skip the tests that need it.',
  );
}
