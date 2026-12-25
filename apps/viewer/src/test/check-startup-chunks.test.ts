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

test('a lazy chunk cycle evaluating class extends across chunks fails', async (t) => {
  // Reproduces the exact runtime TypeError: Class extends value undefined
  // when a lazy cycle (storey-model -> AnchorEntityReader -> parser-lazy -> McpPlayground -> storey-model)
  // evaluates `class extends <importedBase>` before the imported chunk initializes.
  const directory = dist(t, {
    'main.js': 'import{t}from"./boot.js";t();',
    'boot.js': 'export const t=()=>import("./mcp.js");',
    'mcp.js': 'import{c}from"./storey-model.js";export const stepEnvelope=()=>1;export const run=()=>c;',
    'storey-model.js': 'import{t as s}from"./anchor-reader.js";export var c=class extends s{};',
    'anchor-reader.js': 'import{p}from"./parser-lazy.js";export class t{read(){return p();}}',
    'parser-lazy.js': 'import{stepEnvelope}from"./mcp.js";export const p=()=>stepEnvelope();',
  }, ['boot.js']);
  await assert.rejects(
    checkStartupChunks(directory),
    /Circular chunks evaluate class extends across an import cycle \(TDZ hazard\): assets\/storey-model\.js extends \[s\]/,
  );
});

test('a benign vendor cycle with only local class extends passes', async (t) => {
  // Mirrors apache-arrow internal chunk cycles where every `class extends`
  // references a superclass defined inside the same chunk, not across the SCC.
  const directory = dist(t, {
    'main.js': 'import{t}from"./boot.js";t();',
    'boot.js': 'export const t=()=>import("./arrow-a.js");',
    'arrow-a.js': 'import{helper}from"./arrow-b.js";class Base{}export class Child extends Base{run(){return helper();}}',
    'arrow-b.js': 'import{Child}from"./arrow-a.js";export const helper=()=>Child;',
  }, ['boot.js']);
  assert.equal((await checkStartupChunks(directory)).length, 2);
});
