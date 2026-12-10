/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classify } from '../rust/geometry/tests/historical_properties/inventory.mjs';
import {
  buildRunEnv,
  classifyLibtest,
  pairVerdict,
  parseCargoMessages,
  readCommittedWitness,
  witnessesFor,
} from '../rust/geometry/tests/historical_properties/replay.mjs';

test('inventory classify maps scoped fix titles and rejects out-of-scope titles', () => {
  assert.deepEqual(
    classify('fix(parser): preserve \\X2\\ unicode escapes in STEP strings'),
    { area: 'parser', class: 'STEP string encoding' },
  );
  assert.deepEqual(
    classify('fix(geometry): handle coplanar CSG boolean subtraction'),
    { area: 'geometry', class: 'Boolean topology and openings' },
  );
  assert.deepEqual(
    classify('fix(core): resolve IFC4X3 schema family header'),
    { area: 'core', class: 'Schema dispatch and attribute layout' },
  );
  assert.deepEqual(
    classify('fix(geometry): handle unusual slab edge case'),
    { area: 'geometry', class: 'Needs patch review' },
  );
  assert.equal(classify('feat(geometry): add new sweep primitive'), undefined);
  assert.equal(classify('fix(viewer): adjust panel padding'), undefined);
});

test('parseCargoMessages parses complete JSON lines and tolerates truncated tail', () => {
  const output = [
    'non-json warning line',
    JSON.stringify({ reason: 'compiler-artifact', target: { name: 'historical_properties' }, executable: '/tmp/bin' }),
    '{"reason":"compiler-message","truncated":',
  ].join('\n');
  assert.deepEqual(parseCargoMessages(output), [
    { reason: 'compiler-artifact', target: { name: 'historical_properties' }, executable: '/tmp/bin' },
  ]);
});

test('classifyLibtest distinguishes passed, caught, and inconclusive outcomes', () => {
  const passed = classifyLibtest({
    status: 0,
    stdout: [
      'running 3 tests',
      'test units::a ... ok',
      'test tokens::b ... ignored',
      'test strings::c ... ok',
      '',
      'test result: ok. 2 passed; 0 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.02s',
    ].join('\r\n'),
    stderr: '',
  });
  assert.equal(passed.verdict, 'passed');
  assert.deepEqual(passed.failedTests, []);
  assert.deepEqual(passed.testNames, ['strings::c', 'units::a']);

  const caught = classifyLibtest({
    status: 101,
    stdout: [
      'running 2 tests',
      'test solid::a ... ok',
      'test solid::b ... FAILED',
      '',
      'failures:',
      '    solid::b',
      '',
      'test result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.05s',
    ].join('\n'),
    stderr: 'custom panic message',
  });
  assert.equal(caught.verdict, 'caught');
  assert.deepEqual(caught.failedTests, ['solid::b']);
  assert.deepEqual(caught.testNames, ['solid::a', 'solid::b']);

  const timedOut = classifyLibtest({
    status: null,
    signal: 'SIGTERM',
    error: Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }),
    stdout: 'test solid::a ... FAILED\ntest result: FAILED. 0 passed; 1 failed; 0 ignored;',
    stderr: '',
  });
  assert.equal(timedOut.verdict, 'inconclusive');

  const empty = classifyLibtest({
    status: 0,
    stdout: 'running 0 tests\ntest result: ok. 0 passed; 0 failed; 0 ignored;',
    stderr: '',
  });
  assert.equal(empty.verdict, 'inconclusive');

  const truncated = classifyLibtest({
    status: 101,
    stdout: 'test solid::a ... FAILED\ntest result: FAILED. 1 passed; 1 failed; 0 ignored;',
    stderr: '',
  });
  assert.equal(truncated.verdict, 'inconclusive');
});

test('witnessesFor resolves all mapped classes, legacy keys, and unmapped classes', () => {
  assert.deepEqual(witnessesFor({ class: 'STEP string encoding' }), ['strings', 'cache_and_units']);
  assert.deepEqual(witnessesFor({ class: 'STEP token boundaries' }), ['tokens', 'strings']);
  assert.deepEqual(witnessesFor({ class: 'Attribute value decoding' }), ['attributes', 'cache_and_units']);
  assert.deepEqual(witnessesFor({ class: 'Schema dispatch and attribute layout' }), ['schema']);
  assert.deepEqual(witnessesFor({ classification: 'Project units' }), ['units', 'cache_and_units']);
  assert.deepEqual(
    witnessesFor({ class: 'Placement composition and coordinate frames' }),
    ['mapped', 'placement', 'crs', 'surfaces'],
  );
  assert.deepEqual(witnessesFor({ class: 'Profile and surface tessellation' }), ['solid', 'surfaces']);
  assert.deepEqual(witnessesFor({ class: 'Mesh normals and winding' }), ['solid', 'surfaces', 'cache_and_units']);
  assert.deepEqual(witnessesFor({ class: 'Mesh indexing and upload' }), ['solid']);
  assert.deepEqual(witnessesFor({ class: 'Representation traversal' }), ['mapped']);
  assert.deepEqual(witnessesFor({ class: 'Boolean topology and openings' }), ['solid', 'voids', 'clipping']);
  assert.deepEqual(witnessesFor({ class: 'Needs patch review' }), []);
  assert.deepEqual(witnessesFor({}), []);
});

test('pairVerdict scores per-test flips while tolerating unrelated later-bug failures', () => {
  const fixedOk = { verdict: 'passed', testNames: ['a', 'b'], failedTests: [] };
  assert.equal(pairVerdict(fixedOk, { verdict: 'caught', testNames: ['a', 'b'], failedTests: ['b'] }), 'caught');
  assert.equal(pairVerdict(fixedOk, { verdict: 'passed', testNames: ['a', 'b'], failedTests: [] }), 'passed');
  assert.equal(pairVerdict(fixedOk, { verdict: 'caught', testNames: ['a'], failedTests: ['a'] }), 'inconclusive');
  assert.equal(pairVerdict(fixedOk, undefined), 'inconclusive');
  // Test `a` fails on both sides (for a later fix), while test `b` flips from fail -> pass on this pair.
  assert.equal(
    pairVerdict(
      { verdict: 'caught', testNames: ['a', 'b'], failedTests: ['a'] },
      { verdict: 'caught', testNames: ['a', 'b'], failedTests: ['a', 'b'] },
    ),
    'caught',
  );
  // Test `a` fails on both sides and every test passing on landed also passed on parent -> missed (`passed`).
  assert.equal(
    pairVerdict(
      { verdict: 'caught', testNames: ['a', 'b'], failedTests: ['a'] },
      { verdict: 'caught', testNames: ['a', 'b'], failedTests: ['a'] },
    ),
    'passed',
  );
  // Zero tests passed on landed -> inconclusive.
  assert.equal(
    pairVerdict(
      { verdict: 'caught', testNames: ['a'], failedTests: ['a'] },
      { verdict: 'caught', testNames: ['a'], failedTests: ['a'] },
    ),
    'inconclusive',
  );
  // Regression introduced on landed (test fails on landed, passes on parent) is never caught.
  assert.equal(
    pairVerdict(
      { verdict: 'caught', testNames: ['a', 'b'], failedTests: ['a'] },
      { verdict: 'passed', testNames: ['a', 'b'], failedTests: [] },
    ),
    'passed',
  );
  // Malformed or inconsistent failedTests/testNames/verdict fields must return inconclusive, never throw or false-positive.
  assert.equal(
    pairVerdict(
      { verdict: 'passed', testNames: ['a'], failedTests: {} },
      { verdict: 'caught', testNames: ['a'], failedTests: ['a'] },
    ),
    'inconclusive',
  );
  assert.equal(
    pairVerdict(
      { verdict: 'passed', testNames: ['a'], failedTests: 123 },
      { verdict: 'caught', testNames: ['a'], failedTests: ['a'] },
    ),
    'inconclusive',
  );
  assert.equal(
    pairVerdict(
      { verdict: 'passed', testNames: ['a'], failedTests: ['a'] },
      { verdict: 'caught', testNames: ['a'], failedTests: ['a'] },
    ),
    'inconclusive',
  );
  assert.equal(
    pairVerdict(
      { verdict: 'caught', testNames: ['a'], failedTests: ['bogus'] },
      { verdict: 'caught', testNames: ['a'], failedTests: ['a'] },
    ),
    'inconclusive',
  );
  assert.equal(
    pairVerdict(
      { verdict: 'inconclusive', testNames: ['a'], failedTests: [] },
      { verdict: 'caught', testNames: ['a'], failedTests: ['a'] },
    ),
    'inconclusive',
  );
  assert.equal(
    pairVerdict(
      { verdict: 'passed', testNames: ['a', 'a'], failedTests: [] },
      { verdict: 'caught', testNames: ['a', 'a'], failedTests: ['a'] },
    ),
    'inconclusive',
  );
  assert.equal(
    pairVerdict(
      { verdict: 'caught', testNames: ['a', 'b'], failedTests: ['a', 'a'] },
      { verdict: 'caught', testNames: ['a', 'b'], failedTests: ['a', 'b'] },
    ),
    'inconclusive',
  );
  assert.equal(pairVerdict({ verdict: 'caught', testNames: ['a'] }, { verdict: 'caught', testNames: ['a'] }), 'inconclusive');
  assert.equal(pairVerdict({ verdict: 'passed', testNames: [] }, { verdict: 'passed', testNames: [] }), 'inconclusive');
});

test('buildRunEnv strips inherited PROPTEST_* vars and preserves CI seed for historical_properties', () => {
  const dirty = {
    PATH: '/usr/bin',
    PROPTEST_RNG_SEED: '12345',
    PROPTEST_CASES: '9999',
    PROPTEST_MAX_SHRINK_ITERS: '1',
    IFC_PROPERTIES_DEEP: '1',
  };

  const propEnv = buildRunEnv(dirty, 'historical_properties');
  assert.equal(propEnv.PATH, '/usr/bin');
  assert.equal(propEnv.IFC_PROPERTIES_DEEP, '0');
  assert.equal(propEnv.PROPTEST_DISABLE_FAILURE_PERSISTENCE, '1');
  assert.equal(propEnv.PROPTEST_RNG_SEED, undefined);
  assert.equal(propEnv.PROPTEST_CASES, undefined);
  assert.equal(propEnv.PROPTEST_MAX_SHRINK_ITERS, undefined);
  assert.equal(propEnv.CARGO_BUILD_JOBS, '4');

  const baselineEnv = buildRunEnv(dirty, 'csg_property_test');
  assert.equal(baselineEnv.PROPTEST_RNG_SEED, '532742915');
  assert.equal(baselineEnv.PROPTEST_CASES, undefined);
  assert.equal(baselineEnv.PROPTEST_DISABLE_FAILURE_PERSISTENCE, '1');
});

test('readCommittedWitness reads committed bytes rather than dirty working-tree edits', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ifc-witness-read-'));
  try {
    const runGit = (...args) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
    runGit('init', '--quiet');
    runGit('config', 'user.email', 'test@example.com');
    runGit('config', 'user.name', 'Test');
    writeFileSync(join(dir, 'witness.rs'), 'const COMMITTED: u32 = 1;\n');
    runGit('add', 'witness.rs');
    runGit('commit', '--quiet', '-m', 'initial');
    const head = runGit('rev-parse', 'HEAD').toString('utf8').trim();
    writeFileSync(join(dir, 'witness.rs'), 'const DIRTY: u32 = 2;\n');

    const bytes = readCommittedWitness(dir, head, 'witness.rs').toString('utf8');
    assert.equal(bytes, 'const COMMITTED: u32 = 1;\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
