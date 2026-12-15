/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What check-module-size.mjs measures: every hand-written TypeScript and Node
 * script module under the search roots, with its line count. Exempt paths are
 * dropped here, so the gate and `--update` see the same population.
 *
 * The search roots themselves stay a literal in the gate: check-ci-path-coverage
 * reads a gate's inputs from the gate's own source, and would stop seeing this
 * walk if the list lived here.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { countLines, isExempt } from './module-size-ratchet.mjs';

/** Build output, vendored code and caches — never hand-written modules. */
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'pkg',
  'build',
  'coverage',
  '.turbo',
  '.next',
  'target',
  '.git',
]);

export const SOURCE_RE = /\.(ts|tsx|mts|cts|mjs|cjs)$/;

/**
 * Fail closed on an unreadable directory. Swallowing one would let the gate
 * report success without having looked at the file that broke the rule — the
 * "passes having verified nothing" shape this whole family of scripts exists
 * to avoid.
 */
function walk(dir, found, fail) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    fail(`cannot read directory ${dir}: ${err.message}`);
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    // Dirent.isDirectory() is false for a symlinked directory; stat follows it.
    const isDir = entry.isDirectory() || (entry.isSymbolicLink() && safeIsDir(full));
    if (isDir) walk(full, found, fail);
    else if (SOURCE_RE.test(entry.name)) found.push(full);
  }
  return found;
}

function safeIsDir(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * `{ rel, lines }` for every non-exempt module under `searchDirs` in `root`.
 * `fail` must not return: it is called for a missing search root, an
 * unreadable directory, and a walk that found nothing.
 */
export function measureTree(root, searchDirs, fail) {
  // Every search root must exist and must be a directory. A glob that resolved
  // to nothing is the classic vacuous pass, so it is an error, never a skip.
  const paths = [];
  for (const dir of searchDirs) {
    const full = join(root, dir);
    if (!safeIsDir(full)) fail(`search root ${full} does not exist or is not a directory`);
    walk(full, paths, fail);
  }

  const files = paths
    .map((p) => ({ rel: relative(root, p).split('\\').join('/'), path: p }))
    .filter(({ rel }) => !isExempt(rel))
    .map(({ rel, path }) => ({ rel, lines: countLines(readFileSync(path, 'utf8')) }));

  if (files.length === 0) {
    fail(
      `no TypeScript or Node-script files matched under ${searchDirs.join(', ')} in ${root}. ` +
        'Exiting 0 here would certify a tree nobody looked at.',
    );
  }
  return files;
}
