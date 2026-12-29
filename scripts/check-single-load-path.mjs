#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12216: every model, primary and federated, any format, loads through
 * `useIfcLoader.loadFile(file, target)`. A second pipeline that parses a file
 * and publishes it drifts from `loadFile` and silently skips its load-time
 * features. This gate fails when a viewer production file not on
 * `scripts/single-load-path-reviewed-files.txt` calls an IFC/IFCX parser entry
 * point: `new IfcParser(`, `new ColumnarParser(`, `.parseColumnar(`,
 * `parseModel(`, `parseAuto(`, `parseIfcx(`, `parseFederatedIfcx(`,
 * `parseIfcxViewerModel(`. Each row carries the file's reviewed call count: a
 * new call in a listed file fails the same way, and a count above the file's
 * real calls is stale and fails too, so a count drops only by editing its row.
 *
 * Stated holes: it cannot tell a load from a non-load parse, which is why the
 * list carries a reviewed reason per file; a call swapped for another in the
 * same file keeps the count and passes; and the decoders of other formats
 * (LandXML, DXF, 3DM, point clouds, GLB) are not entry points here.
 *
 * #14927: the same ratchet, with `scripts/replacing-loads-reviewed-files.txt`,
 * for the calls that take the open models and their unexported edits away: a
 * primary `loadFile(`, `loadFederatedIfcx(`, `resetViewerState(` and
 * `clearAllModels(`. Whatever opens files for the user goes through
 * `useOpenModels`, which asks first.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isViewerProductionFile, judgeSingleLoadPath, parseReviewedList, scanParserEntryCalls, scanReplacingCalls } from './lib/single-load-path.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const GATES = [
  {
    list: 'scripts/single-load-path-reviewed-files.txt', scan: scanParserEntryCalls, what: 'parser entry call',
    advice: 'Load models through useIfcLoader.loadFile(file, target), never a second parse-and-publish pipeline. '
      + 'If this parse is not a model load (an export round-trip, a validation worker, a scratch re-parse), add or raise the file\'s row',
  },
  {
    list: 'scripts/replacing-loads-reviewed-files.txt', scan: scanReplacingCalls, what: 'call that takes the open models away',
    advice: 'Open files for the user through useOpenModels, which asks before unexported edits go (#14927). '
      + 'If the call asks itself or loses no edit, add or raise the file\'s row',
  },
];

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'apps/viewer/src'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n')
  .filter((path) => isViewerProductionFile(path) && existsSync(join(ROOT, path)));
if (files.length === 0) throw new Error('check-single-load-path: no viewer production files found under apps/viewer/src');

const production = files.map((path) => [path, readFileSync(join(ROOT, path), 'utf8')]);
for (const { list, scan, what, advice } of GATES) {
  const hitsByFile = new Map();
  for (const [path, text] of production) {
    const hits = scan(path, text);
    if (hits.length > 0) hitsByFile.set(path, hits);
  }
  const { unreviewed, stale } = judgeSingleLoadPath(hitsByFile, parseReviewedList(readFileSync(join(ROOT, list), 'utf8')));
  for (const site of unreviewed) console.error(`unreviewed ${what}: ${site}`);
  for (const path of stale) console.error(`stale ${list} row: ${path}`);
  if (unreviewed.length > 0) console.error(`${advice} in ${list} with that reason.`);
  if (stale.length > 0) console.error(`Lower or delete the stale rows in ${list}.`);
  if (unreviewed.length > 0 || stale.length > 0) process.exitCode = 1;
  else console.log(`check-single-load-path: OK (${files.length} viewer production files, ${hitsByFile.size} reviewed files with a ${what})`);
}
