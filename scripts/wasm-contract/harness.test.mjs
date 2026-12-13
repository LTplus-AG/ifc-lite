/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MIN_FULL_CONTRACT_TESTS,
  checkWasmRuntimePreflight,
  createContractRunner,
  fixtureAvailable,
} from './harness.mjs';

function withTempRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), 'wasm-contract-harness-'));
  try {
    return fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('wasm-contract harness', () => {
  it('preflight requires BOTH the wasm binary and generated JS glue', () => {
    withTempRoot((root) => {
      const pkgDir = join(root, 'packages/wasm/pkg');
      mkdirSync(pkgDir, { recursive: true });

      const bothMissing = checkWasmRuntimePreflight(root);
      assert.equal(bothMissing.ready, false);
      assert.equal(bothMissing.missing.length, 2);
      assert.match(bothMissing.message, /build-wasm\.sh/);

      writeFileSync(join(pkgDir, 'ifc-lite_bg.wasm'), new Uint8Array([0, 97, 115, 109]));
      assert.deepEqual(checkWasmRuntimePreflight(root).missing, ['packages/wasm/pkg/ifc-lite.js']);

      rmSync(join(pkgDir, 'ifc-lite_bg.wasm'));
      writeFileSync(join(pkgDir, 'ifc-lite.js'), 'export {};\n');
      assert.deepEqual(checkWasmRuntimePreflight(root).missing, ['packages/wasm/pkg/ifc-lite_bg.wasm']);

      writeFileSync(join(pkgDir, 'ifc-lite_bg.wasm'), new Uint8Array([0, 97, 115, 109]));
      const ready = checkWasmRuntimePreflight(root);
      assert.equal(ready.ready, true);
      assert.deepEqual(ready.missing, []);
    });
  });

  it('awaits unawaited async tests (including nested registrations) before finishing', async () => {
    const logs = [];
    const runner = createContractRunner({ log: (line) => logs.push(line), errorLog: () => {} });
    const events = [];

    runner.test('sync pass', () => { events.push('sync'); });
    runner.test('async pass with nested async test', async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      events.push('async-outer');
      runner.test('nested async fail', async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        events.push('async-inner');
        throw new Error('async boom');
      });
    });
    runner.skip('optional fixture', 'fixture absent');

    let finishSnapshot = null;
    const result = await runner.drainAndFinish({
      api: { free() { events.push('free'); } },
      minExecuted: 3,
      finish(api, passed, failed, skipped) {
        events.push('finish');
        finishSnapshot = { passed, failed, skipped };
        api.free();
      },
    });

    assert.deepEqual(events, ['sync', 'async-outer', 'async-inner', 'finish', 'free']);
    assert.deepEqual(finishSnapshot, { passed: 2, failed: 1, skipped: 1 });
    assert.equal(result.executed, 3);
    assert.equal(result.floorViolated, false);
    assert.equal(result.exitCode, 1);
    assert.ok(logs.some((line) => line.includes('async boom')));
  });

  it('fails closed when executed tests fall below the vacuous-pass floor', async () => {
    const errors = [];
    const underRunner = createContractRunner({ log: () => {}, errorLog: (line) => errors.push(line) });
    for (let i = 0; i < MIN_FULL_CONTRACT_TESTS - 1; i++) underRunner.test(`case ${i}`, () => {});
    const under = await underRunner.drainAndFinish({ api: { free() {} }, minExecuted: MIN_FULL_CONTRACT_TESTS });
    assert.equal(under.executed, MIN_FULL_CONTRACT_TESTS - 1);
    assert.equal(under.floorViolated, true);
    assert.equal(under.failed, 1);
    assert.equal(under.exitCode, 1);
    assert.ok(errors.some((line) => line.includes('Contract floor violated')));

    const atFloorRunner = createContractRunner({ log: () => {}, errorLog: () => {} });
    for (let i = 0; i < MIN_FULL_CONTRACT_TESTS; i++) atFloorRunner.test(`case ${i}`, () => {});
    const atFloor = await atFloorRunner.drainAndFinish({ api: { free() {} }, minExecuted: MIN_FULL_CONTRACT_TESTS });
    assert.equal(atFloor.floorViolated, false);
    assert.equal(atFloor.exitCode, 0);
  });

  it('frees the API handle in finally even if finish throws or omits api.free()', async () => {
    const runner = createContractRunner({ log: () => {}, errorLog: () => {} });
    let freed = 0;
    await assert.rejects(
      () => runner.drainAndFinish({
        api: { free() { freed++; } },
        minExecuted: 0,
        finish() { throw new Error('summary write failed'); },
      }),
      /summary write failed/,
    );
    assert.equal(freed, 1, 'finally must release api handle when finish fails');

    let noopFreed = 0;
    await runner.drainAndFinish({
      api: { free() { noopFreed++; } },
      minExecuted: 0,
      finish() {},
    });
    assert.equal(noopFreed, 1, 'finally must release api handle when finish omits api.free()');
  });

  it('fixtureAvailable reports presence and warns once when missing', () => {
    const warnings = [];
    assert.equal(fixtureAvailable('/present.ifc', 'georef', 'Georef tests', { exists: () => true, log: (l) => warnings.push(l) }), true);
    assert.equal(warnings.length, 0);
    assert.equal(fixtureAvailable('/missing.ifc', 'georef', 'Georef tests', { exists: () => false, log: (l) => warnings.push(l) }), false);
    assert.match(warnings[0], /georef fixture missing/);
  });
});
