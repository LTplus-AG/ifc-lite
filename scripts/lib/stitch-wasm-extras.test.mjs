/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Behavioral tests for scripts/lib/stitch-wasm-extras.mjs.
 * Invokes the stitcher CLI via subprocess after asserting the file exists so
 * revert-oracle runs observe a clean AssertionError instead of LOAD_FAILURE.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareWasmExports } from './wasm-export-parity.mjs';

const STITCH_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'stitch-wasm-extras.mjs');

function createFixture({ failFirstInit = false, throwOnFree = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ifc-stitch-test-'));
  const pkgDir = join(root, 'pkg');
  const extrasDir = join(root, 'pkg-extras');
  mkdirSync(pkgDir, { recursive: true });
  mkdirSync(extrasDir, { recursive: true });

  writeFileSync(
    join(pkgDir, 'ifc-lite.d.ts'),
    `export type InitInput = string | URL | BufferSource;\nexport class IfcAPI {\n  constructor();\n  free(): void;\n  parse(data: Uint8Array): number;\n}\nexport function version(): string;\nexport default function __wbg_init(module_or_path?: InitInput): Promise<void>;\n`,
  );
  writeFileSync(
    join(pkgDir, 'ifc-lite.js'),
    `export class IfcAPI {\n  constructor() { this.__wbg_ptr = 1; }\n  free() { this.__wbg_ptr = 0; }\n  parse(data) { return data.length; }\n}\nexport function version() { return '1.0.0'; }\nexport default async function __wbg_init() {}\n`,
  );
  writeFileSync(
    join(extrasDir, 'ifc-lite-extras.d.ts'),
    `export type InitInput = string | URL | BufferSource;\nexport interface ExportStats { bytes: number; }\nexport class IfcAPI {\n  constructor();\n  free(): void;\n  exportGlb(n: number): number;\n  exportAsync(n: number): Promise<number>;\n  exportTrap(): number;\n}\nexport class ClashSession {\n  constructor(tag: string);\n  static createDefault(): ClashSession;\n  readonly tag: string;\n}\nexport function union2d(a: number, b: number): number;\nexport default function __wbg_init(module_or_path?: InitInput): Promise<void>;\n`,
  );
  writeFileSync(
    join(extrasDir, 'ifc-lite-extras.js'),
    `export let initCalls = 0;\nexport let freeCount = 0;\nlet failedOnce = false;\nexport class IfcAPI {\n  exportGlb(n) { return n * 2; }\n  exportAsync(n) { return { then(ok) { return Promise.resolve(n * 3).then(ok); } }; }\n  exportTrap() { throw new Error('wasm-trap'); }\n  free() { freeCount++; ${throwOnFree ? "throw new Error('free-failed');" : ''} }\n}\nexport class ClashSession {\n  constructor(tag) { this.tag = tag; }\n  static createDefault() { return new ClashSession('default'); }\n}\nexport function union2d(a, b) { return a + b; }\nexport function initSync() { initCalls++; }\nexport default async function __wbg_init() {\n  initCalls++;\n  ${failFirstInit ? "if (!failedOnce) { failedOnce = true; throw new Error('transient-fetch'); }" : ''}\n}\n`,
  );
  writeFileSync(join(extrasDir, 'ifc-lite-extras_bg.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d]));
  return { root, pkgDir, extrasDir };
}

function runStitchCli(pkgDir, extrasDir) {
  assert.ok(existsSync(STITCH_SCRIPT), 'stitch-wasm-extras.mjs must exist');
  return execFileSync(process.execPath, [STITCH_SCRIPT, pkgDir, extrasDir], { encoding: 'utf8' });
}

test('CLI stitches core + extras with full export parity and rejects double-stitch', () => {
  const { root, pkgDir, extrasDir } = createFixture();
  try {
    const out = runStitchCli(pkgDir, extrasDir);
    assert.match(out, /3 IfcAPI methods, 1 functions, 1 classes, 1 types/);
    const dts = readFileSync(join(pkgDir, 'ifc-lite.d.ts'), 'utf8');
    const js = readFileSync(join(pkgDir, 'ifc-lite.js'), 'utf8');
    const parity = compareWasmExports(dts, js);
    assert.deepEqual(parity, { missing: [], extra: [] });
    assert.throws(() => runStitchCli(pkgDir, extrasDir), /already stitched/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('browser-mode proxies survive JS introspection without loading extras, then delegate cleanly after initExtras', async () => {
  const { root, pkgDir, extrasDir } = createFixture({ failFirstInit: true, throwOnFree: true });
  try {
    runStitchCli(pkgDir, extrasDir);
    const savedGetBuiltin = process.getBuiltinModule;
    process.getBuiltinModule = undefined;
    try {
      const mod = await import(`${pathToFileURL(join(pkgDir, 'ifc-lite.js')).href}?t=${Date.now()}`);
      // Introspection on uninitialized proxied class must not throw or eagerly load extras.
      assert.equal(mod.ClashSession.then, undefined);
      assert.equal(mod.ClashSession.$$typeof, undefined);
      assert.equal(mod.ClashSession.__esModule, undefined);
      assert.equal(mod.ClashSession[Symbol.toStringTag], undefined);
      assert.equal(mod.ClashSession.name, 'ClashSession');
      assert.equal(typeof mod.ClashSession.toString(), 'string');
      assert.equal(await Promise.resolve(mod.ClashSession), mod.ClashSession);
      assert.equal({} instanceof mod.ClashSession, false);

      // Real call before initExtras gives actionable error.
      assert.throws(() => mod.union2d(1, 2), /await initExtras\(\)/);
      assert.throws(() => new mod.ClashSession('x'), /await initExtras\(\)/);

      // Transient initExtras failure clears cached promise so retry succeeds.
      await assert.rejects(() => mod.initExtras({ module_or_path: 'http://example.invalid/e.wasm' }), /transient-fetch/);
      const p1 = mod.initExtras({ module_or_path: 'http://example.invalid/e.wasm' });
      const p2 = mod.initExtras({ module_or_path: 'http://example.invalid/e.wasm' });
      const p3 = mod.initExtras();
      assert.equal(p1, p2, 'wrapper objects with same inner value dedup');
      assert.equal(p1, p3, 'undefined arg joins in-flight initExtras');
      await p1;

      const api = new mod.IfcAPI();
      assert.equal(mod.union2d(4, 5), 9);
      const session = mod.ClashSession.createDefault();
      assert.equal(session instanceof mod.ClashSession, true);
      assert.equal(session.tag, 'default');
      // Trap path preserves original error even if ext.free() also throws.
      assert.throws(() => api.exportTrap(), /wasm-trap/);
      // Moved / invalid receiver rejected.
      assert.throws(() => mod.IfcAPI.prototype.exportGlb.call({}), /moved value/);
      api.free();
      assert.throws(() => api.exportGlb(3), /moved value/);
    } finally {
      process.getBuiltinModule = savedGetBuiltin;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('delegates sync + custom-thenable async methods and frees temporary extras IfcAPI', async () => {
  const { root, pkgDir, extrasDir } = createFixture();
  try {
    runStitchCli(pkgDir, extrasDir);
    const mod = await import(`${pathToFileURL(join(pkgDir, 'ifc-lite.js')).href}?async=${Date.now()}`);
    await mod.initExtras();
    const extrasMod = await import(pathToFileURL(join(extrasDir, 'ifc-lite-extras.js')).href);
    const api = new mod.IfcAPI();
    assert.equal(api.exportGlb(7), 14);
    assert.equal(await api.exportAsync(5), 15);
    assert.equal(extrasMod.freeCount, 2);
    api.free();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
