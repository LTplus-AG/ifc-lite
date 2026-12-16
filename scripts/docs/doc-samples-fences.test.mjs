/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * extractBlocks is what check-doc-samples.mjs reads each doc through: which
 * fences reach the typecheck, which are opted out, and the doc line and fence
 * number a diagnostic is reported against.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractBlocks } from './doc-samples-fences.mjs';

const DOC = [
  '# Title', // 1
  '', // 2
  '```ts', // 3
  'const a = 1;', // 4
  'const b = 2;', // 5
  '```', // 6
  '```js', // 7
  'not typescript', // 8
  '```', // 9
  '<!-- docs-check: skip -->', // 10
  '```typescript', // 11
  'pseudo(code);', // 12
  '```', // 13
  '```ts title="app.ts"', // 14
  'labelled();', // 15
  '```', // 16
  '```typescript', // 17
  'last();', // 18
  '```', // 19
].join('\n');

test('ts and typescript fences are extracted with their doc line and fence number', () => {
  const blocks = extractBlocks(DOC, 'docs/guide/x.md');
  assert.deepEqual(
    blocks.map(({ file, fenceIndex, startLine, code, skipped }) => ({
      file,
      fenceIndex,
      startLine,
      code,
      skipped,
    })),
    [
      { file: 'docs/guide/x.md', fenceIndex: 0, startLine: 4, code: 'const a = 1;\nconst b = 2;', skipped: false },
      { file: 'docs/guide/x.md', fenceIndex: 1, startLine: 12, code: 'pseudo(code);', skipped: true },
      { file: 'docs/guide/x.md', fenceIndex: 2, startLine: 15, code: 'labelled();', skipped: true },
      { file: 'docs/guide/x.md', fenceIndex: 3, startLine: 18, code: 'last();', skipped: false },
    ],
  );
});

test('a skip comment only opts out the fence directly below it', () => {
  const doc = ['<!-- docs-check: skip -->', '', '```ts', 'kept();', '```'].join('\n');
  const [block] = extractBlocks(doc, 'README.md');
  assert.equal(block.skipped, false);
});

test('an unclosed fence runs to the end of the doc', () => {
  const blocks = extractBlocks(['```ts', 'a();', 'b();'].join('\n'), 'README.md');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].code, 'a();\nb();');
});

test('a doc with no ts fence yields nothing', () => {
  assert.deepEqual(extractBlocks('# Only prose\n\n```bash\nls\n```\n', 'README.md'), []);
});
