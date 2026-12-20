/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Question 3 of `scripts/check-pr-review-signal.mjs`, split out of
 * `pr-review-signal.mjs`: has a review of an older commit been left standing
 * as the review of this PR? The policy, the classifier and the paginated
 * review read that feeds it.
 */

import { ageAgainstCommit, isCommitTime } from './review-provenance.mjs';
import { ReviewSignalError } from './pr-review-signal-error.mjs';

/**
 * PART 3 -- A REVIEW OF AN OLDER COMMIT HAS NOT REVIEWED THIS PR.
 *
 * louistrue, #3312: "A review whose `commit_id` is not the PR head has not
 * reviewed the PR." His example is #3276, and it is reproduced verbatim in the
 * tests: head `1305f778`, `CodeRabbit :: success / Review completed` sitting on
 * that head, and CodeRabbit's newest review event pointing at `c26e453d` --
 * three commits back, the last of which ("stop writing an express-id index as a
 * sparse array") is real code nothing reviewed.
 *
 * WHICH REVIEWS COUNT IS A POLICY QUESTION, AND IT IS CONFIGURABLE ON PURPOSE
 * (`staleReviewPolicy`). It is NOT settled here, because the obvious answers
 * are wrong against this repository's data:
 *
 *   "IGNORE `COMMENTED`" WOULD MAKE THIS A NO-OP. Measured 2026-08-26 over the
 *   review events on #3276, #3288 and #3227: every single one is `COMMENTED` --
 *   CodeRabbit's, cursor[bot]'s, greptile's, chatgpt-codex-connector's and the
 *   humans'. Not one `APPROVED` or `CHANGES_REQUESTED` among them. Dropping
 *   `COMMENTED` would drop #3276, the example the issue is written around.
 *
 *   "AN AUTHOR WITH NO REVIEW AT HEAD IS STALE" WOULD NAG CONSTANTLY. #3316,
 *   #3205 and #3290 carry ZERO review events of any kind, and #3316 and #3205
 *   nonetheless carry `CodeRabbit :: success / Review completed` on their heads:
 *   the reviewer reports a verdict without ever submitting a review object.
 *   Absence of a review is therefore NOT evidence of staleness here, and this
 *   function never reports it. THAT IS A STATED HOLE, not an oversight -- a
 *   reviewer that reviews without leaving a review event is invisible to a
 *   `commit_id` comparison, and no amount of scoping fixes that.
 *
 * SO THE SHIPPED DEFAULT IS THE NARROWEST RULE THAT STILL CATCHES #3276:
 * `claimed-verdict`. A finding requires all three of
 *   (a) the author is a configured reviewer identity (`reviewAuthors`),
 *   (b) that identity's check context reports `success` AT THE HEAD SHA -- i.e.
 *       something on this commit is actively claiming "reviewed, fine",
 *   (c) its newest review event names a different commit.
 * (b) is what keeps this off a reviewer that is merely still working: a bot
 * mid-review has a `pending` context, so a stale `commit_id` under it is a
 * race, not a defect. Measured over the 12 open PRs of 2026-08-26 this fires on
 * #3288, #3227 and #2952 and stays silent on #3315, #3309 and #2931, whose
 * newest CodeRabbit review names the head exactly.
 *
 * The looser policies exist so the choice is louistrue's rather than this
 * file's: `configured-authors` drops (b), and `all-authors` drops (a) too --
 * the latter is the one that would flag a human `APPROVED` predating a rebase.
 *
 * AND THE SHIPPED DEFAULT IS `off`, BECAUSE THE PREMISE IS FALSE FOR THIS
 * REPOSITORY'S PRIMARY REVIEWER. Measured live 2026-08-26 on all four PRs the
 * paragraph above claims as fires. CodeRabbit submits NO REVIEW EVENT AT ALL
 * when a run finds nothing actionable, so "no review object at the head" does
 * not mean "not reviewed":
 *
 *   #3276, head `1305f778`: `Review queued 14:09:52 -> in progress 14:09:55 ->
 *   success/Review completed 14:12:27`. A real 155 s cycle ON THE HEAD, and the
 *   walkthrough comment updated 14:12:25Z reads "No actionable comments were
 *   generated in the recent review" over "changes between c26e453d and
 *   1305f778" -- the head, including the commit this gate called unreviewed.
 *   #3288 is the same shape (181 s cycle, head named). BOTH ARE FALSE FIRES.
 *
 *   #3227 (14 s) and #2952 (9 s) are genuine: their walkthrough comments read
 *   "Reviews paused ... this branch is under active development", and CodeRabbit
 *   published `success / Review completed` anyway.
 *
 * SO 2 OF THE 4 FIRES ARE WRONG, AND NOTHING IN THE STRUCTURED DATA SEPARATES
 * THEM. The status text is byte-identical across all four (`success` /
 * `Review completed`); CodeRabbit publishes no CHECK RUN at all on any of these
 * heads, so there is no `conclusion` or `output.title` to read; and the
 * narrowing "a completed review cycle on this head counts as review" deletes
 * the rule rather than narrowing it -- clause (b) already requires `success` on
 * the head, and a `success` on the head IS a completed cycle on the head, so it
 * silences #3227 and #2952 too. The only signal that separates them is cycle
 * DURATION (155/181 s against 14/9 s), which is an unversioned timing heuristic
 * on a third party -- the same "transient GitHub state" input this repo already
 * ruled out for gating -- and the only other one is the reviewer's PROSE, which
 * the config note rules out on purpose.
 *
 * A gate cannot BLOCK on a premise that is wrong half the time, and this one
 * cannot be repaired without a discriminator that does not exist. That is why
 * the SEVERITY is `warn`, and it is the whole of what the measurement above
 * buys. It is NOT why the rule was off: #3730 closed that open call with four
 * PRs merged unreviewed behind a green required check, so the shipped policy is
 * `claimed-verdict`. `off` stays reachable and still NEVER prints a pass.
 *
 * @type {ReadonlySet<string>}
 */
export const STALE_REVIEW_POLICIES = new Set([
  'off',
  'claimed-verdict',
  'configured-authors',
  'all-authors',
]);

/** Review states that are not a submitted verdict on a commit. */
const NON_VERDICT_REVIEW_STATES = new Set(['dismissed', 'pending']);

/**
 * Reviews whose `commit_id` is not the PR head, under the configured policy.
 *
 * THE ASSUMPTION THIS RESTS ON, STATED RATHER THAN LEFT IMPLICIT: for one
 * author, a review with a larger `id` is the later review. `id` is GitHub's
 * globally increasing review id, it is present on every review event, and this
 * function refuses a review without one (`UNREADABLE_REVIEW_ID`), so the order
 * is total on exactly the rows it compares.
 *
 * IT USED TO BE `(submitted_at, id)`, AND THAT WAS STRICTLY WORSE. The primary
 * key was the one field that can be absent: a review with no `submitted_at`
 * sorted to `''` and lost to EVERY dated review, so a review AT THE HEAD with a
 * missing timestamp would be masked by an older dated one and this would report
 * a current PR as stale -- the one direction the paragraph below promises is
 * impossible. `id` alone removes that class outright rather than bounding it,
 * and it costs nothing: the composite key's only extra information was that
 * missing field. `submitted_at` is still carried into the finding, where it is
 * printed rather than compared.
 *
 * The bound on the remaining assumption: if id order ever disagreed with real
 * order, this compares the WRONG review's `commit_id` against the head, which
 * can only mis-rank reviews an author left on the same PR -- it cannot invent a
 * finding on a PR whose every review names the head, because then every
 * candidate compares equal.
 *
 * FAIL-CLOSED, like the rest of pr-review-signal: `NO_HEAD_SHA`, `NO_REVIEWS`,
 * `REVIEWS_TRUNCATED`, `EMPTY_REVIEW_AUTHORS`, `UNREADABLE_COMMIT_ID` and
 * `UNREADABLE_REVIEW_ID` are each a distinct refusal, and none of them is
 * reachable by a path that prints OK.
 *
 * @param {Array<{ id?: number, commit_id?: string, submitted_at?: string,
 *                 state?: string, user?: { login?: string } }>} reviews
 * @param {object} cfg
 * @param {string} cfg.headSha - the PR head, 40 hex.
 * @param {string} cfg.headCommittedAt - when the head commit was made
 *   (`commit.committer.date`). Required, never defaulted: see the refusal.
 * @param {string} cfg.policy - one of `STALE_REVIEW_POLICIES`.
 * @param {Array<{ login: string, context: string }>} cfg.authors
 * @param {Array<{ name: string, state: string }>} [cfg.checks] - head-SHA rollup,
 *   for the `claimed-verdict` clause (b).
 * @param {Iterable<string>} [cfg.alreadyFlagged] - contexts part 2 already
 *   reported. The remedy is identical (re-run the reviewer) and the part 2
 *   finding quotes the reviewer verbatim, so saying it twice is pure noise.
 *
 * A DEDUPED FINDING IS RETURNED WITH `suppressedBy` SET, NOT DROPPED. Dropping
 * it made the returned list mean two different things -- "clean" and "found,
 * but not worth repeating" -- and the caller could only see the length, so it
 * printed the part 3 pass line over a finding it had made, and the
 * `staleReviewSeverity` knob became inoperative on exactly the PRs where both
 * halves fired. A gate printing a tick it did not earn is the defect class this
 * whole file exists to remove; the caller now suppresses the SENTENCE and keeps
 * the VERDICT.
 *
 * @returns {Array<{ login: string, context: string | null, reviewedSha: string,
 *                   submittedAt: string | null, predatesHeadBy: string | null,
 *                   suppressedBy: string | null }>} `predatesHeadBy` is how long
 *   before the head commit the review was submitted, or `null` when the clock
 *   cannot rule out that it saw the head (#3729).
 */
export function staleReviews(reviews, cfg) {
  const { headSha, policy, authors, checks = [], alreadyFlagged = [], headCommittedAt } =
    cfg ?? {};

  if (!STALE_REVIEW_POLICIES.has(policy)) {
    throw new ReviewSignalError(
      'BAD_CONFIG',
      `\`staleReviewPolicy\` must be one of ${[...STALE_REVIEW_POLICIES].join(', ')}; found ` +
        `${JSON.stringify(policy)}. It is not defaulted on purpose: an unrecognised value ` +
        'silently selecting a rule nobody chose is a change nobody would notice.',
    );
  }
  // `off` ADJUDICATES NOTHING, so it refuses nothing either. The fail-closed
  // guards below all exist to stop a bad read printing a pass; under `off`
  // there is no pass to print -- the caller renders "not adjudicated" -- so
  // taking the gate down over reviews this policy never reads would be noise.
  // Validated FIRST, above the head check, so that is true of every input.
  if (policy === 'off') return [];

  if (typeof headSha !== 'string' || !/^[0-9a-f]{40}$/.test(headSha)) {
    throw new ReviewSignalError(
      'NO_HEAD_SHA',
      `Staleness is defined against the PR head, and the head came back as ` +
        `${JSON.stringify(headSha)}. Every review would compare unequal to an unreadable head, ` +
        'so this refuses rather than reporting every review stale.',
    );
  }
  // THE CLOCK IS REQUIRED, NOT OPTIONAL (#3729): a missing head commit time
  // would drop the corroborating half of every finding SILENTLY.
  if (!isCommitTime(headCommittedAt)) {
    throw new ReviewSignalError(
      'NO_HEAD_COMMIT_TIME',
      `Staleness is stated against when the head commit was made, and \`headCommittedAt\` came ` +
        `back as ${JSON.stringify(headCommittedAt)}. Fetch \`commit.committer.date\` for the head ` +
        'rather than defaulting it.',
    );
  }
  if (!Array.isArray(reviews)) {
    throw new ReviewSignalError(
      'NO_REVIEWS',
      'The reviews endpoint returned no readable array. "I could not read the reviews" and ' +
        '"every review is current" are the two answers this check exists to separate, so an ' +
        'unreadable read is a refusal, never an empty finding list.',
    );
  }
  const scopedAuthors = new Map((authors ?? []).map((a) => [a.login, a.context]));
  if (policy !== 'all-authors' && scopedAuthors.size === 0) {
    throw new ReviewSignalError(
      'EMPTY_REVIEW_AUTHORS',
      `Policy \`${policy}\` scopes staleness to \`reviewAuthors\`, and that list is empty. An ` +
        'empty identity list examines nothing and reports success, which is the vacuity this ' +
        'whole gate rejects.',
    );
  }

  // Scope FIRST, then validate: a malformed review by someone this policy does
  // not count must not take the gate down, but a malformed review it DOES count
  // must, because skipping it would silently promote an older review to
  // "newest" and compare the wrong commit.
  const scoped = [];
  for (const r of reviews) {
    if (NON_VERDICT_REVIEW_STATES.has(String(r?.state ?? '').toLowerCase())) continue;
    const login = r?.user?.login;
    if (typeof login !== 'string' || login === '') continue;
    if (policy !== 'all-authors' && !scopedAuthors.has(login)) continue;
    scoped.push({ ...r, login });
  }

  const passing = new Set(
    checks
      .filter((c) => String(c?.state ?? '').toLowerCase() === 'success')
      .map((c) => String(c?.name ?? '')),
  );
  const flagged = new Set(alreadyFlagged);

  /** @type {Map<string, { id: number, sha: string, at: string | null }>} */
  const newest = new Map();
  for (const r of scoped) {
    if (typeof r.commit_id !== 'string' || !/^[0-9a-f]{40}$/.test(r.commit_id)) {
      throw new ReviewSignalError(
        'UNREADABLE_COMMIT_ID',
        `Review ${JSON.stringify(r.id)} by \`${r.login}\` has \`commit_id\` ` +
          `${JSON.stringify(r.commit_id)}, which is not a commit SHA. The one field this check ` +
          'turns on is unreadable, and dropping the review would promote an older one to ' +
          '"newest" and compare the wrong commit.',
      );
    }
    if (!Number.isFinite(r.id)) {
      throw new ReviewSignalError(
        'UNREADABLE_REVIEW_ID',
        `Review by \`${r.login}\` on ${r.commit_id.slice(0, 8)} has id ${JSON.stringify(r.id)}. ` +
          'Ids order the reviews; without one there is no defensible "newest".',
      );
    }
    const at = typeof r.submitted_at === 'string' ? r.submitted_at : null;
    const prev = newest.get(r.login);
    if (!prev || r.id > prev.id) newest.set(r.login, { id: r.id, sha: r.commit_id, at });
  }

  const findings = [];
  for (const [login, review] of newest) {
    const context = scopedAuthors.get(login) ?? null;
    let suppressedBy = null;
    if (policy === 'claimed-verdict') {
      // (b): only when something ON THIS HEAD claims the code is reviewed.
      if (context === null || !passing.has(context)) continue;
      // NOT `continue`. See the `alreadyFlagged` note: the sentence is
      // redundant, the finding is not.
      if (flagged.has(context)) suppressedBy = context;
    }
    if (review.sha === headSha) continue;
    // TWO INDEPENDENT FACTS, and the SHA still carries the finding: `commit_id`
    // is FROZEN on THIS surface -- it is the sibling field on
    // `pulls/{n}/comments` that relocates (#3729). The CLOCK corroborates, ONE
    // WAY ONLY, so a null age narrows the claim instead of dropping the
    // finding. Both halves are measured in scripts/lib/review-provenance.mjs.
    const age = ageAgainstCommit(review.at, headCommittedAt);
    findings.push({
      login,
      context,
      reviewedSha: review.sha,
      submittedAt: review.at,
      // How long before the head commit this review was submitted, or `null`
      // when the clock cannot rule out that it saw the head.
      predatesHeadBy: age,
      suppressedBy,
    });
  }
  return findings.sort((a, b) => a.login.localeCompare(b.login));
}

/**
 * Flatten `gh api --paginate --slurp` pages into one review list.
 *
 * SEPARATE FROM THE FETCH SO IT CAN BE TESTED. The truncation branch is the one
 * that only fires against a busy PR and a flaky network, i.e. exactly the branch
 * that would otherwise ship unexercised — and this code's last defect was an
 * unexercised branch. `--slurp` keeps the page boundaries, so a walk that ended
 * early is visible here rather than indistinguishable from a short last page.
 *
 * WHY TRUNCATION MUST REFUSE RATHER THAN USE WHAT ARRIVED. Part 3 compares the
 * NEWEST review, and the newest review is on the LAST page. A partial walk
 * therefore does not merely lose information: it compares an older review's
 * `commit_id` and reports a PR as stale when its newest review names the head.
 * That is a false finding, in the one direction a gate must never fail.
 *
 * @param {unknown} pages - the `--slurp` result.
 * @param {string} where - what was being read, for the error text.
 * @returns {Array<object>}
 */
export function flattenReviewPages(pages, where) {
  if (!Array.isArray(pages)) {
    throw new ReviewSignalError(
      'NO_REVIEWS',
      `${where} returned no readable array of pages. Refusing to read that as "every review is ` +
        'current".',
    );
  }
  const out = [];
  for (const page of pages) {
    if (!Array.isArray(page)) {
      throw new ReviewSignalError(
        'REVIEWS_TRUNCATED',
        `One page of ${where} was not an array, so the pagination walk did not complete. A ` +
          'partial walk can miss the NEWEST review, which is the only one part 3 compares — and ' +
          'missing it manufactures a stale finding on a PR that is current.',
      );
    }
    out.push(...page);
  }
  return out;
}
