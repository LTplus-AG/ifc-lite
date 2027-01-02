/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The decision half of `scripts/check-pr-review-signal.mjs`, split out of it:
 * `evaluate` turns already-fetched PR state into the gate's verdict and the
 * lines it prints. No I/O, so the regression harness drives every branch from
 * fixtures. The gate re-exports `evaluate` for its existing importers. PART 1-3
 * in the comments below are the three questions named in the gate's header.
 */

import {
  missingLanes,
  noVerdictReviews,
  ReviewSignalError,
  staleReviews,
  wholesaleSkippedTemplates,
} from './pr-review-signal.mjs';
import { isCommitTime } from './review-provenance.mjs';

/**
 * PART 3'S CLOCK SENTENCE, over the three answers the clock actually has.
 *
 * `ageAgainstCommit` returns `null` for two different reasons and the finding
 * must not merge them: "submitted after the head commit existed, so this proves
 * nothing" is a comparison that was MADE, and "no `submitted_at` on the review"
 * is one that was not. `staleReviews` carries the raw `submittedAt` for exactly
 * this. (Reachable only from a review the API returned undated; the verdict
 * does not move either way, the SENTENCE does.)
 *
 * @param {{ submittedAt: string | null, predatesHeadBy: string | null }} f
 * @returns {string}
 */
function clockLine(f) {
  if (f.predatesHeadBy) {
    return (
      `   Submitted ${f.predatesHeadBy} BEFORE the head commit was made — it cannot have seen ` +
      'this tree.'
    );
  }
  // NOT `=== null`: `""` is not null but is equally unreadable, and fell through
  // to "not older than the head" — a comparison never actually made (#3749).
  if (!isCommitTime(f.submittedAt)) {
    return '   The review carries no readable `submitted_at`, so the clock was not consulted at all; the SHA is carrying this finding alone.';
  }
  return (
    '   Its `submitted_at` is not older than the head commit, so the clock cannot rule out that ' +
    'it saw the head; the SHA is carrying this finding alone.'
  );
}

/**
 * The whole check, over data already fetched. Split out so the regression
 * harness can drive every branch -- including every fail-closed one -- without
 * a network, a token, or a real PR.
 *
 * @param {string} [baseRefName] - the PR's base branch, if known. Distinguishes
 *   a stacked PR (base is not `main`, so test.yml's OWN `branches: [main]`
 *   filter means every required lane is legitimately absent right now, and
 *   will stay absent until retargeted) from the #3294 retarget shape (base IS
 *   `main`, workflow fired for nobody, and pushing an empty commit or
 *   reopening genuinely helps). Optional and defaults to the retarget message
 *   when the caller has not fetched it (`--state-file` offline mode).
 * @param {Map<string, string>} [behind] - missing lane -> the unfinished job
 *   it waits for, when the poll ended early on that (`lanesBehindUnfinishedJobs`).
 * @returns {{ ok: boolean, lines: string[] }}
 */
export function evaluate({
  required,
  aliases,
  lanes,
  reviewChecks,
  reviews,
  headSha,
  headCommittedAt,
  isFork,
  cfg,
  timedOut,
  behind,
  baseRefName,
}) {
  // NOT DEFAULTED -- see the same refusal in pr-review-signal's `pollForLanes`.
  // A default is the difference between a wire-up that is forgotten loudly and
  // one forgotten silently, and this function has exactly one live caller.
  if (!(aliases instanceof Map)) {
    throw new ReviewSignalError(
      'MISSING_ALIASES',
      'evaluate was called without a matrix alias Map. Pass the map from `matrixSkipAliases` ' +
        'over the same workflow text `required` came from.',
    );
  }
  const lines = [];
  let ok = true;

  const missing = missingLanes(required, lanes, aliases);
  // NAMED, NOT SILENT. A wholesale skip is the one way a required lane passes
  // this gate without a check run of its own, so it is reported every time. If
  // the path filter that skipped the job is itself wrong, this line is where
  // that shows up -- the gate cannot adjudicate the filter, and says so rather
  // than absorbing the skip into a tick.
  const skippedWholesale = [...wholesaleSkippedTemplates(lanes, aliases)].sort();
  for (const t of skippedWholesale) {
    const covered = required.filter((n) => aliases.get(n) === t);
    lines.push(
      `➖ \`${t}\` was SKIPPED as a whole job, before its matrix expanded, so its ` +
        `${covered.length} lane(s) published no check run of their own and are not ` +
        'counted missing. Whether the `if:` that skipped it was RIGHT is not something ' +
        'this gate can answer.',
    );
  }
  if (missing.length === 0) {
    lines.push(`✅ All ${required.length} required lane(s) from test.yml are present in the rollup.`);
  } else if (isFork && cfg.forkLanesAreAdvisory) {
    lines.push(
      `ℹ️  Fork PR: ${missing.length} of ${required.length} required lane(s) absent, which is ` +
        'normal for a fork and is reported without failing:',
    );
    for (const n of missing) lines.push(`      - ${n}`);
  } else if (timedOut && behind) {
    lines.push(
      `⚠️  LANES_NOT_PUBLISHED_YET: ${missing.length} of ${required.length} required job(s) had not ` +
        'appeared yet when this check ended. Each waits for another job of the same run that is ' +
        'still queued or running, and GitHub shows it only after that one. This check has NOT ' +
        'seen these jobs run:',
    );
    for (const n of missing) lines.push(`      - ${n} (waits for ${behind.get(n)})`);
    lines.push('   The independent silent-PR scan will fail on jobs that never appear.');
  } else if (timedOut) {
    // A moving rollup at the deadline is UNKNOWN, not MISSING. Five live runs
    // in #3810 crossed the 2400 s budget while Build packages + WASM was still
    // queued; every named lane appeared later and largely passed. Rendering
    // that queue condition as MISSING_LANES makes a red check indistinguishable
    // from settled absence. The dirty-PR scan independently rechecks actual
    // missing lanes on main pushes and schedule, so this is reported loudly
    // without pretending the code failed.
    lines.push(
      `⚠️  LANE_PUBLICATION_TIMEOUT: ${missing.length} of ${required.length} required lane(s) ` +
        'had not appeared before the poll budget expired, while the rollup was still unsettled. ' +
        'This is an unknown queue state, not evidence that the lanes will never run:',
    );
    for (const n of missing) lines.push(`      - ${n}`);
    lines.push(
      '   Re-run this signal for an immediate answer. The independent silent-PR scan will fail ' +
        'on settled missing lanes without turning hosted-runner delay into a code failure.',
    );
  } else {
    ok = false;
    lines.push(
      `❌ MISSING_LANES: ${missing.length} of ${required.length} lane(s) that test.yml publishes ` +
        `never appeared for this commit${timedOut ? ' within the poll budget' : ''}:`,
    );
    for (const n of missing) lines.push(`      - ${n}`);
    lines.push(
      '   A lane that never ran contributes no failing check, so `fail=0` is true over code ' +
        'nothing examined.',
    );
    // TWO CAUSES, AND THE REMEDIES ARE OPPOSITES. Telling a stale-base PR to
    // push an empty commit is advice that cannot work: re-firing test.yml at
    // the same head re-runs the same, older workflow file and the lane is
    // absent again. Measured on #3301, where `Rust crate semver` was named
    // missing because #3298 added it to test.yml AFTER that head — not a
    // retarget at all. The discriminator is whether test.yml fired here AT ALL:
    // the #3294 retarget shape is TOTAL absence, because the workflow never ran.
    if (missing.length === required.length && baseRefName && baseRefName !== 'main') {
      // #3429: a PR stacked on another PR's branch. test.yml's OWN
      // `branches: [main]` filter is why nothing appeared -- there was no
      // retarget to fail to retroactively fire, and no push here changes
      // that, because test.yml still would not fire against this base.
      lines.push(
        `   NOT ONE lane from test.yml appeared, and this PR's base is \`${baseRefName}\`, not ` +
          '`main` --',
        '   test.yml carries the same `branches: [main]` filter this gate does not, so every ' +
          'lane is',
        '   genuinely absent for as long as the PR is stacked (#3429). An empty commit will not ' +
          'fire it;',
        '   retargeting this PR to `main` will.',
      );
    } else if (missing.length === required.length) {
      lines.push(
        '   NOT ONE lane from test.yml appeared, so the workflow never fired for this head. A PR ' +
          'opened against a',
        '   feature branch and retargeted to main does NOT fire test.yml retroactively (#3294). ' +
          'Push an empty commit,',
        '   or close and reopen the PR.',
      );
    } else {
      lines.push(
        `   test.yml DID fire for this head — ${required.length - missing.length} of ` +
          `${required.length} lanes are present — so this is NOT the #3294 retarget, and pushing ` +
          'an empty',
        '   commit would re-run the same workflow file to the same result. The required set is ' +
          'derived from the',
        '   test.yml in THIS checkout, which can be NEWER than your PR head: a lane added to ' +
          'test.yml after your',
        '   head is required here and cannot exist there. Rebase onto main to pick it up. If the ' +
          'lane does exist',
        '   at your head, it failed to spawn — re-run the workflow.',
      );
    }
  }

  const findings = noVerdictReviews(reviewChecks, cfg);
  if (findings.length === 0) {
    lines.push(
      `✅ ${cfg.reviewers.length} configured reviewer context(s) examined; none reports a passing ` +
        'state over a review it did not perform.',
    );
  } else {
    // Severity is a config decision, not a code one. See the config's own note:
    // this repo already ruled that a REQUIRED check resting on transient review
    // state fails for reasons unrelated to the diff, and a rate limit is
    // exactly that. The lane half is never downgradeable, because a missing
    // test lane is a fact about this diff.
    const fatal = cfg.reviewVerdictSeverity === 'fail';
    if (fatal) ok = false;
    const mark = fatal ? '❌' : '⚠️ ';
    for (const f of findings) {
      lines.push(
        `${mark} ${f.reason}: \`${f.name}\` reports a PASSING state, but its description says ` +
          `${f.description === null ? '(nothing)' : `"${f.description}"`} — ${f.means}.`,
      );
    }
    lines.push(
      '   `pass` communicates "verdict: fine". A rate-limited, skipped or quota-exhausted review ' +
        'has no verdict to',
      '   communicate, and merging on it means merging unreviewed. Re-run the reviewer, or read ' +
        'the diff yourself and say so.',
    );
  }

  // PART 3 -- a review of an older commit has not reviewed this PR (#3312).
  // The scoping rule lives in the config (`staleReviewPolicy`) and is a policy
  // call for the maintainer; see the lib for the data that rules out the two
  // obvious answers.
  const stale = staleReviews(reviews, {
    headSha,
    headCommittedAt,
    policy: cfg.staleReviewPolicy,
    authors: cfg.reviewAuthors,
    checks: reviewChecks,
    // The default policy fires on "a context claims a verdict on this head".
    // Part 2 fires on "a context claims a verdict it did not produce". When
    // both hit the same context the remedy is identical — re-run the reviewer —
    // and part 2's finding quotes the reviewer verbatim, so it is the more
    // specific of the two. Saying it twice is noise, not diligence.
    alreadyFlagged: findings.map((f) => f.name),
  });
  // THREE STATES, NOT TWO. `clean`, `found`, and `not adjudicated` -- and only
  // the first of them may print a tick. An empty finding list used to mean both
  // "nobody is stale" and "the finding was deduped away", so a suppressed
  // finding rendered as a pass the gate had not earned. That is the exact
  // defect class this gate exists to remove, so a suppressed finding now prints
  // its own line and still moves the exit code.
  const reported = stale.filter((f) => f.suppressedBy === null);
  const suppressed = stale.filter((f) => f.suppressedBy !== null);
  if (cfg.staleReviewPolicy === 'off') {
    // NOT a tick. `off` means this question was not asked; saying "no reviewer
    // claims a verdict from an older review" would be an answer nobody
    // computed. `off` is no longer the shipped policy (#3730) but is still a
    // reachable one, and this branch is what stops it reading as a pass.
    lines.push(
      '➖ STALE_REVIEW not adjudicated: `staleReviewPolicy` is "off", so this gate does NOT ' +
        'tell you whether a',
      '   review of an older commit is standing in for a review of the head. That is a hole, ' +
        'stated rather than',
      '   papered over with a tick — see the config for the measured premise defect that keeps ' +
        'this rule ADVISORY,',
      '   and for why #3730 turned it back on.',
    );
  } else if (stale.length === 0) {
    lines.push(
      `✅ No reviewer claims a verdict on ${headSha.slice(0, 8)} from a review of an older commit ` +
        `(policy: ${cfg.staleReviewPolicy}).`,
    );
  } else {
    const fatal = cfg.staleReviewSeverity === 'fail';
    if (fatal) ok = false;
    const mark = fatal ? '❌' : '⚠️ ';
    for (const f of reported) {
      lines.push(
        `${mark} STALE_REVIEW: \`${f.context ?? f.login}\` reads as having reviewed this PR, but ` +
          `${f.login}'s newest review is of ${f.reviewedSha.slice(0, 8)}` +
          `${f.submittedAt ? ` (${f.submittedAt})` : ''}, not of the head ` +
          `${headSha.slice(0, 8)}.`,
        // THE CLOCK, STATED SEPARATELY FROM THE SHA (#3729): the half no
        // anchoring mechanism can move. THREE STATES, NOT TWO -- `predatesHeadBy`
        // is `null` both when the review is NEWER than the head commit and when
        // there was no timestamp to compare, and printing "not older than the
        // head commit" over the second is a claim about a comparison nobody
        // made. That is the same absence-reads-as-an-answer shape the lib
        // refuses to collapse, so the caller must not collapse it either.
        clockLine(f),
      );
    }
    // The SENTENCE is the duplicate, not the finding. Part 2 has already
    // quoted this reviewer verbatim and the remedy is identical, so this says
    // so in one line rather than repeating the whole paragraph — and the
    // severity knob above has already been applied to it.
    for (const f of suppressed) {
      lines.push(
        `${mark} STALE_REVIEW: \`${f.context ?? f.login}\` is ALSO stale — its newest review is ` +
          `of ${f.reviewedSha.slice(0, 8)}, not ${headSha.slice(0, 8)} — reported above as ` +
          `\`${f.suppressedBy}\`; same remedy, so it is not restated.`,
      );
    }
    if (reported.length === 0) {
      lines.push(
        '   Re-run the reviewer on the head. Everything pushed since that commit is unreviewed ' +
          'code under a passing signal.',
      );
    }
  }
  if (reported.length > 0) {
    lines.push(
      '   A review whose `commit_id` is not the PR head has not reviewed the PR (#3312). ' +
        'Everything pushed since',
      '   that commit is unreviewed code sitting under a passing review signal. Re-run the ' +
        'reviewer on the head.',
      // WHICH reviews were even considered is a config decision, so the finding
      // names it. Reading a staleness warning without knowing the scoping rule
      // that produced it is how a policy nobody chose becomes a policy nobody
      // can argue with.
      `   Scoping policy: \`${cfg.staleReviewPolicy}\` (staleReviewPolicy). ` +
        'Which reviews count is a policy call — see the config.',
    );
  }

  return { ok, lines };
}
