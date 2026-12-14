/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The vocabulary of an UNREVIEWABLE row in review-input.json: a file the PR
 * changed that the reviewer was not shown. build-review-input.mjs writes these
 * rows; validate-findings (through finding-schema) counts them into the posted
 * marker. Both read the constants and `isUnread` from here. This module has no
 * imports, so a reader that needs only the vocabulary loads nothing else.
 */

/**
 * The reason string on an unreviewable row for a file DROPPED to fit the model
 * prompt. A constant, compared with `===` downstream: validate-findings copies
 * exactly these rows into findings.json so the posted marker can say the review
 * was partial. A reworded copy would silently vanish from the marker, which is
 * the absence-reads-as-success shape one layer down.
 *
 * Length no longer needs policing. Every unreviewable row is charged at the
 * bytes `unreviewableRow` actually renders, so a longer reason costs more AND
 * is charged more. It used to be a fixed constant plus the raw strings, which
 * a reason past its measured worst case would have quietly broken; that
 * constant is gone.
 */
export const OMITTED_FOR_PROMPT_REASON = 'omitted: too large to fit the model prompt with the rest of this diff';

/**
 * WHAT AN UNREVIEWABLE ROW MEANS, as a field rather than as English. The row's
 * `reason` is for a human; this is what code is allowed to branch on.
 *
 * `no-content` -- there was nothing for the reviewer to read: a deletion, or a
 * pure rename. Nothing is being withheld, so nothing needs disclosing.
 *
 * `unread` -- there WAS content and the reviewer did not see it: GitHub called
 * the file too large to send a patch for, or the diff was degraded to fit the
 * model prompt. Every one of these must reach the marker's `omitted=<n>`.
 *
 * The distinction used to be made by matching `reason === OMITTED_FOR_PROMPT_REASON`
 * downstream, which counted the prompt-dropped rows and silently missed the
 * too-large ones: a PR whose only unreviewable file was one GitHub refused to
 * send got a marker byte-identical to a full review's. Absence reading as
 * success, one layer down from where #3679 fixed it.
 */
export const UNREVIEWABLE_NO_CONTENT = 'no-content';
export const UNREVIEWABLE_UNREAD = 'unread';

/**
 * The ONE predicate for "the reviewer never saw this file's content", shared by
 * every caller that has to count or disclose these rows. Two call sites used to
 * spell this differently -- build-review-input's own PARTIAL REVIEW log matched
 * `reason === OMITTED_FOR_PROMPT_REASON` while validate-findings.mjs's marker
 * count matched `kind === UNREVIEWABLE_UNREAD` -- and a log line and a posted
 * marker disagreeing about the same run is exactly the kind of drift a reader
 * cannot detect by eye. `kind` is authoritative when present; the reason-string
 * fallback is for an input built before the field existed, where the
 * prompt-dropped rows were the only ones ever counted anyway, so it reproduces
 * the old behaviour exactly rather than guessing at the new one.
 *
 * @param {{reason?: string, kind?: string}} u
 */
export function isUnread(u) {
  return u?.kind ? u.kind === UNREVIEWABLE_UNREAD : u?.reason === OMITTED_FOR_PROMPT_REASON;
}
