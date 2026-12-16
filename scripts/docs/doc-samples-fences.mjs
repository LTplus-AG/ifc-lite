/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The fenced ts/typescript blocks of one doc, for check-doc-samples.mjs.
 *
 * A block is skipped (written to the result, never typechecked) when its
 * fence carries an info-string attribute, e.g. ```ts title="app.ts", or when
 * the line directly above the fence is `<!-- docs-check: skip -->`.
 *
 * No imports: check-doc-samples.test.mjs copies this file beside the gate
 * into its synthetic trees.
 */

/**
 * Extract fenced ts/typescript blocks from one doc's text. Returns
 * { file, fenceIndex, startLine (1-based doc line of the first code line),
 * code, skipped } per block.
 */
export function extractBlocks(text, relPath) {
  const lines = text.split('\n');
  const blocks = [];
  let fenceIndex = 0;
  let i = 0;
  while (i < lines.length) {
    const open = lines[i].match(/^```(\s*)(ts|typescript)(\s+(.*))?$/);
    if (!open) {
      i += 1;
      continue;
    }
    const infoTail = (open[4] ?? '').trim();
    const prev = i > 0 ? lines[i - 1].trim() : '';
    const skipped =
      infoTail.length > 0 || prev === '<!-- docs-check: skip -->';
    const startLine = i + 2; // 1-based line of the first code line
    const body = [];
    let j = i + 1;
    while (j < lines.length && !/^```\s*$/.test(lines[j])) {
      body.push(lines[j]);
      j += 1;
    }
    blocks.push({
      file: relPath,
      fenceIndex,
      startLine,
      code: body.join('\n'),
      skipped,
    });
    fenceIndex += 1;
    i = j + 1;
  }
  return blocks;
}
