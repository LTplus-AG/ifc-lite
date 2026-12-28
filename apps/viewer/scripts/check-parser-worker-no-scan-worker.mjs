#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard: the built viewer parser worker (`dist/assets/parser.worker-*.js`) must
 * not bundle the inline scan worker (`scan-worker-inline.ts` /
 * `scan-worker-source.ts`). The parser worker always passes
 * `disableWorkerScan: true`, so carrying the ~22 KB raw scan-worker script
 * inside it is dead weight.
 *
 * Nor may it bundle the XSD attribute table of `@ifc-lite/data` (~333 KB):
 * `real-attribute-slots.ts` answers the parser's one question about it.
 *
 * Runs at the tail of the viewer's `build` script, like check-schema-tables-lazy.
 */

import { readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from '../../../scripts/lib/is-main-entry.mjs';
import { parserWorkerFile } from '../../../scripts/perf-ratchet/measure-bundle.mjs';

/** Strings present only in `scan-worker-source.ts` / `scan-worker-inline.ts`. */
export const SCAN_WORKER_SIGNATURES = [
  'self.onmessage = function(e)',
  'Scan worker error:',
];

/** A key of every row of `ifc-schema/generated/attributes.ts`, and of nothing else the worker carries. */
const ATTRIBUTE_TABLE_SIGNATURE = 'xsdTypesByEntity';

/** Non-vacuity marker confirming we inspected the real built parser worker. */
const PARSER_WORKER_MARKER = 'IFC4_ADD2_TC1';

const REMEDY =
  'Keep `scan-worker-inline.ts` injected from main-thread entry points ' +
  '(`entity-scanner.ts`, `ifc-parser.ts`) rather than imported by ' +
  '`entity-scanner-core.ts` or `columnar-store-builder.ts`.';

export function checkParserWorkerNoScanWorker(directory) {
  const dist = resolve(directory);
  const worker = parserWorkerFile(dist);
  const code = readFileSync(worker.file, 'utf8');
  if (!code.includes(PARSER_WORKER_MARKER)) {
    throw new Error(
      `${relative(dist, worker.file)} does not carry ${PARSER_WORKER_MARKER}, so this check proves nothing.`,
    );
  }
  for (const sig of SCAN_WORKER_SIGNATURES) {
    if (code.includes(sig)) {
      throw new Error(
        `Built parser worker ${relative(dist, worker.file)} contains inline scan-worker signature ${JSON.stringify(sig)}. ${REMEDY}`,
      );
    }
  }
  if (code.includes(ATTRIBUTE_TABLE_SIGNATURE)) {
    throw new Error(
      `Built parser worker ${relative(dist, worker.file)} contains the XSD attribute table (${ATTRIBUTE_TABLE_SIGNATURE}). ` +
        'Do not call `getAttributeXsdTypes` from a module the parser worker reaches; use `isNumberSlot`.',
    );
  }
  return { file: relative(dist, worker.file), bytes: Buffer.byteLength(code, 'utf8') };
}

if (isMainEntry(import.meta.url)) {
  const directory = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist'));
  const { file, bytes } = checkParserWorkerNoScanWorker(directory);
  console.log(`parser worker clean: ${file} (${bytes} bytes) does not bundle scan-worker-inline/source or the attribute table`);
}
