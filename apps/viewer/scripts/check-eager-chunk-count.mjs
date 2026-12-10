#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard: index.html makes the browser fetch at most MAX_EAGER_JS_FILES JS
 * files before first paint (#13220). Without the boot chunk group
 * (vite-chunks.ts `bootChunk`) Rolldown gave every module shared between
 * startup and a lazy chunk its own chunk: 671 files, most under 2 KB, all
 * requested at once on a cold load. The eager byte ceiling in
 * tests/perf-ratchets/bundle.json does not see that, because the bytes barely
 * change.
 *
 * Runs at the tail of the viewer's `build` script, like check-tla-chunk-await.
 */

import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from '../../../scripts/lib/is-main-entry.mjs';
import { eagerJsFiles } from '../../../scripts/perf-ratchet/measure-bundle.mjs';
import { readIndexHtml } from './startup-chunks.mjs';

/** The issue's target. A build today needs 4 (stock) or 13 (hosted). */
export const MAX_EAGER_JS_FILES = 30;

/** The eager JS files of a built viewer `dist/`; throws when there are too many. */
export async function checkEagerChunkCount(directory) {
  const { files } = eagerJsFiles(directory, await readIndexHtml(directory));
  if (files.length > MAX_EAGER_JS_FILES) {
    throw new Error(`index.html loads ${files.length} JS files eagerly, more than ${MAX_EAGER_JS_FILES}. `
      + 'Startup modules belong in the boot chunk (apps/viewer/vite-chunks.ts, bootChunk): '
      + 'a module that startup loads is probably claimed by a group outside lazyChunkGroups, or matched by notBootCode.');
  }
  return files;
}

if (isMainEntry(import.meta.url)) {
  const directory = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..', 'dist'));
  const files = await checkEagerChunkCount(directory);
  console.log(`eager chunk count: index.html loads ${files.length} JS files eagerly (max ${MAX_EAGER_JS_FILES}).`);
}
