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
const LIST_ITEM = /^( {0,3}(?:[-+*]|\d{1,9}[.)]))( +)(?=\S)/;
/** A heading or a rule (also the end of the front matter): the next line starts a new block. */
const ONE_LINE_BLOCK = /^ {0,3}(?:#{1,6}(?:\s|$)|---+\s*$)/;

/**
 * An escaped character, a code span or a run of backticks that opens none, in this
 * order. A span ends at a run of as many backticks as opened it, in the same block.
 */
const SPAN = /\\[\\`]|(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)|`+/g;

/** The [start, end) offsets of the fenced and indented code blocks and the code spans in `text`. */
function codeRanges(text) {
  const ranges = [];
  /** Columns where the text of the open list items starts; code is indented relative to the last. */
  const items = [];
  let fence = null;
  let paragraph = false;
  let prose = 0;
  let at = 0;
  /** Ends the block of text that is open: looks for its code spans, and starts the next one at `to`. */
  const endText = (to) => {
    for (const m of text.slice(prose, to).matchAll(SPAN)) {
      if (m[1]) ranges.push([prose + m.index, prose + m.index + m[0].length]);
    }
    prose = to;
  };
  for (const raw of text.split(/(?<=\n)/)) {
    const start = at;
    at += raw.length;
    const full = raw.replace(/^[ \t]+/, (space) => space.replace(/\t/g, '    '));
    if (fence) {
      const mark = FENCE.exec(full.slice(Math.min(fence.base, full.search(/\S|$/))))?.[1];
      if (mark && mark[0] === fence.mark[0] && mark.length >= fence.mark.length && full.trim() === mark) {
        ranges.push([fence.start, at]);
        fence = null;
        prose = at;
      }
      continue;
    }
    if (full.trim() === '') {
      endText(start);
      paragraph = false;
      continue;
    }
    const indent = full.search(/\S/);
    const open = items.filter((column) => column <= indent);
    const base = open.at(-1) ?? 0;
    const line = full.slice(base);
    const item = LIST_ITEM.exec(line);
    // Inside a paragraph a less indented line continues it, unless it starts another item.
    if (!paragraph || item) items.splice(0, items.length, ...open);
    if (!paragraph && indent - base >= 4) {
      ranges.push([start, at]);
      prose = at;
      continue;
    }
    const mark = FENCE.exec(line)?.[1];
    if (mark && !(mark[0] === '`' && line.slice(line.indexOf(mark) + mark.length).includes('`'))) {
      endText(start);
      fence = { mark, start, base };
      paragraph = false;
      continue;
    }
    if (item) items.push(base + item[1].length + (item[2].length > 4 ? 1 : item[2].length));
    const single = ONE_LINE_BLOCK.test(line);
    if (item || single) endText(start);
    if (single) endText(at);
    paragraph = !single;
  }
  // An unclosed fence runs to the end of the text.
  if (fence) ranges.push([fence.start, text.length]);
  else endText(text.length);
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
