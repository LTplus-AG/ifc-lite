#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Nightly snapshot releases: the decisions behind release.yml's `nightly` job.
 *
 * Once a day (and on `workflow_dispatch`) the job publishes Changesets
 * snapshot versions of every package with a pending changeset to the npm
 * `nightly` dist-tag, e.g. `2.0.0-nightly-20261215031700.g1a2b3c4`
 * (.changeset/config.json `snapshot`: the calculated next version, then
 * `nightly-<UTC datetime>.g<commit>`). Nothing is committed and no git tag
 * is created: the versioned tree only exists on the runner. It runs inside
 * release.yml in the `release-publish` environment because npm trusted
 * publishing matches on exactly that workflow file and environment.
 *
 * The workflow orders the steps; this script makes the three decisions:
 *
 *   target   Which commit. The newest commit on main's first-parent line
 *            whose latest `Build + WASM + Rust + Node` run succeeded, the
 *            walk deploy-nightly.yml uses (40 commits, one named check per
 *            commit, so no page to fall off). None green: skip, with a warning.
 *   pending  Is there anything to snapshot. Counted with @changesets/read
 *            from the target tree, as release.yml's `changesets-read` step.
 *   vet      Is the publish plan safe. Reads `changeset publish-plan` output
 *            after `changeset version --snapshot nightly` and refuses unless
 *            every entry is a nightly version of THIS commit and no entry is
 *            a private package; writes the plan retagged to `nightly`. A stable version in the
 *            plan (a public package whose version is not on npm and has no
 *            changeset) would otherwise go out under `nightly` and preempt the
 *            stable release; that fails the run instead. Skips when every
 *            planned package's current `nightly` tag already names this
 *            commit (a re-run, or no green commit since the last nightly).
 *
 *   node scripts/release-nightly.mjs target
 *   node scripts/release-nightly.mjs pending
 *   node scripts/release-nightly.mjs vet --plan <publish-plan.json> --out <vetted.json> --sha <commit>
 *
 * Results go to $GITHUB_OUTPUT (`sha`, `count`, `publish`) and a line to
 * $GITHUB_STEP_SUMMARY. Inputs for `target`: REPO, GH_TOKEN.
 */

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';

import { ghApiWithRetry } from './ci-release-cadence.mjs';
import { readManifests } from './check-publish-guards.mjs';
import { isMainEntry } from './lib/is-main-entry.mjs';

/** The repo's composite verdict on a push to main; deploy-nightly.yml gates on the same check. */
export const CI_GATE = 'Build + WASM + Rust + Node';
/** First-parent commits walked from main's tip, as deploy-nightly.yml. */
export const MAX_WALK = 40;
export const NIGHTLY_TAG = 'nightly';

/**
 * The verdict of the LATEST run of the gate on one commit: a re-run that
 * failed after a success is not green. `absent` when the gate never ran.
 * @param {{started_at?: string, conclusion?: string|null, status?: string}[]} runs
 */
export function latestVerdict(runs) {
  const last = [...runs].sort((a, b) => String(a.started_at ?? '').localeCompare(String(b.started_at ?? ''))).at(-1);
  if (!last) return 'absent';
  return last.conclusion || last.status || 'pending';
}

/**
 * Walk main's first-parent line from `tip` and return the newest commit whose
 * gate is green. `parentOf` and `verdictOf` are the GitHub reads.
 * @param {{ tip: string, parentOf: (sha: string) => string|null, verdictOf: (sha: string) => string, max?: number }} input
 * @returns {{ sha: string|null, skipped: {sha: string, verdict: string}[] }}
 */
export function pickGreenCommit({ tip, parentOf, verdictOf, max = MAX_WALK }) {
  const skipped = [];
  let sha = tip;
  for (let i = 0; i < max && sha; i++) {
    const verdict = verdictOf(sha);
    if (verdict === 'success') return { sha, skipped };
    skipped.push({ sha, verdict });
    sha = parentOf(sha);
  }
  return { sha: null, skipped };
}

/** The snapshot suffix Changesets writes for `sha` (`{commit-short}` is the first 7 characters). */
export const commitSuffix = (sha) => `.g${sha.slice(0, 7)}`;

/** True for a nightly snapshot version of `sha`: `X.Y.Z-nightly-<14 digits>.g<7 hex>`. */
export function isNightlyOf(version, sha) {
  const m = /^\d+\.\d+\.\d+-nightly-\d{14}(\.g[0-9a-f]{7})$/.exec(String(version ?? ''));
  return m !== null && m[1] === commitSuffix(sha);
}

/**
 * Vet a `changeset publish-plan` plan (its `plan` array of dependency-ordered
 * chunks) and return it retagged to `nightly`, with the packages it publishes
 * and every reason to refuse. `publish-plan` has no `--tag` and
 * `publish --from-pack-dir` refuses one, so the tag is set here, in the plan
 * that `changeset pack` and `publish --from-pack-dir` then follow.
 * @param {{ plan: {kind: string, name: string, version: string, tag?: string}[][], sha: string, privateNames: Set<string> }} input
 */
export function vetPlan({ plan, sha, privateNames }) {
  const releases = [];
  const problems = [];
  const retagged = plan.map((chunk) => chunk.map((entry) => {
    const id = `${entry.name}@${entry.version}`;
    if (entry.kind !== 'publish') {
      problems.push(`${id}: unexpected ${entry.kind} entry (nightlies create no git tags)`);
      return entry;
    }
    if (privateNames.has(entry.name)) problems.push(`${id}: the package is private`);
    if (!isNightlyOf(entry.version, sha)) {
      problems.push(`${id}: not a nightly snapshot of ${sha.slice(0, 9)}; a stable version here would ship under "${NIGHTLY_TAG}" ahead of the stable release`);
    }
    const release = { ...entry, tag: NIGHTLY_TAG };
    releases.push(release);
    return release;
  }));
  return { plan: retagged, releases, problems };
}

/**
 * True when every package the plan publishes already has `nightly` on this
 * commit, so publishing again would only add identical builds.
 * @param {{ releases: {name: string}[], sha: string, nightlyOf: (name: string) => string|null }} input
 */
export function alreadyPublished({ releases, sha, nightlyOf }) {
  return releases.length > 0 && releases.every((r) => isNightlyOf(nightlyOf(r.name), sha));
}

// ------------------------------------------------------------------ the CLI

const ghJson = (args) => JSON.parse(ghApiWithRetry(args));

function readTarget(env) {
  const repo = env.REPO;
  if (!repo || !repo.includes('/')) throw new Error('REPO (owner/name) is required');
  const tip = ghJson([`repos/${repo}/commits/main`, '--jq', '{sha}']).sha;
  // One listing usually covers the walk; a commit missing from it is read on its own.
  const listed = new Map(ghJson([`repos/${repo}/commits?sha=${tip}&per_page=100`, '--jq', '[.[] | {sha, parent: (.parents[0].sha // null)}]']).map((c) => [c.sha, c.parent]));
  const parentOf = (sha) => (listed.has(sha) ? listed.get(sha) : ghJson([`repos/${repo}/commits/${sha}`, '--jq', '{parent: (.parents[0].sha // null)}']).parent);
  const verdictOf = (sha) => {
    const page = ghJson(['--method', 'GET', `repos/${repo}/commits/${sha}/check-runs`, '-f', `check_name=${CI_GATE}`, '-F', 'per_page=100', '--jq', '{total: .total_count, runs: [.check_runs[] | {started_at, conclusion, status}]}']);
    // A partial read cannot prove "green", and it must not read as "absent" either.
    if (page.total > page.runs.length) throw new Error(`more '${CI_GATE}' runs on ${sha.slice(0, 9)} than one page returned`);
    return latestVerdict(page.runs);
  };
  return pickGreenCommit({ tip, parentOf, verdictOf });
}

/** The pending changesets in `cwd`, read as changesets/action reads them. */
async function countPending(cwd) {
  const req = createRequire(createRequire(join(cwd, '/')).resolve('@changesets/cli/package.json'));
  const { readPreState } = await import(req.resolve('@changesets/pre'));
  const { readChangesets } = await import(req.resolve('@changesets/read'));
  const pre = await readPreState(cwd);
  if (pre?.mode === 'pre') throw new Error('changesets is in pre mode; snapshot releases are not allowed there');
  return (await readChangesets(cwd)).length;
}

/** The `nightly` dist-tag of a package on npm, or null (no tag, or no package). */
function npmNightly(name) {
  try {
    return execFileSync('npm', ['view', name, `dist-tags.${NIGHTLY_TAG}`], { encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim() || null;
  } catch (error) {
    if (/E404|404 Not Found/.test(`${error.stderr ?? ''}`)) return null;
    throw error;
  }
}

function argValue(argv, flag) {
  const i = argv.indexOf(flag);
  if (i === -1 || !argv[i + 1]) throw new Error(`${flag} <value> is required`);
  return argv[i + 1];
}

/**
 * @param {string[]} argv
 * @param {{ env?: Record<string, string|undefined>, cwd?: string, target?: typeof readTarget, pending?: typeof countPending, nightlyOf?: typeof npmNightly }} [deps]
 * @returns {Promise<{ code: number, outputs: Record<string, string>, line: string }>}
 */
export async function run(argv, { env = process.env, cwd = process.cwd(), target = readTarget, pending = countPending, nightlyOf = npmNightly } = {}) {
  const mode = argv[0];
  const outputs = {};
  let line;
  let code = 0;
  if (mode === 'target') {
    const { sha, skipped } = target(env);
    for (const s of skipped) console.log(`  skipping ${s.sha.slice(0, 9)}: '${CI_GATE}' is ${s.verdict}`);
    outputs.sha = sha ?? '';
    line = sha
      ? `nightly target: ${sha} (newest commit on main with a green '${CI_GATE}')`
      : `nightly skipped: no commit in the last ${MAX_WALK} on main has a green '${CI_GATE}'`;
    if (!sha) console.log(`::warning title=Nightly skipped::${line}`);
  } else if (mode === 'pending') {
    const count = await pending(cwd);
    outputs.count = String(count);
    line = count === 0 ? 'nightly skipped: no pending changesets, nothing to snapshot' : `nightly: ${count} pending changeset(s)`;
  } else if (mode === 'vet') {
    const sha = argValue(argv, '--sha');
    const out = argValue(argv, '--out');
    const file = JSON.parse(readFileSync(argValue(argv, '--plan'), 'utf8'));
    if (file?.version !== 1 || !Array.isArray(file.plan)) throw new Error('not a version 1 publish plan');
    const privateNames = new Set(readManifests(cwd).filter((m) => m.json.private === true).map((m) => m.json.name));
    const { plan, releases, problems } = vetPlan({ plan: file.plan, sha, privateNames });
    for (const r of releases) console.log(`  ${r.name}@${r.version} -> ${r.tag}`);
    if (problems.length > 0) {
      for (const p of problems) console.log(`::error title=Nightly publish plan refused::${p}`);
      outputs.publish = 'false';
      code = 1;
      line = `nightly refused: ${problems.length} problem(s) in the publish plan; nothing published`;
    } else if (releases.length === 0) {
      outputs.publish = 'false';
      line = 'nightly skipped: the publish plan is empty';
    } else if (alreadyPublished({ releases, sha, nightlyOf })) {
      outputs.publish = 'false';
      line = `nightly skipped: every package's "${NIGHTLY_TAG}" tag already names ${sha.slice(0, 9)}`;
    } else {
      writeFileSync(out, `${JSON.stringify({ version: 1, plan }, null, 2)}\n`);
      outputs.publish = 'true';
      line = `nightly: ${releases.length} package(s) to publish to "${NIGHTLY_TAG}" from ${sha.slice(0, 9)}`;
    }
  } else {
    throw new Error('usage: release-nightly.mjs target | pending | vet --plan <file> --out <file> --sha <commit>');
  }
  console.log(line);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, Object.entries(outputs).map(([k, v]) => `${k}=${v}\n`).join(''));
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${line}\n`);
  return { code, outputs, line };
}

if (isMainEntry(import.meta.url)) {
  run(process.argv.slice(2)).then(
    (r) => { process.exitCode = r.code; },
    (err) => { console.error(`[release-nightly] ERROR: ${err.message}`); process.exitCode = 1; },
  );
}
