#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard on the shape of the viewer's startup JS (#13220):
 *
 * - index.html makes the browser fetch at most MAX_EAGER_JS_FILES JS files
 *   before first paint. Without the boot chunk group (vite-chunks.ts) Rolldown
 *   gave every module shared between startup and a lazy chunk its own chunk:
 *   671 files, most under 2 KB, all requested at once on a cold load. The eager
 *   byte ceiling in tests/perf-ratchets/bundle.json does not see that, because
 *   the bytes barely change.
 * - No two startup chunks import each other, directly or through others. In a
 *   cycle one chunk runs before a chunk it reads from, which can throw a TDZ
 *   error before any error boundary exists. A group that claims a startup
 *   module outside the boot chunk while importing from it makes one.
 *
 * Runs at the tail of the viewer's `build` script, like check-tla-chunk-await.
 */

import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from '../../../scripts/lib/is-main-entry.mjs';
import { eagerJsFiles } from '../../../scripts/perf-ratchet/measure-bundle.mjs';
import { staticImports } from '../../../scripts/check-viewer-retained-free.mjs';
import { findRecursionCycles } from '../../../scripts/lib/refwalk-cycles.mjs';
import { readIndexHtml, startupChunks } from './startup-chunks.mjs';

/** A stock build needs 5 and a hosted build 14; raise it only for a reason. */
export const MAX_EAGER_JS_FILES = 16;

/** Startup chunks (paths relative to `directory`) that sit on an import cycle, one array per cycle. */
function startupCycles(directory, chunks) {
  const graph = new Map([...chunks].map(([file, code]) => [file, new Set(staticImports(code)
    .filter((specifier) => /^[./]/.test(specifier) && !specifier.startsWith('//'))
    // Root-absolute specifiers (`/assets/x.js`) resolve against dist/, like index.html's.
    .map((specifier) => (specifier.startsWith('/') ? resolve(directory, `.${specifier}`) : resolve(dirname(file), specifier)))
    .filter((target) => chunks.has(target)))]));
  // findRecursionCycles maps every member to its cycle; keep one entry per cycle.
  return [...new Set(findRecursionCycles(graph).values())].map((cycle) => cycle.map((file) => relative(directory, file)).sort());
}

/** The eager JS files of a built viewer `dist/`; throws when there are too many or startup chunks form a cycle. */
export async function checkStartupChunks(directory) {
  const { files } = eagerJsFiles(directory, await readIndexHtml(directory));
  if (files.length > MAX_EAGER_JS_FILES) {
    throw new Error(`index.html loads ${files.length} JS files eagerly, more than ${MAX_EAGER_JS_FILES}. `
      + 'Startup modules belong in the boot chunk (apps/viewer/vite-chunks.ts, viewerCodeSplitting): '
      + 'a module that startup loads is probably claimed by a group outside lazyChunkGroups, or matched by notBootCode.');
  }
  const cycles = startupCycles(directory, await startupChunks(directory));
  if (cycles.length) {
    throw new Error(`Startup chunks import each other: ${cycles.map((cycle) => cycle.join(' <-> ')).join('; ')}. `
      + 'A chunk group or vendor chunk holds a startup module that imports from the boot chunk, which imports it back. '
      + 'Let the boot group take that module, or, for a vendor chunk, add the dependency it reads from boot to its vendorChunk bucket '
      + '(apps/viewer/vite-chunks.ts).');
  }
  return files;
}

if (isMainEntry(import.meta.url)) {
  const directory = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist'));
  const files = await checkStartupChunks(directory);
  console.log(`startup chunks: index.html loads ${files.length} JS files eagerly (max ${MAX_EAGER_JS_FILES}), no import cycle among them.`);
}
