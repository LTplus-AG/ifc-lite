/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * Pure classification for `scripts/check-pr-review-signal.mjs` (issue #3312).
 *
 * The gate answers three questions that no existing signal on a PR can answer,
 * and all three are questions about ABSENCE rather than about failure. Each has
 * its own module, re-exported from here: `pr-review-signal-lanes.mjs` (1),
 * `pr-review-signal-verdicts.mjs` (2) and `pr-review-signal-stale.mjs` (3,
 * under PART 3). Workflow parsing is in `pr-review-signal-workflow.mjs`, what a
 * check waits for in `pr-review-signal-upstream.mjs`.
 *
 *   1. Did the lanes that compile and test this code actually RUN? A lane that
 *      never fired contributes no failing check, so `fail=0` is literally true
 *      over a region nothing examined. #3294 merged with 8 checks -- three
 *      Vercel deploys, Vercel Agent Review, CodeRabbit, Preview Comments and a
 *      parity job -- and not one of them compiles the code. It left `main`'s
 *      module-size gate red.
 *
 *      The MECHANISM there was not a dropped webhook: the PR was opened against
 *      a FEATURE BRANCH, `test.yml` filters `pull_request` on `branches: [main]`,
 *      and retargeting a PR to main does not fire workflows retroactively. It is
 *      deterministic and reproducible, which is why a detector is worth building
 *      rather than waiting for the flake to stop.
 *
 *   2. Did the review checks that report `pass` actually review anything?
 *      Measured 2026-08-26 across nine open PRs, verbatim from
 *      `repos/{o}/{r}/commits/{sha}/status`:
 *
 *        [success] CodeRabbit :: Review rate limited
 *        [success] CodeRabbit :: Review skipped: reviews are disabled for this base branch
 *
 *      `neutral` and `failure` both communicate "no verdict" and are left alone
 *      here on purpose -- `success` is the only state that communicates
 *      "verdict: fine", and it is the only one this rejects. That is also why
 *      `Cursor Bugbot :: Error` at `neutral` is NOT a finding: it is already
 *      saying it did not run.
 *
 * EVERYTHING HERE FAILS CLOSED. A gate against vacuous gates that returns a
 * success line over something it could not read would be the defect it exists
 * to catch, so every route to "nothing to report" is a distinct named reason:
 * `NO_WORKFLOW_TEXT`, `NO_WORKFLOW_JOBS`, `UNRESOLVED_JOB_NAME`,
 * `EMPTY_REQUIRED_SET`, `NO_ROLLUP`, `UNREADABLE_DESCRIPTION`, `NO_HEAD_SHA`,
 * `NO_REVIEWS`, `NO_HEAD_COMMIT_TIME`, `REVIEWS_TRUNCATED`,
 * `EMPTY_REVIEW_AUTHORS`, `UNREADABLE_COMMIT_ID`, `UNREADABLE_REVIEW_ID`,
 * `NO_CHECK_RUNS`, `BAD_CONFIG`, `MISSING_ALIASES` -- raised in the
 * `pr-review-signal-*.mjs` modules. All but `UNREADABLE_DESCRIPTION` are
 * thrown; `UNREADABLE_DESCRIPTION` is a finding reason from `noVerdictReviews`.
 * None of them is reachable by a code path that prints OK. The gate that calls
 * these modules and the `review-signal-*.mjs` modules split out of it raise
 * some of the same reasons, plus others this list leaves out.
 *
 * THIS LIST IS PROSE AND IT HAD ALREADY DRIFTED before #3729 added to it
 * (`BAD_CONFIG`, `MISSING_ALIASES` and `NO_CHECK_RUNS` were all missing, and
 * `UNREADABLE_DESCRIPTION` was listed here while living in the gate). The
 * authority is the `throw` sites; regenerate the thrown tags with
 *
 *   grep -hA1 'new ReviewSignalError(' scripts/lib/pr-review-signal-*.mjs \
 *     | grep -o "'[A-Z_]*'" | sort -u
 *
 * rather than trusting the sentence above. The tag sits on the constructor
 * line or the one after it; a tag placed further down would be missed. The
 * same grep over `scripts/check-pr-review-signal.mjs` and
 * `scripts/lib/review-signal-*.mjs` lists every reason the gate side raises.
 */

export { ReviewSignalError } from './pr-review-signal-error.mjs';
export {
  expandJobNames,
  matrixSkipAliases,
  parseWorkflowJobs,
  pullRequestBranchFilterKeys,
} from './pr-review-signal-workflow.mjs';
export { upstreamLanes, workflowName } from './pr-review-signal-upstream.mjs';
export {
  SETTLE_HOLD_SECONDS,
  lanesBehindUnfinishedJobs,
  missingLanes,
  pollForLanes,
  rollupSettled,
  wholesaleSkippedTemplates,
} from './pr-review-signal-lanes.mjs';
export { flattenCheckRunPages, noVerdictReviews } from './pr-review-signal-verdicts.mjs';
export { STALE_REVIEW_POLICIES, flattenReviewPages, staleReviews } from './pr-review-signal-stale.mjs';
