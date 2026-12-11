/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** Minimum executed tests when the core column fixture is present (guards silent suite dropouts). */
export const MIN_FULL_CONTRACT_TESTS = 40;

const WASM_BIN_REL = 'packages/wasm/pkg/ifc-lite_bg.wasm';
const WASM_JS_REL = 'packages/wasm/pkg/ifc-lite.js';

/** Preflight both the wasm binary and JS glue before importing build-dependent suites. */
export function checkWasmRuntimePreflight(rootDir, { exists = existsSync } = {}) {
  const wasmBin = join(rootDir, WASM_BIN_REL);
  const wasmJs = join(rootDir, WASM_JS_REL);
  const missing = [];
  if (!exists(wasmBin)) missing.push(WASM_BIN_REL);
  if (!exists(wasmJs)) missing.push(WASM_JS_REL);
  const ready = missing.length === 0;
  return {
    ready,
    wasmBin,
    wasmJs,
    missing,
    message: ready ? '' : '⚠️  wasm runtime missing — run `bash scripts/build-wasm.sh`. Skipping.',
  };
}

/** Whether a fixture is present, warning once (naming what is skipped) when it is not. */
export function fixtureAvailable(path, what, skippedLabel, { exists = existsSync, log = console.log } = {}) {
  if (exists(path)) return true;
  log(`⚠️  ${what} fixture missing — run \`pnpm fixtures\`. ${skippedLabel} will be skipped.`);
  return false;
}

/** Contract runner with async-test awaiting, vacuous-pass floor, and deterministic cleanup. */
export function createContractRunner({ log = console.log, errorLog = console.error } = {}) {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  const pendingAsyncTests = [];

  function skip(name, reason) {
    log(`  \u23ed\ufe0f  SKIP ${name}\n     ${reason}`);
    skipped++;
  }

  function recordPass(name) {
    log(`  ✅ ${name}`);
    passed++;
  }

  function recordFail(name, error) {
    log(`  ❌ ${name}\n     ${error instanceof Error ? error.message : String(error)}`);
    failed++;
  }

  function test(name, fn) {
    try {
      const out = fn();
      if (out && typeof out.then === 'function') {
        const tracked = Promise.resolve(out).then(
          () => recordPass(name),
          (error) => recordFail(name, error),
        );
        pendingAsyncTests.push(tracked);
        return tracked;
      }
      recordPass(name);
    } catch (error) {
      recordFail(name, error);
    }
    return undefined;
  }

  async function drainAndFinish({ api, minExecuted = 0, finish } = {}) {
    let floorViolated = false;
    let freed = false;
    let executed = 0;
    try {
      while (pendingAsyncTests.length > 0) {
        await Promise.all(pendingAsyncTests.splice(0));
      }
      executed = passed + failed;
      if (executed < minExecuted) {
        errorLog(`❌ Contract floor violated: executed ${executed} test(s), expected at least ${minExecuted}`);
        failed++;
        floorViolated = true;
      }
      if (typeof finish === 'function') {
        const freeOnce = () => { if (!freed) { freed = true; api.free(); } };
        const trackedApi = api && typeof api.free === 'function'
          ? new Proxy(api, {
              get: (t, p) => {
                if (p === 'free') return freeOnce;
                const val = Reflect.get(t, p, t);
                return typeof val === 'function' ? val.bind(t) : val;
              },
            })
          : api;
        finish(trackedApi, passed, failed, skipped);
      }
    } finally {
      if (!freed && api && typeof api.free === 'function') {
        freed = true;
        api.free();
      }
    }
    return { passed, failed, skipped, executed, floorViolated, exitCode: failed > 0 ? 1 : 0 };
  }

  return { test, skip, getStats: () => ({ passed, failed, skipped, pending: pendingAsyncTests.length }), drainAndFinish };
}
