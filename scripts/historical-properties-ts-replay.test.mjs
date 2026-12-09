/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildTsRunEnv,
  classifyNodeTestTap,
  classifyVitestJson,
  extractPrNumber,
  isTsProductionPath,
  stratifyRecords,
  targetPackagesForPaths,
} from './historical-properties-ts-replay.mjs';

test('isTsProductionPath accepts only non-test non-generated TS source paths', () => {
  assert.equal(isTsProductionPath('packages/parser/src/source-header.ts'), true);
  assert.equal(isTsProductionPath('packages/parser/src/parser.worker.ts'), true);
  assert.equal(isTsProductionPath('packages/export/src/step-exporter.ts'), true);
  assert.equal(isTsProductionPath('packages/encoding/src/guid.ts'), true);
  assert.equal(isTsProductionPath('packages/ifcx/src/path-resolver.ts'), true);
  assert.equal(isTsProductionPath('packages/data/src/data-store.ts'), true);
  assert.equal(isTsProductionPath('packages/parser/src/../outside.ts'), false);
  assert.equal(isTsProductionPath('packages/parser/src/source-header.test.ts'), false);
  assert.equal(isTsProductionPath('packages/export/src/generated/ifc2x3-typed-properties.ts'), false);
  assert.equal(isTsProductionPath('packages/export/src/__fixtures__/foo.ts'), false);
  assert.equal(isTsProductionPath('apps/viewer/src/App.tsx'), false);
});

test('extractPrNumber takes the trailing PR reference from a commit subject', () => {
  assert.equal(extractPrNumber('fix(export): keep GlobalIds (#12656) (#12681)'), 12681);
  assert.equal(extractPrNumber('fix(parser): name IFC2X3 records (#13119)'), 13119);
  assert.equal(extractPrNumber('fix(ifcx): keep fragment paths compatible'), 0);
});

test('targetPackagesForPaths maps data changes to parser and export', () => {
  assert.deepEqual(targetPackagesForPaths(['packages/data/src/data-store.ts']), ['export', 'parser']);
  assert.deepEqual(targetPackagesForPaths(['packages/encoding/src/guid.ts']), ['encoding']);
  assert.deepEqual(
    targetPackagesForPaths(['packages/ifcx/src/bake.ts', 'packages/export/src/ifc5-material.ts']),
    ['export', 'ifcx'],
  );
});

test('stratifyRecords interleaves package/class strata deterministically', () => {
  const input = [
    { id: '1', pkgs: ['export'], class: 'A' },
    { id: '2', pkgs: ['export'], class: 'A' },
    { id: '3', pkgs: ['parser'], class: 'B' },
    { id: '4', pkgs: ['ifcx'], class: 'C' },
  ];
  assert.deepEqual(
    stratifyRecords(input).map((r) => r.id),
    ['1', '3', '4', '2'],
  );
});

test('buildTsRunEnv pins deep mode off for deterministic default replay', () => {
  const env = buildTsRunEnv({ PATH: '/usr/bin', IFC_PROPERTIES_DEEP: '1' });
  assert.equal(env.IFC_PROPERTIES_DEEP, '0');
  assert.equal(env.CI, 'true');
  assert.equal(env.NODE_ENV, 'test');
});

test('classifyVitestJson distinguishes passed, caught, and load-error inconclusive', () => {
  const okJson = JSON.stringify({
    testResults: [{
      status: 'passed',
      assertionResults: [{ fullName: 'prop A', status: 'passed' }],
    }],
  });
  assert.equal(classifyVitestJson({ status: 0 }, okJson).verdict, 'passed');

  const caughtJson = JSON.stringify({
    testResults: [{
      status: 'failed',
      assertionResults: [
        { fullName: 'prop A', status: 'passed' },
        { fullName: 'prop B', status: 'failed' },
      ],
    }],
  });
  const caught = classifyVitestJson({ status: 1 }, caughtJson);
  assert.equal(caught.verdict, 'caught');
  assert.deepEqual(caught.failedTests, ['prop B']);

  const loadFailJson = JSON.stringify({
    testResults: [{ status: 'failed', assertionResults: [] }],
  });
  assert.equal(classifyVitestJson({ status: 1 }, loadFailJson).verdict, 'inconclusive');
  assert.equal(classifyVitestJson({ status: 1 }, okJson).verdict, 'inconclusive');
  assert.equal(classifyVitestJson({ status: 1 }, 'not json').verdict, 'inconclusive');
});

test('classifyNodeTestTap parses TAP output strictly', () => {
  const okTap = 'TAP version 13\nok 1 - alpha\n# tests 1\n# pass 1\n# fail 0\n';
  assert.equal(classifyNodeTestTap({ status: 0, stdout: okTap }).verdict, 'passed');

  const failTap = 'TAP version 13\nok 1 - alpha\nnot ok 2 - beta\n# tests 2\n# pass 1\n# fail 1\n';
  const caught = classifyNodeTestTap({ status: 1, stdout: failTap });
  assert.equal(caught.verdict, 'caught');
  assert.deepEqual(caught.failedTests, ['beta']);

  const cancelledTap = 'TAP version 13\nok 1 - alpha\n# tests 2\n# pass 1\n# fail 0\n# cancelled 1\n';
  assert.equal(classifyNodeTestTap({ status: 1, stdout: cancelledTap }).verdict, 'inconclusive');
  assert.equal(classifyNodeTestTap({ status: 1, stdout: 'SyntaxError: boom' }).verdict, 'inconclusive');
});
