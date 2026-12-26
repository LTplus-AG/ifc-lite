/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { measure } from './revert-oracle-measure.mjs';
import { buildExecutionLedger, ledgerVerdict } from './revert-oracle-ledger.mjs';
import { OBSERVED, UNOBSERVED } from './revert-oracle.mjs';

function makeFixture(t, { prodBranch, prodReverted, testA, testB }) {
  const prevNodeTestContext = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  t.after(() => {
    if (prevNodeTestContext === undefined) delete process.env.NODE_TEST_CONTEXT;
    else process.env.NODE_TEST_CONTEXT = prevNodeTestContext;
  });
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'revert-oracle-sc-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const prodPath = join(dir, 'prod.mjs');
  const logPath = join(dir, 'b-runs.log');
  writeFileSync(prodPath, prodBranch);
  writeFileSync(join(dir, 'a.test.mjs'), testA);
  writeFileSync(join(dir, 'b.test.mjs'), testB);
  const planA = {
    key: 'a.test.mjs',
    file: 'a.test.mjs',
    files: ['a.test.mjs'],
    dir,
    relFiles: ['a.test.mjs'],
    features: ['default'],
    runner: { family: 'node-test', bin: 'node', args: ['--test', 'a.test.mjs'] },
  };
  const planB = {
    key: 'b.test.mjs',
    file: 'b.test.mjs',
    files: ['b.test.mjs'],
    dir,
    relFiles: ['b.test.mjs'],
    features: ['csg_manifold_gate'],
    runner: { family: 'node-test', bin: 'node', args: ['--test', 'b.test.mjs'] },
  };
  return {
    dir,
    plans: [planA, planB],
    revert: () => writeFileSync(prodPath, prodReverted),
    restore: () => writeFileSync(prodPath, prodBranch),
    assertClean: () => {},
    readBRuns: () => {
      try {
        return readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).length;
      } catch {
        // swallow-ok: marker file is absent only if planB never ran
        return 0;
      }
    },
  };
}

const LOG_B_RUN = "import { appendFileSync } from 'node:fs';\nappendFileSync('b-runs.log', 'ran\\n');\n";

test('short-circuits remaining reverted plans after first valid assertion witness', (t) => {
  const fx = makeFixture(t, {
    prodBranch: 'export const value = 42;\n',
    prodReverted: 'export const value = 0;\n',
    testA: [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { value } from './prod.mjs';",
      "test('observes value', () => { assert.equal(value, 42); });",
    ].join('\n'),
    testB: [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      LOG_B_RUN,
      "import { value } from './prod.mjs';",
      "test('second plan', () => { assert.equal(value, 42); });",
    ].join('\n'),
  });
  const logs = [];
  const browserPlan = {
    key: 'playwright:tests/e2e/smoke.e2e.spec.ts',
    file: 'tests/e2e/smoke.e2e.spec.ts',
    browser: true,
    adapter: 'playwright',
    runner: { family: 'playwright', bin: 'playwright', args: ['test'] },
  };

  const measured = measure({
    plans: [...fx.plans, browserPlan],
    root: fx.dir,
    revert: fx.revert,
    restore: fx.restore,
    assertClean: fx.assertClean,
    log: (line) => logs.push(line),
  });

  // planB ran in [1/3] baseline only — never re-run in [3/3] reverted.
  assert.equal(fx.readBRuns(), 1);
  assert.equal(measured.plans.length, 1);
  assert.equal(measured.plans[0].file, 'a.test.mjs');
  assert.deepEqual(measured.deferred.map((p) => p.file), ['b.test.mjs', 'tests/e2e/smoke.e2e.spec.ts']);
  assert.ok(logs.some((line) => line.includes('[3/3] short-circuit: a.test.mjs')));

  const ledger = buildExecutionLedger({
    plans: measured.plans,
    deferred: measured.deferred,
    baselineResults: measured.baselineResults,
    revertedResults: measured.revertedResults,
  });
  assert.equal(ledgerVerdict(ledger).verdict, OBSERVED);
  const deferredCheap = ledger.find((e) => e.role === 'deferred' && e.file === 'b.test.mjs');
  const deferredBrowser = ledger.find((e) => e.role === 'deferred' && e.file === 'tests/e2e/smoke.e2e.spec.ts');
  assert.equal(deferredCheap?.runKey, 'b.test.mjs');
  assert.deepEqual(deferredCheap?.features, ['csg_manifold_gate']);
  assert.equal(deferredCheap?.reason, 'reverted run skipped: another changed test already observed the revert');
  assert.equal(deferredBrowser?.reason, 'Playwright spec not run: another changed test already observed the revert');
});

test('does NOT short-circuit when verifyRestored is true', (t) => {
  const fx = makeFixture(t, {
    prodBranch: 'export const value = 42;\n',
    prodReverted: 'export const value = 0;\n',
    testA: [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { value } from './prod.mjs';",
      "test('observes value', () => { assert.equal(value, 42); });",
    ].join('\n'),
    testB: [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      LOG_B_RUN,
      "import { value } from './prod.mjs';",
      "test('second plan', () => { assert.equal(value, 42); });",
    ].join('\n'),
  });

  const measured = measure({
    plans: fx.plans,
    root: fx.dir,
    revert: fx.revert,
    restore: fx.restore,
    assertClean: fx.assertClean,
    verifyRestored: true,
    log: () => {},
  });

  // baseline + reverted + restored = 3 runs of planB
  assert.equal(fx.readBRuns(), 3);
  assert.equal(measured.plans.length, 2);
  assert.equal(measured.deferred.length, 0);
});

test('does NOT short-circuit when any baseline failed', (t) => {
  const fx = makeFixture(t, {
    prodBranch: 'export const value = 42;\n',
    prodReverted: 'export const value = 0;\n',
    testA: [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { value } from './prod.mjs';",
      "test('observes value', () => { assert.equal(value, 42); });",
    ].join('\n'),
    testB: [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      LOG_B_RUN,
      "test('broken baseline', () => { assert.equal(1, 2); });",
    ].join('\n'),
  });

  const measured = measure({
    plans: fx.plans,
    root: fx.dir,
    revert: fx.revert,
    restore: fx.restore,
    assertClean: fx.assertClean,
    log: () => {},
  });

  // planB runs in both baseline and reverted when its baseline failed
  assert.equal(fx.readBRuns(), 2);
  assert.equal(measured.plans.length, 2);
  assert.equal(measured.deferred.length, 0);
});

test('does NOT short-circuit on LOAD_FAILURE or pass; continues to later plan', (t) => {
  // Case 1: planA throws a syntax/import load failure on revert; planB witnesses
  const fxLoad = makeFixture(t, {
    prodBranch: 'export const a = 1; export const b = 2;\n',
    prodReverted: 'export const b = 0;\n', // removes `a` export -> planA load-fails
    testA: [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { a } from './prod.mjs';",
      "test('uses a', () => { assert.equal(a, 1); });",
    ].join('\n'),
    testB: [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      LOG_B_RUN,
      "import { b } from './prod.mjs';",
      "test('observes b', () => { assert.equal(b, 2); });",
    ].join('\n'),
  });

  const mLoad = measure({
    plans: fxLoad.plans,
    root: fxLoad.dir,
    revert: fxLoad.revert,
    restore: fxLoad.restore,
    assertClean: fxLoad.assertClean,
    log: () => {},
  });
  assert.equal(fxLoad.readBRuns(), 2);
  assert.equal(mLoad.deferred.length, 0);
  assert.equal(ledgerVerdict(buildExecutionLedger(mLoad)).verdict, OBSERVED);

  // Case 2: both pass under revert (UNOBSERVED) -> both plans run reverted
  const fxPass = makeFixture(t, {
    prodBranch: 'export const value = 42;\n',
    prodReverted: 'export const value = 42;\n',
    testA: [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { value } from './prod.mjs';",
      "test('a passes', () => { assert.equal(value, 42); });",
    ].join('\n'),
    testB: [
      "import test from 'node:test';",
      "import assert from 'node:assert/strict';",
      LOG_B_RUN,
      "import { value } from './prod.mjs';",
      "test('b passes', () => { assert.equal(value, 42); });",
    ].join('\n'),
  });

  const mPass = measure({
    plans: fxPass.plans,
    root: fxPass.dir,
    revert: fxPass.revert,
    restore: fxPass.restore,
    assertClean: fxPass.assertClean,
    log: () => {},
  });
  assert.equal(fxPass.readBRuns(), 2);
  assert.equal(mPass.deferred.length, 0);
  assert.equal(ledgerVerdict(buildExecutionLedger(mPass)).verdict, UNOBSERVED);
});

test('does NOT short-circuit when plan 1 fails with an unbuildable stale workspace dep (#15203)', (t) => {
  const prevNodeTestContext = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  t.after(() => {
    if (prevNodeTestContext === undefined) delete process.env.NODE_TEST_CONTEXT;
    else process.env.NODE_TEST_CONTEXT = prevNodeTestContext;
  });

  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'revert-oracle-sc-stale-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  mkdirSync(join(dir, 'packages/dep/src'), { recursive: true });
  mkdirSync(join(dir, 'packages/dep/dist'), { recursive: true });
  mkdirSync(join(dir, 'packages/app'), { recursive: true });
  mkdirSync(join(dir, 'node_modules/@fixture'), { recursive: true });
  writeFileSync(join(dir, 'pnpm-workspace.yaml'), "packages:\n  - 'packages/*'\n");
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'root', private: true }));
  // Unbuildable workspace dep (no build script): reverting packages/dep/src/calc.js leaves dist stale -> unassessableGap.
  writeFileSync(join(dir, 'packages/dep/package.json'), JSON.stringify({
    name: '@fixture/dep', version: '1.0.0', type: 'module', main: './dist/index.js',
    exports: { '.': './dist/index.js' }, scripts: { test: 'node --test' },
  }));
  writeFileSync(join(dir, 'packages/dep/src/calc.js'), 'export const depVal = 1;\n');
  writeFileSync(join(dir, 'packages/dep/dist/index.js'), 'export const depVal = 1;\n');
  writeFileSync(join(dir, 'packages/app/package.json'), JSON.stringify({
    name: '@fixture/app', version: '1.0.0', type: 'module',
    dependencies: { '@fixture/dep': 'workspace:*' }, scripts: { test: 'node --test' },
  }));
  symlinkSync(join(dir, 'packages/dep'), join(dir, 'node_modules/@fixture/dep'), 'dir');

  const localProd = join(dir, 'local.mjs');
  const logPath = join(dir, 'b-runs.log');
  writeFileSync(localProd, 'export const localVal = 42;\n');
  writeFileSync(join(dir, 'packages/app/a.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { depVal } from '@fixture/dep';",
    "import { localVal } from '../../local.mjs';",
    "test('touches stale dep and fails local', () => { assert.equal(depVal, 1); assert.equal(localVal, 42); });",
  ].join('\n'));
  writeFileSync(join(dir, 'b.test.mjs'), [
    "import test from 'node:test';",
    "import assert from 'node:assert/strict';",
    LOG_B_RUN,
    "import { localVal } from './local.mjs';",
    "test('clean witness', () => { assert.equal(localVal, 42); });",
  ].join('\n'));

  const measured = measure({
    plans: [
      {
        key: 'packages/app/a.test.mjs',
        file: 'packages/app/a.test.mjs',
        files: ['packages/app/a.test.mjs'],
        dir: join(dir, 'packages/app'),
        relFiles: ['a.test.mjs'],
        runner: { family: 'node-test', bin: 'node', args: ['--test', 'a.test.mjs'] },
      },
      {
        key: 'b.test.mjs',
        file: 'b.test.mjs',
        files: ['b.test.mjs'],
        dir,
        relFiles: ['b.test.mjs'],
        runner: { family: 'node-test', bin: 'node', args: ['--test', 'b.test.mjs'] },
      },
    ],
    root: dir,
    revertedPaths: ['packages/dep/src/calc.js', 'local.mjs'],
    revert: () => {
      writeFileSync(join(dir, 'packages/dep/src/calc.js'), 'export const depVal = 0;\n');
      writeFileSync(localProd, 'export const localVal = 0;\n');
    },
    restore: () => {
      writeFileSync(join(dir, 'packages/dep/src/calc.js'), 'export const depVal = 1;\n');
      writeFileSync(localProd, 'export const localVal = 42;\n');
    },
    assertClean: () => {},
    log: () => {},
  });

  const bRuns = readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean).length;
  // planA loaded the stale dep so it became an extraGap, not a valid witness -> planB MUST run reverted.
  assert.equal(bRuns, 2);
  assert.equal(measured.deferred.length, 0);
  assert.equal(measured.extraGaps.length, 1);
  assert.equal(measured.plans.length, 1);
  assert.equal(measured.plans[0].file, 'b.test.mjs');
  assert.equal(ledgerVerdict(buildExecutionLedger({
    plans: measured.plans,
    gaps: measured.extraGaps,
    deferred: measured.deferred,
    baselineResults: measured.baselineResults,
    revertedResults: measured.revertedResults,
  })).verdict, OBSERVED);
});
