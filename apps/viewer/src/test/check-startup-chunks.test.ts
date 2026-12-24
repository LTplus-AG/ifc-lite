/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// #13220: the viewer build fails when index.html preloads too many startup
// chunks, or when startup chunks import each other.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkRefusalsLazy } from '../../scripts/check-refusals-lazy.mjs';
import { checkStartupChunks, MAX_EAGER_JS_FILES } from '../../scripts/check-startup-chunks.mjs';

/** A built `dist/` whose index.html runs `main.js` and preloads `preloads`, removed after the test. */
function dist(t: TestContext, chunks: Record<string, string>, preloads: string[]): string {
  const directory = mkdtempSync(join(tmpdir(), 'startup-chunks-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, 'assets'));
  for (const [name, code] of Object.entries(chunks)) writeFileSync(join(directory, 'assets', name), code);
  const links = preloads.map((name) => `<link rel="modulepreload" crossorigin href="/assets/${name}">`).join('');
  writeFileSync(join(directory, 'index.html'), `<html><head><script type="module" crossorigin src="/assets/main.js"></script>${links}</head></html>`);
  return directory;
}

test('a boot chunk and a leaf vendor chunk pass', async (t) => {
  const directory = dist(t, {
    'main.js': 'import{t}from"./boot.js";t();',
    'boot.js': 'import{r}from"./react.js";export const t=()=>r;',
    'react.js': 'export const r=1;',
  }, ['boot.js', 'react.js']);
  assert.equal((await checkStartupChunks(directory)).length, 3);
});

test('startup chunks that import each other fail', async (t) => {
  // The shape a startup-only group made before the boot group outranked it:
  // its chunk reads from boot, and boot imports it.
  const directory = dist(t, {
    'main.js': 'import{t}from"./boot.js";t();',
    'boot.js': 'import{h}from"./helpers.js";export const s=1;export const t=()=>h;',
    'helpers.js': 'import{s}from"./boot.js";export const h=s+1;',
  }, ['boot.js', 'helpers.js']);
  await assert.rejects(checkStartupChunks(directory), /Startup chunks import each other: assets\/boot\.js <-> assets\/helpers\.js/);
});

test('a micro-chunk storm fails', async (t) => {
  const leaves = Array.from({ length: MAX_EAGER_JS_FILES }, (_, i) => `leaf-${i}.js`);
  const chunks: Record<string, string> = { 'main.js': leaves.map((leaf) => `import"./${leaf}";`).join('') };
  for (const leaf of leaves) chunks[leaf] = 'export {};';
  const directory = dist(t, chunks, leaves);
  await assert.rejects(checkStartupChunks(directory), new RegExp(`loads ${MAX_EAGER_JS_FILES + 1} JS files eagerly`));
});

test('#14777 the refusal catalogues may load on demand, not at startup', async (t) => {
  const edit = 'const e={a:`The element or its boundary is no longer there`};';
  const feature = 'const f={a:`Add at least one object filter before running a filtered IDS check.`};';
  const others = 'const o=[`Existing saved scripts are unreadable. Export your session scripts before repairing browser storage.`,`A workflow requires its native loaded model and an idle runner.`,`: a class and a GlobalId here both add elements rather than narrow (IfcOpenShell unions additive facets), so this cannot be expressed as one AND filter `,` open or create topics (`];';
  const chunks = { 'main.js': 'import"./boot.js";import("./refusals.js");', 'boot.js': 'export {};', 'refusals.js': edit + feature + others };
  assert.deepEqual((await checkRefusalsLazy(dist(t, chunks, ['boot.js']))).lazy, ['assets/refusals.js']);
  await assert.rejects(checkRefusalsLazy(dist(t, { ...chunks, 'boot.js': feature }, ['boot.js'])),
    /Startup chunk assets\/boot\.js contains Add at least one object filter/);
  const own = 'const w=[`Invalid or expired workflow document resource`,`A workflow is already running or finishing cancellation`,`Workflow exceeds the 500 KB import limit. Use external file slots for large definitions.`,`PLY header is truncated or exceeds the 64 KiB admission limit.`,`Wall joins are authored in IFC2X3, IFC4 and IFC4X3 models only`];';
  assert.equal((await checkRefusalsLazy(dist(t, { ...chunks, 'boot.js': own }, ['boot.js']))).eager.length, 2, 'startup code may word a refusal itself');
  await assert.rejects(checkRefusalsLazy(dist(t, { ...chunks, 'boot.js': own + others }, ['boot.js'])), /Startup chunk assets\/boot\.js contains/);
  await assert.rejects(checkRefusalsLazy(dist(t, { ...chunks, 'refusals.js': edit + others }, ['boot.js'])), /carries feature-refusals code, so this check proves nothing/);
});
