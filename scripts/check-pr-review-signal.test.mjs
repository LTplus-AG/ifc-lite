/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * Regression harness for the #3312 gate as a PROCESS: real argv, real config
 * reads, real exit codes. `scripts/lib/pr-review-signal.test.mjs` covers the
 * classification; this covers the parts that only exist once there is an
 * `process.exit` to get wrong.
 *
 * The rollup and the review descriptions arrive through `--state-file`, so
 * every branch below is driven without a network, a token, or a real PR — and
 * the SAME `evaluate` runs in CI as runs here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expandJobNames, pullRequestBranchFilterKeys } from './lib/pr-review-signal.mjs';
import { evaluate } from './check-pr-review-signal.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..');
const GATE = join(HERE, 'check-pr-review-signal.mjs');
const GITHUB_READS = join(HERE, 'lib/review-signal-github.mjs');
const CONFIG = join(HERE, 'pr-review-signal.config.json');
const TEST_YML = join(REPO_ROOT, '.github/workflows/test.yml');

const TMP = mkdtempSync(join(tmpdir(), 'pr-review-signal-'));
let seq = 0;

/**
 * A head SHA for the state files that are not about part 3. It is a real
 * 40-hex string because `staleReviews` refuses anything else — see the
 * NO_HEAD_SHA test below, which drives that refusal deliberately.
 */
const ANY_HEAD = '0'.repeat(40);

/**
 * When the head commit was made, for the state files that are not about part 3.
 *
 * `commit.committer.date` on PR #3276's head `1305f778`, read back from the API
 * rather than plausibly invented — an earlier draft of this line said "real"
 * over `14:08:00Z`, which is 80 seconds off the actual `14:09:20Z`. It is LATER
 * than `REVIEW_3276`'s `submitted_at`, so the #3276 fixture exercises the
 * clock's `predates` branch rather than its "cannot rule it out" one (#3729).
 */
const ANY_HEAD_COMMITTED_AT = '2026-08-26T14:09:20Z';

/** Run the gate over a state file EXACTLY as written — no defaults injected. */
function runRaw(state, extra = []) {
  const path = join(TMP, `state-${(seq += 1)}.json`);
  writeFileSync(path, JSON.stringify(state));
  const r = spawnSync(process.execPath, [GATE, '--state-file', path, ...extra], {
    encoding: 'utf8',
  });
  return { code: r.status, output: `${r.stdout}${r.stderr}` };
}

/**
 * Run the gate over a synthetic rollup.
 *
 * The part 3 inputs are defaulted HERE, in the harness, and NOT in the gate:
 * `readStateFile` passes `state.reviews` and `state.headSha` straight through, so a
 * state file that omits them fails closed with NO_REVIEWS / NO_HEAD_SHA. That
 * refusal is asserted by `runRaw` below; defaulting inside the gate would have
 * made it print a part 3 success line over a question nobody answered.
 */
function run(state, extra = []) {
  return runRaw(
    { reviews: [], headSha: ANY_HEAD, headCommittedAt: ANY_HEAD_COMMITTED_AT, ...state },
    extra,
  );
}

/** Write a config variant and return its path. */
function cfgWith(patch, tag) {
  const cfg = { ...JSON.parse(readFileSync(CONFIG, 'utf8')), ...patch };
  const path = join(TMP, `cfg-${tag}.json`);
  writeFileSync(path, JSON.stringify(cfg));
  return path;
}

/**
 * The severity knob forced to `fail`.
 *
 * The SHIPPED default is `warn` (a rate-limited status never self-heals, so a
 * required check on it stays red until a human pushes — see the config's own
 * note). The tests that assert a review finding turns the PR RED therefore pass
 * this explicitly: they are about the DETECTION and the escalation path, not
 * about which default ships, and pinning them to the default would have made
 * them silently change meaning when it moved. Which default ships is asserted
 * on its own, once, below.
 */
const FATAL = () => ['--config', cfgWith({ reviewVerdictSeverity: 'fail' }, 'fatal')];

const LANE = (name, state = 'success') => ({ name, state });
const HEALTHY = ['Typecheck', 'Lint', 'Node tests'];

test('#3810: a poll-budget breach is visibly unknown, not a false MISSING_LANES failure', () => {
  const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
  const result = evaluate({
    required: HEALTHY,
    aliases: new Map(),
    lanes: [LANE('Typecheck', 'in_progress')],
    reviewChecks: [],
    reviews: [],
    headSha: ANY_HEAD,
    headCommittedAt: ANY_HEAD_COMMITTED_AT,
    isFork: false,
    cfg,
    timedOut: true,
    baseRefName: 'main',
  });
  assert.equal(result.ok, true);
  assert.match(result.lines.join('\n'), /LANE_PUBLICATION_TIMEOUT/);
  assert.doesNotMatch(result.lines.join('\n'), /MISSING_LANES/);
});

test('jobs that had not appeared yet are named, with the job each waits for, and never reported as run', () => {
  const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
  const { ok, lines } = evaluate({
    required: HEALTHY,
    aliases: new Map(),
    lanes: [LANE('Typecheck'), LANE('Build', 'in_progress')],
    reviewChecks: [],
    reviews: [],
    headSha: ANY_HEAD,
    headCommittedAt: ANY_HEAD_COMMITTED_AT,
    isFork: false,
    cfg,
    timedOut: true,
    behind: new Map([['Lint', 'Build'], ['Node tests', 'Build']]),
    baseRefName: 'main',
  });
  const text = lines.join('\n');
  assert.equal(ok, true);
  assert.match(text, /LANES_NOT_PUBLISHED_YET: 2 of 3/);
  assert.match(text, /- Lint \(waits for Build\)/);
  assert.doesNotMatch(text, /MISSING_LANES|LANE_PUBLICATION_TIMEOUT|✅[^\n]*lane/);
});

// -------------------------------------------------------------- happy path

test('GREEN: every required lane present and no reviewer claims a verdict it lacks', () => {
  const r = run({
    required: HEALTHY,
    lanes: HEALTHY.map((n) => LANE(n)),
    reviewChecks: [{ name: 'CodeRabbit', state: 'success', description: 'Review completed' }],
  });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /All 3 required lane\(s\)/);
  assert.match(r.output, /none reports a passing state over a review it did not perform/);
});

// ------------------------------------- the wiring, not just the logic

/**
 * VERBATIM from PR #3581's rollup on 2026-08-31, a `.coderabbit.yaml`-only
 * change. `Viewer tests (shard 0..3)` are absent and the UNEXPANDED template is
 * present at `skipped`, because a matrix job skipped by its `if:` publishes one
 * check run before the matrix expands.
 */
// The literal `${{ }}` below is DATA, not a template this file means to interpolate: it is what
// GitHub publishes as the check-run name for a matrix job skipped before it expanded.
// oxlint-disable-next-line no-template-curly-in-string
const SKIPPED_MATRIX_TEMPLATE = 'Viewer tests (shard ${{ matrix.shard }})';

test('END TO END: a wholesale-skipped matrix job passes the REAL required set', () => {
  // NO `required` OVERRIDE, and that is the entire point of this test. Every
  // other case here supplies `HEALTHY`, which has no matrix lane, so the alias
  // map is inert in all of them: deleting the three `aliases,` arguments in
  // `main()` left all 122 tests green while the gate went back to failing every
  // config-only PR. The fix has to be proved to ARRIVE, not merely to exist.
  //
  // Omitting `required` makes `main()` derive it from the real test.yml, so this
  // runs the same wiring CI runs.
  const wf = readFileSync(TEST_YML, 'utf8');
  const lanes = expandJobNames(wf, { exclude: JSON.parse(readFileSync(CONFIG, 'utf8')).excludeJobKeys ?? [] })
    .filter((n) => !n.startsWith('Viewer tests (shard '))
    .map((n) => LANE(n, 'skipped'));
  lanes.push(LANE(SKIPPED_MATRIX_TEMPLATE, 'skipped'));

  const r = run({ lanes, reviewChecks: [] });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /All \d+ required lane\(s\)/);
  // Reported, never absorbed: the skip is named along with how many lanes it covered.
  assert.match(r.output, /was SKIPPED as a whole job/);
  assert.match(r.output, /its 20 lane\(s\)/);
});

test('a fixture alias with a NON-STRING template is BAD_STATE_FILE, not MISSING_LANES', () => {
  // CodeRabbit, PR #3584. Reproduced before fixing: a `null` template made the
  // gate print MISSING_LANES -- a true verdict reached for a false reason, which
  // is the thing refusing the malformed outer value was supposed to prevent.
  // `undefined` is absent from this list on purpose: JSON.stringify DROPS the key,
  // so it cannot reach a state file at all and asserting on it would test the harness.
  for (const template of [null, 42, '', ['a'], true, {}]) {
    const r = runRaw({
      required: ['Viewer tests (shard 0)', 'Detect changes'],
      lanes: [LANE('Detect changes'), LANE(SKIPPED_MATRIX_TEMPLATE, 'skipped')],
      aliases: { 'Viewer tests (shard 0)': template },
      reviewChecks: [],
      reviews: [],
      headSha: ANY_HEAD,
    });
    assert.equal(r.code, 1, r.output);
    assert.match(r.output, /BAD_STATE_FILE/, `template ${JSON.stringify(template)}`);
    assert.doesNotMatch(r.output, /MISSING_LANES/, 'the reason must be the malformed fixture');
  }
});

test('END TO END: the same rollup WITHOUT the template still fails, naming all twenty viewer shards (#7360)', () => {
  // The anti-vacuity pair. If the test above passed for any reason other than
  // the alias map -- a required set that never contained the shards, say -- this
  // one would pass too, and it must not.
  const wf = readFileSync(TEST_YML, 'utf8');
  const lanes = expandJobNames(wf, { exclude: JSON.parse(readFileSync(CONFIG, 'utf8')).excludeJobKeys ?? [] })
    .filter((n) => !n.startsWith('Viewer tests (shard '))
    .map((n) => LANE(n, 'skipped'));

  const r = run({ lanes, reviewChecks: [] });
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /MISSING_LANES: 20 of/);
  for (const shard of Array.from({ length: 20 }, (_, index) => index)) {
    assert.ok(r.output.includes(`Viewer tests (shard ${shard})`), `must name shard ${shard}`);
  }
});

test('END TO END: the template at SUCCESS is not a skip, and does not cover the shards', () => {
  const wf = readFileSync(TEST_YML, 'utf8');
  const lanes = expandJobNames(wf, { exclude: JSON.parse(readFileSync(CONFIG, 'utf8')).excludeJobKeys ?? [] })
    .filter((n) => !n.startsWith('Viewer tests (shard '))
    .map((n) => LANE(n, 'skipped'));
  lanes.push(LANE(SKIPPED_MATRIX_TEMPLATE, 'success'));

  const r = run({ lanes, reviewChecks: [] });
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /MISSING_LANES: 20 of/);
});

/**
 * THE LIVE CALL SITES, ASSERTED STATICALLY, because nothing else can reach them.
 *
 * `main()` needs `gh`, so the harness drives `evaluate` only through
 * `--state-file` and never drives `pollForLanes` at all. That left both LIVE
 * wire-ups deletable with the suite green -- found in review, and the reason the
 * two functions now refuse a missing map at run time. This test moves that
 * refusal earlier, to CI, so a deleted argument is caught before it ships rather
 * than by the first real run.
 *
 * Reading source is a blunt instrument and it is the honest one here: the claim
 * is literally about what the source passes.
 */
test('WIRING: every call to pollForLanes and evaluate passes an alias map', () => {
  const src = readFileSync(GATE, 'utf8');
  // `function` excludes `evaluate`'s own definition, which otherwise matches --
  // and matches WITH an `aliases` parameter, so only the count caught it.
  const calls = [...src.matchAll(/(?<!function )\b(pollForLanes|evaluate)\(\{/g)];
  assert.equal(calls.length, 3, 'two live call sites and the --state-file one; update this if that changes');

  for (const m of calls) {
    // Walk from the `({` to its matching `})` so a nested object cannot end it early.
    let depth = 0;
    let i = src.indexOf('{', m.index);
    const start = i;
    for (; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') { depth -= 1; if (depth === 0) break; }
    }
    const args = src.slice(start, i + 1);
    assert.match(args, /\baliases\b\s*[:,]/, `${m[1]}() at index ${m.index} passes no alias map`);
  }
});

// ------------------------------------------------- the two live failures

test('RED, the #3294 shape: a rollup with no compile lanes fails and NAMES each one', () => {
  const r = run({
    required: HEALTHY,
    lanes: [
      LANE('Vercel – ifc-lite'),
      LANE('Vercel Preview Comments'),
      LANE('CodeRabbit'),
    ],
    reviewChecks: [],
  });
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /MISSING_LANES: 3 of 3/);
  for (const n of HEALTHY) assert.ok(r.output.includes(n), `must name the missing lane ${n}`);
  // The remedy has to name the mechanism that actually caused it, or the next
  // person re-derives the retarget rule from scratch.
  assert.match(r.output, /retargeted to main does NOT fire test\.yml retroactively/);
});

test('RED, the #3429 shape: a PR stacked on a feature-branch base fails and names the real remedy', () => {
  // The #3294 message above ("push an empty commit, or close and reopen")
  // does not work here: test.yml's own `branches: [main]` filter means it
  // will not fire against a non-main base no matter how the PR is nudged.
  // This is the case #3429 asks the gate to surface -- a stacked PR whose
  // lanes are absent not because of a stale retarget, but because they were
  // never going to run against this base at all.
  const r = run({
    required: HEALTHY,
    lanes: [LANE('Vercel – ifc-lite'), LANE('IfcOpenShell parity')],
    reviewChecks: [],
    baseRefName: 'fix-3338-isolate-expansion-gate',
  });
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /MISSING_LANES: 3 of 3/);
  assert.match(r.output, /this PR's base is `fix-3338-isolate-expansion-gate`, not `main`/);
  assert.match(r.output, /retargeting this PR to `main` will/);
  // Must NOT print the #3294 remedy -- pushing an empty commit fixes nothing
  // here, and telling a stacked-PR author to do it is advice that cannot work.
  assert.doesNotMatch(r.output, /retargeted to main does NOT fire test\.yml retroactively/);
});

test('RED, the #3305 shape: CodeRabbit passing while rate limited fails and quotes it', () => {
  const r = run(
    {
      required: HEALTHY,
      lanes: HEALTHY.map((n) => LANE(n)),
      reviewChecks: [{ name: 'CodeRabbit', state: 'success', description: 'Review rate limited' }],
    },
    FATAL(),
  );
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /NO_VERDICT: `CodeRabbit` reports a PASSING state/);
  assert.match(r.output, /"Review rate limited"/);
});

test('the #3305 shape is REPORTED AND QUOTED under the shipped default too', () => {
  // The downgrade to `warn` must not become a deletion. Same input, shipped
  // config: the finding still names the reviewer and still quotes it verbatim,
  // it just does not hold the PR red on a quota that will never clear itself.
  const r = run({
    required: HEALTHY,
    lanes: HEALTHY.map((n) => LANE(n)),
    reviewChecks: [{ name: 'CodeRabbit', state: 'success', description: 'Review rate limited' }],
  });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /NO_VERDICT: `CodeRabbit` reports a PASSING state/);
  assert.match(r.output, /"Review rate limited"/);
  assert.match(r.output, /merging on it means merging unreviewed/);
});

test('one lane missing out of many still fails — this is not a count floor', () => {
  // The exact defect a numeric floor cannot express: 15 present, and the one
  // absent is the one that compiles the code.
  const required = [...HEALTHY, 'Rust tests'];
  const r = run({
    required,
    lanes: [...HEALTHY.map((n) => LANE(n)), ...Array.from({ length: 20 }, (_, i) => LANE(`Vercel ${i}`))],
    reviewChecks: [],
  });
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /MISSING_LANES: 1 of 4/);
  assert.match(r.output, /Rust tests/);
});

// -------------------------------------------------------------- fork carve-out

test('a FORK PR reports the missing lanes without failing on them', () => {
  const r = run({
    required: HEALTHY,
    lanes: [LANE('Vercel – ifc-lite'), LANE('CodeRabbit')],
    reviewChecks: [],
    isFork: true,
  });
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /Fork PR: 3 of 3 required lane\(s\) absent/);
  for (const n of HEALTHY) assert.ok(r.output.includes(n));
});

test('the fork carve-out does NOT excuse a review that passed without reviewing', () => {
  const r = run({
    required: HEALTHY,
    lanes: [LANE('CodeRabbit')],
    reviewChecks: [{ name: 'CodeRabbit', state: 'success', description: 'Review rate limited' }],
    isFork: true,
  }, FATAL());
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /NO_VERDICT/);
});

// ------------------------------------------------------------- fail closed

test('FAIL CLOSED: an empty rollup exits 1 as NO_ROLLUP, never 0', () => {
  const r = run({ required: HEALTHY, lanes: [], reviewChecks: [] });
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /NO_ROLLUP/);
});

test('FAIL CLOSED: a missing config exits 1 as NO_CONFIG', () => {
  const r = run(
    { required: HEALTHY, lanes: HEALTHY.map((n) => LANE(n)), reviewChecks: [] },
    ['--config', join(TMP, 'nope.json')],
  );
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /NO_CONFIG/);
});

test('FAIL CLOSED: an EMPTY phrase list exits 1 rather than examining nothing', () => {
  const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
  cfg.phrases = [];
  const path = join(TMP, 'empty-phrases.json');
  writeFileSync(path, JSON.stringify(cfg));
  const r = run(
    { required: HEALTHY, lanes: HEALTHY.map((n) => LANE(n)), reviewChecks: [] },
    ['--config', path],
  );
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /BAD_CONFIG/);
});

test('FAIL CLOSED: an EMPTY reviewer list exits 1 rather than adjudicating nobody', () => {
  const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
  cfg.reviewers = [];
  const path = join(TMP, 'empty-reviewers.json');
  writeFileSync(path, JSON.stringify(cfg));
  const r = run(
    { required: HEALTHY, lanes: HEALTHY.map((n) => LANE(n)), reviewChecks: [] },
    ['--config', path],
  );
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /BAD_CONFIG/);
});

test('FAIL CLOSED: a phrase with no `means` exits 1 — an unactionable failure is a bad failure', () => {
  const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
  cfg.phrases = [{ startsWith: 'Review rate limited' }];
  const path = join(TMP, 'no-means.json');
  writeFileSync(path, JSON.stringify(cfg));
  const r = run({ required: HEALTHY, lanes: HEALTHY.map((n) => LANE(n)), reviewChecks: [] }, [
    '--config',
    path,
  ]);
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /BAD_CONFIG/);
});

test('FAIL CLOSED: a workflow file that does not exist exits 1 as NO_WORKFLOW_TEXT', () => {
  const r = run({ required: HEALTHY, lanes: HEALTHY.map((n) => LANE(n)), reviewChecks: [] }, [
    '--workflow',
    join(TMP, 'no-such-workflow.yml'),
  ]);
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /NO_WORKFLOW_TEXT/);
});

test('FAIL CLOSED: an unknown flag exits 1 rather than being ignored', () => {
  const r = run({ required: HEALTHY, lanes: HEALTHY.map((n) => LANE(n)), reviewChecks: [] }, [
    '--totally-unknown',
  ]);
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /BAD_ARGS/);
});

test('FAIL CLOSED: an unreadable --timeout-seconds exits 1 as BAD_DURATION', () => {
  // `Number('soon')` is NaN, and `now() >= NaN` is false forever: the poll would
  // spin silently until the job's own timeout killed it, leaving the
  // PR with no verdict at all. Unreachable from the shipped workflow, which
  // passes a literal, but a gate about absent output must not have a mode that
  // produces none.
  for (const bad of ['soon', '', '0', '-5', 'NaN', 'Infinity']) {
    const r = run({ required: HEALTHY, lanes: HEALTHY.map((n) => LANE(n)), reviewChecks: [] }, [
      '--timeout-seconds',
      bad,
    ]);
    assert.equal(r.code, 1, `--timeout-seconds ${JSON.stringify(bad)} must exit 1: ${r.output}`);
    assert.match(r.output, /BAD_DURATION/);
  }
  // A readable one still runs, so the guard is not simply rejecting the flag.
  const ok = run({ required: HEALTHY, lanes: HEALTHY.map((n) => LANE(n)), reviewChecks: [] }, [
    '--timeout-seconds',
    '900',
  ]);
  assert.equal(ok.code, 0, ok.output);
});

test('FAIL CLOSED: an unreadable --poll-seconds exits 1 too — a 0 s poll is a busy loop', () => {
  const r = run({ required: HEALTHY, lanes: HEALTHY.map((n) => LANE(n)), reviewChecks: [] }, [
    '--poll-seconds',
    '0',
  ]);
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /BAD_DURATION/);
});

test('FAIL CLOSED: live mode with no --repo and no GITHUB_REPOSITORY exits 1', () => {
  const env = { ...process.env };
  delete env.GITHUB_REPOSITORY;
  const r = spawnSync(process.execPath, [GATE, '--pr', '1', '--self-name', 'x'], {
    encoding: 'utf8',
    env,
  });
  assert.equal(r.status, 1);
  assert.match(`${r.stdout}${r.stderr}`, /NO_REPO/);
});

test('FAIL CLOSED: live mode with no --self-name exits 1 rather than polling itself to death', () => {
  const env = { ...process.env, GITHUB_REPOSITORY: 'o/r' };
  delete env.PR_REVIEW_SIGNAL_SELF_NAME;
  const r = spawnSync(process.execPath, [GATE, '--pr', '1'], { encoding: 'utf8', env });
  assert.equal(r.status, 1);
  assert.match(`${r.stdout}${r.stderr}`, /NO_SELF_NAME/);
});

// ------------------------------------------------------------ chicken-and-egg

test('the gate is not in the lane set it requires — self-exclusion is structural', () => {
  // It derives names from test.yml and lives in pr-review-signal.yml, so it
  // cannot wait on itself. Asserted rather than intended: the failure mode if
  // someone moves the job into test.yml is a job that blocks on its own
  // completion forever, and `SELF_REQUIRED` is the named refusal for that.
  const own = readFileSync(join(REPO_ROOT, '.github/workflows/pr-review-signal.yml'), 'utf8');
  const selfName = /^ {4}name:[ \t]*(.+?)[ \t]*$/m.exec(own)?.[1];
  assert.ok(selfName, 'the gate workflow must give its job an explicit name');
  const testYml = readFileSync(TEST_YML, 'utf8');
  assert.ok(
    !testYml.includes(`name: ${selfName}`),
    `"${selfName}" must not also be a job in test.yml, or the gate would require itself`,
  );
});

test('the gate workflow carries NO `paths:` filter, so its own config cannot dodge it', () => {
  // #3305's gate could not fire on the file it guarded because that file was in
  // no path filter. A presence check that can itself be filtered out has the
  // same defect one level up.
  const own = readFileSync(join(REPO_ROOT, '.github/workflows/pr-review-signal.yml'), 'utf8');
  assert.ok(!/^\s*paths(-ignore)?:/m.test(own), 'pr-review-signal.yml must have no path filter');
});

test('the gate workflow does NOT fire on `edited`: no run beats a skipped run, and a re-poll beats nothing', () => {
  // This used to assert the opposite -- `edited` is the retarget event, and
  // before #3429 it was the only way a PR moved onto `main` re-fired this
  // gate. Since #3429 the gate runs on every base, so a stacked PR is already
  // red (MISSING_LANES) before it is retargeted, and dropping `edited` leaves
  // that fail-closed verdict standing until the next push or a manual re-run.
  //
  // What it buys (CI redesign, step 3): 40% of Test runs were same-SHA
  // re-runs from `edited` waves, and this workflow was 116 runs/day at 5.2 min
  // average, re-polling heads that already had a verdict.
  //
  // What it must NOT become: an `if:` that skips the job on a non-retarget
  // edit. A skipped job still publishes a check run, GitHub's required-check
  // evaluation takes the LATEST run per name, and `skipped` reads as a pass --
  // a body edit on a red PR would go green. The type has to be absent.
  const own = readFileSync(join(REPO_ROOT, '.github/workflows/pr-review-signal.yml'), 'utf8');
  // THE `pull_request:` BLOCK, not the first `types:` in the file: #4511 once
  // put a `merge_group: types: [checks_requested]` above it (since moved to
  // merge-group-required-checks.yml), and the unanchored version of this pin
  // read THAT list and turned the required check red on every PR at once.
  const prBlock = /^  pull_request:\n((?:    [^\n]*\n)+)/m.exec(own);
  assert.ok(prBlock, 'the workflow must declare a `pull_request` trigger');
  const types = /^\s{4}types:\s*\[([^\]]*)\]/m.exec(prBlock[1]);
  assert.ok(types, 'the workflow must declare explicit `pull_request` activity types');
  const declared = types[1].split(',').map((t) => t.trim());
  assert.ok(!declared.includes('edited'), `\`edited\` must not be a trigger; declared: ${declared.join(', ')}`);
  for (const t of ['opened', 'synchronize', 'reopened', 'ready_for_review']) {
    assert.ok(declared.includes(t), `the gate must still fire on \`${t}\`; declared: ${declared.join(', ')}`);
  }
  const code = own.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.ok(
    !/github\.event\.action\s*[!=]=\s*'edited'|github\.event\.changes\.base/.test(code),
    'no job may gate on the edited action or changes.base: the skipped run would report as a pass',
  );
});

test('test.yml fires on `edited` too, so a retargeted PR gets the lanes this gate requires', () => {
  // #3772. This gate DERIVES its required lane set from test.yml, so a lane
  // this file can require but that workflow cannot be triggered to produce is a
  // permanently-absent check, not a failing one -- #3695/#3699/#3701 sat that
  // way after being retargeted onto `main`, because `branches: [main]` dropped
  // the pre-retarget `synchronize` and `edited` (the retarget event) was not a
  // triggering type. Pinned here rather than left to review: the omission is
  // invisible in the workflow file, which reads as complete without it.
  const testYml = readFileSync(TEST_YML, 'utf8');
  const on = /\non:\n([\s\S]*?)\n\S/.exec(testYml)?.[1] ?? '';
  const types = /^\s{4}types:\s*\[([^\]]*)\]/m.exec(on);
  assert.ok(types, 'test.yml must declare explicit `pull_request` activity types');
  const declared = types[1].split(',').map((t) => t.trim());
  for (const t of ['opened', 'synchronize', 'reopened', 'edited']) {
    assert.ok(declared.includes(t), `test.yml must fire on \`${t}\`; declared: ${declared.join(', ')}`);
  }
  // The skip-gate that was NOT taken, pinned so it cannot be added back as an
  // "optimization": `skipped` is a PASS in the aggregate at the foot of
  // test.yml and in GitHub's required-check evaluation, so skipping the jobs on
  // a non-retarget `edited` would let a description edit turn a red PR green.
  const code = testYml
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');
  assert.ok(
    !/github\.event\.changes\.base/.test(code),
    'no job may gate on `github.event.changes.base`: the skipped run would report as a pass',
  );
});


// ------------------------------------------------------------- severity knob


test('the shipped config ships `warn`, and says why next to the value', () => {
  // Not a retreat, and pinned so it cannot drift back silently. A rate-limited
  // CodeRabbit status NEVER self-heals -- the complete history on such a SHA is
  // `queued -> in progress -> success/Review rate limited` and then nothing --
  // so `fail` means red until a human pushes, on 8 of 19 open PRs the day this
  // shipped. That is the `@unwired-by-design` class this repo already ruled on.
  const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
  assert.equal(cfg.reviewVerdictSeverity, 'warn');
  assert.ok(
    Array.isArray(cfg.$reviewVerdictSeverityComment) &&
      cfg.$reviewVerdictSeverityComment.join(' ').includes('@unwired-by-design'),
    'the downgrade must carry its reasoning in the file that carries the value',
  );
});

test('severity "warn" downgrades the REVIEW half to advisory but still reports it', () => {
  const r = run(
    {
      required: HEALTHY,
      lanes: HEALTHY.map((n) => LANE(n)),
      reviewChecks: [{ name: 'CodeRabbit', state: 'success', description: 'Review rate limited' }],
    },
    ['--config', cfgWith({ reviewVerdictSeverity: 'warn' }, 'warn')],
  );
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /NO_VERDICT/, 'a downgrade must still SAY it, or it is a deletion');
  assert.ok(!r.output.includes('❌'), 'nothing may render as a hard failure under warn');
});

test('severity "warn" does NOT downgrade the LANE half - an untested diff is not advisory', () => {
  const r = run({ required: HEALTHY, lanes: [LANE('CodeRabbit')], reviewChecks: [] }, [
    '--config',
    cfgWith({ reviewVerdictSeverity: 'warn' }, 'warn2'),
  ]);
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /MISSING_LANES/);
});

test('FAIL CLOSED: an unrecognised severity exits 1 rather than defaulting to advisory', () => {
  for (const bad of ['FAIL', 'ignore', '', null, undefined]) {
    const r = run(
      { required: HEALTHY, lanes: HEALTHY.map((n) => LANE(n)), reviewChecks: [] },
      ['--config', cfgWith({ reviewVerdictSeverity: bad }, `bad-${String(bad)}`)],
    );
    assert.equal(r.code, 1, `severity ${JSON.stringify(bad)} must be rejected: ${r.output}`);
    assert.match(r.output, /BAD_CONFIG/);
  }
});


// -------------------------------------------- the aggregate, and the budget

test('the shipped config only excludes the aggregate and the advisory shadow job', () => {
  // `Build + WASM + Rust + Node` is `needs:` twelve jobs and publishes no check
  // run until every one finishes. Measured by `created_at` -- which is when a
  // lane becomes PRESENT, the thing this gate polls for -- from each run's own
  // creation, over the 68 completed test.yml PR runs of 2026-08-25/26 that
  // published it: min 509 s, median 894 s, max 2067 s, and 33 of the 68 past
  // the 900 s budget then in force. Requiring it would false-fail half of every green PR.
  // The last NON-aggregate lane appeared at 161..845 s over the same runs: 0 of
  // 68 past the budget. Full numbers in scripts/lib/pr-review-signal.test.mjs.
  const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
  assert.deepEqual(cfg.excludeJobKeys, ['test', 'node-tests-selected', 'viewer-e2e-selected', 'sdk-canary']);
});

test('the shipped exclusions preserve every other required lane', () => {
  // The risk of an exclusion list is that it quietly swallows a real lane.
  const yml = readFileSync(TEST_YML, 'utf8');
  const all = expandJobNames(yml, { exclude: [] });
  const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
  const shipped = expandJobNames(yml, { exclude: cfg.excludeJobKeys });
  assert.deepEqual(
    all.filter((n) => !shipped.includes(n)),
    [
      'Build + WASM + Rust + Node',
      'Node package tests, advisory (selected for this PR)',
      'SDK canary bundles',
      'Viewer E2E shadow (selected for this PR)',
    ],
  );
  for (const n of ['Node tests (shard 1/4)', 'Node tests (shard 4/4)', 'Rust tests', 'Lint', 'Typecheck', 'Build packages + WASM']) {
    assert.ok(shipped.includes(n), `${n} must still be required`);
  }
});

test('THE #3294 SHAPE STILL FAILS under the shipped exclusion, naming every lane', () => {
  // The exclusion must not blunt the detector it was added to. Total absence of
  // test.yml is still total absence with the aggregate out of the set.
  const r = run({
    // No `required`: this drives the REAL derived set from the REAL test.yml
    // through the REAL shipped config, exclusion included.
    lanes: [
      LANE('parity (in-tree fixtures, committed reference)'),
      LANE('full corpus (pinned reference engine)', 'skipped'),
      LANE('Vercel Agent Review', 'neutral'),
      LANE('CodeRabbit'),
      LANE('Vercel Preview Comments'),
      LANE('Vercel – ifc-lite'),
      LANE('Vercel – ifc-lite-dev'),
      LANE('Vercel – ifc-lite-viewer-embed'),
    ],
    reviewChecks: [],
  });
  assert.equal(r.code, 1, r.output);
  const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
  const expected = expandJobNames(readFileSync(TEST_YML, 'utf8'), { exclude: cfg.excludeJobKeys });
  assert.match(r.output, new RegExp(`MISSING_LANES: ${expected.length} of ${expected.length}`));
  for (const n of expected) assert.ok(r.output.includes(n), `must name the missing lane ${n}`);
  assert.ok(
    !r.output.includes('Build + WASM + Rust + Node'),
    'the excluded aggregate must not be named as missing',
  );
});

// ------------------------------------------- WHICH absence, and which remedy

test('TOTAL absence gets the RETARGET remedy: push an empty commit', () => {
  const r = run({ required: HEALTHY, lanes: [LANE('CodeRabbit')], reviewChecks: [] });
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /NOT ONE lane from test\.yml appeared/);
  assert.match(r.output, /retargeted to main does NOT fire test\.yml retroactively/);
  assert.match(r.output, /Push an empty commit/);
});

test('PARTIAL absence must NOT be diagnosed as a retarget — the live #3301 misdiagnosis', () => {
  // #3301 was named `MISSING_LANES: Rust crate semver` and told to push an
  // empty commit. There was no retarget: #3298 added `rust-semver` to test.yml
  // AFTER that head, so the lane could not exist there and re-firing the same
  // workflow file would produce the same absence. The verdict was defensible;
  // the remedy was advice that cannot work.
  const r = run({
    required: [...HEALTHY, 'Rust crate semver'],
    lanes: HEALTHY.map((n) => LANE(n)),
    reviewChecks: [],
  });
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /MISSING_LANES: 1 of 4/);
  assert.match(r.output, /test\.yml DID fire for this head — 3 of 4 lanes are present/);
  assert.match(r.output, /NOT the #3294 retarget/);
  assert.match(r.output, /can be NEWER than your PR head/);
  assert.ok(
    !/Push an empty commit/.test(r.output),
    'the retarget remedy must not appear on a partial absence: it cannot work',
  );
  assert.ok(!/close and reopen/.test(r.output));
});

test('the two diagnoses are mutually exclusive — no rollup gets both', () => {
  for (const lanes of [[LANE('CodeRabbit')], HEALTHY.slice(0, 2).map((n) => LANE(n))]) {
    const r = run({ required: HEALTHY, lanes, reviewChecks: [] });
    const total = /NOT ONE lane from test\.yml appeared/.test(r.output);
    const partial = /test\.yml DID fire for this head/.test(r.output);
    assert.ok(total !== partial, `exactly one diagnosis, got total=${total} partial=${partial}`);
  }
});

// ---------------------------------------------------- one repository, two reads

/**
 * A stand-in `gh` that records every argv it is handed and answers the three
 * reads the live path makes. Placed first on PATH, so the gate spawns it
 * instead of the real client and no network is touched.
 */
/** What `fakeGh`'s commit read answers with. */
const COMMITTED_AT = '2026-09-03T04:32:55Z';

function fakeGh(tag, rollup = [{ name: 'Only Lane', conclusion: 'success' }]) {
  const dir = join(TMP, `gh-${tag}`);
  mkdirSync(dir, { recursive: true });
  const log = join(dir, 'argv.log');
  const sha = 'a'.repeat(40);
  writeFileSync(
    join(dir, 'gh'),
    [
      '#!/bin/sh',
      `printf '%s\\n' "$*" >> ${JSON.stringify(log)}`,
      'case "$*" in',
      `  "pr view"*) printf '%s' '{"headRefOid":"${sha}","isCrossRepository":false,` +
        `"statusCheckRollup":${JSON.stringify(rollup)}}' ;;`,
      // THE HEAD COMMIT READ (#3729), projected exactly as the gate's `--jq`
      // asks: a stub answering `[]` here is the shape that let
      // `fetchHeadCommittedAt` sit in the file unreached. `git/commits`, not
      // `commits` — see `fetchHeadCommittedAt` in lib/review-signal-github.mjs
      // for the 242,817-vs-2,585-byte measurement.
      `  *"/git/commits/${sha} "*) printf '%s' '{"committedAt":"${COMMITTED_AT}"}' ;;`,
      "  *) printf '%s' '[]' ;;",
      'esac',
    ].join('\n'),
    { mode: 0o755 },
  );
  return { dir, log, sha };
}

test('live: the gate ends early behind an unfinished downstream job, never behind a root job', () => {
  const workflow = join(TMP, 'three-jobs.yml');
  writeFileSync(workflow, [
    'name: Test', 'jobs:', '  first:', '    name: First',
    '  build:', '    name: Build', '    needs: [first]',
    '  after:', '    name: After', '    needs: [build]', '',
  ].join('\n'));
  let run = 0;
  const gate = (rollup) => {
    const { dir } = fakeGh(`needs-${run += 1}`, rollup);
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: 'owner/repo' };
    const r = spawnSync(process.execPath,
      [GATE, '--pr', '7', '--self-name', 'PR review signal', '--workflow', workflow, '--timeout-seconds', '1', '--poll-seconds', '1'],
      { encoding: 'utf8', env, cwd: TMP });
    return `${r.stdout}${r.stderr}`;
  };
  // The shape `gh pr view` prints: an unfinished check run has `conclusion: ""`.
  const checkRun = (name, outcome) => ({
    name, workflowName: 'Test', detailsUrl: 'https://github.com/owner/repo/actions/runs/7/job/1',
    ...(['QUEUED', 'IN_PROGRESS'].includes(outcome)
      ? { conclusion: '', status: outcome } : { conclusion: outcome, status: 'COMPLETED' }),
  });
  for (const build of ['QUEUED', 'IN_PROGRESS']) {
    const early = gate([checkRun('First', 'SUCCESS'), checkRun('Build', build)]);
    assert.match(early, /LANES_NOT_PUBLISHED_YET[^]*had not appeared yet[^]*- After \(waits for Build\)/);
    assert.doesNotMatch(early, /re-reading in/);
  }
  const waitingOnRoot = gate([checkRun('First', 'IN_PROGRESS')]);
  assert.match(waitingOnRoot, /re-reading in/);
  assert.doesNotMatch(waitingOnRoot, /LANES_NOT_PUBLISHED_YET/);
  const stopping = gate([checkRun('First', 'CANCELLED'), checkRun('Build', 'IN_PROGRESS')]);
  assert.match(stopping, /re-reading in/);
  assert.doesNotMatch(stopping, /LANES_NOT_PUBLISHED_YET/);
});

test('a settled run that was cancelled, or lacks a job, stays red', () => {
  const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
  for (const lanes of [
    [LANE('Typecheck'), LANE('Build', 'cancelled')],
    [LANE('Typecheck'), LANE('Build'), LANE('Lint')],
  ]) {
    const { ok, lines } = evaluate({
      required: HEALTHY, aliases: new Map(), lanes, reviewChecks: [], reviews: [], headSha: ANY_HEAD,
      headCommittedAt: ANY_HEAD_COMMITTED_AT, isFork: false, cfg, timedOut: false, baseRefName: 'main',
    });
    assert.equal(ok, false);
    assert.match(lines.join('\n'), /MISSING_LANES/);
  }
});

test('the resolved repo reaches the PR read, not just the commit-status reads', () => {
  // The bug: `repo` was resolved from `--repo` ?? GITHUB_REPOSITORY and handed
  // to the status reads, while the PR read got the raw `--repo` flag — null
  // whenever only the environment variable is set, which is exactly CI. `gh pr
  // view` then resolved the repository from the checked-out git remote, so the
  // rollup and the review descriptions could describe two different
  // repositories, and the PR read failed outright outside a git checkout.
  const { dir, log, sha } = fakeGh('resolved');
  const workflow = join(TMP, 'one-lane.yml');
  writeFileSync(workflow, 'jobs:\n  only:\n    name: Only Lane\n');

  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
  env.GITHUB_REPOSITORY = 'owner/from-env';
  delete env.PR_REVIEW_SIGNAL_SELF_NAME;

  const r = spawnSync(
    process.execPath,
    [GATE, '--pr', '7', '--self-name', 'PR review signal', '--workflow', workflow],
    { encoding: 'utf8', env, cwd: TMP },
  );
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);

  const calls = readFileSync(log, 'utf8').trim().split('\n');
  const prRead = calls.filter((c) => c.startsWith('pr view'));
  assert.equal(prRead.length, 1, `expected exactly one PR read, got:\n${calls.join('\n')}`);
  // Every read names the SAME repository, and names it explicitly. `gh` must
  // never be left to infer one from the cwd remote.
  for (const c of calls) {
    assert.ok(
      c.includes('owner/from-env'),
      `\`gh ${c}\` does not carry the resolved repository — it would resolve one from the cwd`,
    );
  }
  assert.ok(prRead[0].includes('--repo owner/from-env'), prRead[0]);
  assert.ok(
    calls.some((c) => c.includes(`repos/owner/from-env/commits/${sha}/status`)),
    `commit-status read missing from:\n${calls.join('\n')}`,
  );
  assert.ok(
    calls.some((c) => c.includes(`repos/owner/from-env/commits/${sha}/check-runs`)),
    `check-runs read missing from:\n${calls.join('\n')}`,
  );
  // THE HEAD COMMIT TIME IS ACTUALLY FETCHED (#3729, #3730). This is the
  // mutation guard for the wiring, not for the logic: a helper can be written,
  // imported and exercised by unit tests while `main()` never supplies its
  // input, and a half-wired helper reads as correct in a diff. Deleting the
  // `fetchHeadCommittedAt` call in
  // `main()` turns this assertion red; nothing else in this file notices,
  // because every other case here is driven through `--state-file`.
  assert.ok(
    calls.some((c) => c.includes(`repos/owner/from-env/git/commits/${sha} `)),
    `head-commit read missing from:\n${calls.join('\n')}`,
  );
  // …and it is the CHEAP endpoint. `repos/{r}/commits/{sha}` carries the whole
  // file list and `--jq` filters client-side, so reverting to it is invisible
  // in the output and costs 242,817 bytes against 2,585 (measured 2026-09-03).
  assert.ok(
    !calls.some((c) => /(?<!git\/)commits\/[0-9a-f]{40} /.test(c)),
    `the expensive commit endpoint is back:\n${calls.join('\n')}`,
  );
  assert.match(r.stdout, new RegExp(`head committed ${COMMITTED_AT}`));
});


test('the gate carries NO base-branch filter, so a stacked PR cannot dodge it (#3429)', () => {
  // #3429: this job used to carry the SAME `branches: [main]` filter as
  // test.yml, on the reasoning that widening it would fail every stacked PR
  // "for a reason that is not a defect" -- every lane test.yml would have
  // published is legitimately absent on a feature-targeted PR. That reasoning
  // is exactly backwards for what this gate exists to do: "legitimately
  // absent" is the fact a reviewer needs surfaced, not a reason to suppress
  // the one job that surfaces it. #3405 and #3428 (both stacked) ran ZERO
  // test.yml lanes and their check lists showed passes and skips only --
  // nothing said "nothing ran", because this gate did not run either.
  //
  // So test.yml keeps `branches: [main]` (a stacked PR should not pay for the
  // whole suite on every push) while THIS job must run on every base, so it
  // can observe a stacked PR's total lane absence and fail loud rather than
  // being silently skipped alongside it. Pinned rather than reasoned about in
  // a comment, because the two files are edited independently.
  //
  // #3433: a text regex here (`/^\s*branches:\s*(\[.*\])\s*$/m`) caught the
  // inline `branches: [main]` spelling but not the equivalent block form
  // (`branches:\n  - main`), so the guard this test IS could itself be
  // defeated by reformatting. Parsed structurally instead -- see
  // `pullRequestBranchFilterKeys` for every spelling this now covers.
  const own = readFileSync(join(REPO_ROOT, '.github/workflows/pr-review-signal.yml'), 'utf8');
  const testYml = readFileSync(TEST_YML, 'utf8');
  assert.deepEqual(
    pullRequestBranchFilterKeys(own),
    [],
    'pr-review-signal.yml must not declare a base-branch filter -- it has to run on stacked PRs to catch them',
  );
  assert.ok(
    pullRequestBranchFilterKeys(testYml).length > 0,
    'test.yml is expected to keep its own base-branch filter; this test documents the asymmetry, not test.yml\'s scope',
  );
});

// ------------------------------------ PART 3: review staleness, as a process

/**
 * PR #3276 as the gate sees it: louistrue's example in #3312.
 *
 * Head `1305f778`, `CodeRabbit :: success / Review completed` on that head, and
 * CodeRabbit's newest review event naming `c26e453d`. Parts 1 and 2 are
 * deliberately CLEAN here — that is the whole point: this PR passed everything
 * the gate could previously ask, which is why staleness needed building.
 */
const HEAD_3276 = '1305f778c0dc817bb344e23f881c2a30963c14c2';
const OLD_3276 = 'c26e453d00000000000000000000000000000000';
const REVIEW_3276 = (commitId) => ({
  id: 5030520937,
  user: { login: 'coderabbitai[bot]' },
  state: 'COMMENTED',
  commit_id: commitId,
  submitted_at: '2026-08-26T12:46:19Z',
});
const COMPLETED_3276 = [
  { name: 'CodeRabbit', state: 'success', description: 'Review completed' },
];
const STATE_3276 = (commitId) => ({
  required: HEALTHY,
  lanes: HEALTHY.map((n) => LANE(n)),
  reviewChecks: COMPLETED_3276,
  reviews: [REVIEW_3276(commitId)],
  headSha: HEAD_3276,
  headCommittedAt: ANY_HEAD_COMMITTED_AT,
});

/**
 * PART 3 PINNED TO `claimed-verdict`.
 *
 * That IS the shipped policy since #3730, and these tests still name it rather
 * than inheriting it: a test that inherits the default silently changes meaning
 * when the default moves, which is exactly what happened when it moved from
 * `off` to here. Which policy ships is asserted on its own, once, below.
 */
const ON = (patch = {}, tag = 'part3-on') => [
  '--config',
  cfgWith({ staleReviewPolicy: 'claimed-verdict', ...patch }, tag),
];

/** The staleness knob forced to `fail`, as `FATAL` does for part 2. */
const FATAL_STALE = () => ON({ staleReviewSeverity: 'fail' }, 'fatal-stale');

test('the #3276 shape: lanes clean, no-verdict clean, and the review still names an older commit', () => {
  const r = run(STATE_3276(OLD_3276), ON());
  assert.match(r.output, /All 3 required lane\(s\)/);
  assert.match(r.output, /none reports a passing state over a review it did not perform/);
  assert.match(r.output, /STALE_REVIEW: `CodeRabbit`/);
  assert.match(r.output, /newest review is of c26e453d/);
  assert.match(r.output, /not of the head 1305f778/);
  // `warn` is the shipped default, so the PR is not held red on it.
  assert.equal(r.code, 0, r.output);
});

test('ANTI-VACUITY: the identical PR with the review AT the head reports no staleness', () => {
  // #3315, #3309 and #2931 live. Without this, an implementation that always
  // reports stale passes the test above.
  const r = run(STATE_3276(HEAD_3276), ON());
  assert.doesNotMatch(r.output, /STALE_REVIEW/);
  assert.match(r.output, /No reviewer claims a verdict on 1305f778 from a review of an older commit/);
  assert.match(r.output, /policy: claimed-verdict/);
  assert.equal(r.code, 0, r.output);
});

test('ESCALATION: `staleReviewSeverity: fail` turns the same finding red', () => {
  const red = run(STATE_3276(OLD_3276), FATAL_STALE());
  assert.equal(red.code, 1, red.output);
  assert.match(red.output, /❌ STALE_REVIEW/);
  // …and the escalated config still passes the current-review case, so the
  // exit code is tracking the finding rather than the flag.
  const green = run(STATE_3276(HEAD_3276), FATAL_STALE());
  assert.equal(green.code, 0, green.output);
});

test('#3729: the finding states the CLOCK as well as the SHA, and the clock is the half that cannot move', () => {
  // WHY THE CLOCK IS THERE AT ALL. The review EVENT surface this gate reads has
  // a FROZEN `commit_id`, so the SHA still carries the finding; it is the
  // sibling field on `pulls/{n}/comments` that relocates (#3729 — the rows are
  // in scripts/lib/review-provenance.mjs). `submitted_at` against the head
  // COMMIT TIME is the second, independent fact: monotone, and untouched by any
  // anchoring mechanism. This asserts it reaches the RENDERED line.
  const r = run(STATE_3276(OLD_3276), ON());
  assert.match(r.output, /STALE_REVIEW: `CodeRabbit`/);
  assert.match(r.output, /BEFORE the head commit was made — it cannot have seen this tree/);
});

test('#3729: where the clock CANNOT rule the review out, the finding says so instead of implying a proof', () => {
  // ONE-WAY, AND THE OTHER DIRECTION IS NOT HYPOTHETICAL — see fact 4 in
  // scripts/lib/review-provenance.mjs for the PR that shows it. A reviewer can
  // submit against the commit its UI was showing seconds after a push, so
  // "submitted after the head commit" proves nothing, and the gate must not
  // round that up into a proof it does not have.
  const late = {
    ...STATE_3276(OLD_3276),
    headCommittedAt: '2026-08-26T12:00:00Z', // BEFORE the review's submitted_at
  };
  const r = run(late, ON());
  // The finding still stands — the SHA is sound on this surface…
  assert.match(r.output, /STALE_REVIEW: `CodeRabbit`/);
  // …and the sentence is the honest one, not the strong one.
  assert.doesNotMatch(r.output, /BEFORE the head commit was made/);
  assert.match(r.output, /the clock cannot rule out that it saw the head/);
});

test('#3729: an UNREADABLE `submitted_at` is undated too, not "not older than the head"', () => {
  // The renderer used to ask `submittedAt === null`, which is a narrower
  // question than "is this a readable time". Offline state and a malformed API
  // row can both carry `''` or `'not-a-date'`: not null, so the old shape fell
  // through to "its `submitted_at` is not older than the head commit" — a
  // claim about a comparison that never ran, since `ageAgainstCommit` returns
  // null for these exactly as it does for a missing value.
  // NOT included: the string '0'. `Date.parse('0')` is a real date (the year
  // 2000), so it is readable-but-absurd rather than unreadable, and it takes
  // the predates-head branch instead. `review-provenance.test.mjs` covers the
  // numeric-zero case on its own; conflating the two here would assert a
  // behaviour this renderer does not have.
  for (const bad of ['', '   ', 'not-a-date']) {
    const broken = {
      ...STATE_3276(OLD_3276),
      reviews: [{ ...REVIEW_3276(OLD_3276), submitted_at: bad }],
    };
    const r = run(broken, ON());
    assert.match(r.output, /STALE_REVIEW: `CodeRabbit`/, `submitted_at=${JSON.stringify(bad)}`);
    assert.match(
      r.output,
      /carries no readable `submitted_at`, so the clock was not consulted at all/,
      `submitted_at=${JSON.stringify(bad)}`
    );
    assert.doesNotMatch(r.output, /is not older than the head commit/, `submitted_at=${JSON.stringify(bad)}`);
  }
});

test('#3729: an UNDATED review gets the third sentence — the clock was not consulted at all', () => {
  // `predatesHeadBy` is `null` for TWO different reasons and they are not the
  // same statement: "submitted after the head commit, so this proves nothing"
  // is a comparison that was MADE, and "the review carries no `submitted_at`"
  // is one that was not. Printing the first over the second is a claim about a
  // comparison nobody performed — the exact shape `predatesCommit` refuses to
  // collapse in the lib, so the RENDERER must not collapse it either.
  const undated = {
    ...STATE_3276(OLD_3276),
    reviews: [{ ...REVIEW_3276(OLD_3276), submitted_at: undefined }],
  };
  const r = run(undated, ON());
  assert.match(r.output, /STALE_REVIEW: `CodeRabbit`/);
  assert.match(r.output, /carries no readable `submitted_at`, so the clock was not consulted at all/);
  assert.doesNotMatch(r.output, /is not older than the head commit/);
  assert.doesNotMatch(r.output, /BEFORE the head commit was made/);

  // ANTI-VACUITY, both other states, so this tracks the DATE and not the branch.
  assert.match(run(STATE_3276(OLD_3276), ON()).output, /BEFORE the head commit was made/);
  const newer = { ...STATE_3276(OLD_3276), headCommittedAt: '2026-08-26T12:00:00Z' };
  assert.match(run(newer, ON()).output, /is not older than the head commit/);
});

test('FAIL CLOSED (#3729): a state file that omits `headCommittedAt` gets NO_HEAD_COMMIT_TIME', () => {
  // A MISSING CLOCK MUST NOT DEGRADE SILENTLY. Defaulting it — to `now`, to the
  // review's own timestamp, to `null` — would drop the corroborating half of
  // every finding while leaving text that still reads correct, which is the
  // "absence looks like success" shape this whole gate exists to reject.
  const { headCommittedAt, ...noClock } = STATE_3276(OLD_3276);
  assert.ok(headCommittedAt, 'fixture must have had one to remove');
  const r = runRaw(noClock, ON());
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /NO_HEAD_COMMIT_TIME/);
  assert.doesNotMatch(r.output, /No reviewer claims a verdict/);
});

test('#3730: the SHIPPED config ADJUDICATES staleness — `off` passed reviews that never saw the head', () => {
  // THE ISSUE, AS A PIN. #3730: `PR review signal` is one of three required
  // checks on main and its `staleReviewPolicy` was `off`, so the required check
  // named "review signal" reported SUCCESS on PRs whose only reviews read a
  // tree that no longer exists — #3720 (head 490e79e5b committed 19:01:05Z,
  // both reviews at 4d2cfbcac ~90 minutes earlier), and four PRs merged behind
  // it on 2026-09-02, all four carrying real defects.
  const cfg = JSON.parse(readFileSync(CONFIG, 'utf8'));
  assert.equal(cfg.staleReviewPolicy, 'claimed-verdict');
  // The SEVERITY is a separate, deliberately unchanged decision — see the
  // config note and #3730 item 1: surface first, promote to `fail` after the
  // false-positive rate has been measured on real traffic.
  assert.equal(cfg.staleReviewSeverity, 'warn');
  // …and `reviewVerdictSeverity` is NOT collateral damage of that change.
  assert.equal(cfg.reviewVerdictSeverity, 'warn');

  // #3276's shape under the SHIPPED config, with nothing pinned by the test.
  // Before #3730 this printed "STALE_REVIEW not adjudicated" and said nothing
  // about the head.
  const r = run(STATE_3276(OLD_3276));
  assert.doesNotMatch(r.output, /STALE_REVIEW not adjudicated/);
  assert.match(r.output, /STALE_REVIEW: `CodeRabbit`/);
  assert.match(r.output, /not of the head 1305f778/);
  assert.equal(r.code, 0, r.output);

  // ANTI-VACUITY on the shipped config itself: the identical PR reviewed AT the
  // head is silent, so the line above tracks the finding and not the policy.
  const clean = run(STATE_3276(HEAD_3276));
  assert.doesNotMatch(clean.output, /STALE_REVIEW/);
  assert.match(clean.output, /policy: claimed-verdict/);
  assert.equal(clean.code, 0, clean.output);
});

test('`off` is still reachable, and it NEVER prints a tick', () => {
  const OFF = ['--config', cfgWith({ staleReviewPolicy: 'off' }, 'part3-off')];

  // #3276's own shape under `off`. It must say the question was not asked —
  // not answer it.
  const r = run(STATE_3276(OLD_3276), OFF);
  assert.doesNotMatch(r.output, /No reviewer claims a verdict/, 'a tick nobody earned');
  assert.doesNotMatch(r.output, /STALE_REVIEW: /);
  assert.match(r.output, /STALE_REVIEW not adjudicated/);
  assert.match(r.output, /`staleReviewPolicy` is "off"/);
  assert.equal(r.code, 0, r.output);

  // MUTATION GUARD: `off` is inert, not merely silent. Under `claimed-verdict`
  // each of these is a refusal (asserted below); under `off` the gate does not
  // fall over on a question it never asks — including the head COMMIT TIME,
  // which `off` does not read either.
  const inert = runRaw({ required: HEALTHY, lanes: HEALTHY.map((n) => LANE(n)) }, OFF);
  assert.equal(inert.code, 0, inert.output);
  assert.match(inert.output, /STALE_REVIEW not adjudicated/);
  assert.doesNotMatch(inert.output, /NO_REVIEWS|NO_HEAD_SHA|NO_HEAD_COMMIT_TIME/);
});

test('NO NAG: a reviewer with no review event and a `Review completed` status is silent', () => {
  // #3316 and #3205 verbatim: `CodeRabbit :: success / Review completed` and
  // zero review events. A stated hole, not an oversight.
  const r = run({ ...STATE_3276(OLD_3276), reviews: [] }, ON());
  assert.doesNotMatch(r.output, /STALE_REVIEW/);
  assert.equal(r.code, 0, r.output);
});

test('DEDUPE: a suppressed finding is said ONCE and still moves the exit code', () => {
  // RED, verbatim, before the fix: this exact input with `staleReviewSeverity`
  // forced to `fail` printed
  //   ✅ No reviewer claims a verdict on 1305f778 from a review of an older commit
  // and exited 0, while the same input under `configured-authors` printed
  //   ❌ STALE_REVIEW: `CodeRabbit` …
  // and exited 1. The dedupe made the severity knob inoperative and rendered a
  // suppressed finding as a clean pass — the defect class this gate exists to
  // remove.
  const rateLimited = {
    ...STATE_3276(OLD_3276),
    reviewChecks: [{ name: 'CodeRabbit', state: 'success', description: 'Review rate limited' }],
  };
  const r = run(rateLimited, FATAL_STALE());
  assert.match(r.output, /NO_VERDICT: `CodeRabbit`/);
  // A tick is the one thing it must never print here.
  assert.doesNotMatch(r.output, /No reviewer claims a verdict/);
  // Said once: the full three-line staleness paragraph is NOT repeated…
  assert.doesNotMatch(r.output, /reads as having reviewed this PR/);
  // …but the finding is stated, and it names what already reported it.
  assert.match(r.output, /STALE_REVIEW: `CodeRabbit` is ALSO stale/);
  assert.match(r.output, /reported above as `CodeRabbit`/);
  assert.match(r.output, /Re-run the reviewer on the head/);
  // And the knob is operative: `fail` is red.
  assert.equal(r.code, 1, r.output);

  // ANTI-VACUITY, both ways. Same rate-limited input with the review AT the
  // head is genuinely clean and prints the tick it earned…
  const clean = run(
    { ...rateLimited, reviews: [REVIEW_3276(HEAD_3276)] },
    FATAL_STALE(),
  );
  assert.match(clean.output, /No reviewer claims a verdict/);
  assert.doesNotMatch(clean.output, /STALE_REVIEW/);
  assert.equal(clean.code, 0, clean.output);
  // …and at the shipped `warn` the suppressed finding is a warning, not red,
  // so the exit code tracks the knob rather than the branch.
  const warned = run(rateLimited, ON());
  assert.match(warned.output, /STALE_REVIEW: `CodeRabbit` is ALSO stale/);
  assert.equal(warned.code, 0, warned.output);
});

// ------------------------------------------------- fail-closed, as a process

test('FAIL CLOSED: a state file that omits `reviews` gets NO_REVIEWS, not a success line', () => {
  // THE BRANCH IT IS TEMPTING TO SKIP. `--state-file` mode is the harness's own
  // path, and the last defect in this file was exactly that path quietly
  // supplying a value (`timedOut: false`) the real path computes. Defaulting
  // `reviews` to `[]` inside the gate would repeat it.
  const r = runRaw(
    {
      required: HEALTHY,
      lanes: HEALTHY.map((n) => LANE(n)),
      headSha: HEAD_3276,
      headCommittedAt: ANY_HEAD_COMMITTED_AT,
    },
    ON(),
  );
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /NO_REVIEWS/);
  assert.doesNotMatch(r.output, /No reviewer claims a verdict/);
});

test('FAIL CLOSED: a state file that omits `headSha` gets NO_HEAD_SHA', () => {
  const r = runRaw(
    { required: HEALTHY, lanes: HEALTHY.map((n) => LANE(n)), reviews: [] },
    ON(),
  );
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /NO_HEAD_SHA/);
  assert.doesNotMatch(r.output, /No reviewer claims a verdict/);
});

test('FAIL CLOSED: an unreadable `commit_id` refuses instead of comparing an older review', () => {
  const r = run({ ...STATE_3276(OLD_3276), reviews: [REVIEW_3276('c26e453d')] }, ON());
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /UNREADABLE_COMMIT_ID/);
});

test('FAIL CLOSED: an unrecognised `staleReviewPolicy` is BAD_CONFIG, never a silent downgrade', () => {
  for (const bad of [undefined, 'strict', '']) {
    const cfg = cfgWith({ staleReviewPolicy: bad }, `policy-${JSON.stringify(bad)}`);
    const r = run(STATE_3276(HEAD_3276), ['--config', cfg]);
    assert.equal(r.code, 1, r.output);
    assert.match(r.output, /BAD_CONFIG/);
    assert.match(r.output, /staleReviewPolicy/);
  }
});

test('FAIL CLOSED: an unrecognised `staleReviewSeverity` is BAD_CONFIG', () => {
  for (const bad of [undefined, 'advisory']) {
    const cfg = cfgWith({ staleReviewSeverity: bad }, `sev-${JSON.stringify(bad)}`);
    const r = run(STATE_3276(HEAD_3276), ['--config', cfg]);
    assert.equal(r.code, 1, r.output);
    assert.match(r.output, /staleReviewSeverity/);
  }
});

test('FAIL CLOSED: an empty or malformed `reviewAuthors` refuses', () => {
  const empty = cfgWith({ reviewAuthors: [] }, 'authors-empty');
  const e = run(STATE_3276(HEAD_3276), ['--config', empty]);
  assert.equal(e.code, 1, e.output);
  assert.match(e.output, /EMPTY_REVIEW_AUTHORS/);

  // A `context`-less entry is inert under the default policy, which is the
  // shape that would quietly stop covering a reviewer somebody configured.
  const noContext = cfgWith(
    { reviewAuthors: [{ login: 'coderabbitai[bot]' }] },
    'authors-no-context',
  );
  const n = run(STATE_3276(HEAD_3276), ['--config', noContext]);
  assert.equal(n.code, 1, n.output);
  assert.match(n.output, /needs a non-empty `context`/);

  const noLogin = cfgWith({ reviewAuthors: [{ context: 'CodeRabbit' }] }, 'authors-no-login');
  const l = run(STATE_3276(HEAD_3276), ['--config', noLogin]);
  assert.equal(l.code, 1, l.output);
  assert.match(l.output, /needs a non-empty `login`/);
});

test('WIRING: both API walks are paginated AND flattened through the refusing helper', () => {
  // NOT reachable through `--state-file`, which is exactly why it is asserted
  // over the source. A mutation that replaced `flattenCheckRunPages(pages, …)`
  // with an inline `pages.flatMap((p) => p.check_runs ?? [])` survived the
  // whole suite: the helper's refusal is tested, its USE was not. Both walks
  // are covered, because the same hole existed on the reviews side.
  const src = readFileSync(GITHUB_READS, 'utf8');
  const fn = (name) => {
    const at = src.indexOf(`function ${name}(`);
    assert.ok(at > 0, `${name} exists`);
    return src.slice(at, src.indexOf('\n}\n', at));
  };
  for (const [name, helper] of [
    ['fetchCheckRunDescriptions', 'flattenCheckRunPages'],
    ['fetchReviews', 'flattenReviewPages'],
  ]) {
    // Comments in these bodies legitimately NAME the fields, so compare code.
    const body = fn(name)
      .split('\n')
      .filter((l) => !l.trim().startsWith('//'))
      .join('\n');
    // A truncated walk drops rows silently — a false NEGATIVE for part 2 and a
    // false POSITIVE for part 3 — so neither may rest on a `per_page` guess.
    assert.match(body, /'--paginate'/, `${name} must paginate`);
    // `--slurp` is what keeps the page boundaries visible, and it is the only
    // reason the helper can tell a short page from a stopped walk.
    assert.match(body, /'--slurp'/, `${name} must slurp`);
    assert.match(body, new RegExp(`${helper}\\(`), `${name} must flatten via ${helper}`);
    // …and must not hand-roll the flatten around it.
    assert.doesNotMatch(body, /flatMap|\.check_runs\b/, `${name} must not inline the flatten`);
  }
});

test('POLICY: `all-authors` is reachable through the config and changes the answer', () => {
  // Proves the knob is wired end to end rather than merely validated: the same
  // state file, clean under the default, is a finding under `all-authors`.
  const state = {
    required: HEALTHY,
    lanes: HEALTHY.map((n) => LANE(n)),
    reviewChecks: [],
    reviews: [
      {
        id: 10,
        user: { login: 'louistrue' },
        state: 'APPROVED',
        commit_id: OLD_3276,
        submitted_at: '2026-08-26T12:46:19Z',
      },
    ],
    headSha: HEAD_3276,
  };
  // Clean under `claimed-verdict` (no configured context claims a verdict) —
  // compared against `claimed-verdict` explicitly, not against the shipped
  // `off`, which would make the contrast trivially true for the wrong reason.
  const dflt = run(state, ON());
  assert.doesNotMatch(dflt.output, /STALE_REVIEW/);

  const all = run(state, ['--config', cfgWith({ staleReviewPolicy: 'all-authors' }, 'all')]);
  assert.match(all.output, /STALE_REVIEW: `louistrue`/);
  // The finding names the scoping rule that produced it — a staleness warning
  // read without its policy is a policy nobody can argue with.
  assert.match(all.output, /Scoping policy: `all-authors`/);
});

test('FAIL CLOSED: a bad `staleReviewPolicy` is caught EAGERLY, not masked by the PR state', () => {
  // `staleReviews` validates the policy too, so a test that only drives the
  // happy-path state file passes with the config-read guard deleted — a
  // mutation check caught exactly that. The guard's job is to reject a config
  // TYPO as a config typo, before anything else about the PR can throw first.
  // An empty rollup makes part 1 throw NO_ROLLUP, so the lazy path can no
  // longer be the one producing the message.
  const cfg = cfgWith({ staleReviewPolicy: 'strict' }, 'policy-eager');
  const r = runRaw({ required: HEALTHY, lanes: [] }, ['--config', cfg]);
  assert.equal(r.code, 1, r.output);
  assert.match(r.output, /BAD_CONFIG/);
  assert.match(r.output, /staleReviewPolicy/);
  assert.doesNotMatch(r.output, /NO_ROLLUP/, 'the config is read before the rollup is judged');

  // Same for the severity knob, and same reason.
  const sev = cfgWith({ staleReviewSeverity: 'advisory' }, 'sev-eager');
  const s = runRaw({ required: HEALTHY, lanes: [] }, ['--config', sev]);
  assert.equal(s.code, 1, s.output);
  assert.match(s.output, /staleReviewSeverity/);
  assert.doesNotMatch(s.output, /NO_ROLLUP/);

  // …and for an empty `reviewAuthors`, which `staleReviews` also rejects — so
  // without the empty rollup this assertion would pass with the config-read
  // guard deleted. The mutation sweep caught exactly that.
  const authors = cfgWith({ reviewAuthors: [] }, 'authors-eager');
  const a = runRaw({ required: HEALTHY, lanes: [] }, ['--config', authors]);
  assert.equal(a.code, 1, a.output);
  assert.match(a.output, /EMPTY_REVIEW_AUTHORS/);
  assert.doesNotMatch(a.output, /NO_ROLLUP/);
});

test('required checks have no skipped merge_group twin on pull requests', () => {
  // A merge_group-only job in a workflow that also runs on pull_request
  // publishes a SKIPPED run of the same name on every PR. Mergify reads the
  // later run, so `check-success=PR review signal` in .mergify.yml never held
  // and no PR could enter the queue (2026-11-17); a skipped twin can also mask
  // a red required check. The merge_group reporters live in a workflow that
  // triggers on nothing else.
  for (const file of ['pr-review-signal.yml', 'issue-queue.yml']) {
    const text = readFileSync(join(REPO_ROOT, '.github/workflows', file), 'utf8');
    assert.doesNotMatch(text, /^\s*merge_group:/m, `${file} must not trigger on merge_group`);
  }
  const group = readFileSync(join(REPO_ROOT, '.github/workflows/merge-group-required-checks.yml'), 'utf8');
  const on = /\non:\n([\s\S]*?)\n\S/.exec(group)?.[1] ?? '';
  assert.deepEqual(on.split('\n').filter((l) => /^ {2}\S/.test(l)).map((l) => l.trim()), ['merge_group:'], 'triggers only on merge_group');
  for (const name of ['PR review signal', 'Issue queue', 'CLA']) {
    assert.match(group, new RegExp(`^ {4}name: ${name}$`, 'm'), `reports '${name}' for a merge-queue group`);
  }
});
