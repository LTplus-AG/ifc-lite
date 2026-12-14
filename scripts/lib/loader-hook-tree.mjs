/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The tree walk and the tsconfig `paths` alias table for
 * `check-loader-hook-specifier-match.mjs`, split out of it. Both fail closed:
 * every hole in the scan is reported through the caller's `fail`, never
 * skipped. `scanTree` is the entry point; `aliasCovers` asks the table it
 * returns whether a specifier is claimed.
 */

import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, relative, extname } from 'node:path';

const SOURCE_EXT = new Set(['.mjs', '.cjs', '.js', '.mts', '.cts', '.ts']);

/** `tsconfig.json`, `tsconfig.test.json`, … — where the `paths` aliases live. */
const TSCONFIG_NAME = /^tsconfig(?:\..+)?\.json$/;

const SKIP_DIR = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'target',
  'coverage',
  'out',
  '.next',
  '.turbo',
  'pkg',
]);

/**
 * Every JS/TS-family source file under the search roots, plus every
 * `tsconfig*.json` passed on the way, so the tree is walked once. Failures are
 * recorded, not thrown.
 */
function collectFiles(root, searchRoots, fail) {
  const present = searchRoots.filter((r) => existsSync(join(root, r)) && statSync(join(root, r)).isDirectory());
  if (present.length === 0) {
    fail([
      `search roots missing: none of ${searchRoots.map((r) => `\`${r}/\``).join(', ')} exist under ${root}.`,
      '',
      'Nothing was scanned, so "no bare-specifier hook" would be vacuously true.',
      'Point --root at the repo root, or re-point SEARCH_ROOTS at whatever replaced them.',
    ]);
    return { files: [], tsconfigFiles: [] };
  }
  const files = [];
  const tsconfigFiles = [];
  const walk = (abs) => {
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch (err) {
      fail([
        `unreadable directory ${relative(root, abs) || abs}: ${err.message}`,
        '',
        'A directory that cannot be listed is a hole in the scan, not an empty one.',
      ]);
      return;
    }
    for (const entry of entries) {
      const child = join(abs, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIR.has(entry.name)) continue;
        walk(child);
      } else if (entry.isFile() && SOURCE_EXT.has(extname(entry.name))) {
        files.push(child);
      } else if (entry.isFile() && TSCONFIG_NAME.test(entry.name)) {
        tsconfigFiles.push(child);
      }
    }
  };
  for (const r of present) walk(join(root, r));
  if (files.length === 0) {
    fail([
      `zero source files under ${present.map((r) => `\`${r}/\``).join(', ')} in ${root}.`,
      '',
      'The extension list stopped matching, or the tree is empty. Either way nothing',
      'was scanned and this guard would pass forever.',
    ]);
  }
  return { files, tsconfigFiles };
}

/**
 * Every `compilerOptions.paths` KEY declared anywhere in the tree, plus the
 * repo-root `tsconfig.json` if there is one. This is the alias table the
 * measured mechanism turns on: a specifier a `paths` entry claims is resolved
 * by tsx's synchronous hook and never reaches the async chain at all.
 *
 * Deliberately a repo-wide UNION rather than a per-consumer resolution. A hook
 * in `apps/viewer` is checked against `packages/*`'s aliases too, which can only
 * over-approximate — the safe direction for a guard, since the cost is a
 * flagged arm that would in fact have matched, not a missed hang. `extends` is
 * not followed: only `paths` written literally in a file is read. That is enough
 * here NOT because every alias is declared where it is used — `tsconfig.packages.json`
 * extends the repo-root config and every `packages/*` config extends that — but
 * because the root is the only `paths` table anything inherits, and it is read
 * directly above. An alias reachable ONLY through some other `extends` chain
 * would be invisible.
 */
function collectAliasKeys(root, rootTsconfigName, tsconfigFiles, fail) {
  const rootTsconfig = join(root, rootTsconfigName);
  const candidates = existsSync(rootTsconfig) ? [rootTsconfig, ...tsconfigFiles] : [...tsconfigFiles];
  const keys = new Set();
  for (const abs of candidates) {
    const rel = relative(root, abs) || abs;
    let text;
    try {
      text = readFileSync(abs, 'utf8');
    } catch (err) {
      fail([
        `unreadable tsconfig ${rel}: ${err.message}`,
        '',
        'The alias table decides which bare arms are dead. A tsconfig that cannot be',
        'read is a hole in it, so this fails rather than under-reporting.',
      ]);
      continue;
    }
    // `tsconfig.json` is JSONC by specification: strip line comments and
    // trailing commas before parsing. Block comments are left to `JSON.parse`
    // to reject loudly, since none of this repo's tsconfigs use them.
    const stripped = text
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/,(\s*[}\]])/g, '$1');
    let parsed;
    try {
      parsed = JSON.parse(stripped);
    } catch (err) {
      fail([
        `unparseable tsconfig ${rel}: ${err.message}`,
        '',
        'The alias table decides which bare arms are dead, so a tsconfig this guard',
        'cannot read is an error rather than an empty contribution. Teach the stripper',
        'the syntax this file uses.',
      ]);
      continue;
    }
    const paths = parsed?.compilerOptions?.paths;
    if (paths && typeof paths === 'object') for (const key of Object.keys(paths)) keys.add(key);
  }
  return { keys, candidateCount: candidates.length };
}

/**
 * Walk the search roots once and build the alias table from the tsconfigs the
 * walk passed. An empty table is itself a failure, unless something already
 * failed and explains it.
 */
export function scanTree(root, searchRoots, rootTsconfigName, fail) {
  let failed = false;
  const record = (lines) => {
    failed = true;
    fail(lines);
  };
  const { files, tsconfigFiles } = collectFiles(root, searchRoots, record);
  const { keys, candidateCount } = collectAliasKeys(root, rootTsconfigName, tsconfigFiles, record);
  if (keys.size === 0 && !failed) {
    fail([
      `no tsconfig \`paths\` aliases found under ${searchRoots.map((r) => `\`${r}/\``).join(', ')} in ${root}.`,
      '',
      `${candidateCount} tsconfig file(s) were read. The alias table is what makes this`,
      'guard fire at all; an empty one would clear every bare arm in the repo. Either',
      'the aliases moved, or the scan no longer reaches them.',
    ]);
  }
  return { files, aliasKeys: keys };
}

/**
 * Does a tsconfig `paths` entry claim this specifier? Exact keys match exactly;
 * a `X/*` key matches anything under `X/`. Both spellings are load-bearing:
 * `@ifc-lite/collab` is an exact key and `@/lib/collab/geometry-sync` matches
 * the `@/*` wildcard, and those are the two historical incidents.
 */
export function aliasCovers(aliasKeys, specifier) {
  for (const key of aliasKeys) {
    const star = key.indexOf('*');
    if (star === -1) {
      if (key === specifier) return key;
      continue;
    }
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (specifier.length >= prefix.length + suffix.length && specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
      return key;
    }
  }
  return null;
}
