/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Checks one definition text at a time with the `ifcx-param` package. The wasm
 * (2.6 MB) loads with the first check, so it costs nothing until a definition
 * is open in the editor.
 */

import { initWasmWithRetry } from '@ifc-lite/wasm-lifecycle';
import * as evaluator from 'ifcx-param';
import wasmUrl from 'ifcx-param/wasm?url';
import { checkDefinition } from './check.js';
import type { DefinitionWorkerRequest, DefinitionWorkerResponse } from './definition-check-protocol.js';

/** The package is MPL-2.0 AND MIT AND Unicode-3.0: build its licence files next to its wasm, as the PDF reader does for pdfjs-dist. */
import.meta.glob('/node_modules/ifcx-param/{LICENSE,LICENSE-libm.txt,NOTICE.md,THIRD-PARTY.md}', { eager: true, query: '?url&no-inline', import: 'default' });

let ready: Promise<unknown> | undefined;

function post(message: DefinitionWorkerResponse): void {
  self.postMessage(message);
}

self.onmessage = async ({ data: { id, text, documents } }: MessageEvent<DefinitionWorkerRequest>) => {
  try {
    ready ??= initWasmWithRetry(() => evaluator.init(wasmUrl), { label: 'ifcx-param definitions' });
    await ready;
    post({ id, check: checkDefinition(evaluator, text, documents) });
  } catch (error) {
    post({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
