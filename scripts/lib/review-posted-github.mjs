/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The GitHub reads behind `scripts/check-review-posted.mjs`: the paged fetch
 * of all three comment surfaces, the fork and draft exemption, and the poll
 * that waits for the reviewer's marker. The verdict over what these return is
 * ./review-posted-verdict.mjs; the gate keeps the CLI and the exit code.
 */

import { isGeneratedReleasePr } from '../review/classify-review-target.mjs';
import { gh } from './gh.mjs';
import { shouldKeepPolling } from './review-dropped-verdict.mjs';
import { MARKER_RE } from './review-marker.mjs';
import { issueCommentsLastPage } from './review-poll-page.mjs';
import { MAX_PAGES, PER_PAGE, ReviewPostedError, evaluate, normaliseComments } from './review-posted-verdict.mjs';

/**
 * THE POLL, AND WHY THIS GATE CANNOT BE A SINGLE READ.
 *
 * The workflow fires on `pull_request`, which means this gate starts SECONDS
 * after a push while the reviewer takes minutes. Nothing re-fires it when the
 * marker lands: posting a comment does not raise a `pull_request` event. A
 * single-read version is therefore RED ON EVERY PUSH and green only after a
 * human clicks re-run -- 1,200 manual re-runs a month here, which is how a gate
 * stops being read at all. Advisory mode hides this completely, so it would have
 * shipped broken on the day it was flipped to enforcing.
 *
 * So it waits, the way scripts/check-pr-review-signal.mjs waits for lanes. The
 * budget is the honest question "has the reviewer had a fair chance yet", not a
 * guess at how long a review takes: on expiry the verdict is still NOT_POSTED,
 * which is the true answer at that moment, and the remedy re-runs.
 */
const POLL_SECONDS = 30;

/** Block the runner without a dependency. This job's whole purpose is to wait. */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Walk one surface, page by page, and say honestly whether it finished.
 *
 * Pure over an injected `fetchPage` so the pager is testable without a network.
 * It was not, and that mattered: "the bound is now REAL" was asserted on a test
 * that hand-fed `{ truncated: [...] }` straight to the evaluator and never ran a
 * single page.
 *
 * @param {(page: number, perPage: number) => unknown[]} fetchPage
 * @returns {{ rows: unknown[], truncated: boolean }}
 */
export function pageAll(fetchPage, { maxPages = MAX_PAGES, perPage = PER_PAGE } = {}) {
  const rows = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const batch = fetchPage(page, perPage);
    if (!Array.isArray(batch)) {
      throw new ReviewPostedError('BAD_PAYLOAD', `page ${page} was not an array.`);
    }
    rows.push(...batch);
    if (batch.length < perPage) return { rows, truncated: false };
    // Probe one past a full final page rather than calling it truncated: a
    // surface holding exactly maxPages x perPage entries is FULLY READ, and
    // reporting it unread is the permanent unclearable refusal this pager was
    // written to remove -- moved, not fixed.
    if (page === maxPages) {
      const probe = fetchPage(maxPages * perPage + 1, 1);
      if (Array.isArray(probe) && probe.length === 0) return { rows, truncated: false };
    }
  }
  return { rows, truncated: true };
}

/**
 * All THREE comment surfaces, explicitly paged.
 *
 * `pulls/{n}/comments` is the inline-review-comment surface and was missing while
 * the docstring claimed both were read -- which mattered: it is where a reviewer
 * posting per-finding comments puts them, and it is the surface #1679 drops
 * ("Posted 0/N"). A gate that cites #1679 has to be able to see the thing #1679
 * loses.
 *
 * Paged by hand rather than `--paginate --slurp` so the page bound this gate
 * reports is the page bound it applies.
 */
export function fetchPayload(repo, pr) {
  const surfaces = {
    issueComments: `repos/${repo}/issues/${pr}/comments`,
    reviews: `repos/${repo}/pulls/${pr}/reviews`,
    reviewComments: `repos/${repo}/pulls/${pr}/comments`,
  };
  const out = { truncated: [] };
  for (const [key, path] of Object.entries(surfaces)) {
    const { rows, truncated } = pageAll((page, perPage) =>
      gh(['api', `${path}?per_page=${perPage}&page=${page}`, '--method', 'GET'], `${key} page ${page}`, ReviewPostedError),
    );
    if (truncated) out.truncated.push(key);
    out[key] = rows;
  }
  return out;
}

/**
 * Is this PR from a FORK? Asked of the API, never taken from the caller.
 *
 * It matters because the lane cannot post on a fork: claude-review.yml excludes
 * fork PRs outright, since a fork's GITHUB_TOKEN is read-only whatever
 * `permissions:` says. So under `mode: enforcing` every fork PR would be a
 * NOT_POSTED red that no re-run and no contributor action could ever clear --
 * the same unclearable-red class as a PR with nothing reviewable in it, and the
 * worst possible greeting for an outside contributor.
 *
 * NOT read from the workflow. `review-posted.yml` runs from the PR's own
 * checkout, so a flag passed there would be a flag a fork PR could edit. This
 * asks the API.
 *
 * `override` (the gate passes `headRepo`, `headRef`, `title` and `draft` from a
 * `--state-file` payload, and ONLY there) replaces the read. That is what makes
 * this branch reachable by the harness at all: skipping it for `--state-file`
 * runs would have shipped an enforcement carve-out no test could execute, which
 * is the shape this repository keeps paying for.
 */
export function prExemption(repo, pr, override) {
  // NO REPO, NO VERDICT. The gate refuses a missing `--repo` only on a live run,
  // so in `--state-file` mode `repo` can be null -- and `headRepo !== null` is true for
  // every value, which would excuse EVERY failing verdict. The invariant belongs
  // here rather than in the harness's discipline of always passing `--repo`:
  // discipline is prose holding two things together, and this gate exists
  // because that does not hold. Raised by CodeRabbit on PR #3587.
  if (typeof repo !== 'string' || repo === '') {
    throw new ReviewPostedError(
      'NO_REPO',
      'The fork check needs a repository to compare the head against, and none was resolved. ' +
        'Pass `--repo owner/name` or set GITHUB_REPOSITORY. Without it every failing verdict would ' +
        'read as a fork and be excused, which is a gate that cannot fail.',
    );
  }
  const data =
    override === undefined
      ? gh(['api', `repos/${repo}/pulls/${pr}`, '--method', 'GET'], 'the PR head repo', ReviewPostedError)
      : { head: { ref: override.headRef, repo: { full_name: override.headRepo } }, title: override.title, draft: override.draft === true };
  const headRepo = data?.head?.repo?.full_name;
  if (typeof headRepo !== 'string' || headRepo === '') {
    throw new ReviewPostedError(
      'NO_HEAD_REPO',
      `PR #${pr} returned no head repository, so this gate cannot tell a fork from a branch. It refuses ` +
        'rather than guess: guessing "not a fork" would enforce against a PR that can never post a ' +
        'marker, and guessing "fork" would silently downgrade the gate on every PR.',
    );
  }
  // CASE-INSENSITIVE. GitHub repository names are case-insensitive, and `--repo`
  // is caller-supplied: `ltplus-ag/ifc-lite` against a head repo of
  // `LTplus-AG/ifc-lite` would otherwise read as a FORK and turn enforcement off
  // for every PR. Same normalisation the author matching already uses.
  // TWO EXEMPTIONS, ONE READ. Both are cases where the LANE cannot post, so the
  // gate would be demanding a marker nobody is able to write.
  //
  // DRAFTS. `claude-review.yml` gates the job on `draft == false`, EXCEPT the generated
  // version-packages PR, which it reviews as a draft; this workflow has no `if:` at all.
  // Under `enforcing` that made every other same-repo DRAFT PR a permanent red the lane skips
  // identically on every re-run: the third unclearable-red class, after nothing-reviewable and forks.
  // The release PR is NOT exempt: its lane runs and posts. The gate reads the LIVE draft
  // state, so a PR drafted after its lane ran still stands down (a stated residual).
  if (data?.draft === true && !isGeneratedReleasePr({ headRef: data?.head?.ref, title: data?.title })) return { exempt: true, why: 'DRAFT' };
  return {
    exempt: headRepo.toLowerCase() !== repo.toLowerCase(),
    why: 'FORK',
  };
}

/**
 * Adjudicate `payload`, then, when `live`, re-read until the verdict stops
 * asking for a wait or `timeoutSeconds` is spent. A `--state-file` run is not
 * live: it adjudicates once.
 *
 * @returns {{ comments: object[], result: object, waited: number }}
 */
export function pollForVerdict({ repo, pr, headSha, cfg, payload, timeoutSeconds, live }) {
  // THE POLL. A single read races the reviewer and loses: this job starts seconds
  // after the push, the reviewer takes minutes, and no event re-fires this gate
  // when the comment lands. Re-read until the verdict is OK or the budget is
  // spent. A REFUSAL (bad payload, truncation) throws out of here immediately --
  // waiting cannot fix an input this gate could not read.
  const deadline = Date.now() + timeoutSeconds * 1000;
  let comments = normaliseComments(payload);
  let result = evaluate({ comments, cfg, headSha });
  let waited = 0;
  while (shouldKeepPolling(result) && live && Date.now() < deadline) {
    sleepSync(POLL_SECONDS * 1000);
    waited += POLL_SECONDS;
    // ONE call per tick, not three. The marker lands on the issue-comment
    // surface, so that is the only surface worth watching; the other two are
    // fetched once, after it appears, for the findings cross-check. At three
    // surfaces per tick this gate alone would have spent ~120 of the repository's
    // 1,000/hour GITHUB_TOKEN budget per run, shared with benchmark.yml and two
    // sibling gates, and exhausting it fails THEM as well as this.
    // THE LAST PAGE, NOT THE FIRST. GitHub returns issue comments oldest-first,
    // so a marker posted DURING the wait lands at the end. Probing page 1 meant
    // that on any PR with more than PER_PAGE comments the probe could never see
    // the very comment it was waiting for: the full refetch never fired and the
    // gate reported NOT_POSTED after a full budget of waiting, on a PR that had
    // in fact been reviewed. Caught in review of #3580.
    // Still one call per tick: `page=` past the end returns an empty array. Sized
    // from issueComments alone, not the union -- ./review-poll-page.mjs (#4018).
    const lastPage = issueCommentsLastPage(comments, PER_PAGE);
    const probe = normaliseComments({
      issueComments: gh(
        ['api', `repos/${repo}/issues/${pr}/comments?per_page=${PER_PAGE}&page=${lastPage}`, '--method', 'GET'],
        'the PR comment list',
        ReviewPostedError,
      ),
    });
    if (!probe.some((c) => cfg.expectedAuthors.has(c.author) && MARKER_RE.test(c.body))) continue;
    comments = normaliseComments(fetchPayload(repo, pr));
    result = evaluate({ comments, cfg, headSha });
  }
  return { comments, result, waited };
}
