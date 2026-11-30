#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Verifies that all non-private workspace packages are published on npm at
 * their expected version. Run this after a release to catch packages that
 * were accidentally skipped during publish.
 *
 * Usage:
 *   node scripts/verify-npm-publish.js
 *   node scripts/verify-npm-publish.js --retries 5 --delay 10000
 *
 * Options:
 *   --retries <n>   Number of polling ROUNDS (default: 3). Each round queries
 *                   every package still waiting; the budget is shared by all
 *                   of them, not spent per package.
 *   --delay <ms>    Milliseconds to wait between rounds (default: 5000).
 *   --budget <ms>   Wall-clock cap on the whole verification (default: none,
 *                   at most 6 h). Each `npm view` is also capped at 30 s and
 *                   at the time left in the budget. Past the budget no further
 *                   query runs and what is left is reported unverified.
 *
 * Environment (set by release.yml; all optional, see
 * scripts/lib/npm-publish-result.mjs for what each one decides):
 *   NPM_PUBLISH_RESULT  JSON that scripts/release-all.mjs recorded for the npm
 *                       half: exit code, published packages, failed packages.
 *   PUBLISH_OUTCOME     `steps.changesets.outcome` of the Release job.
 *   RELEASE_RESULT      `needs.release.result`.
 *
 * FAIL FAST. A publish that reported failed packages, or that failed without
 * recording a result, is never polled: each package is asked about once, the
 * log reports which were published, which failed, which were never attempted
 * and which could not be verified (the budget ran out or `npm view` itself
 * failed), an ::error names them, and the run exits 1. Otherwise only the
 * packages this run published are polled up front (their metadata may still
 * be propagating); every other package is asked once, and one that misses
 * that single query (a transient registry error, say) joins the same shared
 * polling deadline rather than failing the release on one blip.
 *
 * ANTI-VACUITY (#3200, finding 7). This runs in release.yml AFTER publish, so
 * its exit code is the last thing standing between a half-published release
 * and users. It already refused to find no package.json at all; one level in,
 * it did not. Two ways it could report a release verified having checked less
 * than the workspace, both reproduced on a synthetic tree:
 *
 *   - every discovered manifest being private printed `No publishable
 *     packages found.` and exited 0;
 *   - a `packages/` that could not be LISTED (an ENOTDIR/EACCES rather than an
 *     ENOENT) printed a warning, verified whatever `apps/` held, and finished
 *     with `All packages are published. 🎉`.
 *
 * Both are closed below. A parent or a manifest path that does not EXIST stays
 * ordinary; one that cannot be READ is fatal, because those two call for
 * different fixes and only the second means the set silently shrank. Past
 * discovery, PUBLISHABLE_FLOOR keeps the count honest against the real
 * workspace, where no realistic release drops it by a third.
 */

import { execSync } from 'child_process';
import { readFileSync, readdirSync, statSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { planNpmVerification } from './lib/npm-publish-result.mjs';
import { createClock } from './lib/verify-npm-clock.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
// Derived from this file's own location, with no argv override: the regression
// harness (verify-npm-publish.test.mjs) copies this file (and the lib module it
// imports) into a synthetic tree, so the floors below are driven over real input without this release-lane
// gate growing a scan-root flag anyone could point somewhere else (#3200).
const rootDir = join(__dirname, '..');

/**
 * Lower bound on how many publishable packages this gate must actually query.
 * Measured on a healthy tree: `packages/` holds 45 manifests of which 42 are
 * publishable, `apps/` holds 2 of which 0 are — every published package lives
 * under `packages/`, so the floor is really a floor on that tree surviving
 * discovery. Set to 25, a wide margin below 42: ordinary churn (a package
 * split, a few retired or made private) never forces an edit here, while every
 * way this script can go blind — a wrong root, a parent that will not list, a
 * manifest read that stops matching — collapses the count towards zero, not to
 * 24.
 *
 * Deliberately NOT a per-parent floor: `apps/` publishes nothing today, so
 * `apps: at least 1` would be a floor on a number that is legitimately zero.
 */
const PUBLISHABLE_FLOOR = 25;

/**
 * Workspace parents scanned for manifests: the same set the publish guard
 * (scripts/check-publish-guards.mjs PARENTS) covers, so a package made public
 * under examples/ is verified like any other (#12078).
 */
const WORKSPACE_PARENTS = ['packages', 'apps', 'examples'];

/** Upper bound on `--budget`: GitHub ends any job after 6 h anyway. */
const MAX_BUDGET_MS = 6 * 60 * 60 * 1000;

/** Refuse, loudly, with the exit code release.yml reads as "nothing proved". */
function refuse(message) {
  console.error(`❌ ${message}`);
  process.exit(2);
}

// ── CLI option parsing ────────────────────────────────────────────────────────

/**
 * Parse `--retries` / `--delay` / `--budget`, THROWING on anything else.
 *
 * A bare `parseInt` made typos silent: `--retries 0` or `--retries abc` never
 * entered the round loop, and `--budget abc` gave NaN, so `Date.now() >= NaN`
 * was always false and the budget switched itself off. retries must be an
 * integer >= 1, delay an integer >= 0, budget an integer > 0 (absent: none).
 */
function parseArgs(argv) {
  const parsed = { retries: 3, delay: 5000, budget: Infinity };
  const KEYS = { '--retries': 'retries', '--delay': 'delay', '--budget': 'budget' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!(arg in KEYS)) throw new Error(`Unknown argument: ${arg}`);
    if (i + 1 >= argv.length) throw new Error(`${arg} requires a value`);
    const raw = argv[++i];
    if (!/^\d+$/.test(raw)) throw new Error(`${arg} expects a non-negative integer, got: ${raw}`);
    parsed[KEYS[arg]] = Number(raw);
  }
  if (parsed.retries < 1) throw new Error(`--retries must be at least 1, got: ${parsed.retries}`);
  if (!(parsed.budget > 0)) throw new Error(`--budget must be greater than 0 ms (omit it for no budget), got: ${parsed.budget}`);
  // A long enough digit string parses to Infinity, passes the check above and
  // switches the deadline off; absent is the only way to ask for no budget.
  if (argv.includes('--budget') && !(Number.isFinite(parsed.budget) && parsed.budget <= MAX_BUDGET_MS)) {
    throw new Error(`--budget must be at most ${MAX_BUDGET_MS} ms (6 h, GitHub's job limit), got: ${parsed.budget}`);
  }
  return parsed;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

// Real clock in production; a virtual one only when a test asks (lib/verify-npm-clock.mjs).
const clock = createClock();
const sleep = clock.sleep;

/**
 * Per-query ceiling. A healthy `npm view` answers in about a second; without a
 * bound, one hung registry connection would hold the job until its own
 * timeout-minutes. 30 s fails such a query (as a reported error) long before
 * that, and a following round asks again.
 */
const QUERY_TIMEOUT_MS = 30_000;

/**
 * Wall-clock end of the whole verification (`--budget <ms>` from the start).
 * The per-query timeout bounds ONE call; with a registry that hangs on every
 * call, 70 packages x 30 s would still outlast the job. Past the deadline no
 * further query is made: the package is reported unverified, which fails the
 * run, so a hung registry costs at most the budget plus one query.
 */
let deadline = Infinity;
const budgetSpent = () => clock.now() >= deadline;

/**
 * Whether an `npm view` failure is npm's answer "no such package/version":
 * npm's own error-code line on stderr, and nothing else. `error.message`
 * echoes the command, whose version may itself contain the token (a valid
 * prerelease `1.0.0-E404`), so a 503 on it would read as "not on npm".
 */
function isNotFound(error) {
  // Colour codes (npm --color=always, or FORCE_COLOR) would split the line.
  // eslint-disable-next-line no-control-regex
  const stderr = (error.stderr ? error.stderr.toString() : '').replace(/\x1b\[[0-9;]*m/g, '');
  return /^npm (?:error|ERR!) code E404\b/m.test(stderr);
}

/**
 * Query npm for the published version of `name@version`.
 *
 * Returns `{ ok, error, unverified }`. `npm view` exits non-zero both for the
 * answer this script is looking for ("that version is not published", E404)
 * and for every way the query itself can fail — no network, a 5xx from the
 * registry, an expired token, a proxy refusing CONNECT, a timeout. Only the
 * first is an answer; the rest, and a query the budget never let run, come
 * back `unverified: true` so they are reported as "could not be verified",
 * not as "not on npm" (#12078). The failure text is carried out either way.
 */
function queryPublished(name, version) {
  const remaining = deadline - clock.now();
  if (remaining <= 0) {
    return { ok: false, unverified: true, error: new Error('not checked: the verification --budget was spent') };
  }
  clock.queryCost();
  // Cut off at the budget, too: a query must not run on past it.
  // (A virtual clock keeps the real timeout: its `remaining` says nothing about real time.)
  const timeout = clock.virtual ? QUERY_TIMEOUT_MS : Math.max(1, Math.min(QUERY_TIMEOUT_MS, remaining));
  try {
    const result = execSync(`npm view ${name}@${version} version`, {
      stdio: 'pipe',
      timeout,
      killSignal: 'SIGKILL',
    });
    return { ok: result.toString().trim() === version, unverified: false, error: null };
  } catch (error) {
    if (error.code === 'ETIMEDOUT' || error.signal === 'SIGKILL') {
      return { ok: false, unverified: true, error: new Error(`npm view timed out after ${timeout / 1000}s`) };
    }
    return { ok: false, unverified: !isNotFound(error), error };
  }
}

/** First line of whatever npm complained about, for a one-line report. */
function npmReason(error) {
  if (!error) return null;
  const stderr = error.stderr ? error.stderr.toString().trim() : '';
  const text = stderr || error.message || String(error);
  return text.split('\n').find((l) => l.trim()) ?? null;
}

function getWorkspacePackages() {
  const packages = [];
  /** Non-directory entries under a workspace parent, reported rather than hidden. */
  const notDirectories = [];
  for (const parent of WORKSPACE_PARENTS) {
    const parentDir = join(rootDir, parent);
    try {
      for (const entry of readdirSync(parentDir)) {
        const pkgJsonPath = join(parentDir, entry, 'package.json');
        try {
          statSync(pkgJsonPath);
          packages.push(pkgJsonPath);
        } catch (error) {
          // A directory with no package.json is ordinary, and so is a plain
          // file sitting under packages/ — joining 'package.json' onto it
          // yields ENOTDIR, which likewise means "not a package". Anything
          // else means this path exists in some form we could not classify,
          // and skipping it drops a package the release may have been
          // supposed to publish.
          if (error.code === 'ENOTDIR') {
            // ENOTDIR is information-theoretically ambiguous: it proves only
            // that `entry` is not a directory, so a stray .DS_Store and a
            // package directory clobbered into a file are indistinguishable
            // from here. Treating it as ordinary is right (the repo carries
            // packages/.DS_Store today), but treating it as SILENT is not --
            // the only backstop is PUBLISHABLE_FLOOR, and with 42 real
            // publishable packages against a floor of 25 up to 17 could vanish
            // this way and still report green. Narrowing a gate to kill a false
            // positive opens a miss; the miss just has to be visible.
            notDirectories.push(join(parentDir, entry));
          } else if (error.code !== 'ENOENT') {
            refuse(
              `could not stat ${pkgJsonPath} (${error.code || error.message}). ` +
                'Refusing to treat an unreadable manifest path as an absent one — ' +
                'that is how a package drops out of a release check unnoticed.',
            );
          }
        }
      }
    } catch (error) {
      // Same distinction one level up, and it matters more here: an absent
      // `apps/` or `packages/` is ordinary, but one that will not LIST shrinks
      // the set this release gate checks by a whole tree while every remaining
      // package still reports ✅. Warning about that and carrying on was the
      // #3200 finding.
      if (error.code !== 'ENOENT') {
        refuse(
          `could not list ${parentDir} (${error.code || error.message}). ` +
            'Refusing to verify a release against whatever else happened to be readable — ' +
            'an unreadable workspace parent is not an empty one.',
        );
      }
    }
  }
  if (notDirectories.length > 0) {
    // A note, not a refusal. Every entry here is legitimately not a package
    // most of the time, so failing would fire on a Finder artefact. But saying
    // nothing is how a clobbered package directory leaves no trace at all.
    console.log(
      `note: ${notDirectories.length} entr${notDirectories.length === 1 ? 'y' : 'ies'} under a ` +
        'workspace parent are not directories and hold no package (ordinary for stray files; ' +
        'a package directory replaced by a file would look identical here):',
    );
    for (const d of notDirectories) console.log(`  - ${d}`);
  }
  return packages;
}

// ── Failed-release report ────────────────────────────────────────────────────

/**
 * The release already failed, so nothing is polled, but each package is still
 * asked about ONCE so the log says what state npm is actually in: which went
 * out (this run or earlier), which failed to publish, which were never
 * attempted (changesets stops after a failure, e.g. 21 of 35 on run
 * 46256234582), and which could not be verified because the budget ran out or
 * `npm view` itself failed. A package this run published can still be
 * propagating; it is reported as such, not as missing.
 */
function reportFailedRelease(plan) {
  const key = (p) => `${p.name}@${p.version}`;
  const failedNow = new Map(plan.failedPackages.map((p) => [key(p), p]));
  const publishedNow = new Set(plan.publishedNow.map(key));
  const groups = { published: [], visibleEarlier: [], notYetVisible: [], failed: [], neverAttempted: [], unverified: [] };
  console.log(`\nChecking each of ${plan.checkOnce.length} package(s) once (no polling) to report the release's state:\n`);
  for (const pkg of plan.checkOnce) {
    const k = key(pkg);
    const res = queryPublished(pkg.name, pkg.version);
    if (res.ok) {
      (publishedNow.has(k) ? groups.published : groups.visibleEarlier).push(k);
      console.log(`  ✅  ${k}${publishedNow.has(k) ? ' (published this run)' : ''}`);
    } else if (failedNow.has(k)) {
      const reason = failedNow.get(k).reason;
      groups.failed.push(k);
      console.log(`  ❌  ${k} — failed to publish${reason ? `: ${reason}` : ''}`);
    } else if (res.unverified) {
      // Not an answer about the package: the budget ran out first, or the
      // query itself failed. Calling it "never attempted" would be a guess.
      groups.unverified.push(k);
      console.log(`  ❌  ${k} — could not be verified: ${npmReason(res.error)}`);
    } else if (publishedNow.has(k)) {
      groups.notYetVisible.push(k);
      console.log(`  ⏳  ${k} — published this run, not visible yet (not polled: the release already failed)`);
    } else {
      const reason = npmReason(res.error);
      groups.neverAttempted.push(k);
      console.log(`  ❌  ${k} — not on npm and never attempted by this run${reason ? ` (npm said: ${reason})` : ''}`);
    }
  }
  console.log(
    `\nRelease state: ${groups.published.length} published this run, ${groups.visibleEarlier.length} already on npm, ` +
      `${groups.notYetVisible.length} published but not visible yet, ${groups.failed.length} failed, ` +
      `${groups.neverAttempted.length} never attempted, ${groups.unverified.length} could not be verified.`,
  );
  if (groups.neverAttempted.length > 0) {
    console.log(
      `::error title=npm packages never attempted::${groups.neverAttempted.length} package(s) not on npm and not attempted ` +
        `by this run: ${groups.neverAttempted.join(', ')}`,
    );
  }
  if (groups.unverified.length > 0) {
    console.log(
      `::error title=npm packages unverified::${groups.unverified.length} package(s) could not be verified ` +
        `(the --budget ran out or npm view failed): ${groups.unverified.join(', ')}`,
    );
  }
  return groups;
}

// ── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  let retries;
  let delay;
  let budget;
  try {
    ({ retries, delay, budget } = parseArgs(process.argv.slice(2)));
  } catch (error) {
    refuse(`${error.message}\nUsage: node scripts/verify-npm-publish.js [--retries <n>] [--delay <ms>] [--budget <ms>]`);
  }
  deadline = clock.now() + budget;

  const packagePaths = getWorkspacePackages();
  // Distinct from "every package is private": finding no package.json at all
  // means the discovery step itself failed, and exiting 0 there would report a
  // release as verified having checked nothing.
  if (packagePaths.length === 0) {
    refuse(`No package.json found under ${WORKSPACE_PARENTS.join('/, ')}/ — nothing was verified.`);
  }
  const toCheck = [];

  for (const pkgPath of packagePaths) {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));
    if (pkg.private || !pkg.name || !pkg.version) continue;
    toCheck.push({ name: pkg.name, version: pkg.version });
  }

  // The second floor, and the one the #3200 audit found missing: discovery can
  // succeed and still hand this loop nothing, or almost nothing, to verify.
  // Exiting 0 there reports a release as verified on the strength of zero
  // queries to the registry.
  if (toCheck.length < PUBLISHABLE_FLOOR) {
    refuse(
      `only ${toCheck.length} publishable package(s) found among ${packagePaths.length} ` +
        `manifest(s) under ${WORKSPACE_PARENTS.join('/, ')}/, expected at least ${PUBLISHABLE_FLOOR}. ` +
        'Refusing a vacuous pass: this gate runs after publish, and a run that queried ' +
        'npm about almost nothing has proved almost nothing about the release. If the ' +
        'workspace genuinely shrank this far, lower PUBLISHABLE_FLOOR in this file — ' +
        'deliberately, in a reviewable diff.',
    );
  }

  const plan = planNpmVerification({
    packages: toCheck,
    outcome: process.env.PUBLISH_OUTCOME ?? '',
    releaseResult: process.env.RELEASE_RESULT ?? '',
    resultJson: process.env.NPM_PUBLISH_RESULT ?? '',
  });
  for (const note of plan.notes) console.log(`note: ${note}`);

  if (plan.fatal.length > 0) {
    for (const { name, version, reason } of plan.failedPackages) {
      console.log(`::error title=npm publish failed::${name}@${version}${reason ? ` — ${reason}` : ''}`);
    }
    for (const message of plan.fatal) console.log(`::error title=Verify npm publish::${message}`);
    reportFailedRelease(plan);
    console.error(
      '\nNot polling npm: the publish step already gave the verdict. Fix the cause and re-run the\n' +
        'Release job; `changeset publish` skips what is already on npm. A package that 404s on PUT\n' +
        'usually has no npm trusted publisher yet: see scripts/npm-trusted-publishers.json.\n',
    );
    process.exit(1);
  }

  console.log(
    `\nVerifying ${toCheck.length} package(s) on npm: ${plan.poll.length} published this run ` +
      `(polled for up to ${retries} round(s), ${delay / 1000}s apart), ${plan.checkOnce.length} checked once ` +
      '(a miss joins the same polling deadline).\n',
  );

  const failed = [];
  /** Packages with no answer from npm: budget spent, or the query failed. */
  const unverified = [];
  const report = (pkg, res, extra = '') => {
    if (res.ok) {
      console.log(`  ✅  ${pkg.name}@${pkg.version}`);
      return;
    }
    const reason = npmReason(res.error);
    if (res.unverified) {
      console.log(`  ❌  ${pkg.name}@${pkg.version} — could not be verified${reason ? `: ${reason}` : ''}`);
      unverified.push({ ...pkg, reason });
      return;
    }
    console.log(`  ❌  ${pkg.name}@${pkg.version} — NOT found on npm${extra}${reason ? ` (npm said: ${reason})` : ''}`);
    failed.push({ ...pkg, reason });
  };

  // One query for each package this run did not publish. It should already be
  // there, but a single transient registry error must not fail a healthy
  // release, so a miss is not final: it joins the polled set below.
  let pending = [...plan.poll];
  const notPublishedNow = new Set();
  // Seeded for every package, so a package no round got to (budget spent
  // first) is still reported with a reason rather than read as undefined.
  const notChecked = { ok: false, unverified: true, error: new Error('not checked: no polling round reached it') };
  const lastResults = new Map([...plan.poll, ...plan.checkOnce].map((pkg) => [pkg, notChecked]));
  for (const pkg of plan.checkOnce) {
    const res = queryPublished(pkg.name, pkg.version);
    if (res.ok) report(pkg, res);
    else {
      notPublishedNow.add(pkg);
      lastResults.set(pkg, res);
      pending.push(pkg);
    }
  }

  let roundsRun = 0;
  for (let round = 1; round <= retries && pending.length > 0 && !budgetSpent(); round++) {
    roundsRun = round;
    const still = [];
    for (const pkg of pending) {
      const res = queryPublished(pkg.name, pkg.version);
      if (res.ok) report(pkg, res);
      else {
        still.push(pkg);
        lastResults.set(pkg, res);
      }
    }
    pending = still;
    if (pending.length > 0 && round < retries && !budgetSpent()) {
      // Never sleep past the budget: the next round could not run anyway.
      const wait = Math.max(0, Math.min(delay, deadline - clock.now()));
      console.log(`  ⏳  ${pending.length} package(s) not yet visible — waiting ${wait / 1000}s (round ${round}/${retries})…`);
      await sleep(wait);
    }
  }
  // The budget ended the polling with rounds still to go: a last "not on
  // npm" is then not the final answer the rounds exist to give.
  const cutShort = roundsRun < retries;
  for (const pkg of pending) {
    let res = lastResults.get(pkg);
    if (cutShort && !res.unverified) {
      const last = npmReason(res.error) ?? 'not on npm';
      res = { ok: false, unverified: true, error: new Error(`not verified: the --budget was spent while still polling (last answer: ${last})`) };
    }
    report(pkg, res, notPublishedNow.has(pkg) ? ', and this run did not publish it' : '');
  }

  console.log();

  if (unverified.length > 0) {
    console.error(`${unverified.length} package(s) could not be verified (the --budget ran out or npm view failed):\n`);
    for (const { name, version, reason } of unverified) {
      console.error(`  • ${name}@${version}${reason ? ` — ${reason}` : ''}`);
      console.log(`::error title=npm package unverified::${name}@${version}${reason ? ` — ${reason}` : ''}`);
    }
    console.error('\nnpm gave no answer for these; re-run this job once the registry responds.\n');
  }
  if (failed.length > 0) {
    console.error(`${failed.length} package(s) missing from npm after publish:\n`);
    for (const { name, version, reason } of failed) {
      console.error(`  • ${name}@${version}${reason ? ` — ${reason}` : ''}`);
      console.log(`::error title=npm package missing::${name}@${version}${reason ? ` — ${reason}` : ''}`);
    }
    console.error(
      '\nThis usually means the package was not included in the changeset or\n' +
      'the publish step failed silently.  Check the release logs and re-run\n' +
      '`pnpm publish -r --filter <package>` for the affected package(s).\n'
    );
  }
  if (failed.length > 0 || unverified.length > 0) process.exit(1);

  console.log('All packages are published. 🎉');
}

main().catch(err => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
