/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as evaluator from 'ifcx-param';
import { requiredModule } from '@/i18n/__tests__/required-module';

// Loaded per test, so a production revert fails an assertion, not the file load (#8890).
let checkDefinition: typeof import('./check.js').checkDefinition;
let editableCopy: typeof import('./embedded-definitions.js').editableCopy;
let embeddedDefinitions: typeof import('./embedded-definitions.js').embeddedDefinitions;
let pinnedDocuments: typeof import('./embedded-definitions.js').pinnedDocuments;
beforeEach(async () => {
  ({ checkDefinition } = await requiredModule(() => import('./check.js'), './check.js exists'));
  ({ editableCopy, embeddedDefinitions, pinnedDocuments } = await requiredModule(() => import('./embedded-definitions.js'), './embedded-definitions.js exists'));
});

before(() => evaluator.initSync(readFileSync(createRequire(import.meta.url).resolve('ifcx-param/wasm'))));
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const layer = (path: string, definition: string | null) => bytes({ data: [{ path, attributes: { 'ifcxparam::definition': definition } }] });

describe('definitions embedded in an IFCX file (LTplus-AG/ifcx-param#34)', () => {
  it('lists those of the bundled sample, and each copy loads without errors', () => {
    const sample = readFileSync(new URL('../../../public/samples/param-slice.ifcx', import.meta.url));
    const all = embeddedDefinitions([sample]);
    assert.deepEqual(all.map((d) => d.label), ['example.org/hardware/lever-handle 1.0.0', 'example.org/sanitary/wall-basin 1.0.0']);
    for (const definition of all) {
      const documents = pinnedDocuments(all, definition);
      assert.equal(documents.length, 1);
      assert.deepEqual(checkDefinition(evaluator, editableCopy(definition), documents), { messages: [] });
    }
  });

  it('lets a stronger layer replace or remove a definition', () => {
    const weak = layer('a', '{"id":"x","version":"1"}');
    assert.deepEqual(embeddedDefinitions([weak, layer('a', '{"id":"x","version":"2"}')]).map((d) => d.label), ['x 2']);
    assert.deepEqual(embeddedDefinitions([weak, layer('a', null)]), []);
  });

  it('offers broken text as it is, but not as a document for pins', () => {
    const all = embeddedDefinitions([layer('a', '{broken'), layer('b', '{"id":"x"}')]);
    const broken = all.find((d) => d.label === 'a');
    const good = all.find((d) => d.label === 'x');
    assert.ok(broken && good);
    assert.equal(editableCopy(broken), '{broken');
    assert.deepEqual(pinnedDocuments(all, good), []);
  });

  it('does not offer JSON the evaluator cannot load as a document for pins', () => {
    // JSON.parse accepts a repeated member; ifcx-param load() throws, and one
    // such document would make every check of a copied definition throw.
    const duplicate = '{"id":"other","id":"dup"}';
    assert.doesNotThrow(() => JSON.parse(duplicate));
    const all = embeddedDefinitions([layer('a', duplicate), layer('b', '{"id":"x"}')]);
    const good = all.find((d) => d.label === 'x');
    assert.ok(good);
    assert.deepEqual(pinnedDocuments(all, good), []);
  });

  const copyOf = (canonical: string) => editableCopy({ label: 'x', canonical });

  it('indents a copy and keeps every token as written', () => {
    assert.equal(copyOf('{"id":1,"id":2,"value":9007199254740993,"e":1.0E+2,"s":"\\u0041 {,:\\"","none":{},"list":[ ],"a":[1,[true]]}'), String.raw`{
  "id": 1,
  "id": 2,
  "value": 9007199254740993,
  "e": 1.0E+2,
  "s": "\u0041 {,:\"",
  "none": {},
  "list": [],
  "a": [
    1,
    [
      true
    ]
  ]
}
`);
  });

  it('leaves text nested past the evaluator limit as it is, for the check to report', () => {
    const text = '['.repeat(8000) + ']'.repeat(8000);
    assert.equal(copyOf(text), text);
    assert.equal(checkDefinition(evaluator, copyOf(text)).messages[0].problem, 'depth');
  });

  it('does not let indentation take a copy past the size limit', () => {
    const text = `${'['.repeat(500)}${'1,'.repeat(20_000)}1${']'.repeat(500)}`;
    assert.equal(copyOf(text), text);
  });
});
