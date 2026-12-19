/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import * as evaluator from 'ifcx-param';
import { DEFINITION } from './__tests__/definition-source.js';
import { requiredModule } from '@/i18n/__tests__/required-module';

// Loaded per test, so a production revert fails an assertion, not the file load (#8890).
let checkDefinition: typeof import('./check.js').checkDefinition;
let DEFINITION_BYTE_LIMIT: typeof import('./check.js').DEFINITION_BYTE_LIMIT;
let exceedsDefinitionLimit: typeof import('./check.js').exceedsDefinitionLimit;
beforeEach(async () => {
  ({ checkDefinition, DEFINITION_BYTE_LIMIT, exceedsDefinitionLimit } = await requiredModule(() => import('./check.js'), './check.js exists'));
});

before(() => evaluator.initSync(readFileSync(createRequire(import.meta.url).resolve('ifcx-param/wasm'))));

const check = (text: string, documents?: string[]) => checkDefinition(evaluator, text, documents);
const marks = (text: string) => check(text).messages.map((m) => [m.severity, text.slice(m.from, m.to)]);

describe('definition check on the real evaluator (LTplus-AG/ifcx-param#34)', () => {
  it('reports nothing for a clean definition, in source and canonical form', () => {
    assert.deepEqual(check(DEFINITION), { messages: [] });
    const loaded = evaluator.load(DEFINITION);
    assert.ok(loaded.ok);
    const canonical = loaded.document.canonical;
    loaded.document.free();
    assert.deepEqual(check(canonical), { messages: [] });
  });

  it('marks the unknown name inside expression text, with its line', () => {
    const text = DEFINITION.replace('= width / 2', '= nope / 2');
    const [message, ...rest] = check(text).messages;
    assert.deepEqual(rest, []);
    assert.equal(text.slice(message.from, message.to), 'nope');
    assert.equal(message.line, text.slice(0, text.indexOf('nope')).split('\n').length);
    assert.equal(message.column, message.from - text.lastIndexOf('\n', message.from));
    assert.equal(message.path, '#/derived/half/expr');
    assert.match(message.message, /^nope is not declared/);
  });

  it('marks a member for an error outside expression text and the parent of a missing one', () => {
    assert.deepEqual(marks(DEFINITION.replace('"type": "length", "default"', '"typo": 1, "type": "length", "default"')), [['error', '"typo": 1']]);
    assert.deepEqual(marks(DEFINITION.replace('"language": "ifcx-param/1.0",', '')), [['error', '{']]);
  });

  it('lists several errors in document order', () => {
    const text = DEFINITION.replace('= width / 2', '= first').replace('= [0 m, width]', '= [0 m, second]');
    assert.deepEqual(marks(text), [['error', 'first'], ['error', 'second']]);
  });

  it('places a repeated member, which the evaluator reports at the root', () => {
    const text = DEFINITION.replace('"half": {', '"half": 1, "half": {');
    const [message] = check(text).messages;
    assert.equal(message.problem, 'duplicate');
    assert.equal(message.from, text.lastIndexOf('"half"'));
  });

  it('shows an unsupported construct as information, not an error', () => {
    const { messages } = check(DEFINITION.replace('"ifcx-param/1.0"', '"ifcx-param/1.1"').replace('"derived"', '"datums": {}, "derived"'));
    assert.deepEqual([...new Set(messages.map((m) => m.severity))], ['info'], JSON.stringify(messages));
  });
});

describe('definition check report handling', () => {
  const evaluated = (report: Omit<Extract<ReturnType<typeof evaluator.load>, { ok: false }>, 'ok'>) =>
    checkDefinition({ load: () => ({ ok: false, ...report }) }, '{"a": 1}');

  it('keeps pending apart from errors and information', () => {
    assert.deepEqual(evaluated({ diagnostics: [], unsupported: [], pending: [{ diagnostic: { path: '#/a' }, message: 'memory' }] }),
      { messages: [], pending: '#/a' });
  });

  it('passes on how many errors there are when the evaluator cut its list', () => {
    const result = evaluated({ diagnostics: [{ diagnostic: { code: 'load', path: '#/a' }, message: 'load at /a: bad' }], unsupported: [], truncated: { '/diagnostics': 2500 } });
    assert.equal(result.errorTotal, 2500);
    assert.deepEqual(result.messages, [{ severity: 'error', from: 1, to: 7, line: 1, column: 2, message: 'bad', code: 'load', path: '#/a' }]);
  });

  it('frees the document of a clean load', () => {
    let freed = 0;
    const document = { free: () => { freed += 1; } } as Partial<evaluator.Document> as evaluator.Document;
    checkDefinition({ load: () => ({ ok: true, document }) }, '{}');
    assert.equal(freed, 1);
  });

  it('measures the limit in UTF-8 bytes', () => {
    assert.equal(exceedsDefinitionLimit('a'.repeat(DEFINITION_BYTE_LIMIT)), false);
    assert.equal(exceedsDefinitionLimit('a'.repeat(DEFINITION_BYTE_LIMIT + 1)), true);
    assert.equal(exceedsDefinitionLimit('é'.repeat(DEFINITION_BYTE_LIMIT / 2 + 1)), true);
  });
});
