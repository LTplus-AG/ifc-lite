/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * New-file line numbering for ONE file's unified diff. build-review-input.mjs
 * records `addedLineRanges` per file in review-input.json, which
 * validate-findings checks anchors against. The class-applicability
 * predicates, quote-line-coupling, refresh-eval-case and the lane canary read
 * the same walker, so it lives here rather than in the build script they would
 * otherwise have to import whole.
 */

import { unifiedDiffLineKind } from '../../lib/unified-diff.mjs';

/**
 * Walk a patch and classify every line, numbering it AS IT WILL BE IN THE NEW FILE.
 *
 * This is the single counter. `addedLineRanges` is built on it, and so is the
 * canary's check that its fixture's quote sits on the line the fixture claims,
 * because a second hand-rolled counter is how an off-by-one gets certified: it
 * agrees with this one on the easy patch it was written against and diverges on
 * a hunk that does not start at line 1, on a second hunk, and on a file with no
 * trailing newline.
 *
 * Match a quote against `text` for `added` lines only, and TRIM BOTH SIDES.
 * That GATE is strictly stricter than `quotableLines` in validate-findings:
 * every NON-EMPTY quote it accepts, `quotableLines` accepts too, and not the
 * reverse. The exception is the one rule `quotableLines` has that the gate does
 * not -- it drops what trims to empty -- so a blank added line gives a quote the
 * gate accepts and the validator refuses.
 *
 * The two FUNCTIONS still differ, which matters the moment you read `text` for
 * any other kind. `quotableLines` works on the RAW diff line: it discards
 * anything beginning `@@`, `+++ `, `--- ` or `\`, strips one leading `+`, `-`
 * or space from what is left, trims, and drops what is then empty.
 * `newFileLines` classifies the line first and strips only a space from a
 * context line. Measured in #3642:
 *
 *   raw          newFileLines   quotableLines
 *   "---x"       "---x"         "--x"       strip rules differ
 *   "--- x"      "--- x"        dropped     read as a file header
 *   "+++i;"      "+++i;"        "++i;"      strip rules differ
 *   "+++ i;"     "+++ i;"       dropped     read as a file header
 *   "+--foo"     "--foo"        "--foo"     agree
 *   "-++i;"      "++i;"         "++i;"      agree
 *   "     deep"  "    deep"     "deep"      trimmed
 *   " "          ""             dropped     blank
 *
 * A deleted `-- drop old table` becomes the raw line `--- drop old table`, and
 * `quotableLines` refuses it outright -- worth knowing before reusing it to
 * match anything that is not an added line.
 *
 * Splits on /\r?\n/, where the older walker split on '\n', so `text` carries no
 * trailing `\r`. That is what makes it comparable to `quotableLines`.
 *
 * @param {string} patch a unified diff for ONE file
 * @returns {{line: number, text: string, kind: 'added'|'context'|'removed'|'hunk'}[]}
 */
export function newFileLines(patch) {
  const out = [];
  let newLine = 0;
  let insideHunk = false;
  for (const line of String(patch).split(/\r?\n/)) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      insideHunk = true;
      newLine = Number(hunk[1]);
      out.push({ line: newLine, text: line, kind: 'hunk' });
      continue;
    }
    // `\ No newline at end of file` is diff METADATA, not a context line. Counting
    // it advanced the new-file counter and shifted every later range by one,
    // which fails two ways at once: a correct finding on the real line is dropped
    // as "not inside an added range", and a finding one line past EOF is posted
    // and rejected 422 by GitHub, reddening the job with no marker. It fires on
    // any file lacking a trailing newline. validate-findings' `quotableLines`
    // already skipped it, so the two halves disagreed about the same diff.
    const kind = unifiedDiffLineKind(line, insideHunk);
    if (kind === 'metadata' || kind === 'header') continue;
    if (kind === 'added') {
      out.push({ line: newLine, text: line.slice(1), kind: 'added' });
      newLine += 1;
    } else if (kind === 'removed') {
      // A removed line does not advance the new-file counter.
      out.push({ line: newLine, text: line.slice(1), kind: 'removed' });
    } else {
      // Strip only a leading SPACE, the marker a context line carries. Not
      // `quotableLines`' rule; see the divergences listed above.
      out.push({ line: newLine, text: line.startsWith(' ') ? line.slice(1) : line, kind: 'context' });
      newLine += 1;
    }
  }
  return out;
}

/**
 * Line ranges the PR ADDED, in NEW-FILE numbering.
 *
 * A run of added lines is broken by ANYTHING that is not an added line -- a
 * removed line, a context line, a header, a hunk boundary -- which is what makes
 * this exactly what it was before `newFileLines` was factored out of it. Merging
 * runs across a removed line would be invisible to `lineIsAdded`, the only
 * consumer, since that is a membership test; it would not be invisible to a
 * caller that counts or serialises ranges, and there is no reason to leave that
 * difference lying around.
 *
 * @param {string} patch a unified diff for ONE file
 * @returns {[number, number][]}
 */
export function addedLineRanges(patch) {
  const ranges = [];
  let open = null;
  for (const { line, kind } of newFileLines(patch)) {
    if (kind !== 'added') {
      open = null;
      continue;
    }
    if (open) open[1] = line;
    else ranges.push((open = [line, line]));
  }
  return ranges;
}
