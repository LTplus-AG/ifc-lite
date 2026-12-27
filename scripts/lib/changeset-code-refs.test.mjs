/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import test from 'node:test';
import { linkedRefsInCode } from './changeset-code-refs.mjs';

const refs = (body) => linkedRefsInCode(`---\n"@ifc-lite/parser": patch\n---\n\n${body}\n`);

test('names the reference in a code span, with its line in the file', () => {
  assert.deepEqual(refs('First line.\n\nA text such as `#7` as a reference.'), [{ line: 7, ref: '#7' }]);
});

test('finds a reference among other code, in double backticks and across a line break', () => {
  assert.deepEqual(refs("`{ literal: '#12' }`").map((r) => r.ref), ['#12']);
  assert.deepEqual(refs('``a ` #13``').map((r) => r.ref), ['#13']);
  assert.deepEqual(refs('`IFCMEASUREWITHUNIT(#99,\n#5)`'), [{ line: 5, ref: '#99' }, { line: 6, ref: '#5' }]);
});

test('finds a reference in a fenced block, closed or not', () => {
  assert.deepEqual(refs('```step\n#12=IFCWALL();\n```\nSee #14614.'), [{ line: 6, ref: '#12' }]);
  assert.deepEqual(refs('~~~\n#12\n```\n#13\n~~~').map((r) => r.ref), ['#12', '#13']);
  assert.deepEqual(refs('```\n#12').map((r) => r.ref), ['#12']);
});

test('finds a reference in an indented block, also after a blank line in it', () => {
  assert.deepEqual(refs('Before:\n\n    #12=IFCWALL();\n\n    #13=IFCDOOR();\n\nSee #14614.'),
    [{ line: 7, ref: '#12' }, { line: 9, ref: '#13' }]);
  assert.deepEqual(refs('\t#12=IFCWALL();').map((r) => r.ref), ['#12']);
  assert.deepEqual(refs('- An item\n\n      #12=IFCWALL();').map((r) => r.ref), ['#12']);
  assert.deepEqual(refs('1. An item\n\n   ```\n   #12\n   ```\n   (#13)').map((r) => r.ref), ['#12']);
});

test('allows an indented line that continues a paragraph or a list item', () => {
  assert.deepEqual(refs('A long line\n    that goes on (#12).'), []);
  assert.deepEqual(refs('- An item\n\n    Its second paragraph (#12).\n    - Nested (#13)\n\n      More (#14).'), []);
  assert.deepEqual(refs('10. An item\n\n    Its second paragraph (#12).'), []);
});

test('an escaped backtick opens no code span', () => {
  assert.deepEqual(refs('Literal \\` punctuation; fixes #12; another \\` mark.'), []);
  assert.deepEqual(refs('A \\\\`#12` span after an escaped backslash').map((r) => r.ref), ['#12']);
  assert.deepEqual(refs('A \\``#12` span after an escaped backtick').map((r) => r.ref), ['#12']);
  assert.deepEqual(refs('`a\\` (#12) `b`'), []);
});

test('follows Markdown in quotes, after other rules, with tabs and where a list item ends', () => {
  assert.deepEqual(refs('> ~~~step\n> #12=IFCWALL();\n> ~~~').map((r) => r.ref), ['#12']);
  assert.deepEqual(refs('- Example:\n\n  ~~~text\n  literal\n\nFixes #12.'), []);
  assert.deepEqual(refs('- Item\n\n  \tFixes (#12).'), []);
  assert.deepEqual(refs('A lone ` backtick\n***\nFixes #12 with `x`.'), []);
});

test('does not read the front matter as Markdown, and counts its lines', () => {
  const text = '---\r\n"@ifc-lite/parser": patch\r\n---\r\n\r\nA `#7` reference.\r\n';
  assert.deepEqual(linkedRefsInCode(text), [{ line: 5, ref: '#7' }]);
  assert.deepEqual(linkedRefsInCode('No front matter, `#7`.'), [{ line: 1, ref: '#7' }]);
});

test('allows an issue reference outside code, also next to code', () => {
  assert.deepEqual(refs('Fixed (#14614). `IfcSpace` keeps its storey (#7), see `x`.'), []);
  assert.deepEqual(refs('A lone ` backtick (#12).\n\nAnother ` paragraph.'), []);
  assert.deepEqual(refs('- A lone ` backtick (#12)\n- Another ` item'), []);
});

test('allows what the changelog does not link', () => {
  assert.deepEqual(refs('`#` and a number, `#0028`, `a#12`, `#12ab`, [`#12`](https://example.org)'), []);
});

test('a colour of digits only is linked like an issue, so it is refused; one with letters is not', () => {
  assert.deepEqual(refs('`#112233`').map((r) => r.ref), ['#112233']);
  assert.deepEqual(refs('`#ff8800` and `#1a2b3c`'), []);
});
