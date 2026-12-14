/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Question 2 of `scripts/check-pr-review-signal.mjs`, split out of
 * `pr-review-signal.mjs`: did the review checks that report `success`
 * actually review anything? The classifier and the paginated check-run read
 * that feeds it.
 */

import { ReviewSignalError } from './pr-review-signal-error.mjs';

/**
 * Review checks reporting SUCCESS while their own description says they did not
 * review anything.
 *
 * Scope is deliberately narrow: only contexts named in `reviewers`, and only
 * `success`. Everything else on a PR carries free text this gate has no business
 * adjudicating -- `Vercel - ifc-lite :: Canceled by Ignored Build Step` is a
 * true statement about a deploy, not a claim about the code.
 *
 * A named reviewer that reports `success` with NO readable description fails
 * closed (`UNREADABLE_DESCRIPTION`): "I could not read the verdict" and "the
 * verdict was fine" are the two answers this whole gate exists to separate.
 *
 * @param {Array<{ name: string, state: string, description?: string | null }>} checks
 * @param {{ reviewers: string[], phrases: Array<{ startsWith: string, means: string }> }} cfg
 * @returns {Array<{ name: string, description: string | null, reason: string, means: string }>}
 */
export function noVerdictReviews(checks, cfg) {
  const reviewers = new Set(cfg.reviewers);
  const findings = [];

  for (const check of checks) {
    if (!reviewers.has(check.name)) continue;
    if (String(check.state).toLowerCase() !== 'success') continue;

    const desc = typeof check.description === 'string' ? check.description.trim() : '';
    if (desc === '') {
      findings.push({
        name: check.name,
        description: null,
        reason: 'UNREADABLE_DESCRIPTION',
        means:
          'reported a passing state with no description at all, so nothing distinguishes a real ' +
          'review from a skipped one',
      });
      continue;
    }

    // Prefix match, not substring: the observed phrases are all sentence
    // openers, and a substring test over vendor free text is how a phrase list
    // starts matching things it was never aimed at.
    const hit = cfg.phrases.find((p) =>
      desc.toLowerCase().startsWith(String(p.startsWith).toLowerCase()),
    );
    if (hit) {
      findings.push({
        name: check.name,
        description: desc,
        reason: 'NO_VERDICT',
        means: hit.means,
      });
    }
  }
  return findings;
}

/**
 * Flatten `gh api --paginate --slurp` check-run pages into one list.
 *
 * WHY IT IS NOT ENOUGH TO ASK FOR `per_page=100`. This read feeds part 2, and
 * part 2's default under `claimed-verdict` is SILENCE: a reviewer context that
 * is not in the list is simply not adjudicated. So a walk that stopped after
 * one page does not fail loudly, it drops the finding -- a silent false
 * negative, and the one failure mode a gate must never have. It was not live
 * (the largest head measured 2026-08-26 carried 21 check runs against a 100
 * page size), and it was one commit away from being live.
 *
 * The check-runs endpoint pages an OBJECT rather than a bare array, so each
 * `--slurp` page is `{ total_count, check_runs: [...] }` and the shape check is
 * on `check_runs`. Same refusal as `flattenReviewPages` (in
 * `pr-review-signal-stale.mjs`), same reason: a partial read is not a short
 * read.
 *
 * @param {unknown} pages - the `--slurp` result.
 * @param {string} where - what was being read, for the error text.
 * @returns {Array<object>}
 */
export function flattenCheckRunPages(pages, where) {
  if (!Array.isArray(pages)) {
    throw new ReviewSignalError(
      'NO_CHECK_RUNS',
      `${where} returned no readable array of pages. Refusing to read that as "no reviewer said ` +
        'anything".',
    );
  }
  const out = [];
  for (const page of pages) {
    const runs = page?.check_runs;
    if (!Array.isArray(runs)) {
      throw new ReviewSignalError(
        'NO_CHECK_RUNS',
        `One page of ${where} carried no \`check_runs\` array, so the pagination walk did not ` +
          'complete. A partial walk drops reviewer contexts, and a dropped context is silence, ' +
          'not a failure.',
      );
    }
    out.push(...runs);
  }
  return out;
}
