/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Finds the places in a changeset where the changelog would turn code into an
 * issue link.
 *
 * `@changesets/changelog-github` links every `#` followed by a number and does
 * not look whether it stands in code. An IFC record written as `#12` in a code
 * span is published as a link to issue 12, and the example can no longer be
 * copied. Outside code the same text is a real reference and stays allowed.
 */

/** `ISSUE_REF_REGEX` of `@changesets/changelog-github` 2.0.1. Existing Markdown links are skipped. */
const ISSUE_REF = /\[.*?\]\(.*?\)|\B#([1-9]\d*)\b/g;

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** The [start, end) offsets of the fenced code blocks and code spans in `text`. */
function codeRanges(text) {
  const ranges = [];
  let fence = null;
  let prose = 0;
  let at = 0;
  const spans = (from, to) => {
    // A code span ends at a run of as many backticks as opened it, in the same paragraph.
    const chunk = text.slice(from, to);
    const span = /(?<!`)(`+)(?!`)((?:(?!\n[ \t\r]*\n)[\s\S])*?)(?<!`)\1(?!`)/g;
    for (const m of chunk.matchAll(span)) ranges.push([from + m.index, from + m.index + m[0].length]);
  };
  for (const line of text.split(/(?<=\n)/)) {
    const mark = FENCE.exec(line)?.[1];
    if (fence) {
      const closes = mark && mark[0] === fence.mark[0] && mark.length >= fence.mark.length
        && line.trim() === mark;
      if (closes) {
        ranges.push([fence.start, at + line.length]);
        fence = null;
        prose = at + line.length;
      }
    } else if (mark && !(mark[0] === '`' && line.slice(line.indexOf(mark) + mark.length).includes('`'))) {
      spans(prose, at);
      fence = { mark, start: at };
    }
    at += line.length;
  }
  // An unclosed fence runs to the end of the text.
  if (fence) ranges.push([fence.start, text.length]);
  else spans(prose, text.length);
  return ranges;
}

/**
 * The references in code that the changelog would link, in file order.
 *
 * @param {string} text the whole changeset file
 * @returns {{ line: number, ref: string }[]}
 */
export function linkedRefsInCode(text) {
  const ranges = codeRanges(text);
  const found = [];
  for (const m of text.matchAll(ISSUE_REF)) {
    if (m[1] === undefined) continue;
    if (!ranges.some(([start, end]) => m.index >= start && m.index < end)) continue;
    found.push({ line: text.slice(0, m.index).split('\n').length, ref: m[0] });
  }
  return found;
}
