/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonNode } from './json-scan.js';
import { requiredModule } from '@/i18n/__tests__/required-module';

// Loaded per test, so a production revert fails an assertion, not the file load (#8890).
let scanJson: typeof import('./json-scan.js').scanJson;
let locateEntry: typeof import('./locate.js').locateEntry;
beforeEach(async () => {
  ({ scanJson } = await requiredModule(() => import('./json-scan.js'), './json-scan.js exists'));
  ({ locateEntry } = await requiredModule(() => import('./locate.js'), './locate.js exists'));
});

function root(text: string): JsonNode {
  const scan = scanJson(text);
  assert.ok(scan.ok, scan.ok ? '' : scan.problem.code);
  return scan.root;
}

/** The text an entry marks. */
function marked(text: string, entry: Parameters<typeof locateEntry>[2]): string {
  const { from, to } = locateEntry(text, root(text), entry);
  return text.slice(from, to);
}

const at = (pointer: string, start: number, end: number) => ({ diagnostic: { path: `#${pointer}` }, pointer, start, end });
const path = (value: string) => ({ diagnostic: { path: value } });

describe('expression offsets to editor positions (LTplus-AG/ifcx-param#34)', () => {
  it('marks a span of plain expression text', () => {
    const text = '{"derived": {"a": {"expr": "= width + nope"}}}';
    assert.equal(marked(text, at('/derived/a/expr', 10, 14)), 'nope');
  });

  it('counts each JSON escape as the one code unit it decodes to', () => {
    const text = String.raw`{"e": "= \"a\\b\"\n\u0041 + nope"}`;
    const decoded = (JSON.parse(text) as { e: string }).e;
    const start = decoded.indexOf('nope');
    assert.equal(marked(text, at('/e', start, start + 4)), 'nope');
    const escape = decoded.indexOf('A');
    assert.equal(marked(text, at('/e', escape, escape + 1)), String.raw`\u0041`);
  });

  it('counts a surrogate pair as two units, raw or escaped', () => {
    for (const text of ['{"e": "= \\"😀\\" + nope"}', String.raw`{"e": "= \"\ud83d\ude00\" + nope"}`]) {
      const start = (JSON.parse(text) as { e: string }).e.indexOf('nope');
      assert.equal(start, 9);
      assert.equal(marked(text, at('/e', start, start + 4)), 'nope');
    }
  });

  it('marks a point inside the string for an error at the end of the text', () => {
    const text = '{"e": "= a + "}';
    const { from, to } = locateEntry(text, root(text), at('/e', 6, 6));
    assert.deepEqual([from, to], [text.lastIndexOf('"'), text.lastIndexOf('"')]);
  });

  it('keeps offsets past the end inside the string', () => {
    const text = '{"e": "= a", "f": 1}';
    const { to } = locateEntry(text, root(text), at('/e', 2, 99));
    assert.equal(to, text.indexOf('", "f"'));
  });

  it('follows array items and nested members', () => {
    const text = '{"representations": [{"ops": [{"x": ["= 0", "= -bad / 2"]}]}]}';
    assert.equal(marked(text, at('/representations/0/ops/0/x/1', 3, 6)), 'bad');
  });

  it('decodes ~0 and ~1 and matches keys written with escapes', () => {
    const text = String.raw`{"a/b~": {"\u0063": "= nope"}}`;
    assert.equal(marked(text, at('/a~1b~0/c', 2, 6)), 'nope');
  });
});

describe('field paths to editor positions', () => {
  const text = '{"inputs": {"width": {"type": "length", "default": 5}}, "list": [1, {"a": 2}], "empty": {}}';

  it('marks a scalar member with its key, and the key of an object or array', () => {
    assert.equal(marked(text, path('#/inputs/width/default')), '"default": 5');
    assert.equal(marked(text, path('#/inputs/width')), '"width"');
  });

  it('marks an array item: a scalar whole, an object by its brace', () => {
    assert.equal(marked(text, path('#/list/0')), '1');
    assert.deepEqual(locateEntry(text, root(text), path('#/list/1')), { from: text.indexOf('{"a"'), to: text.indexOf('{"a"') + 1 });
  });

  it('falls back to the nearest existing parent', () => {
    assert.equal(marked(text, path('#/inputs/width/range/0')), '"width"');
    assert.equal(marked(text, path('#/list/7/x')), '"list"');
    assert.equal(marked(text, path('#/inputs/width/default/q')), '"default": 5');
    assert.equal(marked(text, path('#/form')), '{');
    assert.equal(marked(text, path('#/toString')), '{');
  });

  it('does not read a non-canonical array index as an item', () => {
    assert.equal(marked(text, path('#/list/00')), '"list"');
    assert.equal(marked(text, path('#/list/-')), '"list"');
  });

  it('marks the document for an absent or root path', () => {
    assert.equal(marked(text, { diagnostic: {} }), '{');
    assert.equal(marked(text, path('#')), '{');
  });

  it('marks the use site for a path inside another definition', () => {
    const uses = '{"representations": [{"ops": [{"op": "block", "id": "k"}, {"op": "use", "id": "k", "ref": {}}]}]}';
    const use = uses.indexOf('{"op": "use"');
    assert.deepEqual(locateEntry(uses, root(uses), path('k:1:2/inner#/inputs/width')), { from: use, to: use + 1 });
    assert.equal(marked(uses, path('other#/representations')), '{', 'never marks an equally named member of this document');
  });

  it('marks the document when two uses share an id', () => {
    const uses = '{"a": [{"op": "use", "id": "k"}, {"op": "use", "id": "k"}]}';
    assert.deepEqual(locateEntry(uses, root(uses), path('k#/inputs')), { from: 0, to: 1 });
  });
});

describe('JSON problems', () => {
  const problem = (text: string) => {
    const scan = scanJson(text);
    assert.ok(!scan.ok, `${text} must be refused`);
    return [scan.problem.code, scan.problem.from, scan.problem.to];
  };

  it('places each problem where the text goes wrong', () => {
    assert.deepEqual(problem(''), ['end', 0, 0]);
    assert.deepEqual(problem('{"a": 1,}'), ['member', 8, 9]);
    assert.deepEqual(problem('{"a" 1}'), ['colon', 5, 6]);
    assert.deepEqual(problem('{"a": 1 "b": 2}'), ['comma', 8, 9]);
    assert.deepEqual(problem('[1, ]'), ['value', 4, 5]);
    assert.deepEqual(problem('{"a": 1} x'), ['trailing', 9, 10]);
    assert.deepEqual(problem('{"a": "x'), ['end', 8, 8]);
    assert.deepEqual(problem('{"a": "x\ty"}'), ['control', 8, 9]);
    assert.deepEqual(problem(String.raw`["\x"]`), ['escape', 2, 4]);
    assert.deepEqual(problem(String.raw`["\ud800"]`), ['escape', 2, 8]);
    assert.deepEqual(problem('[01]'), ['comma', 2, 3]);
    assert.deepEqual(problem('[1e999]'), ['number', 1, 6]);
    assert.deepEqual(problem('[-]'), ['value', 1, 2]);
  });

  it('places a repeated member name on its second use, also when escaped', () => {
    assert.deepEqual(problem('{"a": {"b": 1, "b": 2}}'), ['duplicate', 15, 18]);
    assert.deepEqual(problem(String.raw`{"a": 1, "\u0061": 2}`), ['duplicate', 9, 17]);
  });

  it('refuses nesting past the evaluator limit instead of overflowing the stack', () => {
    assert.deepEqual(problem('['.repeat(200_000)), ['depth', 600, 601]);
    assert.equal(scanJson('['.repeat(600) + ']'.repeat(600)).ok, true);
  });

  it('agrees with JSON.parse on what is JSON', () => {
    for (const text of ['-0.5e+3', ' "x" ', '[]', '{ }', '[null,true,false]', '1.', '.5', '+1', '1e', 'nul', '{,}', '[1 2]', '"\\/"', '\u00a01']) {
      let valid = true;
      try { JSON.parse(text); } catch { valid = false; /* swallow-ok: the outcome is the assertion */ }
      assert.equal(scanJson(text).ok, valid, JSON.stringify(text));
    }
  });
});
