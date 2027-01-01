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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { compareWasmExports } from './wasm-export-parity.mjs';

const STITCH_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'stitch-wasm-extras.mjs');

function createFixture({
  failFirstInit = false,
  throwOnFree = false,
  initDelayMs = 0,
  extraApiMember = '',
  extraTopDecl = '',
} = {}) {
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
    `export type InitInput = string | URL | BufferSource;\nexport interface ExportStats { bytes: number; }\nexport const enum ExportFlag { Fast = 1 }\n${extraTopDecl}\nexport class IfcAPI {\n  constructor();\n  free(): void;\n  exportGlb(n: number): number;\n  exportAsync(n: number): Promise<number>;\n  exportAsyncReject(): Promise<number>;\n  exportTrap(): number;\n  ${extraApiMember}\n}\nexport class ClashSession {\n  constructor(tag: string);\n  static createDefault(): ClashSession;\n  readonly tag: string;\n}\nexport function union2d(a: number, b: number): number;\nexport default function __wbg_init(module_or_path?: InitInput): Promise<void>;\n`,
  );
  writeFileSync(
    join(extrasDir, 'ifc-lite-extras.js'),
    `export let initCalls = 0;\nexport let lastInitArg = null;\nexport let freeCount = 0;\nlet failedOnce = false;\nexport class IfcAPI {\n  exportGlb(n) { return n * 2; }\n  exportAsync(n) { return { then(ok) { return Promise.resolve(n * 3).then(ok); } }; }\n  exportAsyncReject() { return Promise.reject(new Error('async-wasm-trap')); }\n  exportTrap() { throw new Error('wasm-trap'); }\n  free() { freeCount++; ${throwOnFree ? "throw new Error('free-failed');" : ''} }\n}\nexport class ClashSession {\n  constructor(tag) { this.tag = tag; }\n  static createDefault() { return new ClashSession('default'); }\n}\nexport function union2d(a, b) { return a + b; }\nexport function initSync() { initCalls++; }\nexport default async function __wbg_init(arg) {\n  initCalls++;\n  lastInitArg = arg;\n  ${initDelayMs ? `await new Promise((r) => setTimeout(r, ${initDelayMs}));` : ''}\n  ${failFirstInit ? "if (!failedOnce) { failedOnce = true; throw new Error('transient-fetch'); }" : ''}\n}\n`,
  );
  writeFileSync(join(extrasDir, 'ifc-lite-extras_bg.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d]));
  return { root, pkgDir, extrasDir };
}

function runStitchCli(pkgDir, extrasDir) {
  assert.ok(existsSync(STITCH_SCRIPT), 'stitch-wasm-extras.mjs must exist');
  return execFileSync(process.execPath, [STITCH_SCRIPT, pkgDir, extrasDir], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

test('CLI stitches core + extras with full export parity and rejects double-stitch', () => {
  const { root, pkgDir, extrasDir } = createFixture();
  try {
    const out = runStitchCli(pkgDir, extrasDir);
    assert.match(out, /4 IfcAPI methods, 1 functions, 1 classes, 2 types/);
    const dts = readFileSync(join(pkgDir, 'ifc-lite.d.ts'), 'utf8');
    const js = readFileSync(join(pkgDir, 'ifc-lite.js'), 'utf8');
    const parity = compareWasmExports(dts, js);
    assert.deepEqual(parity, { missing: [], extra: [] });
    // @source-text-assertion-ok asserts generated stitcher output in temp dir lacks the forbidden startup literal, not repo source text
    assert.equal(
      js.includes('ifc-lite-extras_bg'),
      false,
      'stitched pkg/ifc-lite.js must not embed the forbidden startup signature ifc-lite-extras_bg',
    );
    assert.throws(() => runStitchCli(pkgDir, extrasDir), /already stitched/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('#12992 the CLI rejects an extras directory its generated bridge could not load', () => {
  const { root, pkgDir, extrasDir } = createFixture();
  try {
    const misplaced = join(root, 'extras');
    renameSync(extrasDir, misplaced);
    assert.throws(() => runStitchCli(pkgDir, misplaced), /Expected sibling pkg and pkg-extras directories/);
    renameSync(misplaced, extrasDir);
    // The rejected attempt left the core files available for a valid stitch.
    runStitchCli(pkgDir, extrasDir);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('stitcher rejects static IfcAPI members and non-const runtime enums in pkg-extras', () => {
  const f1 = createFixture({ extraApiMember: 'static badStatic(): void;' });
  try {
    assert.throws(() => runStitchCli(f1.pkgDir, f1.extrasDir), /Unsupported non-method member 'badStatic'/);
  } finally {
    rmSync(f1.root, { recursive: true, force: true });
  }

  const f2 = createFixture({ extraTopDecl: 'export enum RuntimeMode { A = 0 }' });
  try {
    assert.throws(() => runStitchCli(f2.pkgDir, f2.extrasDir), /Unsupported runtime enum 'RuntimeMode'/);
  } finally {
    rmSync(f2.root, { recursive: true, force: true });
  }
});

test('browser-mode proxies survive JS introspection without loading extras, enforce new, and preserve sync/async traps', async () => {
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
      assert.throws(() => mod.ClashSession(), TypeError);
      assert.throws(() => mod.ClashSession.call(null, 'cold'), TypeError);
      const BoundSession = mod.ClashSession.bind(null, 'bound');
      Object.freeze(mod.ClashSession);

      // Real call before initExtras gives actionable error.
      assert.throws(() => mod.union2d(1, 2), /await initExtras\(\)/);
      assert.throws(() => new mod.ClashSession('x'), /await initExtras\(\)/);

      class EarlySession extends mod.ClashSession {
        ready() { return this.tag; }
      }

      // Concurrent initExtras(urlA) failing chains cleanly into urlB without racing.
      const extrasMod = await import(pathToFileURL(join(extrasDir, 'ifc-lite-extras.js')).href);
      Object.freeze(extrasMod.ClashSession);
      const pFail = mod.initExtras({ module_or_path: 'http://example.invalid/a.wasm' });
      const pFallback = mod.initExtras({ module_or_path: 'http://example.invalid/b.wasm' });
      await assert.rejects(() => pFail, /transient-fetch/);
      await pFallback;
      assert.equal(extrasMod.lastInitArg?.module_or_path, 'http://example.invalid/b.wasm');
      assert.equal(mod.ClashSession.prototype, extrasMod.ClashSession.prototype);

      const api = new mod.IfcAPI();
      assert.equal(mod.union2d(4, 5), 9);
      const session = mod.ClashSession.createDefault();
      assert.equal(session instanceof mod.ClashSession, true);
      assert.equal(session.tag, 'default');
      const boundSession = new BoundSession();
      assert.ok(boundSession instanceof extrasMod.ClashSession);
      assert.equal(boundSession.tag, 'bound');
      class LateSession extends mod.ClashSession {
        ready() { return this.tag; }
      }
      for (const Session of [EarlySession, LateSession]) {
        const derived = new Session('derived');
        assert.equal(derived.ready(), 'derived');
        assert.ok(derived instanceof Session);
        assert.ok(derived instanceof mod.ClashSession);
        assert.ok(derived instanceof extrasMod.ClashSession);
        assert.ok(!(session instanceof Session));
      }
      // Both sync and async trap paths preserve original error even if ext.free() also throws.
      assert.throws(() => api.exportTrap(), /wasm-trap/);
      assert.equal(extrasMod.freeCount, 1);
      await assert.rejects(() => api.exportAsyncReject(), /async-wasm-trap/);
      assert.equal(extrasMod.freeCount, 2);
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

test('concurrent initExtras with distinct args serializes to one init and older Node fallback reads wasm bytes', async () => {
  const { root, pkgDir, extrasDir } = createFixture({ initDelayMs: 15 });
  try {
    runStitchCli(pkgDir, extrasDir);
    const savedGetBuiltin = process.getBuiltinModule;
    process.getBuiltinModule = undefined;
    try {
      const mod = await import(`${pathToFileURL(join(pkgDir, 'ifc-lite.js')).href}?conc=${Date.now()}`);
      const extrasMod = await import(pathToFileURL(join(extrasDir, 'ifc-lite-extras.js')).href);
      // Distinct concurrent inputs must not double-instantiate pkg-extras.
      const p1 = mod.initExtras();
      const p2 = mod.initExtras({ module_or_path: 'http://example.invalid/other.wasm' });
      await Promise.all([p1, p2]);
      assert.equal(extrasMod.initCalls, 1);
      // Without process.getBuiltinModule, no-arg initExtras() on Node reads wasm bytes via async fallback.
      assert.ok(
        extrasMod.lastInitArg && extrasMod.lastInitArg.module_or_path instanceof Uint8Array,
        'older Node fallback must read pkg-extras wasm bytes instead of passing undefined',
      );
      assert.deepEqual([...extrasMod.lastInitArg.module_or_path], [0, 0x61, 0x73, 0x6d]);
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

test('concurrent initSync success wins over a pending load', () => checkInitRace(false));
test('concurrent initSync startup failure leaves pending async init usable', () => checkInitRace(true));

async function checkInitRace(syncStartupFails) {
  const { root, pkgDir, extrasDir } = createFixture();
  try {
    // Realistic wasm-bindgen extras glue with __wbg_load / __wbg_finalize_init and initSync.
    writeFileSync(
      join(extrasDir, 'ifc-lite-extras.js'),
      `let wasmModule, wasmInstance, wasm;
export let initOnceEntered = 0;
export let loadCalls = 0;
export let finalizeCalls = 0;
export let lastInstanceId = 0;
let notifyLoadEntered;
let releaseLoadGate;
export const loadEntered = new Promise((r) => { notifyLoadEntered = r; });
const loadGate = new Promise((r) => { releaseLoadGate = r; });
export function releaseLoad() { releaseLoadGate(); }
async function __wbg_load(input) {
  loadCalls++;
  notifyLoadEntered();
  await loadGate;
  return { instance: { exports: { id: ++lastInstanceId, __wbindgen_start() {} } }, module: {} };
}
function __wbg_finalize_init(instance, module) {
    wasmInstance = instance;
    wasm = instance.exports;
    wasmModule = module;
    finalizeCalls++;
    wasm.__wbindgen_start();
    return wasm;
}
export class IfcAPI { free() {} }
export class ClashSession {
  constructor(tag) { this.tag = tag; this.instance = wasm; }
}
export function union2d(a, b) { return a + b; }
export function initSync(fail = false) {
    if (wasm !== undefined) return wasm;
    return __wbg_finalize_init({ exports: {
      id: ++lastInstanceId,
      __wbindgen_start() { if (fail) throw new Error('startup trap'); },
    } }, {});
}
async function __wbg_init_once(module_or_path) {
    initOnceEntered++;
    const imports = {};
    const { instance, module } = await __wbg_load(await module_or_path, imports);
${syncStartupFails ? '' : '\n'}    return __wbg_finalize_init(instance, module);
}
export default async function __wbg_init(arg) {
  if (wasm !== undefined) return wasm;
  return __wbg_init_once(arg && typeof arg === 'object' && 'module_or_path' in arg ? arg.module_or_path : arg);
}
`,
    );
    runStitchCli(pkgDir, extrasDir);
    const mod = await import(`${pathToFileURL(join(pkgDir, 'ifc-lite.js')).href}?race=${Date.now()}`);
    const extrasMod = await import(pathToFileURL(join(extrasDir, 'ifc-lite-extras.js')).href);

    const unhandled = [];
    const onUnhandled = (err) => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);
    try {
      // 1) Initial rejected promised input rejects cleanly without unhandledRejection.
      const badInput = Promise.reject(new Error('read failed'));
      await assert.rejects(() => mod.initExtras(badInput), /read failed/);
      assert.equal(extrasMod.initOnceEntered, 1);
      assert.equal(extrasMod.loadCalls, 0);

      // 2) Start an async initExtras() that genuinely enters __wbg_init_once and suspends inside __wbg_load.
      const pending = mod.initExtras('http://example.invalid/extras.wasm');
      // While initExtras() is in flight on Node, sync fallback must be blocked.
      assert.throws(() => new mod.ClashSession('early'), /initialization is in progress; await initExtras\(\)/);
      await extrasMod.loadEntered;
      assert.equal(extrasMod.initOnceEntered, 2, 'pending initExtras() must have entered __wbg_init_once');
      assert.equal(extrasMod.loadCalls, 1, 'pending initExtras() must be suspended inside __wbg_load');

      // 3) While pending initExtras() is in flight (dedup path where pending succeeds and never awaits this input),
      //    a rejected promise input (wrapped in { module_or_path }) must still be observed synchronously.
      const dedupWhilePending = mod.initExtras({
        module_or_path: Promise.reject(new Error('dedup rejected input')),
      });

      // 4) Simulate a direct @ifc-lite/wasm/extras caller running initSync() while __wbg_init_once awaits __wbg_load.
      if (syncStartupFails) {
        assert.throws(() => extrasMod.initSync(true), /startup trap/);
        assert.equal(new extrasMod.ClashSession('after trap').instance, undefined);
      }
      const syncInstance = syncStartupFails ? null : extrasMod.initSync();
      extrasMod.releaseLoad();
      await Promise.all([pending, dedupWhilePending]);
      const afterSession = new mod.ClashSession('after');
      assert.equal(extrasMod.finalizeCalls, syncStartupFails ? 2 : 1);
      assert.equal(afterSession.instance.id, syncStartupFails ? 2 : 1);
      assert.equal(afterSession.instance, syncInstance ?? extrasMod.initSync());

      // 5) Once initialized (__extrasMod !== null), a rejected promise input takes the early return path
      //    and must also be observed synchronously without triggering unhandledRejection.
      await mod.initExtras(Promise.reject(new Error('post-init rejected input')));
      await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(unhandled, []);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function createBlobBridgeFixture() {
  const root = mkdtempSync(join(tmpdir(), 'ifc-stitch-blob-'));
  const pkgDir = join(root, 'pkg');
  const extrasDir = join(root, 'pkg-extras');
  mkdirSync(pkgDir, { recursive: true });
  mkdirSync(extrasDir, { recursive: true });
  writeFileSync(
    join(pkgDir, 'ifc-lite.d.ts'),
    `export type InitInput = string | URL | BufferSource;\nexport interface InitOutput {\n  readonly __ifcLiteSetBlobRasterDecoder: (a: number) => void;\n}\nexport class IfcAPI {\n  constructor();\n  free(): void;\n}\n/** Internal blob decoder setter. */\nexport function __ifcLiteSetBlobRasterDecoder(cb?: Function | null): void;\nexport function initSync(): InitOutput;\nexport default function __wbg_init(module_or_path?: InitInput): Promise<InitOutput>;\n`,
  );
  writeFileSync(
    join(pkgDir, 'ifc-lite.js'),
    `let wasm, wasmInstance, wasmModule, hook = null;\nexport function __ifcLiteSetBlobRasterDecoder(cb) { hook = cb; }\nexport class IfcAPI {\n  constructor() { this.__wbg_ptr = 1; }\n  decode(bytes) { return hook ? hook(bytes) : undefined; }\n  free() { this.__wbg_ptr = 0; }\n}\nfunction __wbg_finalize_init(instance, module) {\n    wasmInstance = instance;\n    wasm = instance.exports;\n    wasmModule = module;\n    wasm.__wbindgen_start();\n    return wasm;\n}\nexport function initSync() {\n  return __wbg_finalize_init({ exports: { __wbindgen_start() {} } }, {});\n}\nexport default async function __wbg_init() {\n  return initSync();\n}\n`,
  );
  writeFileSync(
    join(extrasDir, 'ifc-lite-extras.d.ts'),
    `export type InitInput = string | URL | BufferSource;\nexport interface InitOutput {\n  readonly __ifcLiteDecodeBlobRaster: (a: number, b: number) => number;\n}\nexport class IfcAPI {\n  constructor();\n  free(): void;\n}\n/** Internal blob decoder. */\nexport function __ifcLiteDecodeBlobRaster(bytes: Uint8Array): Uint8Array | undefined;\nexport default function __wbg_init(module_or_path?: InitInput): Promise<InitOutput>;\n`,
  );
  writeFileSync(
    join(extrasDir, 'ifc-lite-extras.js'),
    `export class IfcAPI { free() {} }\nexport function __ifcLiteDecodeBlobRaster(bytes) {\n  const out = new Uint8Array(8 + bytes.length);\n  out[0] = 1; out[4] = 1; out.set(bytes, 8);\n  return out;\n}\nexport function initSync() {}\nexport default async function __wbg_init() {}\n`,
  );
  writeFileSync(join(extrasDir, 'ifc-lite-extras_bg.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d]));
  return { root, pkgDir, extrasDir };
}

test('stitcher hides internal blob-raster symbols, wires finalize init, and handles Node + missing-extras fallback', async () => {
  const { root, pkgDir, extrasDir } = createBlobBridgeFixture();
  try {
    runStitchCli(pkgDir, extrasDir);
    const coreDts = readFileSync(join(pkgDir, 'ifc-lite.d.ts'), 'utf8');
    const coreJs = readFileSync(join(pkgDir, 'ifc-lite.js'), 'utf8');
    const extrasDts = readFileSync(join(extrasDir, 'ifc-lite-extras.d.ts'), 'utf8');

    // @source-text-assertion-ok asserts generated stitcher .d.ts output in temp dir omits internal symbol
    assert.equal(coreDts.includes('__ifcLiteSetBlobRasterDecoder'), false);
    // @source-text-assertion-ok asserts generated stitcher .d.ts output in temp dir omits internal symbol
    assert.equal(coreDts.includes('__ifcLiteDecodeBlobRaster'), false);
    // @source-text-assertion-ok asserts generated stitcher .d.ts output in temp dir omits internal symbol
    assert.equal(extrasDts.includes('__ifcLiteDecodeBlobRaster'), false);
    // @source-text-assertion-ok asserts generated stitcher output in temp dir omits forbidden startup signature
    assert.equal(coreJs.includes('ifc-lite-extras_bg'), false);
    assert.deepEqual(compareWasmExports(coreDts, coreJs), { missing: [], extra: [] });

    // 1) Node sync fallback decodes on first call without explicit initExtras().
    const nodeMod = await import(`${pathToFileURL(join(pkgDir, 'ifc-lite.js')).href}?blobnode=${Date.now()}`);
    assert.equal('__ifcLiteSetBlobRasterDecoder' in nodeMod, false);
    assert.equal('__ifcLiteDecodeBlobRaster' in nodeMod, false);
    nodeMod.initSync();
    const api = new nodeMod.IfcAPI();
    assert.deepEqual([...api.decode(Uint8Array.of(9, 8, 7, 6))], [1, 0, 0, 0, 1, 0, 0, 0, 9, 8, 7, 6]);
    api.free();

    // 2) Browser mode without initExtras() returns undefined and warns exactly once.
    const savedGetBuiltin = process.getBuiltinModule;
    const savedWarn = console.warn;
    const warnings = [];
    process.getBuiltinModule = undefined;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
      const browserMod = await import(`${pathToFileURL(join(pkgDir, 'ifc-lite.js')).href}?blobbrowser=${Date.now()}`);
      await browserMod.default();
      const bApi = new browserMod.IfcAPI();
      assert.equal(bApi.decode(Uint8Array.of(1, 2, 3, 4)), undefined);
      assert.equal(bApi.decode(Uint8Array.of(5, 6, 7, 8)), undefined);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /IfcBlobTexture decoder is not initialized/);
      bApi.free();

      // 3) A decode while initExtras() is in flight says so, also exactly once; afterwards it decodes.
      warnings.length = 0;
      const loadingMod = await import(`${pathToFileURL(join(pkgDir, 'ifc-lite.js')).href}?blobloading=${Date.now()}`);
      await loadingMod.default();
      const lApi = new loadingMod.IfcAPI();
      const loading = loadingMod.initExtras(new Uint8Array());
      assert.equal(lApi.decode(Uint8Array.of(1, 2, 3, 4)), undefined);
      assert.equal(lApi.decode(Uint8Array.of(5, 6, 7, 8)), undefined);
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /still loading.*Await initExtras\(\)/);
      await loading;
      assert.deepEqual([...lApi.decode(Uint8Array.of(9, 8, 7, 6))], [1, 0, 0, 0, 1, 0, 0, 0, 9, 8, 7, 6]);
      lApi.free();
    } finally {
      process.getBuiltinModule = savedGetBuiltin;
      console.warn = savedWarn;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
