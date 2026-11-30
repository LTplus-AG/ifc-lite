#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Covers `verifyAll` (#3181): the crates.io half of the release must be
 * checked independently of npm — the v6.0.0 incident this issue names had
 * npm 100% complete and 4 of 7 crates missing, and `verify-npm-publish.js`
 * had no way to see that. Simulates a stubbed registry (no real network
 * call), first with a partial publish (must FAIL), then with a complete one
 * (must PASS).
 *
 * Run: node --test scripts/verify-crates-publish.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyAll, parseArgs, runMain, planCratesVerification } from './verify-crates-publish.js';
import { CRATES } from './lib/crates-io.mjs';

// Imported, never hand-copied: a hand-written list is the exact drift the
// shared module exists to prevent — add an eighth crate and a copy would
// still assert on seven and pass.
const ALL_CRATES = CRATES.map((name) => ({ name, version: '6.0.0' }));
const SEVEN_CRATES = ALL_CRATES;

test('the crate list under test is the shipped one', () => {
  assert.ok(CRATES.length >= 7, `expected at least the seven released crates, got ${CRATES.length}`);
  assert.equal(new Set(CRATES).size, CRATES.length, 'CRATES must not contain duplicates');
});

test('verifyAll FAILS (reports the missing crates) on the exact v6.0.0 partial-publish shape', async () => {
  // Reproduces the incident from #3180/#3181: 3 of 7 crates reached
  // crates.io, 4 did not.
  const onRegistry = new Set(['ifc-lite-core', 'ifc-lite-geometry', 'ifc-lite-clash']);
  const checkFn = async (name, version) => onRegistry.has(name) && version === '6.0.0';

  const failed = await verifyAll(SEVEN_CRATES, { retries: 1, delay: 0, checkFn, sleepFn: async () => {} });

  // Derived from CRATES, not hand-listed: an eighth crate must widen this
  // expectation automatically instead of leaving the test asserting on seven.
  assert.deepEqual(
    failed.map((f) => f.name).sort(),
    CRATES.filter((name) => !onRegistry.has(name)).sort()
  );
});

test('verifyAll PASSES with an empty failure list once every crate is on the registry', async () => {
  const onRegistry = new Set(SEVEN_CRATES.map((c) => c.name));
  const checkFn = async (name, version) => onRegistry.has(name) && version === '6.0.0';

  const failed = await verifyAll(SEVEN_CRATES, { retries: 1, delay: 0, checkFn, sleepFn: async () => {} });

  assert.deepEqual(failed, []);
});

test('verifyAll retries a not-yet-propagated crate before giving up', async () => {
  let calls = 0;
  const checkFn = async () => {
    calls++;
    return calls >= 3; // shows up on the 3rd check
  };
  const sleeps = [];
  const failed = await verifyAll([{ name: 'ifc-lite-core', version: '6.0.0' }], {
    retries: 5,
    delay: 10,
    checkFn,
    sleepFn: async (ms) => sleeps.push(ms),
  });

  assert.deepEqual(failed, []);
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [10, 10]);
});

// ── main(), parseArgs and the exit code ─────────────────────────────────────
//
// Everything below covers what the CI step named "Check the crates.io publish
// verifier catches a partial publish" previously did NOT: the pure `verifyAll`
// was unit-tested, but `main()`, `parseArgs` and the exit code were not — so
// `if (failed.length > 0)` → `if (false)` survived the whole suite while a
// partial publish exited 0.

test('runMain exits 1 — not 0 — when a crate is missing', async () => {
  const onRegistry = new Set(['ifc-lite-core', 'ifc-lite-geometry', 'ifc-lite-clash']);
  const code = await runMain({
    argv: ['--retries', '1', '--delay', '0'],
    version: '6.0.0',
    checkFn: async (name) => onRegistry.has(name),
    sleepFn: async () => {},
    log: () => {},
    logError: () => {},
  });
  assert.equal(code, 1, 'a partial publish must be a non-zero exit — this is the whole purpose of the script');
});

test('runMain exits 0 on a fully published release', async () => {
  const code = await runMain({
    argv: [],
    version: '6.0.0',
    checkFn: async () => true,
    sleepFn: async () => {},
    log: () => {},
    logError: () => {},
  });
  assert.equal(code, 0);
});

test('runMain exits 2 rather than 0 when there are no crates to verify', async () => {
  // Absence must not read as success: exiting 0 having made zero registry
  // calls would report a release as verified having checked nothing.
  // `scripts/verify-npm-publish.js` uses the same code for the same reason.
  const errors = [];
  let called = 0;
  const code = await runMain({
    argv: [],
    crates: [],
    version: '6.0.0',
    checkFn: async () => {
      called++;
      return true;
    },
    log: () => {},
    logError: (line) => errors.push(line),
  });
  assert.equal(code, 2);
  assert.equal(called, 0, 'nothing should have been checked');
  assert.match(errors.join('\n'), /nothing was verified/);
});

test('runMain exits 2 on an invalid --retries / --delay instead of silently mis-running', async () => {
  for (const argv of [['--retries', 'abc'], ['--delay', 'abc'], ['--retries'], ['--wat', '1']]) {
    let called = 0;
    const code = await runMain({
      argv,
      version: '6.0.0',
      checkFn: async () => {
        called++;
        return true;
      },
      log: () => {},
      logError: () => {},
    });
    assert.equal(code, 2, `expected ${JSON.stringify(argv)} to be rejected`);
    assert.equal(called, 0, `expected ${JSON.stringify(argv)} to abort before touching the registry`);
  }
});

test('parseArgs accepts valid values and rejects every silent-misconfiguration shape', () => {
  assert.deepEqual(parseArgs([]), { retries: 3, delay: 5000, budget: Infinity });
  assert.deepEqual(parseArgs(['--retries', '12', '--delay', '20000']), { retries: 12, delay: 20000, budget: Infinity });
  assert.deepEqual(parseArgs(['--budget', '600000']), { retries: 3, delay: 5000, budget: 600000 });
  assert.throws(() => parseArgs(['--budget', '10m']), /--budget expects a non-negative integer/);
  assert.throws(() => parseArgs(['--budget', '0']), /--budget must be greater than 0 ms/);
  assert.throws(() => parseArgs(['--budget']), /--budget requires a value/);
  assert.throws(() => parseArgs(['--delay', '-1']), /--delay expects a non-negative integer/);

  // NaN: the loop `attempt <= NaN` never runs, so EVERY crate is reported
  // missing — fail-closed, but pointing at crates.io instead of the typo.
  assert.throws(() => parseArgs(['--retries', 'abc']), /--retries expects a non-negative integer/);
  // NaN: `setTimeout(fn, NaN)` fires immediately, so the retry budget the
  // flag exists to set silently evaporates.
  assert.throws(() => parseArgs(['--delay', 'abc']), /--delay expects a non-negative integer/);
  // Trailing flag: silently ignored by an `argv[i + 1]` truthiness test.
  assert.throws(() => parseArgs(['--delay', '10', '--retries']), /--retries requires a value/);
  assert.throws(() => parseArgs(['--retries', '0']), /at least 1/);
  assert.throws(() => parseArgs(['--retries', '3abc']), /non-negative integer/);
  assert.throws(() => parseArgs(['--typo', '3']), /Unknown argument: --typo/);
});

test('verifyAll survives a throwing checkFn: it retries, and a recovery still verifies', async () => {
  // The retry loop exists for propagation delay. Before this, the first
  // transient error propagated out of verifyAll and surfaced as
  // `Unexpected error:` — reading as a bug in the script, not a blip.
  let calls = 0;
  const checkFn = async () => {
    calls++;
    if (calls < 3) throw new Error('crates.io returned 503 for ifc-lite-core@6.0.0');
    return true;
  };
  const failed = await verifyAll([{ name: 'ifc-lite-core', version: '6.0.0' }], {
    retries: 5,
    delay: 10,
    checkFn,
    sleepFn: async () => {},
  });
  assert.deepEqual(failed, []);
  assert.equal(calls, 3);
});

test('verifyAll fails closed, naming the registry error, when every attempt throws', async () => {
  const checkFn = async () => {
    throw new Error('crates.io returned 503 for ifc-lite-wasm@6.0.0');
  };
  const failed = await verifyAll([{ name: 'ifc-lite-wasm', version: '6.0.0' }], {
    retries: 3,
    delay: 0,
    checkFn,
    sleepFn: async () => {},
  });
  assert.equal(failed.length, 1, 'an unverifiable crate must NOT be reported as verified');
  assert.match(failed[0].error, /503/);
});

test('runMain exits 1 when the registry is unreachable throughout', async () => {
  const code = await runMain({
    argv: ['--retries', '2', '--delay', '0'],
    version: '6.0.0',
    checkFn: async () => {
      throw new Error('fetch failed');
    },
    sleepFn: async () => {},
    log: () => {},
    logError: () => {},
  });
  assert.equal(code, 1, 'an outage must not be reported as a verified release');
});

// ── Fail fast and the shared deadline (review r4735927928) ─────────────────
//
// Under `!cancelled()` this job also runs after a FAILED release, and it used
// to walk every crate through its own 12 x 20 s, in turn, while the Release run
// held its `queue: max` concurrency group.

const quiet = { log: () => {}, logError: () => {} };

test('fail fast: a failed crates.io half asks each crate ONCE, reports it, never sleeps, exits 1', async () => {
  const calls = [];
  const lines = [];
  let slept = 0;
  const code = await runMain({
    argv: ['--retries', '12', '--delay', '20000'],
    version: '6.0.0',
    env: { CRATES_PUBLISH_RESULT: JSON.stringify({ schema: 1, exitCode: 1, stage: 'publish' }), PUBLISH_OUTCOME: 'failure' },
    checkFn: async (name) => {
      calls.push(name);
      return name === 'ifc-lite-core';
    },
    sleepFn: async () => {
      slept++;
    },
    log: (l) => lines.push(l),
    logError: () => {},
  });
  assert.equal(code, 1);
  assert.deepEqual(calls, CRATES, 'every crate asked about exactly once, in order');
  assert.equal(slept, 0, 'no polling');
  const out = lines.join('\n');
  assert.match(out, /::error title=Verify crates\.io publish::the crates\.io half of the release failed \(release:crates exit 1\)/);
  assert.match(out, new RegExp(`1 crate\\(s\\) on crates\\.io, ${CRATES.length - 1} missing`));
  assert.match(out, /✅ {2}ifc-lite-core@6\.0\.0/);
});

test('fail fast: a failed crates.io half exits 1 even when every crate is already on the registry', async () => {
  const code = await runMain({
    argv: [],
    version: '6.0.0',
    env: { CRATES_PUBLISH_RESULT: JSON.stringify({ schema: 1, exitCode: 1, stage: 'precondition' }) },
    checkFn: async () => true,
    sleepFn: async () => {},
    ...quiet,
  });
  assert.equal(code, 1);
});

test('a clean crates.io half verifies normally even when the npm half failed the step', async () => {
  const code = await runMain({
    argv: ['--retries', '1', '--delay', '0'],
    version: '6.0.0',
    env: { CRATES_PUBLISH_RESULT: JSON.stringify({ schema: 1, exitCode: 0, stage: 'publish' }), PUBLISH_OUTCOME: 'failure' },
    checkFn: async () => true,
    sleepFn: async () => {},
    ...quiet,
  });
  assert.equal(code, 0);
});

test('planCratesVerification: every branch', () => {
  assert.deepEqual(planCratesVerification({}).fatal, [], 'no record at all (local run): verify normally');
  assert.deepEqual(planCratesVerification({ resultJson: '{"exitCode":0}' }).fatal, []);
  assert.match(planCratesVerification({ resultJson: '{"exitCode":1,"stage":"precondition"}' }).fatal[0], /refused by its precondition/);
  assert.match(planCratesVerification({ resultJson: '{"exitCode":2}' }).fatal[0], /failed \(release:crates exit 2\)/);
  assert.match(planCratesVerification({ resultJson: '{nope' }).fatal[0], /not valid JSON/);
  assert.match(planCratesVerification({ resultJson: '{}' }).fatal[0], /no exit code/);
  assert.match(planCratesVerification({ outcome: 'failure' }).fatal[0], /ended "failure"/);
  const skipped = planCratesVerification({ outcome: 'skipped' }).fatal[0];
  assert.match(skipped, /did not run \(outcome "skipped"/);
  assert.doesNotMatch(skipped, /ended/);
  assert.match(planCratesVerification({ releaseResult: 'failure' }).fatal[0], /Release job ended "failure"/);
});

test('verifyAll polls in SHARED rounds: one wait per round for all pending crates, not one per crate', async () => {
  let slept = 0;
  const seen = new Map();
  const failed = await verifyAll(SEVEN_CRATES, {
    retries: 3,
    delay: 1,
    checkFn: async (name) => {
      seen.set(name, (seen.get(name) ?? 0) + 1);
      return false;
    },
    sleepFn: async () => {
      slept++;
    },
  });
  assert.equal(failed.length, SEVEN_CRATES.length);
  assert.equal(slept, 2, 'retries - 1 waits in total, shared by every missing crate');
  for (const [name, n] of seen) assert.equal(n, 3, name);
});

test('verifyAll --budget: past the wall-clock budget no query runs and the rest is reported unverified', async () => {
  let now = 0;
  const calls = [];
  const failed = await verifyAll(SEVEN_CRATES, {
    retries: 12,
    delay: 20000,
    budgetMs: 25000,
    nowFn: () => now,
    // Every query "hangs" for 10 s of fake time, as a hung registry would.
    checkFn: async (name) => {
      calls.push(name);
      now += 10000;
      return false;
    },
    sleepFn: async () => {},
  });
  assert.equal(calls.length, 3, 'only the queries that started inside the budget ran');
  assert.equal(failed.length, SEVEN_CRATES.length);
  assert.equal(failed.filter((f) => /^not checked: .*budget was spent/.test(f.error ?? '')).length, SEVEN_CRATES.length - 3);
  // The 3 that were asked had rounds left when the budget ran out (#12078).
  assert.ok(failed.every((f) => f.unverified), 'none of them got a final answer');
});

test('runMain exits 2 on a bad --budget, before any crates.io query', async () => {
  for (const argv of [['--budget', '0'], ['--budget', 'abc'], ['--retries', '0']]) {
    let queried = 0;
    const errors = [];
    const code = await runMain({
      argv,
      version: '6.0.0',
      checkFn: async () => {
        queried++;
        return true;
      },
      sleepFn: async () => {},
      log: () => {},
      logError: (l) => errors.push(l),
    });
    assert.equal(code, 2, argv.join(' '));
    assert.equal(queried, 0, argv.join(' '));
    assert.match(errors.join('\n'), /Usage: node scripts\/verify-crates-publish\.js .*--budget <ms>/);
  }
});

// ── #12078: budget follow-ups ───────────────────────────────────────────────

test('#12078: verifyAll hands its deadline to every check, so one check cannot overrun it', async () => {
  const seen = [];
  await verifyAll(SEVEN_CRATES.slice(0, 2), {
    retries: 1,
    delay: 0,
    budgetMs: 25000,
    nowFn: () => 1000,
    checkFn: async (_name, _version, _fetchImpl, opts) => {
      seen.push(opts);
      return true;
    },
    sleepFn: async () => {},
  });
  assert.equal(seen.length, 2);
  for (const opts of seen) {
    assert.equal(opts.deadline, 26000);
    assert.equal(opts.nowFn(), 1000, 'the same clock as the budget');
  }
});

test('#12078: the wait between rounds never runs past the budget', async () => {
  let now = 0;
  const sleeps = [];
  await verifyAll(SEVEN_CRATES.slice(0, 1), {
    retries: 12,
    delay: 20000,
    budgetMs: 25000,
    nowFn: () => now,
    checkFn: async () => {
      now += 10000;
      return false;
    },
    sleepFn: async (ms) => {
      sleeps.push(ms);
      now += ms;
    },
  });
  assert.deepEqual(sleeps, [15000], 'the 20 s delay is cut to the 15 s left, then no round runs');
});

test('#12078: --budget must be finite and at most 6 h', async () => {
  const { MAX_BUDGET_MS } = await import('./verify-crates-publish.js');
  assert.equal(MAX_BUDGET_MS, 6 * 60 * 60 * 1000);
  assert.equal(parseArgs(['--budget', String(MAX_BUDGET_MS)]).budget, MAX_BUDGET_MS);
  assert.throws(() => parseArgs(['--budget', String(MAX_BUDGET_MS + 1)]), /--budget must be at most 21600000 ms/);
  // Parses to Infinity, which used to pass `> 0` and switch the deadline off.
  assert.equal(Number('9'.repeat(400)), Infinity);
  assert.throws(() => parseArgs(['--budget', '9'.repeat(400)]), /--budget must be at most/);
});

test('#12078: a crate still missing when the budget ends the polling is unverified, not missing', async () => {
  let now = 0;
  const failed = await verifyAll(SEVEN_CRATES.slice(0, 1), {
    retries: 12,
    delay: 20000,
    budgetMs: 25000,
    nowFn: () => now,
    checkFn: async () => {
      now += 10000;
      return false;
    },
    sleepFn: async (ms) => {
      now += ms;
    },
  });
  assert.equal(failed.length, 1);
  assert.equal(failed[0].unverified, true);
  assert.match(failed[0].error, /--budget was spent while still polling/);
  // With every round run, the same answer IS final: missing.
  const final = await verifyAll(SEVEN_CRATES.slice(0, 1), { retries: 2, delay: 0, checkFn: async () => false, sleepFn: async () => {} });
  assert.deepEqual(final, [{ name: SEVEN_CRATES[0].name, version: '6.0.0' }]);
});

test('#12078: runMain reports unverified crates apart from missing ones, still exiting 1', async () => {
  const [a, b] = CRATES;
  for (const env of [{}, { CRATES_PUBLISH_RESULT: JSON.stringify({ exitCode: 1, stage: 'publish' }) }]) {
    const out = [];
    const code = await runMain({
      version: '6.0.0',
      env,
      checkFn: async (name) => {
        if (name === a) throw new Error('crates.io returned 503');
        return name !== b;
      },
      sleepFn: async () => {},
      log: (l) => out.push(l),
      logError: (l) => out.push(l),
      argv: ['--retries', '1'],
    });
    const text = out.join('\n');
    assert.equal(code, 1, text);
    assert.match(text, new RegExp(`::error title=crates missing::${b}@6\\.0\\.0$`, 'm'));
    assert.match(text, new RegExp(`::error title=crates unverified::${a}@6\\.0\\.0$`, 'm'));
    if (env.CRATES_PUBLISH_RESULT) {
      assert.match(text, new RegExp(`${CRATES.length - 2} crate\\(s\\) on crates\\.io, 1 missing, 1 could not be verified\\.`));
    } else {
      assert.match(text, /^1 crate\(s\) could not be verified/m);
      assert.match(text, /^1 crate\(s\) missing from crates\.io after publish/m);
    }
  }
});

test('#12078: a crate the budget skips in the LAST round is unverified, not missing', async () => {
  const [a, b] = SEVEN_CRATES;
  let now = 0;
  const asked = [];
  const failed = await verifyAll([a, b], {
    retries: 2,
    delay: 0,
    budgetMs: 25000,
    nowFn: () => now,
    // Each check takes 10 s: round 1 asks A and B, round 2 asks A, then the budget is spent.
    checkFn: async (name) => {
      asked.push(name);
      now += 10000;
      return false;
    },
    sleepFn: async () => {},
  });
  assert.deepEqual(asked, [a.name, b.name, a.name]);
  const byName = Object.fromEntries(failed.map((f) => [f.name, f]));
  assert.equal(byName[a.name].unverified, undefined, 'A got its final answer in the last round: missing');
  assert.equal(byName[b.name].unverified, true, 'B was skipped in the last round: unverified');
  assert.match(byName[b.name].error, /--budget was spent while still polling/);
});
