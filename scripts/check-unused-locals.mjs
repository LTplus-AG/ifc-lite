#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A ratchet for unused locals and imports.
 *
 * The repo cannot simply turn on `noUnusedLocals`: there are hundreds of
 * existing violations, and a sweep that large is its own change. But the check
 * was worth having — 12 imports left pointing at code that had moved sailed
 * through a green CI in #2601, because the Lint lane ran no linters at all and
 * `noUnusedLocals` is off (#2603).
 *
 * So this counts violations per package and compares against a committed
 * baseline. A package may never EXCEED its baseline; packages at zero must stay
 * at zero. Fixing violations and lowering the baseline is always welcome, and
 * `--update` rewrites it.
 *
 * The point is that the number can only go down. A package sitting at 355 still
 * catches the 356th — and a package that IMPROVES must lower its baseline in the
 * same change, or the slack it just earned silently absorbs the next 50.
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { measurePackages } from './lib/unused-locals-pool.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const rootFlagIdx = process.argv.indexOf('--root');
const targetRoot =
  rootFlagIdx >= 0 && process.argv[rootFlagIdx + 1]
    ? resolve(process.argv[rootFlagIdx + 1])
    : repoRoot;
const baselinePath = join(targetRoot, 'scripts', 'unused-locals-baseline.json');
const update = process.argv.includes('--update');
const listPackages = process.argv.includes('--list-packages');

/** Glob metacharacters that expandWorkspaceGlob intentionally does not interpret. */
const UNSUPPORTED_GLOB_RE = /[*?[\]{}]|[?!+@*]\(/;

function isDirectoryEntry(parentDir, entry) {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return statSync(join(parentDir, entry.name)).isDirectory();
  } catch (err) {
    if (err?.code === 'ENOENT') return false;
    throw err;
  }
}

function expandWorkspaceGlob(root, pattern) {
  const clean = pattern.replace(/\/+$/, '');
  if (clean.endsWith('/*')) {
    const parent = clean.slice(0, -2);
    if (UNSUPPORTED_GLOB_RE.test(parent)) {
      throw new Error(`check-unused-locals: unsupported pnpm-workspace.yaml glob ${JSON.stringify(pattern)}`);
    }
    const parentDir = join(root, parent);
    if (!existsSync(parentDir)) return [];
    const matched = [];
    for (const entry of readdirSync(parentDir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || !isDirectoryEntry(parentDir, entry)) continue;
      const pkgDir = join(parentDir, entry.name);
      if (existsSync(join(pkgDir, 'package.json'))) {
        matched.push(relative(root, pkgDir).split('\\').join('/'));
      }
    }
    return matched;
  }
  if (UNSUPPORTED_GLOB_RE.test(clean)) {
    throw new Error(`check-unused-locals: unsupported pnpm-workspace.yaml glob ${JSON.stringify(pattern)}`);
  }
  const pkgDir = resolve(root, clean);
  if (pkgDir !== resolve(root) && existsSync(join(pkgDir, 'package.json'))) {
    return [relative(root, pkgDir).split('\\').join('/')];
  }
  return [];
}

/** Workspace packages with a tsconfig, read directly from pnpm-workspace.yaml. */
function packageDirs(root = targetRoot) {
  const workspacePath = join(root, 'pnpm-workspace.yaml');
  const workspace = parseYaml(readFileSync(workspacePath, 'utf8'));
  const patterns = workspace?.packages;
  if (!Array.isArray(patterns) || patterns.length === 0) {
    throw new Error(`check-unused-locals: ${workspacePath} defines no packages globs`);
  }
  const found = new Set();
  for (const raw of patterns) {
    if (typeof raw !== 'string' || !raw.trim()) {
      throw new Error(`check-unused-locals: invalid pnpm-workspace.yaml entry ${JSON.stringify(raw)}`);
    }
    if (raw.startsWith('!')) {
      for (const excluded of expandWorkspaceGlob(root, raw.slice(1))) found.delete(excluded);
    } else {
      for (const rel of expandWorkspaceGlob(root, raw)) found.add(rel);
    }
  }
  const dirs = [...found]
    .filter((rel) => existsSync(join(root, rel, 'tsconfig.json')))
    .sort();
  if (dirs.length === 0) {
    throw new Error(`check-unused-locals: found no workspace packages with tsconfig.json under ${root}`);
  }
  return dirs;
}


const dirs = packageDirs();
if (listPackages) {
  console.log(JSON.stringify(dirs));
  process.exit(0);
}
const counts = {};
const unmeasurable = [];
for (const { dir, count, unmeasurable: broken } of await measurePackages(repoRoot, dirs)) {
  if (broken) unmeasurable.push(dir);
  else counts[dir] = count;
}

if (unmeasurable.length > 0 && update) {
  // Refuse to bake a baseline that silently omits packages. Writing one here is
  // how an unmeasurable package became an unrecorded one, and unrecorded
  // packages used to pass.
  console.error('❌ Not writing a baseline: these packages do not compile standalone, so');
  console.error('   they would be omitted from it and left unguarded:\n');
  for (const dir of unmeasurable) console.error(`   ${dir}`);
  console.error('\nFix the compile error first (see the typecheck lane).');
  process.exit(1);
}

if (update) {
  writeFileSync(baselinePath, `${JSON.stringify(counts, null, 2)}\n`);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  console.log(`✅ Wrote ${relative(repoRoot, baselinePath)} (${Object.keys(counts).length} measured, ${total} known violations)`);
  if (unmeasurable.length > 0) {
    console.log(`   Not measured (do not compile standalone): ${unmeasurable.join(', ')}`);
  }
  process.exit(0);
}

if (!existsSync(baselinePath)) {
  console.error('No baseline. Run: node scripts/check-unused-locals.mjs --update');
  process.exit(1);
}
const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));

const regressions = [];
for (const [dir, n] of Object.entries(counts)) {
  const allowed = baseline[dir] ?? 0;
  if (n > allowed) regressions.push({ dir, n, allowed });
}
// ANY package that cannot be measured has no guard, whether or not it is in the
// baseline. Filtering this to baseline members left two ways to escape the
// ratchet with a green tick (both found in review): a package that never
// compiled standalone was omitted from `counts`, and `unrecorded` below only
// iterates `counts`, so it was never in the baseline and never missed; and
// `--update` writes a baseline that omits the unmeasurable, which turns the
// first case into the second. One rule instead: unmeasurable is a failure.
if (unmeasurable.length > 0) {
  console.error('❌ These packages do not compile standalone, so nothing measures their');
  console.error('   unused locals. Fix the compile error (see the typecheck lane) rather');
  console.error('   than leaving them unguarded:\n');
  for (const dir of unmeasurable) console.error(`   ${dir}${dir in baseline ? ` (baseline ${baseline[dir]})` : ' (never measured)'}`);
  process.exit(1);
}
const improvements = Object.entries(counts).filter(([dir, n]) => n < (baseline[dir] ?? 0));
// A package NEW to the baseline has never been measured, so it has no guard at
// all — record it rather than letting it pass silently forever.
const unrecorded = Object.keys(counts).filter((dir) => !(dir in baseline));
// The mirror image: a baseline entry with no package behind it any more. Either
// the package was deleted — fine, but say so by re-baselining — or its tsconfig
// went missing, which takes it out of `dirs` and quietly ends its guard.
const vanished = Object.keys(baseline).filter((dir) => !(dir in counts));

if (regressions.length > 0) {
  console.error('❌ Unused locals/imports increased:\n');
  for (const { dir, n, allowed } of regressions) {
    console.error(`   ${dir}: ${n} (baseline ${allowed}, +${n - allowed})`);
  }
  console.error('\nRun `node scripts/tsc7.mjs --noEmit --noUnusedLocals -p <package>/tsconfig.json` to see them.');
  console.error('These are almost always imports left behind by a move or a rename.');
  console.error('If the increase is genuinely intentional, run:');
  console.error('   node scripts/check-unused-locals.mjs --update   (and commit the baseline)');
  process.exit(1);
}

if (improvements.length > 0) {
  console.error('❌ These packages improved but the baseline still allows the old count,');
  console.error('   which is slack the next regression would ride in on:\n');
  for (const [dir, n] of improvements) console.error(`   ${dir}: ${n} (baseline ${baseline[dir]}, -${baseline[dir] - n})`);
  console.error('\nRun `pnpm lint:baseline` and commit — the ratchet only holds if it tightens.');
  process.exit(1);
}

if (unrecorded.length > 0) {
  console.error('❌ These packages are not in the baseline, so nothing guards them:\n');
  for (const dir of unrecorded) console.error(`   ${dir}: ${counts[dir]}`);
  console.error('\nRun `pnpm lint:baseline` and commit.');
  process.exit(1);
}

if (vanished.length > 0) {
  console.error('❌ These packages are in the baseline but were not found. If they were');
  console.error('   deleted, re-baseline to say so; if their tsconfig went missing, that');
  console.error('   silently ended their guard:\n');
  for (const dir of vanished) console.error(`   ${dir} (baseline ${baseline[dir]})`);
  console.error('\nRun `pnpm lint:baseline` and commit.');
  process.exit(1);
}

const total = Object.values(counts).reduce((a, b) => a + b, 0);
// No "not measured" footnote here any more: reaching this line means every
// package was measured, because anything else exited above.
console.log(`✅ No new unused locals (${Object.keys(counts).length} packages, ${total} known, none increased).`);
