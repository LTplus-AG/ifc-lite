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
 *   --budget <ms>   Wall-clock cap on the whole verification (default: none).
 *                   Each `npm view` is also capped at 30 s. Past the budget no
 *                   further query runs and what is left is reported unverified.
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
 * log reports which were published, which failed and which were never
 * attempted, an ::error names them, and the run exits 1. Otherwise only the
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
  return parsed;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Query npm for the published version of `name@version`.
 *
 * Returns `{ ok, error }`. `npm view` exits non-zero both for the answer this
 * script is looking for ("that version is not published", E404) and for every
 * way the query itself can fail — no network, a 5xx from the registry, an
 * expired token, a proxy refusing CONNECT. Collapsing those to a bare `false`
 * made a registry outage read exactly like a missing publish, so the failure
 * text is carried out and printed with the ❌ line instead of discarded.
 */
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
const budgetSpent = () => Date.now() >= deadline;

function queryPublished(name, version) {
  if (budgetSpent()) {
    return { ok: false, error: new Error('not checked: the verification --budget was spent') };
  }
  try {
    const result = execSync(`npm view ${name}@${version} version`, {
      stdio: 'pipe',
      timeout: QUERY_TIMEOUT_MS,
      killSignal: 'SIGKILL',
    });
    return { ok: result.toString().trim() === version, error: null };
  } catch (error) {
    if (error.code === 'ETIMEDOUT' || error.signal === 'SIGKILL') {
      return { ok: false, error: new Error(`npm view timed out after ${QUERY_TIMEOUT_MS / 1000}s`) };
    }
    return { ok: false, error };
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
  for (const parent of ['packages', 'apps']) {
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
 * out (this run or earlier), which failed to publish, and which were never
 * attempted (changesets stops after a failure, e.g. 21 of 35 on run
 * 46256234582). A package this run published can still be propagating; it is
 * reported as such, not as missing.
 */
function reportFailedRelease(plan) {
  const key = (p) => `${p.name}@${p.version}`;
  const failedNow = new Map(plan.failedPackages.map((p) => [key(p), p]));
  const publishedNow = new Set(plan.publishedNow.map(key));
  const groups = { published: [], visibleEarlier: [], notYetVisible: [], failed: [], neverAttempted: [] };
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
      `${groups.neverAttempted.length} never attempted.`,
  );
  if (groups.neverAttempted.length > 0) {
    console.log(
      `::error title=npm packages never attempted::${groups.neverAttempted.length} package(s) not on npm and not attempted ` +
        `by this run: ${groups.neverAttempted.join(', ')}`,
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
  deadline = Date.now() + budget;

  const packagePaths = getWorkspacePackages();
  // Distinct from "every package is private": finding no package.json at all
  // means the discovery step itself failed, and exiting 0 there would report a
  // release as verified having checked nothing.
  if (packagePaths.length === 0) {
    refuse('No package.json found under packages/ or apps/ — nothing was verified.');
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
        `manifest(s) under packages/ and apps/, expected at least ${PUBLISHABLE_FLOOR}. ` +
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
  const report = (pkg, res, extra = '') => {
    if (res.ok) {
      console.log(`  ✅  ${pkg.name}@${pkg.version}`);
      return;
    }
    const reason = npmReason(res.error);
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
  const notChecked = { ok: false, error: new Error('not checked: no polling round reached it') };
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

  for (let round = 1; round <= retries && pending.length > 0 && !budgetSpent(); round++) {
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
      console.log(`  ⏳  ${pending.length} package(s) not yet visible — waiting ${delay / 1000}s (round ${round}/${retries})…`);
      await sleep(delay);
    }
  }
  for (const pkg of pending) {
    report(pkg, lastResults.get(pkg), notPublishedNow.has(pkg) ? ', and this run did not publish it' : '');
  }

  console.log();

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
    process.exit(1);
  }

  console.log('All packages are published. 🎉');
}

main().catch(err => {
  console.error('Unexpected error:', err);
  process.exit(1);
});
