#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Keep "yield to the event loop" in one module (#12214).
 *
 * The helper had been copied into a dozen modules in three behaviours
 * (scheduler.yield, a MessageChannel task, a plain setTimeout), next to dozens
 * of inline `await new Promise(r => setTimeout(r, 0))` yields, so how a loop
 * behaved in a hidden tab or under load depended on which copy its file got.
 * One copy also leaked a MessagePort per yield. The variants now live in
 * `packages/data/src/yield-to-event-loop.ts` and are exported from
 * `@ifc-lite/data`; this gate fails on a new copy anywhere in the `src/`
 * trees under `apps/` and `packages/`. Test files are not scanned: flushing
 * the loop with an inline timer is normal there.
 *
 * Like the CSV escaper gate, the scan is a raw per-line grep, and an
 * exception is excused only by its exact file and trimmed line text, so
 * nothing new can hide behind an existing entry. The patterns are written
 * against code shapes (a resolver handed to a timer, a port posting nothing,
 * a `scheduler.yield` feature test) so prose naming `scheduler.yield()` does
 * not match. It is best-effort on one shape: the body line of a multi-line
 * promise is recognised only when the resolver has a conventional name,
 * because `setTimeout(drain, 0)` (a deferral, not a yield) looks the same.
 *
 * Run: `node scripts/check-yield-copies.mjs`
 * Self-test: `node --test scripts/check-yield-copies.test.mjs`
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const CANONICAL = 'packages/data/src/yield-to-event-loop.ts';

export const HINT =
  "import { yieldToEventLoop, yieldToTask, yieldToTimer, yieldForPaint } from '@ifc-lite/data' " +
  "(or '@ifc-lite/data/yield' in a package that avoids the data barrel) " +
  `(${CANONICAL} says which to pick) instead of hand-rolling a yield`;

const RESOLVER = '(?:resolve|res|r)';

export const PATTERNS = [
  {
    name: 'inline timer yield',
    // `new Promise(r => setTimeout(r, 0))` and its spellings, delay 0 or omitted.
    re: /new Promise\b.*\bset(?:Timeout|Immediate)\(\s*(?:\w+|\(\)\s*=>\s*\w+\([^()]*\))\s*(?:,\s*0\s*)?\)/,
  },
  {
    name: 'resolver handed to a timer',
    // The body line of a multi-line `new Promise((resolve) => { ... })`.
    re: new RegExp(`\\bset(?:Timeout|Immediate)\\(\\s*(?:\\(\\)\\s*=>\\s*)?${RESOLVER}(?:\\([^()]*\\))?\\s*(?:,\\s*0\\s*)?\\)`),
  },
  {
    name: 'MessageChannel hop',
    // A port posting nothing exists only to schedule a task.
    re: /\bport[12]\.postMessage\(\s*(?:null|undefined|0|''|"")?\s*\)/,
  },
  {
    name: 'scheduler.yield feature test',
    re: /\byield\?:\s*\(\s*\)\s*=>|typeof\s+[\w$.?]+\.yield\s*[!=]==|'yield'\s+in\s+\w|\?\.yield\b/,
  },
  {
    name: 'scheduler.postTask yield',
    re: /\bscheduler\??\.postTask\s*\(/,
  },
];

/**
 * Reviewed sites that keep their own mechanism, each by exact file and
 * trimmed line. An entry that stops matching fails the gate, so the list only
 * shrinks.
 */
export const EXCEPTIONS = [
  {
    file: 'packages/viewer/src/viewer-html-runtime.ts',
    text: 'await new Promise(r => setTimeout(r, 0));',
    reason: 'inside the standalone HTML page the CLI `view` command serves; that page cannot import a package',
  },
  {
    file: 'packages/mcp/src/cli-main.ts',
    text: '.then(() => new Promise<void>((resolve) => setImmediate(resolve)))',
    reason: 'Node shutdown: one check-phase hop so pending I/O callbacks run before the final stdout flush, not a yield between work slices',
  },
  {
    file: 'apps/viewer/src/lib/appearance/prepare-plan.ts',
    text: "? host.scheduler.postTask(() => undefined, { priority: 'background' })",
    reason: 'background priority on purpose, so pending interaction runs ahead of appearance preparation; falls back to yieldToTimer',
  },
];

const TEST_PATH = /(?:\.test\.[cm]?[jt]sx?$|\/(?:test|tests|__tests__|__fixtures__|e2e)\/)/;

function candidateFiles() {
  const output = execFileSync(
    'git',
    [
      '-C', REPO_ROOT, 'ls-files', '-z',
      // Production source trees only. Plain `*` crosses `/` in a git
      // pathspec, so these reach every depth below each `src/`.
      'apps/*/src/*.ts', 'apps/*/src/*.tsx', 'apps/*/src/*.mts', 'apps/*/src/*.cts', 'apps/*/src/*.js', 'apps/*/src/*.jsx', 'apps/*/src/*.mjs', 'apps/*/src/*.cjs',
      'packages/*/src/*.ts', 'packages/*/src/*.tsx', 'packages/*/src/*.mts', 'packages/*/src/*.cts', 'packages/*/src/*.js', 'packages/*/src/*.jsx', 'packages/*/src/*.mjs', 'packages/*/src/*.cjs',
    ],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  return output
    .split('\0')
    .filter((file) => file && !TEST_PATH.test(file) && !file.endsWith('.d.ts') && !file.includes('/dist/'));
}

export function scanText(file, source) {
  const normalized = file.split(sep).join('/');
  const hits = [];
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const pattern = PATTERNS.find((p) => p.re.test(lines[i]));
    if (pattern) hits.push({ file: normalized, line: i + 1, text: lines[i].trim(), pattern: pattern.name });
  }
  return hits;
}

export function scanRepo(
  files = candidateFiles(),
  read = (file) => readFileSync(join(REPO_ROOT, file), 'utf8'),
  exceptions = EXCEPTIONS,
) {
  // A tiny list means the pathspec or `git ls-files` failed, and the gate
  // would pass vacuously.
  if (files.length < 100) throw new Error(`refusing suspiciously small yield scan (${files.length} files)`);
  const used = new Set();
  const violations = [];
  for (const file of files) {
    const normalized = file.split(sep).join('/');
    if (normalized === CANONICAL) continue;
    for (const hit of scanText(normalized, read(file))) {
      // Each entry excuses ONE hit, so a pasted duplicate of an excepted line fails.
      const index = exceptions.findIndex(
        (entry, entryIndex) => !used.has(entryIndex) && entry.file === hit.file && entry.text === hit.text,
      );
      if (index >= 0) used.add(index);
      else violations.push(hit);
    }
  }
  const stale = exceptions.filter((_entry, index) => !used.has(index));
  return { violations, stale, scanned: files.length };
}

function main() {
  const { violations, stale, scanned } = scanRepo();
  if (violations.length || stale.length) {
    for (const hit of violations) {
      console.error(`${hit.file}:${hit.line}: ${hit.pattern}: ${hit.text}\n  ${HINT}`);
    }
    if (violations.length) {
      console.error(
        '\nA site that truly needs another mechanism gets an EXCEPTIONS entry with its reason in scripts/check-yield-copies.mjs.',
      );
    }
    for (const entry of stale) {
      console.error(
        `stale yield exception: ${entry.file}: ${entry.text}\n` +
          '  the line no longer exists; delete the entry (the list only shrinks)',
      );
    }
    process.exitCode = 1;
    return;
  }
  console.log(`yield copy gate passed (${scanned} app and package source files, ${EXCEPTIONS.length} reviewed exceptions)`);
}

if (isMainEntry(import.meta.url)) main();
