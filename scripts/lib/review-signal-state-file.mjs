/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The offline `--state-file` input of `scripts/check-pr-review-signal.mjs`: a
 * JSON blob standing in for the GitHub reads, so the regression harness drives
 * the same `evaluate` the live run does. `readStateFile` returns the lane set
 * and alias map as a pair, plus the evidence fields `evaluate` reads.
 */

import { readFileSync } from 'node:fs';

import { ReviewSignalError } from './pr-review-signal.mjs';

/**
 * A `--state-file` fixture's own alias map, refused rather than coerced.
 *
 * `Object.entries` accepts a string, a number and an array without complaint and
 * yields keys no lane name can match, so a malformed value would quietly become
 * "no aliases" -- safe in direction, wrong in explanation, and in the same file
 * as the comment in `readStateFile` saying `reviews` refuses a non-array
 * loudly. Same doctrine here.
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

/**
 * @param {string} path
 * @param {{ required: string[], aliases: Map<string, string> }} derived - the
 *   lane set and alias map derived from the real workflow, used when the state
 *   file does not override `required`.
 * @returns {{ required: string[], aliases: Map<string, string>, evidence: object }}
 *   `evidence` holds `lanes`, `reviewChecks`, `reviews`, `headSha`,
 *   `headCommittedAt`, `isFork` and `baseRefName`, as `evaluate` reads them.
 */
export function readStateFile(path, derived) {
  const state = JSON.parse(readFileSync(path, 'utf8'));
  return {
    required: state.required ?? derived.required,
    // PAIRED WITH `required`, deliberately. A fixture that overrides the lane
    // set but inherits the REAL alias map is a fixture whose two halves
    // describe different workflows: a case asserting MISSING_LANES on a real
    // viewer-shard name would pass for the wrong reason if its rollup carried
    // the real template at `skipped`. Overriding one without the other is
    // therefore possible but never silent -- `aliases` follows `required`.
    aliases: state.required === undefined ? derived.aliases : fixtureAliases(state.aliases),
    evidence: {
      lanes: state.lanes,
      reviewChecks: state.reviewChecks ?? [],
      // NOT `?? []`. A state file that omits `reviews` has told the gate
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
    },
  };
}
