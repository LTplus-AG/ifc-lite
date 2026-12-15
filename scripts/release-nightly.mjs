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
 * The workflow orders the steps; this script makes the decisions:
 *
 *   target   Whether this run's commit ships: main's tip, with a green gate
 *            on main's own CI (see `mainGateVerdict`), because npm provenance
 *            names GITHUB_SHA. Run before the build and again (`--recheck`)
 *            right before publishing. The 40-commit first-parent walk, as in
 *            deploy-nightly.yml, only proves something is green: none fails.
 *   pending  Is there anything to snapshot. Counted by @changesets/read's
 *            file rule (lib/pending-changesets.mjs), before any install.
 *   prune    Strips, on the runner only, the held changeset entries
 *            (lib/nightly-hold.mjs) and records which held packages lost one.
 *   vet      Is the publish plan safe. Reads `changeset publish-plan` output
 *            after `changeset version --snapshot nightly`, drops what cannot
 *            ship as a nightly (see `vetPlan`) and writes the rest retagged
 *            to `nightly`. Skips when every planned package's current
 *            `nightly` tag already names this commit (a re-run, or no green
 *            commit since the last nightly).
 *   verify   Packs each allowlisted package and runs its smoke test against
 *            npm's published dependencies; a failure leaves it out.
 *
 *   node scripts/release-nightly.mjs target [--recheck]
 *   node scripts/release-nightly.mjs pending
 *   node scripts/release-nightly.mjs prune --out <held.json>
 *   node scripts/release-nightly.mjs vet --plan <publish-plan.json> --held <held.json> --out <vetted.json> --sha <commit>
 *   node scripts/release-nightly.mjs verify --plan <vetted.json> --dir <scratch dir outside the repo>
 *
 * Results go to $GITHUB_OUTPUT (`sha`, `count`, `publish`) and a line to
 * $GITHUB_STEP_SUMMARY. Inputs for `target`: REPO, GH_TOKEN.
 */

import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

import { RED_CONCLUSIONS, ghApiWithRetry } from './ci-release-cadence.mjs';
import { readManifests } from './check-publish-guards.mjs';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { NIGHTLY_ALLOW, heldBack, pruneChangesets, staleReason, verifyAllowed } from './lib/nightly-hold.mjs';
import { pendingChangesets } from './lib/pending-changesets.mjs';

/** The repo's composite verdict on a push to main; deploy-nightly.yml gates on the same check. */
export const CI_GATE = 'Build + WASM + Rust + Node';
/** First-parent commits walked from main's tip, as deploy-nightly.yml. */
export const MAX_WALK = 40;
export const NIGHTLY_TAG = 'nightly';

/** The workflow whose push run on main carries the gate. */
export const CI_WORKFLOW = 'test.yml';

/**
 * The gate's verdict for one commit from main's own CI: the gate job of the
 * LATEST test.yml `push` run on `main` (readTarget's query selects `runs`),
 * so a green queue or PR run of the same commit cannot hide a red main run.
 * `absent`: no such run (yet, or ever for the inner commits of a multi-commit
 * push). A run still going, a re-run included, gives its status. A finished
 * run with no gate job gives its conclusion, or `no-gate` if that is green
 * (the gate was renamed), so it warns rather than reads as pending. The run
 * is read again after the gate: a re-run started since the listing makes the
 * gate just read stale, so it counts as that re-run's status, never green.
 * @param {{id: number, check_suite_id: number, run_attempt: number, status: string, conclusion: string|null, created_at: string}[]} runs
 * @param {(run: {check_suite_id: number}) => {status: string, conclusion: string|null}|null} gateJobOf
 * @param {(run: {id: number}) => {status: string, run_attempt: number}} runNow
 */
export function mainGateVerdict(runs, gateJobOf, runNow) {
  const last = [...runs]
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id)
    .at(-1);
  if (!last) return 'absent';
  if (last.status !== 'completed') return last.status;
  const job = gateJobOf(last);
  const now = runNow(last);
  if (now.status !== 'completed' || now.run_attempt !== last.run_attempt) return now.status === 'completed' ? 'pending' : now.status;
  if (job) return job.conclusion || job.status;
  return last.conclusion && last.conclusion !== 'success' ? last.conclusion : 'no-gate';
}

/**
 * Walk main's first-parent line from `tip` and return the tip's verdict and
 * the newest commit whose gate is green. `parentOf` and `verdictOf` are the
 * GitHub reads.
 * @param {{ tip: string, parentOf: (sha: string) => string|null, verdictOf: (sha: string) => string, max?: number }} input
 * @returns {{ tip: {sha: string, verdict: string}, sha: string|null, skipped: {sha: string, verdict: string}[] }}
 */
export function pickGreenCommit({ tip, parentOf, verdictOf, max = MAX_WALK }) {
  const skipped = [];
  let first = { sha: tip, verdict: 'unread' };
  let sha = tip;
  for (let i = 0; i < max && sha; i++) {
    const verdict = verdictOf(sha);
    if (i === 0) first = { sha, verdict };
    if (verdict === 'success') return { tip: first, sha, skipped };
    skipped.push({ sha, verdict });
    sha = parentOf(sha);
  }
  return { tip: first, sha: null, skipped };
}

/**
 * Gate conclusions that hold the nightly until main changes. Not `absent`:
 * main's push run for the commit may simply not exist yet.
 */
const SETTLED_NOT_GREEN = [...RED_CONCLUSIONS, 'skipped', 'neutral', 'stale', 'no-gate'];

/** The snapshot suffix Changesets writes for `sha` (`{commit-short}` is the first 7 characters). */
export const commitSuffix = (sha) => `.g${sha.slice(0, 7)}`;

/** True for a nightly snapshot version of `sha`: `X.Y.Z-nightly-<14 digits>.g<7 hex>`. */
export function isNightlyOf(version, sha) {
  const m = /^\d+\.\d+\.\d+-nightly-\d{14}(\.g[0-9a-f]{7})$/.exec(String(version ?? ''));
  return m !== null && m[1] === commitSuffix(sha);
}

/** Packages a nightly cannot serve, and why. */
export const NIGHTLY_EXCLUDED = new Map([
  // Its install downloads the binary from the `server-v<own version>` GitHub
  // release, which only the stable release creates (packages/server-bin/src/binary.ts).
  ['@ifc-lite/server-bin', 'its binary comes from the server-v<version> GitHub release, which only the stable release creates'],
]);

/** Any nightly snapshot version, of any commit. */
const NIGHTLY_VERSION = /^\d+\.\d+\.\d+-nightly-\d{14}\.g[0-9a-f]{7}$/;

/**
 * Vet a `changeset publish-plan` plan (its `plan` array of dependency-ordered
 * chunks) and return it retagged to `nightly`. `publish-plan` has no `--tag`
 * and `publish --from-pack-dir` refuses one, so the tag is set here, in the
 * plan that `changeset pack` and `publish --from-pack-dir` then follow.
 *
 * DROPPED, with a warning, and so is every planned package that depends on
 * one (they would pin a version npm does not have):
 *   - a stable version (a public package whose version is not on npm and has
 *     no changeset): it belongs to the stable release, not to `nightly`;
 *   - a package not on npm at all: a nightly must never be its first version
 *     (npm would point `latest` at it), and trusted publishing cannot create
 *     a package anyway (E404 on PUT). Its first version is published by hand;
 *   - a package in NIGHTLY_EXCLUDED, held back, or built against a held
 *     package's unreleased source (lib/nightly-hold.mjs, `stale`).
 * REFUSED, failing the run: a private package, a git-tag entry, or a nightly
 * of another commit. None can happen unless something upstream broke.
 *
 * @param {{ plan: {kind: string, name: string, version: string, tag?: string}[][], sha: string,
 *   privateNames: Set<string>, tagsOf: (name: string) => Record<string, string>|null,
 *   depsOf: (name: string) => string[], stale?: Set<string> }} input
 * @returns {{ plan: object[][], releases: object[], dropped: string[], problems: string[] }}
 */
export function vetPlan({ plan, sha, privateNames, tagsOf, depsOf, stale = new Set() }) {
  const held = heldBack(depsOf, (n) => privateNames.has(n));
  const problems = [];
  const why = new Map();
  const entries = plan.flat();
  for (const entry of entries) {
    const id = `${entry.name}@${entry.version}`;
    const staleWhy = staleReason(entry.name, depsOf, stale);
    if (entry.kind !== 'publish') problems.push(`${id}: unexpected ${entry.kind} entry (nightlies create no git tags)`);
    else if (privateNames.has(entry.name)) problems.push(`${id}: the package is private`);
    else if (NIGHTLY_VERSION.test(entry.version) && !isNightlyOf(entry.version, sha)) problems.push(`${id}: a nightly of another commit than ${sha.slice(0, 9)}`);
    else if (NIGHTLY_EXCLUDED.has(entry.name)) why.set(entry.name, `${id}: ${NIGHTLY_EXCLUDED.get(entry.name)}`);
    else if (held.has(entry.name)) why.set(entry.name, `${id}: held back: create-ifc-lite 1.16.2 (SCAFFOLD_PINNED) or an allowlisted package (NIGHTLY_ALLOW) uses its npm version`);
    else if (staleWhy) why.set(entry.name, `${id}: ${staleWhy}`);
    else if (!isNightlyOf(entry.version, sha)) why.set(entry.name, `${id}: a stable version, left to the stable release`);
    else if (!tagsOf(entry.name)?.latest) why.set(entry.name, `${id}: not on npm yet; its first version is published by hand (RELEASE.md, "Publish Authentication")`);
  }
  const kept = dropFromPlan(plan, why, depsOf).map((chunk) => chunk.map((e) => (e.kind === 'publish' ? { ...e, tag: NIGHTLY_TAG } : e)));
  return { plan: kept, releases: kept.flat().filter((e) => e.kind === 'publish'), dropped: [...why.values()], problems };
}

/** `plan` without the packages `why` names and, added to `why`, every planned package depending on one. */
function dropFromPlan(plan, why, depsOf) {
  for (let grew = true; grew; ) {
    grew = false;
    for (const entry of plan.flat()) {
      const dep = why.has(entry.name) ? null : depsOf(entry.name).find((d) => why.has(d));
      if (dep) {
        why.set(entry.name, `${entry.name}@${entry.version}: depends on ${dep}, which is not published`);
        grew = true;
      }
    }
  }
  return plan.map((chunk) => chunk.filter((e) => !why.has(e.name))).filter((chunk) => chunk.length > 0);
}

/**
 * True when every package the plan publishes already has `nightly` on this
 * commit. Allowlisted packages count only when nothing else is planned, so
 * one failing its smoke test does not make every later run republish the rest.
 * @param {{ releases: {name: string}[], sha: string, nightlyOf: (name: string) => string|null }} input
 */
export function alreadyPublished({ releases, sha, nightlyOf }) {
  return [releases.filter((r) => !NIGHTLY_ALLOW.has(r.name)), releases].find((l) => l.length > 0)?.every((r) => isNightlyOf(nightlyOf(r.name), sha)) ?? false;
}

// ------------------------------------------------------------------ the CLI

/** Each workspace manifest (with its `dir`), and each package's workspace dependencies. */
function manifestsOf(cwd) {
  const manifests = new Map(readManifests(cwd).map((m) => [m.json.name, { ...m.json, dir: join(cwd, dirname(m.path)) }]));
  const depsOf = (name) => ['dependencies', 'peerDependencies', 'optionalDependencies'].flatMap((k) => Object.keys(manifests.get(name)?.[k] ?? {})).filter((d) => manifests.has(d));
  return { manifests, depsOf };
}

const execFileAsync = promisify(execFile);
/**
 * The GitHub reads behind `target`: main's first parents, main's own test.yml
 * push runs of each commit, and the gate's check run in that run's check suite.
 * @param {Record<string, string|undefined>} env
 * @param {(args: string[]) => string} [api] `gh api` with these arguments, returning stdout
 */
export function readTarget(env, api = ghApiWithRetry) {
  const ghJson = (args) => JSON.parse(api(args));
  const repo = env.REPO;
  if (!repo || !repo.includes('/')) throw new Error('REPO (owner/name) is required');
  // The listing starts at main's tip and usually covers the walk; a commit
  // missing from it (a long side branch merged in) is read on its own.
  const commits = ghJson([`repos/${repo}/commits?sha=main&per_page=100`, '--jq', '[.[] | {sha, parent: (.parents[0].sha // null)}]']);
  const tip = commits[0]?.sha;
  if (!tip) throw new Error(`could not read main of ${repo}`);
  const listed = new Map(commits.map((c) => [c.sha, c.parent]));
  const parentOf = (sha) => (listed.has(sha) ? listed.get(sha) : ghJson([`repos/${repo}/commits/${sha}`, '--jq', '{parent: (.parents[0].sha // null)}']).parent);
  const verdictOf = (sha) => {
    const page = ghJson([`repos/${repo}/actions/workflows/${CI_WORKFLOW}/runs?head_sha=${sha}&event=push&branch=main&per_page=100`, '--jq', '{total: .total_count, runs: [.workflow_runs[] | {id, check_suite_id, run_attempt, status, conclusion, created_at}]}']);
    // A partial read cannot prove "green", and it must not read as "absent" either.
    if (page.total > page.runs.length) throw new Error(`more ${CI_WORKFLOW} push runs on ${sha.slice(0, 9)} than one page returned`);
    return mainGateVerdict(page.runs, gateJobOf, (r) => ghJson([`repos/${repo}/actions/runs/${r.id}`, '--jq', '{status, run_attempt}']));
  };
  // The run's check suite holds its jobs' check runs: one small read for the gate.
  const gateJobOf = (r) => ghJson([`repos/${repo}/check-suites/${r.check_suite_id}/check-runs`, '--method', 'GET', '-f', `check_name=${CI_GATE}`, '-f', 'filter=latest', '--jq', '[.check_runs[] | {status, conclusion}]']).at(-1) ?? null;
  return pickGreenCommit({ tip, parentOf, verdictOf });
}

const countPending = (cwd) => pendingChangesets(cwd).length;

/** A package's npm dist-tags, or null when npm has no such package. */
async function npmDistTags(name) {
  try {
    const { stdout } = await execFileAsync('npm', ['view', name, 'dist-tags', '--json'], { encoding: 'utf8', timeout: 30_000 });
    return stdout.trim() ? JSON.parse(stdout) : {};
  } catch (error) {
    // As verify-npm-publish.js: npm's own E404 line, colour codes stripped.
    // eslint-disable-next-line no-control-regex
    if (/^npm (?:error|ERR!) code E404\b/m.test(String(error.stderr ?? '').replace(/\x1b\[[0-9;]*m/g, ''))) return null;
    throw error;
  }
}

/** `distTags` for every name, eight requests at a time. */
async function readDistTags(names, distTags) {
  const tags = new Map();
  const queue = [...names];
  const worker = async () => {
    for (let name = queue.shift(); name !== undefined; name = queue.shift()) tags.set(name, await distTags(name));
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return tags;
}

function argValue(argv, flag) {
  const i = argv.indexOf(flag);
  if (i === -1 || !argv[i + 1]) throw new Error(`${flag} <value> is required`);
  return argv[i + 1];
}

/**
 * @param {string[]} argv
 * @param {{ env?: Record<string, string|undefined>, cwd?: string, target?: typeof readTarget, pending?: typeof countPending,
 *   distTags?: typeof npmDistTags, verify?: typeof verifyAllowed }} [deps]
 * @returns {Promise<{ code: number, outputs: Record<string, string>, line: string }>}
 */
export async function run(argv, { env = process.env, cwd = process.cwd(), target = readTarget, pending = countPending, distTags = npmDistTags, verify = verifyAllowed } = {}) {
  const mode = argv[0];
  const outputs = {};
  let line;
  let code = 0;
  if (mode === 'target') {
    const { tip, sha, skipped } = target(env);
    for (const s of skipped) console.log(`  skipping ${s.sha.slice(0, 9)}: '${CI_GATE}' is ${s.verdict}`);
    const self = env.GITHUB_SHA;
    // Only main's tip, once it is green. A run whose commit main has moved
    // past skips, even when that commit is green.
    const publish = tip.sha === self && tip.verdict === 'success';
    outputs.sha = publish ? self : '';
    if (publish) {
      line = `nightly target: ${self} (main's tip, with a green '${CI_GATE}')`;
    } else if (sha) {
      if (tip.verdict === 'success') {
        line = `nightly skipped: this run is for ${String(self).slice(0, 9)}, but main's tip is ${tip.sha.slice(0, 9)}, which is green; this run publishes nothing`;
      } else {
        // A tip still in CI is routine; a settled non-green one holds every run.
        if (SETTLED_NOT_GREEN.includes(tip.verdict)) {
          console.log(`::warning title=Nightly waits for a green main::main's tip ${tip.sha.slice(0, 9)} has '${CI_GATE}' ${tip.verdict}; no nightly until main is green again`);
        }
        line = `nightly skipped: main's tip ${tip.sha.slice(0, 9)} is not green ('${CI_GATE}' ${tip.verdict}; this run is for ${String(self).slice(0, 9)}); this run publishes nothing`;
      }
    } else {
      // None green in 40 commits is main red for a day, or a renamed gate that
      // reads `absent` everywhere: loud, as deploy-nightly.yml, so the
      // scheduled-failure report opens an issue.
      line = `nightly failed: no commit in the last ${MAX_WALK} on main has a green '${CI_GATE}' (main red that long, or the gate was renamed)`;
      console.log(`::error title=No green commit for the nightly::${line}`);
      code = 1;
    }
    // The recheck runs after the build: a skip there is a built nightly that
    // never shipped, and a run that ends green must still say so.
    if (!publish && sha && argv.includes('--recheck')) {
      console.log(`::warning title=Nightly built but not published::main moved or went red during the build; ${line}`);
    }
  } else if (mode === 'pending') {
    const count = await pending(cwd);
    outputs.count = String(count);
    line = count === 0 ? 'nightly skipped: no pending changesets, nothing to snapshot' : `nightly: ${count} pending changeset(s)`;
  } else if (mode === 'prune') {
    const out = argValue(argv, '--out'); // read before any edit
    const { default: parseChangeset } = await import('@changesets/parse'); // here: `target` and `pending` run before `pnpm install`
    const files = pendingChangesets(cwd);
    const parsed = files.map((file) => ({ file, ...parseChangeset(readFileSync(join(cwd, '.changeset', file), 'utf8')) }));
    const { manifests, depsOf } = manifestsOf(cwd);
    const { kept, edits, stale } = pruneChangesets(parsed, heldBack(depsOf, (n) => manifests.get(n)?.private === true));
    for (const e of edits) {
      const path = join(cwd, '.changeset', e.file);
      if (e.content === null) rmSync(path);
      else writeFileSync(path, e.content);
      console.log(`  ${e.file}: held back ${e.held.join(', ')}${e.content === null ? ' (removed)' : ''}`);
    }
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, `${JSON.stringify({ stale }, null, 2)}\n`);
    outputs.count = String(kept);
    line = `nightly: ${kept} of ${files.length} changeset(s) left after holding back what create-ifc-lite 1.16.2 pins; ${stale.length} held package(s) are ahead of npm`;
  } else if (mode === 'vet') {
    const sha = argValue(argv, '--sha');
    const out = argValue(argv, '--out');
    const file = JSON.parse(readFileSync(argValue(argv, '--plan'), 'utf8'));
    if (file?.version !== 1 || !Array.isArray(file.plan)) throw new Error('not a version 1 publish plan');
    const { manifests, depsOf } = manifestsOf(cwd);
    const privateNames = new Set([...manifests.values()].filter((m) => m.private === true).map((m) => m.name));
    const tags = await readDistTags(file.plan.flat().filter((e) => e.kind === 'publish').map((e) => e.name), distTags);
    const stale = new Set(JSON.parse(readFileSync(argValue(argv, '--held'), 'utf8')).stale);
    const { plan, releases, dropped, problems } = vetPlan({ plan: file.plan, sha, privateNames, tagsOf: (name) => tags.get(name), depsOf, stale });
    for (const d of dropped) console.log(`::warning title=Left out of the nightly::${d}`);
    const list = releases.map((r) => `${r.name}@${r.version} (${r.tag})`);
    for (const l of list) console.log(`  ${l}`);
    if (problems.length > 0) {
      for (const p of problems) console.log(`::error title=Nightly publish plan refused::${p}`);
      outputs.publish = 'false';
      code = 1;
      line = `nightly refused: ${problems.length} problem(s) in the publish plan; nothing published`;
    } else if (releases.length === 0) {
      outputs.publish = 'false';
      line = 'nightly skipped: the publish plan is empty';
    } else if (alreadyPublished({ releases, sha, nightlyOf: (name) => tags.get(name)?.[NIGHTLY_TAG] })) {
      outputs.publish = 'false';
      line = `nightly skipped: every package's "${NIGHTLY_TAG}" tag already names ${sha.slice(0, 9)}`;
    } else {
      writeFileSync(out, `${JSON.stringify({ version: 1, plan }, null, 2)}\n`);
      outputs.publish = 'true';
      line = `nightly: ${releases.length} package(s) to publish to "${NIGHTLY_TAG}" from ${sha.slice(0, 9)}\n\n\`\`\`\n${list.join('\n')}\n\`\`\``;
    }
  } else if (mode === 'verify') {
    const planPath = argValue(argv, '--plan');
    const { plan } = JSON.parse(readFileSync(planPath, 'utf8'));
    const { manifests, depsOf } = manifestsOf(cwd);
    const names = plan.flat().map((e) => e.name).filter((n) => NIGHTLY_ALLOW.has(n));
    const failed = verify({ names, dirOf: (n) => manifests.get(n).dir, root: cwd, workDir: argValue(argv, '--dir') });
    const why = new Map([...failed].map(([n, error]) => [n, `${n}: its smoke test failed against npm's published dependencies (${error})`]));
    const kept = dropFromPlan(plan, why, depsOf);
    for (const d of why.values()) console.log(`::warning title=Left out of the nightly::${d}`);
    writeFileSync(planPath, `${JSON.stringify({ version: 1, plan: kept }, null, 2)}\n`);
    outputs.publish = String(kept.length > 0);
    line = `nightly: ${names.length - failed.size} of ${names.length} allowlisted package(s) passed their smoke test; ${kept.flat().length} package(s) to publish`;
  } else {
    throw new Error('usage: release-nightly.mjs target [--recheck] | pending | prune | vet | verify (see the header)');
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
