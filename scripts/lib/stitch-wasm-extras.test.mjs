/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stitchWasmExtras } from './stitch-wasm-extras.mjs';

function createFixture(t, { extraApiMember = '' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'stitch-wasm-extras-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pkgDir = join(dir, 'pkg');
  const extrasDir = join(dir, 'pkg-extras');
  mkdirSync(pkgDir, { recursive: true });
  mkdirSync(extrasDir, { recursive: true });

  writeFileSync(
    join(pkgDir, 'ifc-lite.d.ts'),
    `/* tslint:disable */
export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;
export interface InitOutput { readonly memory: WebAssembly.Memory; }
export class IfcAPI {
  free(): void;
  corePing(): string;
  readonly is_ready: boolean;
  readonly version: string;
}
export function initSync(module: { module: BufferSource }): InitOutput;
export default function __wbg_init(module_or_path?: { module_or_path: InitInput } | InitInput): Promise<InitOutput>;
`,
  );

  writeFileSync(
    join(pkgDir, 'ifc-lite.js'),
    `export class IfcAPI {
  constructor() { this.__wbg_ptr = 1; }
  free() { this.__wbg_ptr = 0; }
  corePing() { return 'core'; }
  get is_ready() { return true; }
  get version() { return '1.0.0'; }
}
export function initSync() { return {}; }
export default async function __wbg_init() { return {}; }
`,
  );

  writeFileSync(
    join(extrasDir, 'ifc-lite-extras.d.ts'),
    `/* tslint:disable */
export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;
export interface InitOutput { readonly memory: WebAssembly.Memory; }
export interface ExtraReport { count: number; }
export class ExtraHandle {
  free(): void;
  value(): number;
  static kind(): string;
}
export class IfcAPI {
  free(): void;
  readonly is_ready: boolean;
  readonly version: string;
  exportWidget(x: number): number;
  exportWidgetAsync(x: number): Promise<number>;
  ${extraApiMember}
}
export function helperFn(n: number): number;
export function initSync(module: { module: BufferSource }): InitOutput;
export default function __wbg_init(module_or_path?: { module_or_path: InitInput } | InitInput): Promise<InitOutput>;
`,
  );

  writeFileSync(
    join(extrasDir, 'ifc-lite-extras.js'),
    `export let initCount = 0;
export let lastBytes = null;
export let apiCreated = 0;
export let apiFreed = 0;
export class ExtraHandle {
  constructor(v) { this._v = v; }
  free() {}
  value() { return this._v; }
  static kind() { return 'handle'; }
}
export class IfcAPI {
  constructor() { apiCreated++; this.freed = false; }
  free() { if (!this.freed) { this.freed = true; apiFreed++; } }
  exportWidget(x) {
    if (x < 0) throw new Error('negative');
    return x * 2;
  }
  async exportWidgetAsync(x) {
    await Promise.resolve();
    if (this.freed) throw new Error('freed-too-early');
    return x * 3;
  }
}
export function helperFn(n) { return n + 1; }
export function initSync(arg) { initCount++; lastBytes = arg?.module ?? arg; return {}; }
export default async function __wbg_init(arg) { initCount++; lastBytes = arg?.module_or_path ?? arg; return {}; }
`,
  );

  writeFileSync(join(extrasDir, 'ifc-lite-extras_bg.wasm'), Buffer.from([0x00, 0x61, 0x73, 0x6d]));
  return { dir, pkgDir, extrasDir };
}

test('stitchWasmExtras merges declarations & keeps pkg free of static extras/wasm refs', (t) => {
  const { pkgDir, extrasDir } = createFixture(t);
  const stats = stitchWasmExtras({ pkgDir, extrasDir });
  assert.deepEqual(stats, {
    extrasMethods: 2,
    extrasFunctions: 1,
    extrasClasses: 1,
    extrasTypes: 1,
  });

  const dts = readFileSync(join(pkgDir, 'ifc-lite.d.ts'), 'utf8');
  const js = readFileSync(join(pkgDir, 'ifc-lite.js'), 'utf8');

  assert.match(dts, /exportWidget\(x: number\): number;/);
  assert.match(dts, /export interface ExtraReport/);
  assert.match(dts, /export class ExtraHandle/);
  assert.match(dts, /export function helperFn\(n: number\): number;/);
  assert.match(dts, /export function initExtras\(/);

  // Lazy-loading invariant: no static import of pkg-extras and no literal wasm asset name in core glue.
  assert.doesNotMatch(js, /^\s*import\s+.*pkg-extras/m);
  assert.doesNotMatch(js, /ifc-lite-extras_bg/);
  assert.match(js, /await import\('\.\.\/pkg-extras\/ifc-lite-extras\.js'\)/);

  // Rejects duplicate stitch.
  assert.throws(() => stitchWasmExtras({ pkgDir, extrasDir }), /already stitched/);
});

test('stitchWasmExtras rejects unsupported getter/property members on extras IfcAPI', (t) => {
  const fixture1 = createFixture(t, { extraApiMember: 'get extraProp(): number;' });
  assert.throws(
    () => stitchWasmExtras({ pkgDir: fixture1.pkgDir, extrasDir: fixture1.extrasDir }),
    /Unsupported non-method member 'extraProp'/,
  );

  const fixture2 = createFixture(t, { extraApiMember: 'readonly extraReadonly: number;' });
  assert.throws(
    () => stitchWasmExtras({ pkgDir: fixture2.pkgDir, extrasDir: fixture2.extrasDir }),
    /Unsupported non-method member 'extraReadonly'/,
  );
});

test('stitched bridge auto-loads synchronously in Node, frees handles cleanly, and proxies classes', async (t) => {
  const { pkgDir, extrasDir } = createFixture(t);
  stitchWasmExtras({ pkgDir, extrasDir });

  const core = await import(`${pathToFileURL(join(pkgDir, 'ifc-lite.js')).href}?case=node`);
  const extras = await import(pathToFileURL(join(extrasDir, 'ifc-lite-extras.js')).href);

  // Sync free function auto-initializes extras in Node.
  assert.equal(core.helperFn(41), 42);
  assert.equal(extras.initCount, 1);
  assert.ok(Buffer.isBuffer(extras.lastBytes) && extras.lastBytes.length === 4);

  // Explicit initExtras after sync auto-load is a no-op.
  await core.initExtras();
  assert.equal(extras.initCount, 1);

  // Class proxy supports construct, instanceof, static methods, and .name.
  assert.equal(core.ExtraHandle.name, 'ExtraHandle');
  assert.equal(core.ExtraHandle.kind(), 'handle');
  const h = new core.ExtraHandle(7);
  assert.equal(h.value(), 7);
  assert.equal(h instanceof core.ExtraHandle, true);

  // IfcAPI delegates sync, throwing, and async methods while deterministically freeing temporary handles.
  const api = new core.IfcAPI();
  assert.equal(api.exportWidget(5), 10);
  assert.equal(extras.apiCreated, 1);
  assert.equal(extras.apiFreed, 1);

  assert.throws(() => api.exportWidget(-1), /negative/);
  assert.equal(extras.apiCreated, 2);
  assert.equal(extras.apiFreed, 2);

  assert.equal(await api.exportWidgetAsync(4), 12);
  assert.equal(extras.apiCreated, 3);
  assert.equal(extras.apiFreed, 3);

  // Calling an extras method on a freed IfcAPI preserves wasm-bindgen's moved-value error.
  api.free();
  assert.throws(() => api.exportWidget(1), /Attempt to use a moved value/);
});

test('stitched bridge requires await initExtras() in browser-like realms without node builtins', async (t) => {
  const { pkgDir, extrasDir } = createFixture(t);
  stitchWasmExtras({ pkgDir, extrasDir });

  const origGetBuiltin = process.getBuiltinModule;
  t.after(() => {
    process.getBuiltinModule = origGetBuiltin;
  });
  process.getBuiltinModule = undefined;

  const core = await import(`${pathToFileURL(join(pkgDir, 'ifc-lite.js')).href}?case=browser`);
  assert.throws(() => core.helperFn(1), /await initExtras\(\) before using helperFn/);
  assert.throws(() => new core.ExtraHandle(1), /await initExtras\(\) before using ExtraHandle/);
  const api = new core.IfcAPI();
  assert.throws(() => api.exportWidget(1), /await initExtras\(\) before using exportWidget/);

  await core.initExtras();
  assert.equal(core.helperFn(9), 10);
  assert.equal(api.exportWidget(6), 12);
  const h = new core.ExtraHandle(3);
  assert.equal(h instanceof core.ExtraHandle, true);
});
