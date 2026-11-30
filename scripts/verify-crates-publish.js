#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Verifies that every crate in `scripts/lib/crates-io.mjs`'s `CRATES` list is
 * published on crates.io at the workspace version, is NOT yanked, is visible
 * in the sparse index that `cargo` resolves against (which lags the API —
 * see `isInSparseIndex`), and has a downloadable `.crate` artifact. Run this
 * after a release
 * to catch a partial crates.io publish that `verify-npm-publish.js` cannot
 * see — npm and crates.io are two independent registries (`release-all.mjs`),
 * and npm completing tells you nothing about crates.io (#3181: the v6.0.0
 * release published all 34 npm packages while only 3 of 7 crates reached
 * crates.io, and the npm-only verifier reported nothing wrong).
 *
 * Usage:
 *   node scripts/verify-crates-publish.js
 *   node scripts/verify-crates-publish.js --retries 5 --delay 10000
 *
 * Options:
 *   --retries <n>   Number of polling ROUNDS (default: 3), shared by every
 *                    crate still pending, not spent per crate.
 *   --delay <ms>    Milliseconds to wait between rounds (default: 5000).
 *   --budget <ms>   Wall-clock cap on the whole check (default: none, at most
 *                    6 h). Each crates.io GET is also capped at 30 s
 *                    (lib/crates-io.mjs) and at the time left in the budget.
 *
 * Environment (set by release.yml; all optional): CRATES_PUBLISH_RESULT, the
 * crates.io half's record from release-all.mjs ({ exitCode, stage });
 * PUBLISH_OUTCOME, the publish step's outcome; RELEASE_RESULT, the Release
 * job's result. When they say the crates.io half failed, each crate is asked
 * about ONCE, reported, and the run exits 1 without polling.
 *
 * Exit codes: 0 all crates verified, 1 at least one crate missing/yanked/
 * unverifiable, 2 bad arguments or nothing to verify.
 */

import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { CRATES, readWorkspaceVersion, isFullyPublished, sleep } from './lib/crates-io.mjs';
import { isMainEntry } from './lib/is-main-entry.mjs';

const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Upper bound on `--budget`: GitHub ends any job after 6 h anyway. */
export const MAX_BUDGET_MS = 6 * 60 * 60 * 1000;

/**
 * Parse `--retries` / `--delay`, THROWING on anything that is not a positive
 * integer.
 *
 * The unvalidated version turned every typo into a silent misconfiguration
 * rather than an error: `--retries abc` gave `NaN`, so `attempt <= retries`
 * was false on the first iteration, the loop never ran, and every crate was
 * reported missing from crates.io — fail-closed, but pointing the reader at
 * the registry instead of at their own command line. `--delay abc` gave
 * `setTimeout(fn, NaN)`, which fires immediately, so the retry budget the
 * flag exists to set evaporated while still printing "waiting 5s". And
 * `--retries` as the final argument was skipped in silence by the
 * `argv[i + 1]` truthiness test, quietly keeping the default.
 */
export function parseArgs(argv) {
  const parsed = { retries: 3, delay: 5000, budget: Infinity };
  const KEYS = { '--retries': 'retries', '--delay': 'delay', '--budget': 'budget' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!(arg in KEYS)) {
      throw new Error(`Unknown argument: ${arg}`);
    }
    const key = KEYS[arg];
    if (i + 1 >= argv.length) {
      throw new Error(`${arg} requires a value`);
    }
    const raw = argv[++i];
    // `parseInt` alone accepts '12abc' and returns 12; a whole-string match
    // is what makes this a validation rather than a coercion.
    if (!/^\d+$/.test(raw)) {
      throw new Error(`${arg} expects a non-negative integer, got: ${raw}`);
    }
    parsed[key] = Number(raw);
  }
  if (parsed.retries < 1) {
    throw new Error(`--retries must be at least 1, got: ${parsed.retries}`);
  }
  // `--budget 0` would spend the budget before the first query and report
  // every crate unverified; absent means no budget.
  if (!(parsed.budget > 0)) {
    throw new Error(`--budget must be greater than 0 ms (omit it for no budget), got: ${parsed.budget}`);
  }
  // A long enough digit string parses to Infinity, passes the check above and
  // switches the deadline off; absent is the only way to ask for no budget
  // (#12078).
  if (argv.includes('--budget') && !(Number.isFinite(parsed.budget) && parsed.budget <= MAX_BUDGET_MS)) {
    throw new Error(`--budget must be at most ${MAX_BUDGET_MS} ms (6 h, GitHub's job limit), got: ${parsed.budget}`);
  }
  return parsed;
}

/**
 * Checks every `{ name, version }` in `toCheck` against `checkFn` in ROUNDS:
 * each round asks about every crate still pending, then waits `delay` once
 * for all of them, for up to `retries` rounds. The budget is shared: before,
 * each crate walked its own `retries x delay` in turn, so seven missing crates
 * cost ~26 minutes in sequence. `budgetMs` caps the whole call on the wall
 * clock (`nowFn`): past it, no further query runs and what is left is reported
 * unverified, so a registry that hangs on every request still ends in time.
 * Returns the crates that never came back published. Pure of
 * `process.exit`/console noise so tests can drive it with a stub registry and
 * a fake clock.
 */
export async function verifyAll(
  toCheck,
  { retries = 3, delay = 5000, checkFn = isFullyPublished, sleepFn = sleep, log = () => {}, budgetMs = Infinity, nowFn = Date.now } = {},
) {
  const deadline = nowFn() + budgetMs;
  const spent = () => nowFn() >= deadline;
  const lastError = new Map();
  const asked = new Set();
  /** Crates a round passed over because the budget was spent. */
  const skipped = new Set();
  let pending = [...toCheck];
  let roundsRun = 0;
  for (let round = 1; round <= retries && pending.length > 0 && !spent(); round++) {
    roundsRun = round;
    const still = [];
    for (const crate of pending) {
      if (spent()) {
        skipped.add(crate);
        still.push(crate);
        continue;
      }
      asked.add(crate);
      try {
        // The deadline goes into the check itself: one crate is up to three
        // GETs of up to three 30 s tries each, so a budget checked only here
        // could overrun by ~4.7 min and let the job timeout end the run
        // without this report (#12078).
        if (await checkFn(crate.name, crate.version, undefined, { deadline, nowFn })) {
          log(`  ✅  ${crate.name}@${crate.version}`);
          continue;
        }
        lastError.delete(crate);
      } catch (err) {
        lastError.set(crate, err);
        log(`  ⚠️   ${crate.name}@${crate.version} — crates.io error on attempt ${round}/${retries}: ${err.message}`);
      }
      still.push(crate);
    }
    pending = still;
    if (pending.length > 0 && round < retries && !spent()) {
      // Never sleep past the budget: the next round could not run anyway.
      const wait = Math.max(0, Math.min(delay, deadline - nowFn()));
      log(`  ⏳  ${pending.length} crate(s) not yet visible — waiting ${wait / 1000}s (round ${round}/${retries})…`);
      await sleepFn(wait);
    }
  }
  // The budget ended the polling with rounds still to go: a crate's last
  // "not there" is then not the final answer the rounds exist to give.
  const cutShort = roundsRun < retries;
  const failed = [];
  for (const crate of pending) {
    const { name, version } = crate;
    // `unverified`: crates.io gave no final answer (budget spent, or the
    // query itself failed), as opposed to answering "not published".
    if (!asked.has(crate)) {
      const error = 'not checked: the verification --budget was spent';
      log(`  ❌  ${name}@${version} — ${error}`);
      failed.push({ name, version, error, unverified: true });
    } else if (lastError.has(crate)) {
      const error = lastError.get(crate).message;
      log(`  ❌  ${name}@${version} — could not be verified (${error})`);
      failed.push({ name, version, error, unverified: true });
    } else if (cutShort || skipped.has(crate)) {
      // `skipped`: the budget ran out partway through a round, the last one
      // included, so this crate's earlier "absent" is not its final answer.
      const error = 'not verified: the --budget was spent while still polling (last answer: not on crates.io)';
      log(`  ❌  ${name}@${version} — ${error}`);
      failed.push({ name, version, error, unverified: true });
    } else {
      log(`  ❌  ${name}@${version} — NOT found on crates.io`);
      failed.push({ name, version });
    }
  }
  return failed;
}

/** Split `verifyAll`'s failures into "not on crates.io" and "no answer". */
function splitFailed(failed) {
  return { missing: failed.filter((f) => !f.unverified), unverified: failed.filter((f) => f.unverified) };
}

/**
 * Decide, before asking crates.io anything, whether the crates.io half of the
 * release has already failed. `resultJson` is what scripts/release-all.mjs
 * recorded for that half ({ exitCode, stage }); `outcome` is the Release
 * publish step's outcome and `releaseResult` the Release job's result, both
 * '' when unknown. A non-empty `fatal` means: check each crate once, report
 * it, exit 1, never poll. Mirrors scripts/lib/npm-publish-result.mjs.
 */
export function planCratesVerification({ outcome = '', releaseResult = '', resultJson = '' } = {}) {
  const fatal = [];
  if (resultJson && resultJson.trim() !== '') {
    let result;
    try {
      result = JSON.parse(resultJson);
    } catch (error) {
      return { fatal: [`the recorded crates.io publish result is not valid JSON (${error.message})`] };
    }
    if (!result || typeof result.exitCode !== 'number') {
      return { fatal: ['the recorded crates.io publish result has no exit code'] };
    }
    if (result.exitCode !== 0) {
      fatal.push(
        result.stage === 'precondition'
          ? `the crates.io half was refused by its precondition (check:rust-semver, exit ${result.exitCode}), so nothing was published to crates.io`
          : `the crates.io half of the release failed (release:crates exit ${result.exitCode})`,
      );
    }
    return { fatal };
  }
  if (outcome === 'skipped') {
    fatal.push(
      'the Release publish step did not run (outcome "skipped": an earlier step of the Release job failed, ' +
        'or this run was superseded), so nothing was published by this run',
    );
  } else if (outcome && outcome !== 'success') {
    fatal.push(`the Release publish step ended "${outcome}" and recorded no crates.io result, so release:crates never reported`);
  } else if (!outcome && releaseResult && releaseResult !== 'success') {
    fatal.push(`the Release job ended "${releaseResult}" without recording a publish outcome`);
  }
  return { fatal };
}

/**
 * The whole command, minus the process plumbing: returns the exit code
 * instead of calling `process.exit`, so the exit contract — 2 for "verified
 * nothing", 1 for "a crate is missing", 0 for "all good" — is reachable from
 * a test. Before this split, `main()`, `parseArgs` and the exit code were
 * untested and `if (failed.length > 0) → if (false)` survived the suite.
 */
export async function runMain({
  argv = [],
  crates = CRATES,
  version,
  checkFn = isFullyPublished,
  sleepFn = sleep,
  log = console.log,
  logError = console.error,
  env = process.env,
  nowFn = Date.now,
} = {}) {
  let retries;
  let delay;
  let budget;
  try {
    ({ retries, delay, budget } = parseArgs(argv));
  } catch (err) {
    logError(`${err.message}\n`);
    logError('Usage: node scripts/verify-crates-publish.js [--retries <n>] [--delay <ms>] [--budget <ms>]');
    return 2;
  }

  const ver = version ?? readWorkspaceVersion(rootDir);
  const toCheck = crates.map((name) => ({ name, version: ver }));

  // Distinct from "every crate is published": an empty list means the crate
  // list itself failed to arrive, and exiting 0 there would report a release
  // as verified having made zero registry calls — the same
  // absence-reads-as-success shape this script exists to catch, one level up.
  // `scripts/verify-npm-publish.js` guards the same way, with the same
  // exit code.
  if (toCheck.length === 0) {
    logError('No crates to verify — the crate list is empty, so nothing was verified.');
    return 2;
  }

  const plan = planCratesVerification({
    outcome: env.PUBLISH_OUTCOME ?? '',
    releaseResult: env.RELEASE_RESULT ?? '',
    resultJson: env.CRATES_PUBLISH_RESULT ?? '',
  });
  if (plan.fatal.length > 0) {
    // The release already failed: no polling. Each crate is asked about once,
    // so the log still says which crates are on crates.io and which are not.
    for (const message of plan.fatal) log(`::error title=Verify crates.io publish::${message}`);
    log(`\nChecking each of ${toCheck.length} crate(s) once (no polling) to report the release's state:\n`);
    const failed = await verifyAll(toCheck, { retries: 1, delay: 0, checkFn, sleepFn, log, budgetMs: budget, nowFn });
    const { missing, unverified } = splitFailed(failed);
    log(
      `\nRelease state: ${toCheck.length - failed.length} crate(s) on crates.io, ${missing.length} missing, ` +
        `${unverified.length} could not be verified.`,
    );
    if (missing.length > 0) {
      log(`::error title=crates missing::${missing.map((c) => `${c.name}@${c.version}`).join(', ')}`);
    }
    if (unverified.length > 0) {
      log(`::error title=crates unverified::${unverified.map((c) => `${c.name}@${c.version}`).join(', ')}`);
    }
    logError(
      '\nNot polling crates.io: the publish step already gave the verdict. Fix the cause and re-run\n' +
        'the Release job; `pnpm release:crates` skips crates already published.\n',
    );
    return 1;
  }

  log(`\nVerifying ${toCheck.length} crate(s) on crates.io (up to ${retries} shared round(s), ${delay / 1000}s apart)…\n`);

  const failed = await verifyAll(toCheck, { retries, delay, checkFn, sleepFn, log, budgetMs: budget, nowFn });

  log('');

  const { missing, unverified } = splitFailed(failed);
  if (unverified.length > 0) {
    logError(`${unverified.length} crate(s) could not be verified (the --budget ran out or crates.io failed to answer):\n`);
    for (const entry of unverified) logError(`  • ${entry.name}@${entry.version} (${entry.error})`);
    log(`::error title=crates unverified::${unverified.map((c) => `${c.name}@${c.version}`).join(', ')}`);
    logError('\ncrates.io gave no answer for these; re-run this job once the registry responds.\n');
  }
  if (missing.length > 0) {
    log(`::error title=crates missing::${missing.map((c) => `${c.name}@${c.version}`).join(', ')}`);
    logError(`${missing.length} crate(s) missing from crates.io after publish:\n`);
    for (const entry of missing) {
      logError(`  • ${entry.name}@${entry.version}${entry.error ? ` (${entry.error})` : ''}`);
    }
    logError(
      '\nThis means `release:crates` failed partway through (see the release job\n' +
      'logs), a version was yanked, or the index has not propagated yet.\n' +
      'Re-running `pnpm release:crates` is safe — it skips crates already\n' +
      'published and only publishes what is missing.\n'
    );
  }
  if (failed.length > 0) return 1;

  log('All crates are published. 🎉');
  return 0;
}

if (isMainEntry(import.meta.url)) {
  runMain({ argv: process.argv.slice(2) })
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error('Unexpected error:', err);
      process.exit(1);
    });
}
