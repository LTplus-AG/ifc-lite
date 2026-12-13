#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * Guard: a PR may not read as reviewed and tested over lanes that never ran,
 * reviews that never happened, and reviews of a commit that is not this one
 * (issue #3312).
 *
 * Three questions, all about ABSENCE. See scripts/lib/pr-review-signal.mjs for
 * the measured evidence behind each. This file is the I/O half: it reads its
 * inputs and prints the verdict. The GitHub reads are in
 * scripts/lib/review-signal-github.mjs, the verdict in
 * scripts/lib/review-signal-evaluate.mjs.
 *
 *   PART 1 -- REQUIRED LANE PRESENCE, BY NAME.
 *     The expected check names are DERIVED from `.github/workflows/test.yml`
 *     rather than pinned as a count. A count floor rots and, worse, survives
 *     losing the exact lane that mattered: a floor of 15 is satisfied by 15
 *     Vercel deploys. Names are not: `Node tests` either published a check run
 *     for this SHA or it did not.
 *
 *     Presence, not status. A skipped lane still publishes a check run, so this
 *     asks only "did the workflow fire", and #3294's retarget -- opened against
 *     a feature branch, retargeted to main, `test.yml` never fired and never
 *     re-fires retroactively -- is exactly a total absence.
 *
 *     THE RACE, AND WHY A SINGLE READ IS NOT ENOUGH. On `opened`/`synchronize`
 *     this job starts alongside the lanes it counts, and a DOWNSTREAM job
 *     publishes no check run at all until its `needs` complete -- measured
 *     mid-run on PR #3305: 15 of the 16 derived names present, the aggregate
 *     absent purely because the census was still going. So it polls until
 *     either every required name has appeared, or the rollup has SETTLED AND
 *     STAYED SETTLED for `SETTLE_HOLD_SECONDS`, or `--timeout-seconds` runs
 *     out. The settle rule is what separates "has not appeared yet" from "will
 *     never appear", and it is why the #3294 shape fails in a minute rather
 *     than burning the whole budget. A timeout is a FAILURE, never a pass.
 *
 *     THE HOLD IS NOT DECORATION. Because a downstream job's check run is
 *     created only when its `needs` complete, EVERY fan-out boundary has an
 *     instant where every published lane is terminal and more are still
 *     coming. Replaying all 71 completed `test.yml` PR runs of 2026-08-25/26
 *     second by second, 31 contain such an instant -- 36 windows, every one
 *     exactly 1 s wide. Unheld, a read landing in one calls a green run
 *     permanently missing its lanes; see `SETTLE_HOLD_SECONDS` in the lib for
 *     the rule and the assumption it rests on.
 *
 *     AND THAT IS WHY THE AGGREGATE IS EXCLUDED. Waiting for a job that
 *     `needs:` twelve others makes the budget cover the whole matrix: over the
 *     68 completed `test.yml` PR runs of 2026-08-25/26 that published it, the
 *     aggregate APPEARED (`created_at`, from each run's own creation) at 509 to
 *     2067 s, 33 of the 68 past even the then-current 900 s budget -- a gate
 *     printing "the workflow never fired" over half of every green PR.
 *     `excludeJobKeys: ["test"]` ties the wait to how fast GitHub creates check
 *     runs (161-845 s over the same runs, 0 of 68 past 900 s) instead of to
 *     suite runtime, and nothing is lost: branch protection blocks on the
 *     aggregate anyway, it being one of only two contexts in main's ruleset.
 *     The budget WAS 900 s because 420 still false-failed 8 of those 68 even
 *     with the aggregate out. It is 2400 s now, re-measured on 2026-08-31, and
 *     the number is overwhelmingly RUNNER QUEUE rather than build -- so it has
 *     no ceiling and will breach again; the remedy then is a re-run, because
 *     nothing failed.
 *
 *     THE 2026-08-31 FIGURES ARE DELIBERATELY NOT REPEATED HERE -- not the
 *     population, not the breach count, not the margin, and not the queue share.
 *     They live once, in the budget tests in scripts/lib/pr-review-signal.test.mjs.
 *     A copy of a measurement in a file that cannot assert it is a copy that
 *     goes stale, and this one did, twice. The 2026-08-25/26 figures above are
 *     restated and stay: a closed historical finding cannot go stale.
 *     Full measurement in scripts/lib/pr-review-signal.test.mjs, which asserts it.
 *
 *     THE LOOP ITSELF IS `pollForLanes`, in the lib, over an injected clock and
 *     sleep. Inline in `main()` it was the one branch with no test --
 *     `--state-file` mode hardcodes `timedOut: false` and jumps to `evaluate` --
 *     and the untested branch was the broken one.
 *
 *     CHICKEN AND EGG. This job lives in a different workflow file from the one
 *     it derives names from, so it can never require itself. Asserted in
 *     scripts/check-pr-review-signal.test.mjs rather than merely intended.
 *
 *     FORKS. A fork PR legitimately publishes a handful of checks, so the lane
 *     half is ADVISORY there (`forkLanesAreAdvisory`) and prints what is missing
 *     without failing. The review half still applies.
 *
 *   PART 2 -- A REVIEW THAT REPORTS `pass` MUST HAVE PRODUCED A VERDICT.
 *     Reads the free-text description of each configured reviewer context and
 *     fails on the known no-verdict phrases. `neutral`/`failure` are left alone:
 *     they already say "no verdict". Only `success` claims otherwise.
 *
 *     THIS HALF ALONE IS SEVERITY-CONFIGURABLE, and the reason is a standing
 *     ruling in this repo rather than squeamishness: check-coderabbit-review.mjs
 *     and check-pr-green.mjs are both `@unwired-by-design` because "a required
 *     check built on transient GitHub state fails for reasons unrelated to the
 *     diff under test". A rate limit IS that. A missing `Node tests` lane is
 *     NOT -- it is a fact about this diff -- so part 1 has no knob and cannot
 *     be downgraded.
 *
 *     SO IT SHIPS AS `warn`, AND THE DOCBLOCK FOLLOWS THE RULING IT QUOTES.
 *     The first revision of this file quoted `@unwired-by-design` and then
 *     shipped `fail` anyway. What settles it is that a rate-limited status
 *     NEVER SELF-HEALS: the complete history on such a SHA is `queued -> in
 *     progress -> success/Review rate limited` and then nothing, forever
 *     (`repos/{o}/{r}/statuses/{sha}`, verbatim, on #3296's head). The quota
 *     recovers; the status on that commit does not. `fail` would therefore mean
 *     red until a human pushes or triggers an on-demand review -- measured on 8
 *     of 19 open PRs on 2026-08-26. The finding is still PRINTED and still
 *     quotes the reviewer verbatim; it just does not hold the PR red on a quota.
 *
 *   PART 3 -- A REVIEW OF AN OLDER COMMIT HAS NOT REVIEWED THIS PR.
 *     louistrue, #3312: "A review whose `commit_id` is not the PR head has not
 *     reviewed the PR." His example is #3276: head `1305f778`, `CodeRabbit ::
 *     success / Review completed` sitting on it, and CodeRabbit's newest review
 *     event pointing at `c26e453d` — three commits back, the last of which
 *     ("stop writing an express-id index as a sparse array") is real code
 *     nothing reviewed. Parts 1 and 2 both pass on that PR: the lanes ran, and
 *     "Review completed" matches no no-verdict phrase. Nothing in the free text
 *     of a status links back to a review EVENT, so this needs the one API that
 *     carries the linkage — `repos/{o}/{r}/pulls/{N}/reviews`, paginated.
 *
 *     WHICH REVIEWS COUNT IS A POLICY CALL AND IS DELIBERATELY NOT SETTLED HERE.
 *     It is `staleReviewPolicy` in the config, validated like
 *     `reviewVerdictSeverity` — an unrecognised value is `BAD_CONFIG`, never a
 *     silent downgrade. `claimed-verdict` is the narrowest rule that still
 *     catches #3276. The lib documents the measurements that rule out the two
 *     obvious alternatives, both of which are wrong against this repository's
 *     data: dropping `COMMENTED` makes the check a no-op, and treating "no
 *     review at the head" as staleness fires on PRs where the reviewer never
 *     submitted a review object at all.
 *
 *     AND THE SHIPPED DEFAULT IS `off`, BECAUSE THE PREMISE IS FALSE FOR THIS
 *     REPO'S PRIMARY REVIEWER. CodeRabbit submits NO REVIEW EVENT when a run
 *     finds nothing actionable, so "no review object naming the head" is not
 *     "the head was not reviewed": #3276 and #3288 each show a real 155 s /
 *     181 s review cycle ON THE HEAD and a walkthrough naming the head, and
 *     they are false fires; #3227 and #2952 are genuine ("Reviews paused"). No
 *     structured field separates the two pairs — see the lib and the config for
 *     the measurements and for why the obvious narrowing deletes the rule
 *     instead. So it ships OFF, it NEVER prints a pass while off, and the knob
 *     opts back in. #3227 and #2952 stay catchable for whoever sets it.
 *
 *     SEVERITY `warn`, same `@unwired-by-design` ruling as part 2: whether a bot
 *     has re-reviewed the newest push is transient GitHub state, not a fact
 *     about the diff.
 *
 * FAIL-CLOSED ON READABLE FACTS. `gh` missing, `gh` erroring, unparseable JSON, an
 * empty rollup, a head SHA that will not resolve, a reviewer that passed with no
 * description, a job name this parser cannot expand, a reviews walk that did not
 * complete, a review whose `commit_id` is unreadable -- each exits non-zero with
 * its own named reason. There is no branch that prints a success line over
 * something it did not read.
 *
 * Run from `.github/workflows/pr-review-signal.yml`, which carries no `paths:`
 * filter so neither this script nor its config can be edited without the job
 * that runs them firing. Its own regression harness is
 * scripts/check-pr-review-signal.test.mjs, run by the `scripts/*.test.mjs`
 * catch-all in the Node tests job.
 *
 * Usage:
 *   node scripts/check-pr-review-signal.mjs --pr 3312 --repo LTplus-AG/ifc-lite
 *   node scripts/check-pr-review-signal.mjs --pr 3312 --timeout-seconds 300
 *   node scripts/check-pr-review-signal.mjs --state-file <path>   # offline, for tests
 */

import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ReviewSignalError,
  expandJobNames,
  matrixSkipAliases,
  pollForLanes,
  STALE_REVIEW_POLICIES,
} from './lib/pr-review-signal.mjs';
import { evaluate } from './lib/review-signal-evaluate.mjs';
import {
  fetchCheckRunDescriptions,
  fetchHeadCommittedAt,
  fetchPrState,
  fetchReviews,
  fetchStatusDescriptions,
} from './lib/review-signal-github.mjs';

export { evaluate };

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(SCRIPTS_DIR, '..');

const DEFAULT_WORKFLOW = join(REPO_ROOT, '.github/workflows/test.yml');
const DEFAULT_CONFIG = join(SCRIPTS_DIR, 'pr-review-signal.config.json');

/**
 * A duration flag, or a named failure.
 *
 * `Number(undefined)` and `Number('soon')` are both `NaN`, and a NaN deadline
 * makes `now() >= deadline` false forever: the poll would spin until the job's
 * own job timeout killed it, printing nothing at all. That is the exact
 * "no output, no verdict" shape this gate exists to reject, so an unreadable
 * duration is an error rather than a silently infinite one. Exhausting that
 * duration while the rollup is still moving is reported as an explicit
 * LANE_PUBLICATION_TIMEOUT advisory: absence has not become evidence yet, and
 * the independent push/scheduled dirty-PR scan remains the eventual backstop.
 * Zero and negatives
 * go the same way: a zero budget is a gate that never waits, and a zero poll
 * interval is a busy loop against the API.
 *
 * @param {string} flag
 * @param {string | undefined} raw
 * @returns {number}
 */
function positiveSeconds(flag, raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new ReviewSignalError(
      'BAD_DURATION',
      `\`${flag}\` needs a positive finite number of seconds; got ${JSON.stringify(raw)}. ` +
        'Refusing to run with an unreadable budget: a NaN deadline never expires, so the poll ' +
        'would spin until the job timeout and the PR would get no verdict at all.',
    );
  }
  return n;
}

/** @param {string[]} argv */
function parseArgs(argv) {
  const out = {
    pr: null,
    repo: null,
    workflow: DEFAULT_WORKFLOW,
    config: DEFAULT_CONFIG,
    timeoutSeconds: 300,
    pollSeconds: 15,
    stateFile: null,
    selfName: process.env.PR_REVIEW_SIGNAL_SELF_NAME ?? null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => argv[(i += 1)];
    if (a === '--pr') out.pr = next();
    else if (a === '--repo') out.repo = next();
    else if (a === '--workflow') out.workflow = next();
    else if (a === '--config') out.config = next();
    else if (a === '--timeout-seconds') out.timeoutSeconds = positiveSeconds(a, next());
    else if (a === '--poll-seconds') out.pollSeconds = positiveSeconds(a, next());
    else if (a === '--state-file') out.stateFile = next();
    else if (a === '--self-name') out.selfName = next();
    else if (a.startsWith('--')) {
      throw new ReviewSignalError('BAD_ARGS', `Unknown flag \`${a}\`.`);
    }
  }
  return out;
}

/** @param {string} path */
function readConfig(path) {
  if (!existsSync(path)) {
    throw new ReviewSignalError(
      'NO_CONFIG',
      `Config \`${path}\` is missing. A missing phrase list is NOT an empty phrase list: an ` +
        'empty list would pass over every rollup, which is the shape this gate rejects.',
    );
  }
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new ReviewSignalError('BAD_CONFIG', `Config \`${path}\` is not valid JSON: ${err.message}`);
  }
  if (!Array.isArray(cfg.reviewers) || cfg.reviewers.length === 0) {
    throw new ReviewSignalError(
      'BAD_CONFIG',
      `\`reviewers\` in \`${path}\` must be a non-empty array. With no reviewers, part 2 examines ` +
        'nothing and reports success.',
    );
  }
  if (!Array.isArray(cfg.phrases) || cfg.phrases.length === 0) {
    throw new ReviewSignalError(
      'BAD_CONFIG',
      `\`phrases\` in \`${path}\` must be a non-empty array. With no phrases, part 2 examines ` +
        'nothing and reports success.',
    );
  }
  if (cfg.reviewVerdictSeverity !== 'fail' && cfg.reviewVerdictSeverity !== 'warn') {
    throw new ReviewSignalError(
      'BAD_CONFIG',
      `\`reviewVerdictSeverity\` in \`${path}\` must be "fail" or "warn"; found ` +
        `${JSON.stringify(cfg.reviewVerdictSeverity)}. It is not defaulted on purpose: a typo ` +
        'silently downgrading a gate to advisory is the failure this whole file is about.',
    );
  }
  if (!STALE_REVIEW_POLICIES.has(cfg.staleReviewPolicy)) {
    throw new ReviewSignalError(
      'BAD_CONFIG',
      `\`staleReviewPolicy\` in \`${path}\` must be one of ` +
        `${[...STALE_REVIEW_POLICIES].map((p) => `"${p}"`).join(', ')}; found ` +
        `${JSON.stringify(cfg.staleReviewPolicy)}. Like \`reviewVerdictSeverity\` it is not ` +
        'defaulted on purpose: an unrecognised value quietly selecting the narrowest rule is a ' +
        'downgrade nobody would notice, and part 3 is the half whose scoping is still a policy ' +
        'call.',
    );
  }
  if (cfg.staleReviewSeverity !== 'fail' && cfg.staleReviewSeverity !== 'warn') {
    throw new ReviewSignalError(
      'BAD_CONFIG',
      `\`staleReviewSeverity\` in \`${path}\` must be "fail" or "warn"; found ` +
        `${JSON.stringify(cfg.staleReviewSeverity)}.`,
    );
  }
  if (!Array.isArray(cfg.reviewAuthors) || cfg.reviewAuthors.length === 0) {
    throw new ReviewSignalError(
      'EMPTY_REVIEW_AUTHORS',
      `\`reviewAuthors\` in \`${path}\` must be a non-empty array. Every policy except ` +
        '"all-authors" scopes staleness to it, and an empty identity list examines nothing and ' +
        'reports success.',
    );
  }
  for (const a of cfg.reviewAuthors) {
    // BOTH halves are required, and `context` is required even under the
    // policies that do not read it: a `reviewAuthors` entry that is silently
    // inert under `claimed-verdict` is how the default rule quietly stops
    // covering a reviewer somebody thought they had configured.
    if (typeof a?.login !== 'string' || a.login.trim() === '') {
      throw new ReviewSignalError(
        'BAD_CONFIG',
        `Every \`reviewAuthors\` entry needs a non-empty \`login\`; found ${JSON.stringify(a)}.`,
      );
    }
    if (typeof a?.context !== 'string' || a.context.trim() === '') {
      throw new ReviewSignalError(
        'BAD_CONFIG',
        `\`reviewAuthors\` entry \`${a.login}\` needs a non-empty \`context\`: the review author ` +
          'login and the check context are different identity spaces (`coderabbitai[bot]` vs ' +
          '`CodeRabbit`), and the default policy needs both.',
      );
    }
  }
  for (const p of cfg.phrases) {
    if (typeof p?.startsWith !== 'string' || p.startsWith.trim() === '') {
      throw new ReviewSignalError(
        'BAD_CONFIG',
        `Every phrase needs a non-empty \`startsWith\`; found ${JSON.stringify(p)}.`,
      );
    }
    if (typeof p?.means !== 'string' || p.means.trim() === '') {
      throw new ReviewSignalError(
        'BAD_CONFIG',
        `Phrase \`${p.startsWith}\` has no \`means\`. A phrase that fails a PR has to say what it ` +
          'means, or the failure is unactionable.',
      );
    }
  }
  return cfg;
}

/** @param {number} ms */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * A `--state-file` fixture's own alias map, refused rather than coerced.
 *
 * `Object.entries` accepts a string, a number and an array without complaint and
 * yields keys no lane name can match, so a malformed value would quietly become
 * "no aliases" -- safe in direction, wrong in explanation, and three lines from
 * a comment saying `reviews` refuses a non-array loudly. Same doctrine here.
 *
 * @param {unknown} raw
 * @returns {Map<string, string>}
 */
function fixtureAliases(raw) {
  if (raw === undefined) return new Map();
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ReviewSignalError(
      'BAD_STATE_FILE',
      `\`aliases\` in the state file must be an object mapping an expanded lane name to its ` +
        `matrix template; got ${Array.isArray(raw) ? 'an array' : typeof raw}.`,
    );
  }
  const out = new Map();
  for (const [lane, template] of Object.entries(raw)) {
    // A NON-STRING TEMPLATE IS THE SAME BUG ONE LEVEL IN. `{"Viewer tests (shard
    // 0)": null}` survives `Object.entries`, `skipped.has(null)` is false, and
    // the fixture then fails as MISSING_LANES -- a true verdict with a false
    // explanation, which is exactly what refusing the malformed OUTER value was
    // meant to prevent. Raised by CodeRabbit on PR #3584 and reproduced before
    // fixing: the run printed MISSING_LANES, not BAD_STATE_FILE.
    //
    // The KEY is not checked: `Object.entries` only ever yields strings, so a
    // `typeof lane !== 'string'` clause here would be dead code pretending to
    // guard something. An empty key is reachable (`{"": "x"}` is valid JSON) and
    // is rejected.
    if (lane === '' || typeof template !== 'string' || template === '') {
      // `typeof []` is 'object', which tells a fixture author nothing. Named the
      // way the outer refusal names it, so the two messages read alike.
      const what =
        template === ''
          ? 'an empty string'
          : Array.isArray(template)
            ? 'an array'
            : template === null
              ? 'null'
              : typeof template;
      throw new ReviewSignalError(
        'BAD_STATE_FILE',
        `\`aliases\` maps \`${lane}\` to ${what}; every lane name and every matrix ` +
          'template must be a non-empty string.',
      );
    }
    out.set(lane, template);
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = readConfig(args.config);

  if (!existsSync(args.workflow)) {
    throw new ReviewSignalError(
      'NO_WORKFLOW_TEXT',
      `Workflow \`${args.workflow}\` does not exist, so the required lane set cannot be derived.`,
    );
  }
  const workflowText = readFileSync(args.workflow, 'utf8');
  const required = expandJobNames(workflowText, { exclude: cfg.excludeJobKeys ?? [] });
  const aliases = matrixSkipAliases(workflowText, { exclude: cfg.excludeJobKeys ?? [] });

  // Offline mode for the regression harness: a JSON blob standing in for the
  // three API reads, driving the identical `evaluate`.
  if (args.stateFile) {
    const state = JSON.parse(readFileSync(args.stateFile, 'utf8'));
    const { ok, lines } = evaluate({
      required: state.required ?? required,
      // PAIRED WITH `required`, deliberately. A fixture that overrides the lane
      // set but inherits the REAL alias map is a fixture whose two halves
      // describe different workflows: a case asserting MISSING_LANES on a real
      // viewer-shard name would pass for the wrong reason if its rollup carried
      // the real template at `skipped`. Overriding one without the other is
      // therefore possible but never silent -- `aliases` follows `required`.
      aliases: state.required === undefined ? aliases : fixtureAliases(state.aliases),
      lanes: state.lanes,
      reviewChecks: state.reviewChecks ?? [],
      // NOT `?? []`. A state file that omits `reviews` has told this gate
      // nothing about staleness, and defaulting that to "no reviews" would
      // print the part 3 success line over a question nobody answered — the
      // exact vacuity the rest of the gate rejects. `staleReviews` refuses a
      // non-array with `NO_REVIEWS`, and `headSha` likewise with `NO_HEAD_SHA`.
      reviews: state.reviews,
      headSha: state.headSha,
      // NOT `?? <now>`, for the same reason as `reviews` above: `staleReviews`
      // refuses an unreadable one, so a fixture that forgets the clock fails
      // loudly rather than dropping half of every finding in silence (#3729).
      headCommittedAt: state.headCommittedAt,
      isFork: state.isFork === true,
      baseRefName: typeof state.baseRefName === 'string' ? state.baseRefName : undefined,
      cfg,
      timedOut: false,
    });
    for (const l of lines) console.log(l);
    process.exit(ok ? 0 : 1);
  }

  if (!args.pr) {
    throw new ReviewSignalError('BAD_ARGS', 'Pass `--pr <number>` (or `--state-file` for tests).');
  }
  const repo = args.repo ?? process.env.GITHUB_REPOSITORY;
  if (!repo) {
    throw new ReviewSignalError(
      'NO_REPO',
      'Pass `--repo owner/name` or set GITHUB_REPOSITORY. The commit-status API needs it, and ' +
        'guessing it would mean reporting on a repository this gate never confirmed.',
    );
  }

  if (!args.selfName) {
    throw new ReviewSignalError(
      'NO_SELF_NAME',
      'Pass `--self-name <this job\'s check name>`. Without it this job\'s own always-running ' +
        'lane sits in the rollup as `in_progress` forever, the settle rule can never hold, and ' +
        'the poll degrades to "wait the whole budget then fail" on every PR.',
    );
  }
  if (required.includes(args.selfName)) {
    throw new ReviewSignalError(
      'SELF_REQUIRED',
      `\`${args.selfName}\` is in the required lane set derived from ${args.workflow}. This gate ` +
        'would then be waiting on itself to finish before it could finish. Move it out of that ' +
        'workflow, or rename it.',
    );
  }

  // Poll while an absence could still be a race rather than a fact. The loop
  // itself lives in the lib, over an injected clock and sleep, so the harness
  // can drive its timeout path — see `pollForLanes` for the stopping rules.
  //
  // Self-exclusion is structural: the required set is derived from test.yml and
  // this job lives in a different workflow file, so it never waits on itself.
  const readState = () => fetchPrState({ pr: args.pr, repo, selfName: args.selfName });
  const { state, timedOut } = pollForLanes({
    required,
    aliases,
    initialState: readState(),
    fetchState: readState,
    deadline: Date.now() + args.timeoutSeconds * 1000,
    pollSeconds: args.pollSeconds,
    sleep: sleepSync,
    log: (l) => console.log(l),
  });

  const reviewChecks = [
    ...fetchStatusDescriptions({ repo, sha: state.sha }),
    ...fetchCheckRunDescriptions({ repo, sha: state.sha }),
  ];
  // `off` READS NOTHING, and that now covers BOTH reads. The policy adjudicates
  // nothing, so paying for a paginated walk — and, worse, letting its
  // REVIEWS_TRUNCATED or NO_HEAD_COMMIT_TIME refusal take the gate down — over
  // a question this run does not ask would be noise. Parts 1 and 2 are
  // untouched. Both sit AFTER the poll, so neither is paid per tick.
  const adjudicating = cfg.staleReviewPolicy !== 'off';
  const reviews = adjudicating ? fetchReviews({ repo, pr: args.pr }) : [];
  const headCommittedAt = adjudicating ? fetchHeadCommittedAt({ repo, sha: state.sha }) : null;

  console.log(
    `PR #${args.pr} @ ${state.sha}${state.isFork ? ' (fork)' : ''} -> base \`${state.baseRefName ?? '(unknown)'}\``,
  );
  console.log(`Required lanes derived from ${args.workflow}: ${required.length}`);
  console.log(`Rollup lanes seen: ${state.lanes.length}`);
  console.log(
    adjudicating
      ? `Review events read: ${reviews.length}; head committed ${headCommittedAt}`
      : 'Review events read: none (staleReviewPolicy is "off")',
  );
  console.log('');

  const { ok, lines } = evaluate({
    required,
    aliases,
    lanes: state.lanes,
    reviewChecks,
    reviews,
    headSha: state.sha,
    headCommittedAt,
    isFork: state.isFork,
    baseRefName: state.baseRefName,
    cfg,
    timedOut,
  });
  for (const l of lines) console.log(l);
  process.exit(ok ? 0 : 1);
}

if (process.argv[1] && process.argv[1].endsWith('check-pr-review-signal.mjs')) {
  try {
    main();
  } catch (err) {
    if (err instanceof ReviewSignalError) {
      console.error(`❌ ${err.reason}: ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
}
