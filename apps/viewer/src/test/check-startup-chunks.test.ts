/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #13220: the viewer build fails when index.html preloads too many startup
// chunks, or when startup chunks import each other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkStartupChunks, MAX_EAGER_JS_FILES } from '../../scripts/check-startup-chunks.mjs';

/** A built `dist/` whose index.html runs `main.js` and preloads `preloads`. */
function dist(chunks: Record<string, string>, preloads: string[]): string {
  const directory = mkdtempSync(join(tmpdir(), 'startup-chunks-'));
  mkdirSync(join(directory, 'assets'));
  for (const [name, code] of Object.entries(chunks)) writeFileSync(join(directory, 'assets', name), code);
  const links = preloads.map((name) => `<link rel="modulepreload" crossorigin href="/assets/${name}">`).join('');
  writeFileSync(join(directory, 'index.html'), `<html><head><script type="module" crossorigin src="/assets/main.js"></script>${links}</head></html>`);
  return directory;
}

test('a boot chunk and a leaf vendor chunk pass', async () => {
  const directory = dist({
    'main.js': 'import{t}from"./boot.js";t();',
    'boot.js': 'import{r}from"./react.js";export const t=()=>r;',
    'react.js': 'export const r=1;',
  }, ['boot.js', 'react.js']);
  try {
    assert.equal((await checkStartupChunks(directory)).length, 3);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('startup chunks that import each other fail', async () => {
  // The shape a startup-only group made before the boot group outranked it:
  // its chunk reads from boot, and boot imports it.
  const directory = dist({
    'main.js': 'import{t}from"./boot.js";t();',
    'boot.js': 'import{h}from"./helpers.js";export const s=1;export const t=()=>h;',
    'helpers.js': 'import{s}from"./boot.js";export const h=s+1;',
  }, ['boot.js', 'helpers.js']);
  try {
    await assert.rejects(checkStartupChunks(directory), /Startup chunks import each other: assets\/boot\.js <-> assets\/helpers\.js/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a micro-chunk storm fails', async () => {
  const leaves = Array.from({ length: MAX_EAGER_JS_FILES }, (_, i) => `leaf-${i}.js`);
  const chunks: Record<string, string> = { 'main.js': leaves.map((leaf) => `import"./${leaf}";`).join('') };
  for (const leaf of leaves) chunks[leaf] = 'export {};';
  const directory = dist(chunks, leaves);
  try {
    await assert.rejects(checkStartupChunks(directory), new RegExp(`loads ${MAX_EAGER_JS_FILES + 1} JS files eagerly`));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
