/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { fromMarkdown } from 'mdast-util-from-markdown';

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

const FRONT_MATTER = /^---\r?\n[\s\S]*?\n---[ \t]*(?:\r?\n|$)/;

/** The [start, end) offsets of the code blocks and code spans in the Markdown after the front matter. */
function codeRanges(text) {
  const offset = FRONT_MATTER.exec(text)?.[0].length ?? 0;
  const ranges = [];
  const visit = (node) => {
    if (node.type === 'code' || node.type === 'inlineCode') {
      ranges.push([offset + node.position.start.offset, offset + node.position.end.offset]);
    }
    node.children?.forEach(visit);
  };
  visit(fromMarkdown(text.slice(offset)));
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
