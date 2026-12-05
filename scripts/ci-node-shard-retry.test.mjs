/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Node package shard retry: the timeout classifier (timeout-only, mixed,
 * real failure, and the fail-closed edges), which packages a retry runs, the
 * retry verdict, the CLI end to end with a stand-in for turbo, and the
 * test.yml wiring.
 *
 * The log excerpts are trimmed from real `Node tests (shard 4/4)` queue
 * failures: a vitest 5 timeout in @ifc-lite/queue-bot (job 144139850406) and
 * an assertion failure in @ifc-lite/viewer-embed (job 145471548775).
 *
 * Run: node --test scripts/ci-node-shard-retry.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

// As in ci-shard-retry.test.mjs: under the revert oracle a missing module
// must fail each test on its own assertion, not the whole file at load.
const guarded = (path) => import(path).catch((err) => new Proxy({}, {
  get: (_, key) => (key === 'then' ? undefined : () => assert.fail(`${path} did not load (${err.name})`)),
}));
const { run, nodeRetryCommand, RESERVE_MS } = await guarded('./ci-node-shard-retry.mjs');
const { MAX_RETRY_TIMEOUTS, classifyNodeShardLog, judgeNodeRetry, passedPackages, retryBudgetMs, retryFilters } = await guarded('./lib/node-shard-retry.mjs');
const { shardFilters } = await guarded('./ci-node-test-shards.mjs');

const HERE = dirname(fileURLToPath(import.meta.url));
const WORKFLOW = parse(readFileSync(join(HERE, '..', '.github/workflows/test.yml'), 'utf8'));

// ------------------------------------------------------------ log builders

const banner = (pkg) => [`${pkg}:test`, 'cache bypass, force executing 0844b1c4b0c5f154', '', `> ${pkg}@0.1.0 test /home/runner/work/ifc-lite/ifc-lite/apps/x`, '> vitest run', ''];

const TIMEOUT_ERROR = [
  'TestTimeoutError: Test timed out in 5000ms.',
  'If this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".',
  ' ❯ test/runtime/job-logs.test.ts:171:3',
  '    171|   it(\'keeps the first tail line when the ranged end starts on a line b…',
  '       |   ^',
];
const ASSERTION_ERROR = [
  "AssertionError: expected [ '@ifc-lite/georef-check' ] to deeply equal []",
  ' ❯ src/workspace-deps.test.ts:87:7',
];
const SEP = (i, n) => `⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[${i}/${n}]⎯`;

/**
 * One failed vitest run. `failures`: [{ fails: ['file > suite > test', ...], error: [...] }];
 * `kind` picks the block title.
 */
function vitestRun(pkg, failures, { kind = 'Tests', declared, extra = [] } = {}) {
  const count = declared ?? failures.reduce((n, f) => n + f.fails.length, 0);
  const body = [];
  failures.forEach((f, i) => {
    for (const line of f.fails) body.push('', ` FAIL  ${line}`);
    body.push(...f.error, '', SEP(i + 1, failures.length), '');
  });
  return [
    ...banner(pkg),
    ' ✓ test/runtime/other.test.ts (12 tests) 300ms',
    ' × keeps the first tail line when the ranged end starts on a line boundary 7096ms',
    '',
    `⎯⎯⎯⎯⎯⎯⎯ Failed ${kind} ${count} ⎯⎯⎯⎯⎯⎯⎯`,
    ...body,
    ...extra,
    '',
    ' Test Files  1 failed | 29 passed | 1 skipped (31)',
    `      Tests  ${count} failed | 602 passed | 1 skipped (604)`,
    '   Start at  09:17:50',
    '',
    `##[error]${(failures[0]?.error[0] ?? '')}`,
    '',
    '⎯⎯⎯⎯⎯⎯⎯ Mergify Test Engine ⎯⎯⎯⎯⎯⎯⎯',
    ' ELIFECYCLE  Test failed. See above for more details.',
  ];
}

function turboTail(failed) {
  return [
    ...failed.map((p) => `${p}#test:  ERROR  command (/home/runner/work/ifc-lite/ifc-lite/apps/x) pnpm run test exited (1)`),
    ' ERROR  run failed: command  exited (1)',
    '##[group]@ifc-lite/site-context:test',
    'cache bypass, force executing 3af03e4dd5cd0dbd',
    '##[endgroup]',
    '',
    ' Tasks:    27 successful, 71 total',
    'Cached:    0 cached, 71 total',
    `Failed:    ${failed.map((p) => `${p}#test`).join(', ')}`,
  ];
}

const passingRun = (pkg) => [...banner(pkg), ' Test Files  31 passed (31)', '      Tests  604 passed (604)'];
const QB = '@ifc-lite/queue-bot';
const TIMEOUT = { fails: ['test/runtime/job-logs.test.ts > readJobLog > keeps the first tail line when the ranged end starts on a line boundary'], error: TIMEOUT_ERROR };
const log = (...parts) => parts.flat().join('\n');

// ------------------------------------------------------------ the classifier

test('timeout-only: a single vitest timeout in the one failed task is retried', () => {
  const r = classifyNodeShardLog(log(passingRun('@ifc-lite/brand'), vitestRun(QB, [TIMEOUT]), turboTail([QB])));
  assert.equal(r.timeoutOnly, true, r.reason);
  assert.deepEqual(r.packages, [QB]);
  assert.deepEqual(r.timeouts.map((t) => [t.pkg, t.file, t.title]), [[QB, 'test/runtime/job-logs.test.ts', 'readJobLog > keeps the first tail line when the ranged end starts on a line boundary']]);
  assert.match(r.timeouts[0].error, /Test timed out in 5000ms/);
});

test('timeout-only: a hook timeout (a Failed Suites entry) and an older `Error:` prefix count too', () => {
  const hook = { fails: ['test/a.test.ts > suite'], error: ['Error: Hook timed out in 10000ms.', 'If this is a long-running hook, ...'] };
  const r = classifyNodeShardLog(log(vitestRun(QB, [hook], { kind: 'Suites' }), turboTail([QB])));
  assert.equal(r.timeoutOnly, true, r.reason);
});

test('timeout-only: tests vitest lists under one shared error are each counted', () => {
  const shared = { fails: ['test/a.test.ts > one', 'test/a.test.ts > two'], error: TIMEOUT_ERROR };
  const r = classifyNodeShardLog(log(vitestRun(QB, [shared]), turboTail([QB])));
  assert.equal(r.timeoutOnly, true, r.reason);
  assert.deepEqual(r.timeouts.map((t) => t.title), ['one', 'two']);
});

test('timeout-only: colour codes in the raw log do not hide anything', () => {
  const coloured = log(vitestRun(QB, [TIMEOUT]), turboTail([QB])).replace(/FAIL/g, '\u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m').replace(/Failed:/, '\u001b[31mFailed:\u001b[0m');
  assert.equal(classifyNodeShardLog(coloured).timeoutOnly, true);
});

test('mixed: one timeout and one assertion failure in the same run is NOT retried', () => {
  const real = { fails: ['src/workspace-deps.test.ts:70 > viewer-embed workspace dependencies > declares every dependency'], error: ASSERTION_ERROR };
  const r = classifyNodeShardLog(log(vitestRun(QB, [TIMEOUT, real]), turboTail([QB])));
  assert.equal(r.timeoutOnly, false);
  assert.match(r.reason, /not a timeout/);
  assert.match(r.reason, /AssertionError/);
  // Both failures are still listed for the summary.
  assert.equal(r.timeouts.length, 2);
});

test('mixed: a timeout in one package and an assertion failure in another is NOT retried', () => {
  const real = { fails: ['src/workspace-deps.test.ts > declares'], error: ASSERTION_ERROR };
  const r = classifyNodeShardLog(log(vitestRun(QB, [TIMEOUT]), vitestRun('@ifc-lite/viewer-embed', [real]), turboTail([QB, '@ifc-lite/viewer-embed'])));
  assert.equal(r.timeoutOnly, false);
  assert.match(r.reason, /viewer-embed/);
});

test('real failure: an assertion failure alone is NOT retried', () => {
  const real = { fails: ['src/workspace-deps.test.ts:70 > declares every @ifc-lite/* dependency apps/viewer declares (#5208)'], error: ASSERTION_ERROR };
  const r = classifyNodeShardLog(log(vitestRun('@ifc-lite/viewer-embed', [real]), turboTail(['@ifc-lite/viewer-embed'])));
  assert.equal(r.timeoutOnly, false);
  assert.match(r.reason, /not a timeout/);
});

test('real failure: an assertion whose MESSAGE mentions a timeout is not a timeout', () => {
  const sneaky = { fails: ['test/a.test.ts > reports'], error: ["AssertionError: expected 'Test timed out in 5000ms' to equal 'ok'"] };
  assert.equal(classifyNodeShardLog(log(vitestRun(QB, [sneaky]), turboTail([QB]))).timeoutOnly, false);
});

test('fail closed: an unhandled error next to a timeout is NOT retried', () => {
  const extra = ['⎯⎯⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯⎯⎯', 'Vitest caught 1 unhandled error during the test run.', 'TypeError: x is not a function'];
  const r = classifyNodeShardLog(log(vitestRun(QB, [TIMEOUT], { extra }), turboTail([QB])));
  assert.equal(r.timeoutOnly, false);
  assert.match(r.reason, /unhandled/);
});

test('fail closed: a failed task with no vitest failure summary (node:test, a crash, a build error) is NOT retried', () => {
  const tsxCrash = [...banner('@ifc-lite/sdk'), 'not ok 3 - parses', "  failureType: 'testCodeFailure'", ' ELIFECYCLE  Test failed.'];
  const r = classifyNodeShardLog(log(vitestRun(QB, [TIMEOUT]), tsxCrash, turboTail([QB, '@ifc-lite/sdk'])));
  assert.equal(r.timeoutOnly, false);
  assert.match(r.reason, /outside vitest/);
  const crashOnly = classifyNodeShardLog(log(tsxCrash, turboTail(['@ifc-lite/sdk'])));
  assert.equal(crashOnly.timeoutOnly, false);
});

test('fail closed: more failures declared than listed is NOT retried', () => {
  const r = classifyNodeShardLog(log(vitestRun(QB, [TIMEOUT], { declared: 2 }), turboTail([QB])));
  assert.equal(r.timeoutOnly, false);
  assert.match(r.reason, /declared 2/);
});

test('fail closed: no turbo `Failed: <pkg>#test` line (a test printing `Failed: 0` is not one) is NOT retried', () => {
  const body = log(vitestRun(QB, [TIMEOUT]), ['   Failed: 0']);
  const r = classifyNodeShardLog(body);
  assert.equal(r.timeoutOnly, false);
  assert.match(r.reason, /no failed test task/);
  assert.equal(classifyNodeShardLog('').timeoutOnly, false);
});

test(`fail closed: more than ${MAX_RETRY_TIMEOUTS} timeouts is a hang, NOT retried`, () => {
  const many = Array.from({ length: MAX_RETRY_TIMEOUTS + 1 }, (_, i) => ({ fails: [`test/a.test.ts > t${i}`], error: TIMEOUT_ERROR }));
  const r = classifyNodeShardLog(log(vitestRun(QB, many), turboTail([QB])));
  assert.equal(r.timeoutOnly, false);
  assert.match(r.reason, /hang/);
});

// ------------------------------------------------------------ what a retry runs and when it passes

const summaryOf = (entries) => ({ tasks: entries.map(([pkg, exitCode]) => ({ taskId: `${pkg}#test`, task: 'test', package: pkg, execution: exitCode === undefined ? undefined : { exitCode } })) });

test('the retry runs the shard minus what passed: the failed package and the unreached ones stay in', () => {
  // turbo leaves tasks it never started out of the summary altogether.
  const passed = passedPackages(summaryOf([['@ifc-lite/brand', 0], [QB, 1], ['@ifc-lite/cache', 0]]));
  assert.deepEqual(passed, ['@ifc-lite/brand', '@ifc-lite/cache']);
  const four = retryFilters(shardFilters(4), passed);
  assert.deepEqual(four.slice(-2), ['--filter=!@ifc-lite/brand', '--filter=!@ifc-lite/cache']);
  assert.ok(!four.includes(`--filter=!${QB}`));
  assert.deepEqual(retryFilters(shardFilters(1), ['@ifc-lite/sandbox']), ['--filter=@ifc-lite/mcp', '--filter=@ifc-lite/parser', '--filter=@ifc-lite/sandbox', '--filter=!@ifc-lite/sandbox']);
  assert.equal(passedPackages({ nope: true }), null);
  assert.equal(passedPackages(null), null);
});

test('a retry passes only with exit 0 and a summary in which every failed package ran and passed', () => {
  assert.equal(judgeNodeRetry({ exitCode: 0, summary: summaryOf([[QB, 0]]), failed: [QB] }).passed, true);
  assert.equal(judgeNodeRetry({ exitCode: 1, summary: summaryOf([[QB, 1]]), failed: [QB] }).passed, false);
  assert.match(judgeNodeRetry({ exitCode: null, summary: null, failed: [QB] }).reason, /killed/);
  assert.match(judgeNodeRetry({ exitCode: 0, summary: null, failed: [QB] }).reason, /no readable/);
  assert.match(judgeNodeRetry({ exitCode: 0, summary: summaryOf([['@ifc-lite/brand', 0]]), failed: [QB] }).reason, /did not run and pass/);
});

test('the retry budget is what is left of the job minus the reserve, capped, and unknown without a start', () => {
  const opts = { capMs: 12 * 60_000, reserveMs: 4 * 60_000 };
  const now = 1_000_000_000_000;
  const started = String((now - 10 * 60_000) / 1000);
  assert.equal(retryBudgetMs({ JOB_STARTED_AT: started, JOB_TIMEOUT_MINUTES: '25' }, opts, now), 11 * 60_000);
  assert.equal(retryBudgetMs({ JOB_STARTED_AT: String(now / 1000), JOB_TIMEOUT_MINUTES: '25' }, opts, now), 12 * 60_000);
  assert.equal(retryBudgetMs({ JOB_TIMEOUT_MINUTES: '25' }, opts, now), null);
});

// ------------------------------------------------------------ the CLI

function fixture({ logText, firstSummary }) {
  const root = mkdtempSync(join(tmpdir(), 'node-shard-retry-'));
  mkdirSync(join(root, '.turbo/runs'), { recursive: true });
  if (firstSummary) writeFileSync(join(root, '.turbo/runs/first.json'), JSON.stringify(firstSummary));
  if (logText !== undefined) writeFileSync(join(root, 'attempt1.log'), logText);
  const env = {
    CI_SHARD_RETRY: 'on',
    SHARD: '4',
    LOG_FILE: join(root, 'attempt1.log'),
    REPORT_DIR: join(root, 'report'),
    GITHUB_STEP_SUMMARY: join(root, 'summary.md'),
    JOB_STARTED_AT: String(Math.floor(Date.now() / 1000)),
    JOB_TIMEOUT_MINUTES: '25',
    MERGIFY_TOKEN: 'secret',
  };
  return { root, env, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** A stand-in for `timeout ... turbo`, writing the run summary turbo would. */
function fakeTurbo(root, { exitCode, summary }) {
  const calls = [];
  return {
    calls,
    spawn(cmd, args, opts) {
      calls.push({ cmd, args, env: opts.env });
      if (summary) writeFileSync(join(root, '.turbo/runs/retry.json'), JSON.stringify(summary));
      return { status: exitCode };
    },
  };
}

const quiet = (fn) => {
  const orig = console.log;
  const out = [];
  console.log = (...a) => out.push(a.join(' '));
  try {
    return { code: fn(), out };
  } finally {
    console.log = orig;
  }
};

const TIMEOUT_LOG = log(vitestRun(QB, [TIMEOUT]), turboTail([QB]));
const FIRST = summaryOf([['@ifc-lite/brand', 0], [QB, 1]]);

test('CLI: a timeout-only shard is retried once without the packages that passed, and a pass exits 0 with flaky warnings', (t) => {
  const f = fixture({ logText: TIMEOUT_LOG, firstSummary: FIRST });
  t.after(f.cleanup);
  const turbo = fakeTurbo(f.root, { exitCode: 0, summary: summaryOf([[QB, 0], ['@ifc-lite/cache', 0]]) });
  const { code, out } = quiet(() => run([], f.env, { root: f.root, spawn: turbo.spawn }));
  assert.equal(code, 0);
  assert.equal(turbo.calls.length, 1);
  assert.equal(turbo.calls[0].cmd, 'timeout');
  const args = turbo.calls[0].args;
  assert.ok(args.includes('--summarize'));
  assert.ok(args.includes('--filter=!@ifc-lite/brand'));
  assert.ok(!args.includes(`--filter=!${QB}`));
  assert.equal(turbo.calls[0].env.MERGIFY_TOKEN, 'secret');
  assert.ok(out.some((l) => l.startsWith('::warning title=Timed out (node shard 4), retrying::') && l.includes('job-logs.test.ts')));
  assert.ok(out.some((l) => l.startsWith('::warning title=Flaky test (node shard 4)::')));
  const record = JSON.parse(readFileSync(join(f.env.REPORT_DIR, 'node-retry.json'), 'utf8'));
  assert.equal(record.passed, true);
  assert.match(readFileSync(f.env.GITHUB_STEP_SUMMARY, 'utf8'), /Retried once: \*\*passed\*\*/);  // @source-text-assertion-ok reads the job summary the CLI just wrote, not a source file
});

test('CLI: a retry that fails again exits 1', (t) => {
  const f = fixture({ logText: TIMEOUT_LOG, firstSummary: FIRST });
  t.after(f.cleanup);
  const turbo = fakeTurbo(f.root, { exitCode: 1, summary: summaryOf([[QB, 1]]) });
  const { code } = quiet(() => run([], f.env, { root: f.root, spawn: turbo.spawn }));
  assert.equal(code, 1);
  assert.equal(turbo.calls.length, 1);
});

test('CLI: a real assertion failure exits 1 at once, with no retry, and says why', (t) => {
  const real = { fails: ['src/workspace-deps.test.ts > declares'], error: ASSERTION_ERROR };
  const f = fixture({ logText: log(vitestRun(QB, [TIMEOUT, real]), turboTail([QB])), firstSummary: FIRST });
  t.after(f.cleanup);
  const turbo = fakeTurbo(f.root, { exitCode: 0 });
  const { code } = quiet(() => run([], f.env, { root: f.root, spawn: turbo.spawn }));
  assert.equal(code, 1);
  assert.equal(turbo.calls.length, 0);
  assert.match(readFileSync(f.env.GITHUB_STEP_SUMMARY, 'utf8'), /Not retried: a failure is not a timeout/);  // @source-text-assertion-ok reads the job summary the CLI just wrote, not a source file
});

test('CLI: no retry with the switch off, without a log, without a turbo summary, or without job time left', (t) => {
  const cases = [
    [{ logText: TIMEOUT_LOG, firstSummary: FIRST }, { CI_SHARD_RETRY: '' }],
    [{ firstSummary: FIRST }, {}],
    [{ logText: TIMEOUT_LOG }, {}],
    [{ logText: TIMEOUT_LOG, firstSummary: FIRST }, { JOB_STARTED_AT: String(Math.floor((Date.now() - 25 * 60_000 + RESERVE_MS) / 1000)) }],
  ];
  for (const [setup, override] of cases) {
    const f = fixture(setup);
    t.after(f.cleanup);
    const turbo = fakeTurbo(f.root, { exitCode: 0, summary: summaryOf([[QB, 0]]) });
    const { code } = quiet(() => run([], { ...f.env, ...override }, { root: f.root, spawn: turbo.spawn }));
    assert.equal(code, 1, JSON.stringify(override));
    assert.equal(turbo.calls.length, 0, JSON.stringify(override));
  }
});

test('in `shadow` the retry keeps the Mergify token from the vitest reporter; in `on` it reaches it', () => {
  const env = { MERGIFY_TOKEN: 'secret', PATH: '/bin' };
  assert.equal(nodeRetryCommand({ mode: 'shadow', filters: [], env, budgetMs: 60_000 }).env.MERGIFY_TOKEN, undefined);
  assert.equal(nodeRetryCommand({ mode: 'on', filters: [], env, budgetMs: 60_000 }).env.MERGIFY_TOKEN, 'secret');
  // node:test JUnit goes to its own file; the first attempt's was already uploaded.
  assert.match(nodeRetryCommand({ mode: 'on', filters: [], env, budgetMs: 60_000 }).env.NODE_OPTIONS, /mergify-junit-retry\.xml/);
});

// ------------------------------------------------------------ the wiring

test('node-tests: only `on` lets the package step fail, the retry reads its log, and a guard re-fails it unless the retry passed', () => {
  const job = WORKFLOW.jobs['node-tests'];
  const steps = job.steps;
  const first = steps.find((s) => s.id === 'package_tests');
  // A GitHub Actions expression, compared as written.
  // eslint-disable-next-line no-template-curly-in-string
  assert.equal(first['continue-on-error'], "${{ vars.CI_SHARD_RETRY == 'on' }}");
  const retry = steps.find((s) => s.id === 'package_retry');
  assert.ok(retry, 'retry step exists');
  assert.ok(steps.indexOf(retry) > steps.indexOf(first)); // @source-text-assertion-ok orders steps of the parsed workflow
  assert.equal(retry.if, "(success() || failure()) && steps.package_tests.outcome == 'failure' && (vars.CI_SHARD_RETRY == 'shadow' || vars.CI_SHARD_RETRY == 'on')");
  assert.equal(retry.env.JOB_TIMEOUT_MINUTES, job['timeout-minutes']);
  // eslint-disable-next-line no-template-curly-in-string
  assert.equal(retry.env.LOG_FILE, '${{ runner.temp }}/node-attempt1.log');
  const guard = steps.slice(steps.indexOf(retry) + 1).find((s) => s.name === 'Fail unless the retry passed'); // @source-text-assertion-ok selects a step from the parsed workflow
  assert.ok(guard, 'guard step follows the retry');
  assert.equal(guard.if, "(success() || failure()) && steps.package_tests.outcome == 'failure' && vars.CI_SHARD_RETRY == 'on' && steps.package_retry.outcome != 'success'");
  const start = steps.find((s) => s.name === 'Record the job start for the shard retry');
  assert.ok(steps.indexOf(start) === 0, 'the job start is recorded first'); // @source-text-assertion-ok orders steps of the parsed workflow
});
