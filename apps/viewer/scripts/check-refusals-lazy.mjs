#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Guard: the English of the refusals and panel hints loads with the code
 * that raises them, never at viewer startup (#14777). Startup code has its own
 * small catalogue, `src/i18n/catalogues/startup-refusals.en.ts`; one static
 * import of `src/lib/feature-refusals.ts` from there would bring in the rest.
 *
 * Runs at the tail of the viewer's `build` script, like
 * check-structural-writes-lazy.
 */

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from '../../../scripts/lib/is-main-entry.mjs';
import { checkLazyOnly } from './startup-chunks.mjs';

const VIEWER = join(dirname(fileURLToPath(import.meta.url)), '..');
const CATALOGUES = ['edit-refusals', 'feature-refusals', 'storage-refusals', 'workflow-refusals', 'reading-refusals', 'panel-hints', 'terrain-refusals', 'capture-validation-refusals'];

/** Startup modules that raise a few of these refusals themselves, in the same English: finding it there says nothing about the catalogue. */
const SHARED_ENGLISH = ['src/hooks/ingest/gaussianFailure.ts', 'src/hooks/ingest/gaussianGltfFailure.ts', 'src/lib/flow/run-session.ts', 'src/lib/flow/storage-problems.ts',
  '../../packages/create/src/in-store/element-trim-extend.ts'];

const REMEDY = 'Code of the first load takes its refusals from src/lib/startup-refusals.ts: '
  + 'find the static import that pulls the lazy catalogue into the startup graph.';

/**
 * The longest plain piece of text of each section (`featureRefusal.<section>.…`, `panelHint.<section>.…`)
 * of a catalogue source. A catalogue is one object, so one piece stands for all of it.
 * A piece that `shared` contains is passed over: startup code has it without the catalogue.
 */
export function catalogueSignatures(source, shared = '') {
  const longest = new Map();
  for (const [, section, value] of source.matchAll(/^ {2}'\w+(?:Refusal|Hint)\.(\w+)[^']*': (.*),$/gm)) {
    // Placeholders, quotes, escapes and characters a minifier may escape end a piece.
    for (const piece of value.split(/\{\w+\}|[^\x20-\x7e]|['"`\\${}]/)) {
      if (piece.length > (longest.get(section)?.length ?? 19) && !shared.includes(piece)) longest.set(section, piece);
    }
  }
  return [...longest.values()];
}

export function checkRefusalsLazy(directory) {
  const shared = SHARED_ENGLISH.map((file) => readFileSync(join(VIEWER, file), 'utf8')).join('\n');
  const groups = CATALOGUES.map((name) => ({
    name, signatures: catalogueSignatures(readFileSync(join(VIEWER, `src/i18n/catalogues/${name}.en.ts`), 'utf8'), shared),
  }));
  return checkLazyOnly(directory, groups, REMEDY, 'Did the catalogue move, or did its file format change?');
}

if (isMainEntry(import.meta.url)) {
  const { eager, lazy } = await checkRefusalsLazy(resolve(process.argv[2] ?? join(VIEWER, 'dist')));
  console.log(`refusals lazy: ${eager.length} startup chunks free of the refusal catalogues; lazy chunks carrying them: ${lazy.join(', ')}`);
}
