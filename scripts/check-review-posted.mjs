#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A REVIEW THAT DID NOT POST IS NOT A REVIEW, AND THE JOB'S EXIT CODE CANNOT
 * TELL YOU WHICH HAPPENED.
 *
 * WHY THIS EXISTS. `anthropics/claude-code-action` has at least three OPEN,
 * confirmed paths that report success while reviewing nothing, verified in its
 * tracker on 2026-08-31:
 *
 *   - #1644 (bug, p1, 2026-08-13) "Agent exits success after 5-10 turns without
 *     completing the review (silent no-op)". Roughly half of runs return
 *     `is_error: false` with a low `num_turns`, so an `is_error` guard cannot
 *     see it.
 *   - #1679 (bug, p2, 2026-08-16) "post-buffered-inline-comments exits 0 after
 *     failing to post every comment". Reported as FORTY CONSECUTIVE RUNS logging
 *     `Posted 0/N` and reporting success: the review ran, findings existed, and
 *     zero comments reached the pull request.
 *   - An unguarded `num_turns: 0` path.
 *
 * None of the three is credential-specific, so paying for an API key instead of
 * using a subscription does not close any of them.
 *
 * That is the same defect this repository has already paid for from the other
 * side: 174 of 830 merged PRs in August 2026 (21%, 46,717 lines) carried no
 * review of any kind while showing green, and #3175 then had to correct TWELVE
 * changesets by hand that would have shipped breaking changes as `patch`, with
 * the release one command from publishing. ABSENCE MUST NOT READ AS SUCCESS.
 *
 * WHAT THIS GATE REFUSES TO ACCEPT AS EVIDENCE, and why each is not enough:
 *
 *   - THE JOB'S EXIT CODE. #1644 and #1679 both exit 0.
 *   - STRUCTURED OUTPUT / a `--json-schema` result. #1679 satisfies the schema
 *     and drops every comment on the floor afterwards. The schema describes what
 *     the model PRODUCED, not what the pull request RECEIVED.
 *   - A COMMENT EXISTING AT ALL. A comment from an earlier head is not a review
 *     of this one, and GitHub relocates a bot comment's `commit_id` onto a
 *     later head -- with or without a force-push -- so THAT field cannot say
 *     which diff was read (#3729). The frozen `original_commit_id` can, and the
 *     findings cross-check uses it -- but the VERDICT still turns on a marker
 *     naming the reviewed commit, because nothing relocates that.
 *
 * THE ONE THING IT DOES ACCEPT is a marker the reviewer writes at the END of a
 * successful post, naming the exact commit it reviewed:
 *
 *     <!-- ifc-lite-review sha=<40-hex> verdict=<token> count=<n> -->
 *
 *     The tokens, and what each buys, are in ./lib/review-marker.mjs.
 *
 *     An optional trailing ` omitted=<n>` (present only when n > 0) records how
 *     many changed files were too large to fit the model prompt and were NOT
 *     reviewed (#3679). The verdict then covers only the files that were.
 *
 * THE CONTRACT THIS IMPLIES, and it is the load-bearing half: THE REVIEWER MUST
 * POST ON EVERY RUN, INCLUDING WHEN IT FINDS NOTHING. A reviewer that stays
 * silent when clean makes "reviewed and found nothing" byte-identical to "never
 * ran", which is the exact trap CodeRabbit falls into here (it publishes no
 * review event on a clean pass, which is why scripts/pr-review-signal.config.json
 * ships `staleReviewPolicy: "off"` -- absence of a review object is not evidence
 * of staleness for THAT reviewer, and cannot be made into evidence). We control
 * our own reviewer, so we take the other branch: it always speaks, and silence
 * therefore means failure. This gate is only meaningful because of that.
 *
 * FAILURE CLASSES, each with its own remedy, because a remedy that contradicts
 * its finding is worse than no remedy:
 *
 *   NOT_POSTED       No marker from any expected author. The action reported
 *                    whatever it reported; nothing reached the PR.
 *                    REMEDY: re-run the review job. If it recurs, the run log
 *                    will show `Posted 0/N` (#1679) or a low `num_turns`
 *                    (#1644); attach it to the issue rather than re-running
 *                    forever.
 *   STALE_REVIEW     A marker exists but names a different commit. The reviewer
 *                    read an earlier head. REMEDY: re-run; do not read the older
 *                    verdict as covering this diff.
 *   MARKER_MALFORMED A marker is present and unparseable. Treated as absence,
 *                    never as a pass. REMEDY: fix the reviewer's marker writer.
 *   NO_PR / NO_REPO / NO_SHA / BAD_CONFIG / GH_*  Broken invocation or an
 *                    unreadable input. REMEDY is per message; all fail closed.
 *
 * STATED HOLES, so nobody reads a green here as more than it is:
 *
 *   1. It proves a comment was POSTED naming this SHA. It proves nothing about
 *      whether the review was any GOOD. Precision is a separate instrument.
 *   2. A reviewer that posts a marker and an empty body satisfies this gate. The
 *      marker is written by our own reviewer, so this is a trust boundary we
 *      own, not one an outside contributor can cross -- but it is a boundary.
 *   3. It cannot distinguish "the model had nothing to say" from "the model was
 *      throttled into saying nothing but still posted". If the review lane is
 *      funded by a consumer subscription whose pool can drain, the reviewer must
 *      itself fail rather than post an empty clean verdict; this gate cannot
 *      recover that distinction after the fact.
 *   4. Comment pagination is bounded (MAX_PAGES x PER_PAGE). A PR busier than
 *      that fails closed with COMMENTS_TRUNCATED rather than guessing.
 *   5. It waits for the marker (POLL_SECONDS up to the timeout) because a
 *      comment does not fire `pull_request`. On expiry NOT_POSTED is the true
 *      answer at that moment, not a timeout dressed up as one.
 */

import { readFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';
import { GhError } from './lib/gh.mjs';
import { ReviewProvenanceError } from './lib/review-provenance.mjs';
import { ReviewPostedError, readConfig } from './lib/review-posted-verdict.mjs';
import { fetchPayload, pollForVerdict, prExemption } from './lib/review-posted-github.mjs';

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_CONFIG = join(SCRIPTS_DIR, 'review-posted.config.json');

// What `--timeout-seconds` defaults to; the poll and why it exists are in
// ./lib/review-posted-github.mjs.
const DEFAULT_TIMEOUT_SECONDS = 300;

/** @param {string[]} argv */
/**
 * A Map, not an object literal. `{...}[name]` reaches Object.prototype, so
 * `--constructor x` returned a truthy key, sailed past the `!key` guard, and
 * wrote a junk property instead of refusing -- a guard that did not guard what
 * it claimed. There is also no `--` handling: nothing in this repo passes it,
 * and the previous line skipped the token while continuing to parse everything
 * after it as flags, which is the opposite of what `--` conventionally means.
 */
const FLAGS = new Map([
  ['--pr', 'pr'],
  ['--repo', 'repo'],
  ['--sha', 'sha'],
  ['--config', 'config'],
  ['--state-file', 'stateFile'],
  ['--timeout-seconds', 'timeoutSeconds'],
]);

export function parseArgs(argv) {
  const out = {
    pr: null,
    repo: process.env.GITHUB_REPOSITORY || null,
    sha: null,
    config: DEFAULT_CONFIG,
    stateFile: null,
    timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const key = FLAGS.get(argv[i]);
    if (!key) throw new ReviewPostedError('BAD_ARGS', `Unrecognised argument \`${argv[i]}\`.`);
    const v = argv[i + 1];
    if (v === undefined) throw new ReviewPostedError('BAD_ARGS', `\`${argv[i]}\` needs a value.`);
    if (key === 'timeoutSeconds') {
      // Rejected BEFORE coercion, because the dangerous value is not NaN, it is
      // the EMPTY STRING: `Number('')` is 0, which is finite and non-negative, so
      // an unset or blank CI variable would silently disable the poll -- and a
      // gate that does not poll is red on every push, which is the exact fatal
      // behaviour the poll exists to fix. An explicit `0` stays legal; a blank
      // does not. NaN is rejected for the other half: it loses every comparison,
      // so a NaN deadline never behaves like a deadline.
      const trimmed = String(v).trim();
      const n = trimmed === '' ? NaN : Number(trimmed);
      if (!Number.isFinite(n) || n < 0) {
        throw new ReviewPostedError('BAD_ARGS', `\`--timeout-seconds\` must be a non-negative number; got ${JSON.stringify(v)}.`);
      }
      out[key] = n;
    } else out[key] = v;
    i += 1;
  }
  return out;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cfg = readConfig(args.config);

  // Printed immediately after readConfig, before anything that can refuse on PR
  // state, so a red check always states which mode produced it. parseArgs and
  // readConfig necessarily refuse before it; those are broken-invocation errors,
  // not verdicts on a PR.
  console.log(
    `Mode: ${cfg.mode}${
      cfg.mode === 'advisory' ? ' (a failing verdict prints but does not fail this job; a REFUSAL still does)' : ''
    }`,
  );

  if (!args.pr) throw new ReviewPostedError('NO_PR', 'Pass `--pr <number>`.');
  if (!args.sha) {
    throw new ReviewPostedError(
      'NO_SHA',
      'Pass `--sha <40-hex>`, the head commit this review must name. Deriving it here instead of ' +
        'being told would let the gate adjudicate a commit different from the one CI is testing.',
    );
  }
  if (!/^[0-9a-f]{40}$/.test(args.sha)) {
    throw new ReviewPostedError('NO_SHA', `\`--sha\` must be a full 40-hex commit; got ${JSON.stringify(args.sha)}.`);
  }

  let payload;
  if (args.stateFile) {
    try {
      payload = JSON.parse(readFileSync(args.stateFile, 'utf8'));
    } catch (err) {
      throw new ReviewPostedError('BAD_STATE_FILE', `Cannot read \`${args.stateFile}\`: ${err.message}`);
    }
  } else {
    if (!args.repo) {
      throw new ReviewPostedError(
        'NO_REPO',
        'Pass `--repo owner/name` or set GITHUB_REPOSITORY. Guessing it would mean adjudicating a ' +
          'repository this gate never confirmed.',
      );
    }
    payload = fetchPayload(args.repo, args.pr);
  }

  const { comments, result, waited } = pollForVerdict({
    repo: args.repo,
    pr: args.pr,
    headSha: args.sha,
    cfg,
    payload,
    timeoutSeconds: args.timeoutSeconds,
    live: !args.stateFile,
  });

  console.log(`Comments read: ${comments.length}`);
  console.log(`Head: ${args.sha.slice(0, 9)}`);
  if (waited > 0) console.log(`Waited ${waited}s for a verdict to appear.`);
  console.log('');

  const { ok, full, lines } = result;

  // THE EXEMPTION IS RESOLVED BEFORE THE VERDICT IS PRINTED, so a remedy that
  // cannot work is never shown. The failing verdicts end in
  // `REMEDY: re-run the review job`, which is right for a quota blip and WRONG
  // for a draft or a fork: no re-run can produce a marker the lane will not
  // write. Printing both left the reader with two instructions that contradict
  // each other, which this repository treats as a defect in its own right --
  // "each distinct failure class names a remedy, and the remedy does not
  // contradict the finding". Raised by CodeRabbit on PR #3598.
  const exemption =
    ok
      ? { exempt: false }
      : prExemption(
          args.repo,
          args.pr,
          args.stateFile ? { headRepo: payload?.headRepo, draft: payload?.draft, headRef: payload?.headRef, title: payload?.title } : undefined,
        );

  for (const l of lines) {
    if (exemption.exempt && /^\s*REMEDY:/.test(l)) continue;
    console.log(l);
  }

  // BOTH ARE VERDICTS, independent of the exit code, and that independence is
  // the point: in advisory mode a failing verdict still exits 0, so a caller
  // inferring either value from `$?` would treat an unreviewed PR as reviewed.
  // Anything downstream must read THESE, never the exit code.
  //
  // `covered` is claude-review.yml's dedup key: true means "a verdict exists for
  // this head, do not run the model again" -- which is exactly what `ok` means
  // by the time this function reaches a verdict at all, so it is written
  // straight from `ok` rather than carried as its own field on `result` (it
  // used to be, always equal to `ok` at every one of `evaluate`'s five return
  // sites). `full` is review-posted.yml's stand-down key: true means "the whole
  // diff was reviewed, CodeRabbit may stay off". They are written as two lines
  // because they are two questions; a single value answering both got one of
  // them wrong in each direction (#3679, #3688).
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `covered=${ok ? 'true' : 'false'}\nfull=${full ? 'true' : 'false'}\n`,
    );
  }

  // FORK PRs ARE NEVER ENFORCED, in either mode, and the reason is the same one
  // that makes an unreviewable PR post a marker rather than nothing: the lane
  // CANNOT run here, so the red would be permanent and no contributor could
  // clear it. Reported in full so it is not silence -- the verdict text above is
  // unchanged -- but it does not fail the job. Checked only when the verdict is
  // already failing, so THIS gate does not pay the extra API read on its common
  // path. `claude-review.yml`'s dedup step is different: a failing verdict IS its
  // common case, so once the base config is `enforcing` every lane run pays one
  // `gh api pulls/<n>` there. One call, named rather than left to be discovered.
  if (exemption.exempt) {
    console.log('');
    console.log(
      exemption.why === 'DRAFT'
        ? 'DRAFT PR: the finding above does not fail this job. `claude-review.yml` skips drafts (bar the release PR), so no ' +
          'marker can be written while this PR is a draft and enforcing would be a red no re-run could ' +
          'clear. Mark it ready for review and the lane will review the head.'
        : 'FORK PR: the finding above does not fail this job. `claude-review.yml` excludes fork PRs, ' +
          "because a fork's GITHUB_TOKEN is read-only whatever `permissions:` says, so no marker can " +
          'ever be posted here and enforcing would be a red nobody can clear. These PRs are covered by ' +
          'the CodeRabbit lane, which is why the stand-down label is never applied to them.',
    );
    process.exit(0);
  }
  // Advisory gates the EXIT CODE and nothing else. The verdict text is identical
  // in both modes, so a rollout state cannot quietly change what is reported. A
  // REFUSAL is a fact about this gate's inputs rather than a verdict on the PR,
  // so it fails closed in both modes -- it never reaches here.
  if (!ok && cfg.mode === 'advisory') {
    console.log('');
    console.log(
      'ADVISORY MODE: the finding above does not fail this job. Set `mode` to "enforcing" in ' +
        'scripts/review-posted.config.json once the reviewer lane is trusted.',
    );
    process.exit(0);
  }

  process.exit(ok ? 0 : 1);
}

if (isMainEntry(import.meta.url)) {
  try {
    main();
  } catch (err) {
    if (
      err instanceof ReviewPostedError ||
      err instanceof GhError ||
      err instanceof ReviewProvenanceError
    ) {
      console.error(`❌ ${err.reason}: ${err.message}`);
      // A REFUSAL IS NOT COVERAGE. Every refusal path -- GH_ERROR, truncation,
      // a bad config, a killed poll -- previously left `covered` unwritten, and
      // the label step skipped on an empty value, so a PR carrying the label
      // from an earlier head kept it through any number of refused runs. That is
      // a stale stand-down, which is what STALE_REVIEW exists to prevent.
      if (process.env.GITHUB_OUTPUT) {
        try {
          appendFileSync(process.env.GITHUB_OUTPUT, 'covered=false\nfull=false\n');
        } catch {
          // The refusal above is the finding; failing to annotate it is not worth
          // masking it with a second error.
        }
      }
      process.exit(1);
    }
    throw err;
  }
}
