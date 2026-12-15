/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Which changed files fit the reviewer's prompt. build-review-input.mjs calls
 * `fitFilesToPrompt` and writes the omitted files as unreviewable rows; the
 * fit charges each row through review-prompt.mjs's renderers, so the build script
 * does not import them itself.
 */

import { MAX_PROMPT_BYTES, PROMPT_BASE_OVERHEAD_BYTES } from './prompt-budget.mjs';
// The renderers, not a byte model OF the renderers. fitFilesToPrompt charges
// each row by measuring the exact strings buildPrompt will emit, because two
// copies held together by prose drifted once already: a constant that charged
// a kept file's path once, where the prompt spends it twice, declared a
// 600-file long-path diff "fits" 8,476 bytes over the ceiling.
import { keptRowCharge, unreviewableRowCharge, applicabilityReserve } from '../review-prompt.mjs';
import { excludedSectionCharge } from '../prompt-paths.mjs';
import { DEFECT_CLASSES } from './defect-classes.mjs';
import { compareForReview } from './review-priority.mjs';
import { OMITTED_FOR_PROMPT_REASON } from './unreviewable-rows.mjs';

/**
 * Which candidate files fit the model prompt, and which must be dropped.
 *
 * WHY THIS EXISTS (#3679). MAX_PATCH_BYTES (600 KB) is larger than the prompt
 * the model actually accepts: source code meters at ~1.95 bytes per token, so a
 * near-cap diff alone is ~300k input tokens. PR #3668's own review passed at a
 * 421,355-byte prompt and failed MODEL_ERROR at 580,241 bytes -- and
 * run-reviewer has NO path from MODEL_ERROR to a marker, so the job went red
 * with nothing posted and nothing any re-run could clear. Refusing instead
 * (lowering the cap) is the same trade already made and reverted once here.
 * So the lane DEGRADES: it reviews the files that fit and RECORDS the rest,
 * and the recorded rows travel all the way to the posted marker.
 *
 * PRODUCTION FIRST, then tests, docs/config, archived evidence (#7268), largest
 * first within a tier; greedy and deterministic. See review-priority.mjs.
 *
 * THE CHARGE IS MEASURED, PER ROLE, AND EACH CANDIDATE PAYS THE ROLE IT ENDS
 * UP IN. A candidate is either KEPT (a `--- FILE:` header plus a roster row --
 * its path spent TWICE) or OMITTED (one unreviewable row -- its path once, plus
 * the reason). Which costs more depends on the path's length against the
 * reason's, so neither role dominates. A hand-written constant stood here and
 * drifted: it charged every row at the unreviewable rate, which undercharges a
 * kept file once its path outgrows the reason, and 600 candidates with 188-byte
 * paths were declared to fit 8,476 bytes over MAX_PROMPT_BYTES -- measured
 * through buildInput -> buildPack -> buildPrompt with the shipped rubric.
 *
 * ITS REPLACEMENT CHARGED max(kept, omitted) TO EVERY CANDIDATE UP FRONT, which
 * is safe by bytes and wrong by outcome: a role a file does not end up in is
 * still billed for. On a wide PR that is the dominant term. Measured on this
 * branch: 2,000 files whose patches total 26 KB -- nothing close to any limit --
 * drove the budget negative and threw REVIEW_TOO_LARGE saying "no single file's
 * patch fits the model prompt", which was false about all 2,000 of them.
 *
 * SO THE FIT IS A FIXED POINT, reached in one pass rather than iterated. Start
 * from "every candidate omitted" and admit files largest-first; admitting one
 * SWAPS its omitted row for its kept rows, so it costs its patch bytes plus
 * `keptRowCharge - unreviewableRowCharge` -- a swing that is positive for a long
 * path and NEGATIVE for a short one. The swings are additive, so the running
 * total is exact for whatever set comes out; there is no second pass to do.
 *
 * Rows unreviewable for OTHER reasons never move, so they pay exactly their own
 * rendering. The pack needs no reservation: packBudgetFor already yields to the
 * diff and reaches zero exactly on the PRs this function bites on.
 *
 * THE BUDGET IS SHORT BY THE UNREVIEWABLE SECTION'S PREAMBLE (128 bytes) AND
 * `promptEnvelopeBytes`'s `countDigits` terms (a handful). Latent, and named
 * rather than left to be discovered: both are absorbed by the margin inside
 * PROMPT_BASE_OVERHEAD_BYTES, which is 24,000 against a measured envelope well
 * under it. Deriving the budget from `promptEnvelopeBytes` directly would close
 * the gap, but that function charges a SETTLED input and this one is choosing
 * what the input will be -- it would have to be re-evaluated per candidate, so
 * it is a real change rather than a substitution.
 *
 * @param {{path: string, patch: string}[]} candidates
 * @param {{path: string}[]} unreviewable rows already recorded for other reasons
 * @param {string[]} excluded input-excluded paths, disclosed by name in the prompt
 * @returns {{ kept: typeof candidates, omitted: typeof candidates, budget: number }}
 */
export function fitFilesToPrompt(candidates, unreviewable, excluded) {
  // Charged by review-prompt.mjs's own per-row charges, which sit next to the
  // renderers they measure. Re-spelling the arithmetic here is how the two
  // copies would drift apart.
  const omittedCharge = (path) => unreviewableRowCharge({ path, reason: OMITTED_FOR_PROMPT_REASON });
  let base = MAX_PROMPT_BYTES - PROMPT_BASE_OVERHEAD_BYTES;
  // The applicability disclosure is rendered into the prompt too, so the fit
  // must reserve it or a "fits" verdict is short by up to one row per defect
  // class. Bounded by the longest CANDIDATE path: admitting fewer files can
  // only shorten the real disclosure, never lengthen it.
  base -= applicabilityReserve(candidates.map((c) => c.path), DEFECT_CLASSES.length);
  for (const u of unreviewable) base -= unreviewableRowCharge(u);
  base -= excludedSectionCharge(excluded);

  const sized = candidates.map((c) => ({
    c,
    path: c.path,
    bytes: Buffer.byteLength(c.patch, 'utf8'),
    // What admitting this file costs on top of its patch: it stops paying for an
    // unreviewable row and starts paying for a header plus a roster row.
    swing: keptRowCharge(c.path) - omittedCharge(c.path),
  }));
  // THE FLOOR IS "EVERYTHING OMITTED", which is the one arrangement that is
  // always available, so this is what the budget is measured against.
  const budget = sized.reduce((n, s) => n - omittedCharge(s.c.path), base);

  const keep = new Set();
  let spent = 0;
  for (const s of [...sized].sort(compareForReview)) {
    const cost = s.bytes + s.swing;
    if (spent + cost <= budget) {
      keep.add(s.c.path);
      spent += cost;
    }
  }
  return {
    kept: candidates.filter((c) => keep.has(c.path)),
    omitted: candidates.filter((c) => !keep.has(c.path)),
    // WHY NOTHING FIT, when nothing did. The two causes need different words and
    // one of them used to be printed for both: a patch bigger than the whole
    // prompt is not the same failure as a file list whose ROWS alone exhaust it.
    // build-review-input.mjs picks its NOTHING_FITS message on `budget <= 0`.
    budget,
  };
}
