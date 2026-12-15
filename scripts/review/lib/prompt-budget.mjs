/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The reviewer prompt's byte ceiling and how it is shared out: what the
 * prompt's structure costs before any content, and what the context pack may
 * spend once the diff has taken its share. build-context-pack.mjs spends the
 * pack budget; prompt-fit.mjs decides which files fit under the ceiling.
 */

import { keptRowCharge, unreviewableRowCharge, applicabilityReserve } from '../review-prompt.mjs';
import { excludedSectionCharge } from '../prompt-paths.mjs';
import { DEFECT_CLASSES } from './defect-classes.mjs';

/** Total pack budget. Truncation is recorded, never silent. */
export const MAX_PACK_BYTES = 160_000;

/**
 * The ceiling on everything the reviewer is handed: diff, pack, rubric, headers.
 *
 * MEASURED, after this constant broke the lane on a real pull request. #3668's
 * own review passed at 421 KB (diff only) and FAILED at 580 KB once the pack was
 * added -- same PR, consecutive runs, the only variable being the pack.
 *
 * The first value here was 700,000, derived from an assumed 3.5 bytes per token.
 * That ratio is wrong for source code by about half: the 580 KB prompt metered
 * at ~298k input tokens, or 1.95 bytes per token. 700,000 bytes is therefore
 * ~360k tokens -- past any context window, and the arithmetic said it was fine.
 *
 * 390,000 is 200k tokens at the measured 1.95 bytes per token, and it sits
 * BELOW the 421,355-byte prompt that is the only one ever observed to succeed --
 * which is the point. 450,000 was tried first and was indefensible: it is 6.8%
 * above that single good data point and ~230k tokens at the corrected ratio, so
 * it was a bound chosen above all of its own evidence. A ceiling that only
 * permits sizes already known to work is the whole job. A 50 KB diff
 * still gets the whole 160 KB pack, which covers nearly every PR -- but be exact
 * about the tail, because "only a near-maximal diff squeezes it" was wrong: the
 * pack starts shrinking at ~198 KiB of diff and reaches ZERO at ~354 KiB
 * (measured at 50 changed files; the exact points move with file count), and the
 * largest PR observed on this repo is ~427 KB. So the biggest real PRs get NO
 * pack, not a smaller one. That is the correct answer at that size -- 421 KB of
 * diff alone is already what demonstrably works -- but it is a cliff, not a
 * gradient, and the PRs it applies to are the ones where a second site is most
 * likely to hide.
 *
 * WHAT THE EVIDENCE DOES AND DOES NOT SHOW. #3668 passed at 421 KB and failed at
 * 580 KB on consecutive runs of the same PR, which pins the cause to the pack.
 * But the same 580 KB prompt COMPLETED when run locally, metering ~298k input
 * tokens -- so the mechanism is not simply "too many bytes for any model". The
 * runner's credential and the local CLI evidently do not resolve to the same
 * context limit, and this comment does not know which differs. What is measured
 * is the correlation and the token ratio; the rest is unproven and is written
 * here as unproven.
 *
 * Cost is the other reason not to tune to the largest value that merely works:
 * that 580 KB prompt cost $1.49 and took 5.2 minutes. At this repository's PR
 * volume that is a budget line, not a lane.
 */
export const MAX_PROMPT_BYTES = 390_000;

/**
 * The FLAT part of the prompt's structure: the rubric (15.5 KB as of #3831's
 * per-class pass, up from 12.5 KB), the section prose and the fence markers. Per-item costs are charged separately -- a
 * `--- FILE:` header per changed file, and an unreviewable row at its own,
 * higher rate, because one costs nearly twice a file header.
 *
 * Without this reserve the ceiling above bounded two of the prompt's four terms
 * and called itself "the ceiling on EVERYTHING the reviewer is handed". Measured
 * with the real `buildPrompt` and rubric: a 1,000-file, 608,000-byte diff
 * produced a prompt well over it. (The byte figure that stood here was taken
 * against the 700,000 ceiling and does not reproduce; the test is the live
 * measurement, not this sentence.) The arithmetic test could not catch it --
 * `maxDiff + packBudgetFor(maxDiff) <= MAX_PROMPT_BYTES` is true by construction
 * and never touches `buildPrompt`. The test that replaces it builds a real
 * prompt and measures it.
 */
export const PROMPT_BASE_OVERHEAD_BYTES = 24_000;

/** What the prompt spends on structure, before any diff or pack content. */
export function promptEnvelopeBytes(input) {
  // CHARGED AS RENDERED, not as stored, and by the SAME functions `buildPrompt`
  // emits -- so this cannot drift from the prompt the way a hand-modelled
  // constant can. It did drift: the previous version charged an unreviewable
  // row's path and reason at RAW bytes while `unreviewableRow` renders both
  // through `promptSafePath`, which JSON-escapes them. A path with a quote, a
  // backslash or a control character therefore cost more than it was charged --
  // the identical undercharge class that let a 600-file diff be declared to fit
  // and then assemble 8,476 bytes over the ceiling. Only the fixed-part margin
  // was hiding it here.
  //
  // The per-row charges themselves live in review-prompt.mjs next to the
  // renderers, which is where the join-byte arithmetic is documented.
  //
  // The row loops below charge exactly. What is left is the handful of bytes
  // that scale with NEITHER row bytes nor row count directly: the item COUNTS
  // `buildPrompt` renders into its section headers, which cost one more byte
  // each time the count crosses a power of ten. Measured: 101 files vs 1 file
  // costs exactly 2 more such bytes.
  //
  // Charged as the digits themselves rather than as a flat cushion. A constant
  // would be invisible to the test that pins this ('promptEnvelopeBytes AGREES
  // with what buildPrompt actually renders'), because that test compares a GROWN
  // input against a BARE one -- anything genuinely fixed cancels on both sides,
  // so only a term that GROWS is under test at all. The old fixed-part constants
  // hid this in their margin; charging the real renderers removed that cushion,
  // which is what surfaced it.
  //
  // Doubled: the count appears in more than one section header, and over-
  // reserving a few bytes is free while under-reserving is the whole defect.
  const countDigits = (n) => 2 * Buffer.byteLength(String(n), 'utf8');
  let total = PROMPT_BASE_OVERHEAD_BYTES + excludedSectionCharge(input?.excluded);
  // THE APPLICABILITY DISCLOSURE IS RENDERED INTO THE PROMPT AND SO IS CHARGED
  // HERE. An upper bound rather than the exact set, because which classes fire
  // is not known until the file set is final: at most one row per class, each
  // at most the longest path present. Over-reserving is free; the undercharge
  // is the whole defect this function exists to have stopped.
  total += applicabilityReserve(
    (input?.files ?? []).map((f) => f.path),
    DEFECT_CLASSES.length,
  );
  for (const f of input?.files ?? []) {
    const path = String(f?.path ?? '');
    total += keptRowCharge(path);
  }
  const unreviewable = input?.unreviewable ?? [];
  if (unreviewable.length > 0) {
    // A CONDITIONAL SECTION PREAMBLE, and the reason the row charges alone were
    // not enough. `buildPrompt` emits the unreviewable section's heading and
    // explanatory line only when the list is non-empty, so unlike the files
    // section its fixed cost does not sit inside PROMPT_BASE_OVERHEAD_BYTES for
    // every prompt -- it appears exactly when this branch does.
    //
    // Measured against the real `buildPrompt`: 1 row costs 134 bytes, 2 cost
    // 180, 3 cost 226. That is 46 per row and an 88-byte preamble. Charged at
    // 128 rather than 88 because over-reserving a few dozen bytes is free and
    // under-reserving is the entire defect this function exists to prevent.
    total += 128;
    for (const u of unreviewable) total += unreviewableRowCharge(u);
  }
  // Only for sections that actually render, because an empty input must charge
  // exactly PROMPT_BASE_OVERHEAD_BYTES and a test pins that.
  //
  // NOT because a zero-file prompt renders no count -- it does render one
  // ("EXACTLY these 0 path(s)"), verified by running buildPrompt. That single
  // uncharged byte only arises on an input `buildInput` already refuses with
  // NO_FILES. The contract is right; an earlier version of this comment gave
  // the wrong reason for it.
  if ((input?.files ?? []).length > 0) total += countDigits(input.files.length);
  if (unreviewable.length > 0) total += countDigits(unreviewable.length);
  return total;
}

/** What the pack may spend once the diff and the envelope have taken their share. */
export function packBudgetFor(patchBytes, envelopeBytes = PROMPT_BASE_OVERHEAD_BYTES) {
  // `|| 0` let an explicit 0 or a NaN silently DROP the base reserve and hand back
  // a budget 24,000 bytes too large -- a falsy input failing OPEN, in the one
  // function whose job is to keep the prompt small. The previous row-count
  // signature could not do that (a falsy count zeroed the per-file term and left
  // the base standing), so changing the parameter's meaning created a new way to
  // be wrong.
  // `> 0`, not merely finite: an explicit 0 is not a legitimate envelope. Every
  // real caller goes through `promptEnvelopeBytes`, which always includes the base
  // and so can never return 0, and Number.isFinite(0) is true -- so a bare 0 would
  // have slipped the guard and dropped the reserve exactly as `|| 0` did.
  const envelope = Number.isFinite(envelopeBytes) && envelopeBytes > 0 ? envelopeBytes : PROMPT_BASE_OVERHEAD_BYTES;
  const room = MAX_PROMPT_BYTES - envelope - (patchBytes || 0);
  return Math.max(0, Math.min(MAX_PACK_BYTES, room));
}
