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
import { pathToFileURL } from 'node:url';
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
  // Reproduces the exact runtime TDZ failure when a lazy cycle enters through
  // `anchor-reader.js` -> `parser-lazy.js` -> `mcp.js` -> `storey-model.js`,
  // causing `storey-model.js` to evaluate `class extends s` before `anchor-reader.js`
  // finishes initializing `export class t`.
  const directory = dist(t, {
    'main.js': 'import{t}from"./boot.js";t();',
    'boot.js': 'export const t=()=>import("./anchor-reader.js");',
    'anchor-reader.js': 'import{p}from"./parser-lazy.js";export class t{read(){return p();}}',
    'parser-lazy.js': 'import{stepEnvelope}from"./mcp.js";export const p=()=>stepEnvelope();',
    'mcp.js': 'import{c}from"./storey-model.js";export const stepEnvelope=()=>1;export const run=()=>c;',
    'storey-model.js': 'import{t as s}from"./anchor-reader.js";export var c=class extends s{};',
  }, ['boot.js']);
  // Independently prove loading the fixture fails at runtime before testing the static guard.
  await assert.rejects(
    () => import(pathToFileURL(join(directory, 'assets', 'anchor-reader.js')).href),
    /Cannot access|Class extends value undefined/,
  );
  await assert.rejects(
    checkStartupChunks(directory),
    /Circular chunks evaluate class extends across an import cycle \(TDZ hazard\): assets\/storey-model\.js extends \[s\]/,
  );
});

test('a lazy chunk cycle with only deferred class expressions passes', async (t) => {
  // `a.js` only reads `Base` inside a non-invoked factory function, so module
  // initialization never touches `Base` while `b.js` is in TDZ.
  const directory = dist(t, {
    'main.js': 'import{t}from"./boot.js";t();',
    'boot.js': 'export const t=()=>import("./a.js");',
    'a.js': 'import{Base}from"./b.js";export function make(){return class extends Base{};}',
    'b.js': 'import{make}from"./a.js";export class Base{}export const factory=make;',
  }, ['boot.js']);
  const loaded = await import(pathToFileURL(join(directory, 'assets', 'a.js')).href) as { make: () => new () => object };
  assert.equal(typeof new (loaded.make())(), 'object');
  assert.equal((await checkStartupChunks(directory)).length, 2);
});

test('a lazy chunk cycle evaluating nested superclass expressions or IIFE default-param classes fails', async (t) => {
  const nestedDir = dist(t, {
    'main.js': 'import{t}from"./boot.js";t();',
    'boot.js': 'export const t=()=>import("./b.js");',
    'a.js': 'import{Base}from"./b.js";export class Derived extends (class extends Base{}){}',
    'b.js': 'import{Derived}from"./a.js";export class Base{}export const ref=Derived;',
  }, ['boot.js']);
  await assert.rejects(
    () => import(pathToFileURL(join(nestedDir, 'assets', 'b.js')).href),
    /Cannot access|Class extends value undefined/,
  );
  await assert.rejects(
    checkStartupChunks(nestedDir),
    /Circular chunks evaluate class extends across an import cycle \(TDZ hazard\): assets\/a\.js extends \[Base\]/,
  );

  const iifeDir = dist(t, {
    'main.js': 'import{t}from"./boot.js";t();',
    'boot.js': 'export const t=()=>import("./b.js");',
    'a.js': 'import{Base}from"./b.js";export const out=(function(v=class extends Base{}){return v;})();',
    'b.js': 'import{out}from"./a.js";export class Base{}export const ref=out;',
  }, ['boot.js']);
  await assert.rejects(
    () => import(pathToFileURL(join(iifeDir, 'assets', 'b.js')).href),
    /Cannot access|Class extends value undefined/,
  );
  await assert.rejects(
    checkStartupChunks(iifeDir),
    /Circular chunks evaluate class extends across an import cycle \(TDZ hazard\): assets\/a\.js extends \[Base\]/,
  );

  // Non-invoked function default parameter must NOT be flagged.
  const deferredParamDir = dist(t, {
    'main.js': 'import{t}from"./boot.js";t();',
    'boot.js': 'export const t=()=>import("./a.js");',
    'a.js': 'import{Base}from"./b.js";export function make(v=class extends Base{}){return v;}',
    'b.js': 'import{make}from"./a.js";export class Base{}export const ref=make;',
  }, ['boot.js']);
  assert.equal((await checkStartupChunks(deferredParamDir)).length, 2);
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
