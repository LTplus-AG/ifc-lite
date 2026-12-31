/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A changed test that is red on the unreverted branch blocks the verdict, even
 * beside a valid witness. PR #15985 (run 52874007043, job 163699457854) was
 * reported OBSERVED: `disk_tests.rs` went 29/29 -> 28/29 on the revert, while
 * `swept_disk_rounding_gaps.rs` already failed 2 of 16 on the PR head.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { measure } from './revert-oracle-measure.mjs';
import { runPlan } from './revert-oracle-run-plan.mjs';
import { parsePlaywrightReport } from './revert-oracle-browser.mjs';
import { buildExecutionLedger, ledgerVerdict } from './revert-oracle-ledger.mjs';
import { printHumanReport } from './revert-oracle-human-report.mjs';
import { parseRunnerOutput } from './revert-oracle-runner-output.mjs';
import { ciExitCode } from './revert-oracle-ci.mjs';
import { BASELINE_BROKEN, OBSERVED } from './revert-oracle.mjs';

const WITNESS = 'rust/geometry/src/processors/swept/disk_tests.rs';
const RED = 'rust/geometry/tests/swept_disk_rounding_gaps.rs';
const RED_ON_HEAD = ['straight_pieces_with_gaps_collapse_cleanly', 'many_gaps_in_a_row_in_tight_bends_stay_full_width'];

/** A cargo run as `runPlan` hands it to the ledger, parsed from cargo's own output format. */
function cargoRun(total, failing) {
  const names = [...failing, ...Array.from({ length: total - failing.length }, (_, i) => `green_${i}`)];
  const lines = names.map((name) => `test ${name} ... ${failing.includes(name) ? 'FAILED' : 'ok'}`);
  const status = failing.length ? 'FAILED' : 'ok';
  const exitCode = failing.length ? 101 : 0;
  const stdout = `running ${total} tests\n${lines.join('\n')}\n\ntest result: ${status}. ${total - failing.length} passed; ${failing.length} failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.10s\n`;
  return { ...parseRunnerOutput({ family: 'cargo', stdout, stderr: '', exitCode, signal: null }), rawExitCode: exitCode, signal: null, attributed: true };
}

const allSkipped = (total) => ({
  ...parseRunnerOutput({ family: 'vitest', stdout: ` Test Files  1 skipped (1)\n      Tests  ${total} skipped (${total})\n`, stderr: '', exitCode: 0, signal: null }),
  rawExitCode: 0, signal: null, attributed: true,
});

const ledgerOf = (rows) => buildExecutionLedger({
  plans: rows.map(([file, , , plan]) => plan ?? { file, key: file, integrationTarget: 'target', runner: { family: 'cargo', bin: 'cargo', args: ['test'] } }),
  baselineResults: rows.map(([, baseline]) => baseline),
  revertedResults: rows.map(([, , reverted]) => reverted),
});

const witness = [WITNESS, cargoRun(29, []), cargoRun(29, ['swept_disk_rounding_gap_paths_are_sound'])];
const red = [RED, cargoRun(16, RED_ON_HEAD), cargoRun(16, [...RED_ON_HEAD, 'green_0'])];

test('#15985: a changed test that is red on the branch blocks a witness in another file, in either order', () => {
  for (const rows of [[witness, red], [red, witness]]) {
    const v = ledgerVerdict(ledgerOf(rows));
    assert.notEqual(v.verdict, OBSERVED);
    assert.equal(v.verdict, BASELINE_BROKEN);
    assert.notEqual(v.exitCode, 0);
    assert.notEqual(ciExitCode(v.verdict), 0);
    for (const name of [RED, ...RED_ON_HEAD, '14 passed, 2 failed']) assert.ok(v.reason.includes(name), `reason must name ${name}: ${v.reason}`);
    assert.ok(!v.reason.includes(WITNESS), 'the green witness is not blamed');
  }
});

test('#15985: every red file is named, and the printed report names the tests', () => {
  const other = ['rust/geometry/tests/other.rs', cargoRun(3, ['other_is_red']), cargoRun(3, [])];
  const v = ledgerVerdict(ledgerOf([witness, red, other]));
  const lines = [];
  printHumanReport({
    ...v, prodPaths: ['p.rs'], testPaths: [WITNESS, RED],
    baseline: { kind: 'assertion-failure' }, revertedRun: { kind: 'assertion-failure' },
  }, 'cargo', false, (line) => lines.push(line));
  const report = lines.join('\n');
  assert.match(report, /BASELINE-BROKEN {2}<-- CHANGED TESTS FAIL ON THIS BRANCH/);
  for (const name of [RED, ...RED_ON_HEAD, other[0], 'other_is_red']) assert.ok(report.includes(name), `report must name ${name}`);
});

test('#4109: an all-skipped changed file does not cancel a witness (live.test.ts on #16010)', () => {
  const live = ['apps/certify-service/test/live.test.ts', allSkipped(7), allSkipped(7)];
  assert.equal(live[1].kind, 'all-skipped');
  for (const rows of [[witness, live], [live, witness]]) {
    const v = ledgerVerdict(ledgerOf(rows));
    assert.equal(v.verdict, OBSERVED);
    assert.equal(v.exitCode, 0);
    assert.equal(v.witness.file, WITNESS);
  }
});

test('failed test names are read from each runner, without suites that only contain a failure', () => {
  const failed = (family, stdout) => parseRunnerOutput({ family, stdout, stderr: '', exitCode: 1, signal: null }).failedTests;
  assert.deepEqual(failed('vitest', [
    '⎯⎯⎯ Failed Tests 1 ⎯⎯⎯', '', ' FAIL  src/a.test.ts > suite > adds', 'AssertionError: expected 1 to be 2',
    ' Test Files  1 failed (1)', '      Tests  1 failed | 2 passed (3)',
  ].join('\n')), ['src/a.test.ts > suite > adds']);
  assert.deepEqual(failed('python', 'FAILED tests/test_a.py::test_adds[a b] - assert 1 == 2\n1 failed, 1 passed in 0.01s\n'), ['tests/test_a.py::test_adds[a b]']);
  assert.deepEqual(failed('python', [
    'FAILED tests/test_a.py::test_adds[a - b] - assert 1 == 2',
    'FAILED tests/test_a.py::test_adds[x[0] - y] - assert [1] == [2 - 1]',
    'FAILED tests/test_a.py::test_adds[a [ - b] - assert 1 == 2',
    'FAILED tests/test_a.py::TestA::test_plain - assert [1] - [2]',
    'FAILED tests/test_a.py::test_bare[a - b]',
    '5 failed, 1 passed in 0.01s', '',
  ].join('\n')), [
    'tests/test_a.py::test_adds[a - b]', 'tests/test_a.py::test_adds[x[0] - y]', 'tests/test_a.py::test_adds[a [ - b]',
    'tests/test_a.py::TestA::test_plain', 'tests/test_a.py::test_bare[a - b]',
  ]);
  assert.deepEqual(failed('node-test', [
    '    not ok 1 - \\#15985 leaf', '      ---', "      failureType: 'testCodeFailure'", '      ...',
    'not ok 1 - suite', '  ---', "  failureType: 'subtestsFailed'", '  ...',
    'not ok 2 - known gap # TODO later', '  ---', "  failureType: 'testCodeFailure'", '  ...',
    '# tests 3', '# pass 0', '# fail 1',
  ].join('\n')), ['#15985 leaf']);
});

/** A package with a stand-in vitest that prints a run the way vitest 5.1.2 does: summary on stdout, failures on stderr. */
function vitestRun(t, { listed, failing, label = '' }) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'revert-oracle-owner-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name, body) => { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), body); };
  const stderr = `\n⎯⎯⎯⎯⎯⎯⎯ Failed Tests ${failing.length} ⎯⎯⎯⎯⎯⎯⎯\n\n${failing.map((name) => ` FAIL  ${label}${name}\nAssertionError: expected 1 to be 2 // Object.is equality\n`).join('\n')}`;
  write('node_modules/vitest/package.json', JSON.stringify({ name: 'vitest', bin: { vitest: 'cli.mjs' } }));
  write('node_modules/vitest/cli.mjs', [
    "if (process.argv[2] === '--version') console.log('vitest/5.1.2');",
    `else if (process.argv[2] === 'list') console.log(${JSON.stringify(listed.join('\n'))});`,
    `else { console.log(' Test Files  1 failed | 1 passed (2)\\n      Tests  ${failing.length} failed | 1 passed (${failing.length + 1})'); console.error(${JSON.stringify(stderr)}); process.exitCode = 1; }`,
  ].join('\n'));
  for (const file of ['src/a.test.ts', 'legacy/src/a.test.ts']) write(file, '');
  const plan = { key: 'test:src/a.test.ts', file: 'src/a.test.ts', files: ['src/a.test.ts'], relFiles: ['src/a.test.ts'], dir, runner: { family: 'vitest', bin: 'vitest', args: ['run', 'src/a.test.ts'] } };
  return { plan, run: runPlan(plan, dir, 'baseline', () => {}) };
}

const BOTH = ['src/a.test.ts', 'legacy/src/a.test.ts'];
const spec = { key: 'playwright:s.spec.ts', file: 's.spec.ts', browser: true, adapter: 'playwright', runner: { family: 'playwright', bin: 'playwright', args: ['test'] } };

test('a failure in an unchanged file that the vitest filter also matched does not block a witness', (t) => {
  for (const label of ['', '|durable| ']) {
    const { plan, run } = vitestRun(t, { listed: BOTH, failing: ['legacy/src/a.test.ts > old > foreign red'], label });
    assert.equal(run.kind, 'assertion-failure');
    assert.equal(run.attributed, false);
    const ledger = buildExecutionLedger({
      plans: [{ file: WITNESS, key: WITNESS, integrationTarget: 'w', runner: { family: 'cargo', bin: 'cargo', args: [] } }, plan], deferred: [spec],
      baselineResults: [witness[1], run], revertedResults: [witness[2], run],
    });
    const v = ledgerVerdict(ledger);
    assert.equal(v.verdict, OBSERVED);
    assert.equal(v.witness.file, WITNESS);
    assert.deepEqual(ledger[1].baseline.failedTests, []);
    assert.match(ledger[2].reason, /already observed the revert/);
  }
});

test('a red changed file blocks although a second file cost the run its attribution, and only its own tests are named', (t) => {
  for (const label of ['', '|durable| ']) {
    const { plan, run } = vitestRun(t, { listed: BOTH, failing: ['legacy/src/a.test.ts > old > foreign red', 'src/a.test.ts > mine > own red'], label });
    assert.equal(run.attributed, false);
    const v = ledgerVerdict(ledgerOf([witness, [plan.file, run, run, plan]]));
    assert.equal(v.verdict, BASELINE_BROKEN);
    assert.ok(v.reason.includes(`src/a.test.ts (1 failed): ${label}src/a.test.ts > mine > own red.`), v.reason);
    assert.ok(!v.reason.includes('foreign red'), v.reason);
  }
});

test('Playwright: a failure counts only in the changed spec', () => {
  const failure = (file, title) => ({ title: file, file, specs: [{ title, file, tests: [{ projectName: 'chromium', status: 'unexpected', results: [{ status: 'failed', errors: [{ message: 'Error: expect(received).toBe(expected)' }] }] }] }] });
  const verdictFor = (...suites) => {
    const run = { ...parsePlaywrightReport({ suites, errors: [] }, { exitCode: 1, signal: null, sameFile: (file) => file === spec.file }), rawExitCode: 1, signal: null, attributed: false };
    assert.equal(run.kind, 'assertion-failure');
    return ledgerVerdict(ledgerOf([witness, [spec.file, run, run, spec]]));
  };
  assert.equal(verdictFor(failure('other-s.spec.ts', 'foreign red')).verdict, OBSERVED);
  const v = verdictFor(failure('other-s.spec.ts', 'foreign red'), failure('s.spec.ts', 'own red'));
  assert.equal(v.verdict, BASELINE_BROKEN);
  assert.match(v.reason, /s\.spec\.ts \(1 failed\): own red\.$/);
});

test('a foreign failure does not skip the changed Playwright spec', (t) => {
  const { plan } = vitestRun(t, { listed: BOTH, failing: ['legacy/src/a.test.ts > old > foreign red'] });
  const logs = [];
  const measured = measure({
    plans: [plan, { ...spec, dir: plan.dir }], root: plan.dir, revert: () => {}, restore: () => {}, assertClean: () => {}, log: (line) => logs.push(line),
  });
  assert.deepEqual(measured.deferred, []);
  assert.ok(logs.some((line) => line.includes('[browser 1/2]')));
});

test('#15985 end to end: real runs name the red test and do not start a browser build', (t) => {
  const context = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  t.after(() => { if (context !== undefined) process.env.NODE_TEST_CONTEXT = context; });
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'revert-oracle-red-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name, body) => writeFileSync(join(dir, name), body);
  const head = "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { value } from './prod.mjs';\n";
  write('prod.mjs', 'export const value = 42;\n');
  write('a.test.mjs', `${head}test('observes value', () => assert.equal(value, 42));\n`);
  write('b.test.mjs', `${head}test('fine', () => assert.ok(value >= 0));\ntest('red on the branch', () => assert.equal(value, 7));\n`);
  const plan = (file) => ({ key: file, file, files: [file], relFiles: [file], dir, runner: { family: 'node-test', bin: 'node', args: ['--test', file] } });
  const logs = [];
  const measured = measure({
    plans: [plan('a.test.mjs'), plan('b.test.mjs'), spec], root: dir,
    revert: () => write('prod.mjs', 'export const value = 0;\n'),
    restore: () => write('prod.mjs', 'export const value = 42;\n'),
    assertClean: () => {}, log: (line) => logs.push(line),
  });
  const ledger = buildExecutionLedger(measured);
  const v = ledgerVerdict(ledger);
  assert.equal(v.verdict, BASELINE_BROKEN);
  assert.match(v.reason, /b\.test\.mjs \(1 passed, 1 failed\): red on the branch/);
  assert.deepEqual(measured.deferred, [spec]);
  assert.equal(ledger.find((entry) => entry.role === 'deferred').reason, 'Playwright spec not run: another changed test already fails before the revert');
  assert.ok(logs.some((line) => line.includes('[browser] not run: a changed non-browser test already fails before the revert')));
});
