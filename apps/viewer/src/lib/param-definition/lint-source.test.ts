/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EditorState } from '@codemirror/state';
import type { DefinitionCheck } from './check.js';
import { requiredModule } from '@/i18n/__tests__/required-module';

// Loaded per test, so a production revert fails an assertion, not the file load (#8890).
let DEFINITION_BYTE_LIMIT: typeof import('./check.js').DEFINITION_BYTE_LIMIT;
let definitionLintSource: typeof import('./lint-source.js').definitionLintSource;
let openDefinition: typeof import('./session.js').openDefinition;
let setDefinitionText: typeof import('./session.js').setDefinitionText;
let useDefinitionSession: typeof import('./session.js').useDefinitionSession;
beforeEach(async () => {
  ({ DEFINITION_BYTE_LIMIT } = await requiredModule(() => import('./check.js'), './check.js exists'));
  ({ definitionLintSource } = await requiredModule(() => import('./lint-source.js'), './lint-source.js exists'));
  ({ openDefinition, setDefinitionText, useDefinitionSession } = await requiredModule(() => import('./session.js'), './session.js exists'));
});

afterEach(() => useDefinitionSession?.setState(useDefinitionSession.getInitialState(), true));

const found = (message: string): DefinitionCheck => ({ messages: [{ severity: 'error', from: 0, to: 2, line: 1, column: 1, message }] });
const viewOf = (doc: string) => ({ state: EditorState.create({ doc }) });

describe('definition lint source (LTplus-AG/ifcx-param#34)', () => {
  it('returns the messages as marks and records them for the list', async () => {
    openDefinition('a.json', '{}', ['pinned']);
    const asked: unknown[] = [];
    const lint = definitionLintSource({ check: async (...args) => { asked.push(args); return found('bad'); } }, (m) => `worded ${m.message}`);
    assert.deepEqual(await lint(viewOf('{}')), [{ from: 0, to: 2, severity: 'error', message: 'worded bad' }]);
    assert.deepEqual(asked, [['{}', ['pinned']]]);
    const { status, check } = useDefinitionSession.getState();
    assert.deepEqual([status, check], ['checked', found('bad')]);
  });

  it('never lets a result for older text reach the marks or the list', async () => {
    openDefinition('a.json', 'old');
    let answer: (check: DefinitionCheck) => void = () => assert.fail('not asked');
    const lint = definitionLintSource({ check: () => new Promise((resolve) => { answer = resolve; }) }, (m) => m.message);
    const view = viewOf('old');
    const pending = lint(view);
    setDefinitionText('new');
    view.state = EditorState.create({ doc: 'new' });
    answer(found('about the old text'));
    assert.deepEqual(await pending, []);
    assert.equal(useDefinitionSession.getState().check, null);
  });

  it('keeps the newer result when an older failure arrives after it', async () => {
    openDefinition('a.json', 'old');
    let fail: (error: Error) => void = () => assert.fail('not asked');
    const slow = definitionLintSource({ check: () => new Promise((_, reject) => { fail = reject; }) }, (m) => m.message)(viewOf('old'));
    setDefinitionText('new');
    await definitionLintSource({ check: async () => found('new') }, (m) => m.message)(viewOf('new'));
    fail(new Error('crash'));
    await slow;
    assert.equal(useDefinitionSession.getState().status, 'checked');
  });

  it('refuses a document over the limit without checking it', async () => {
    const text = 'x'.repeat(DEFINITION_BYTE_LIMIT + 1);
    openDefinition('big.json', text);
    const lint = definitionLintSource({ check: () => assert.fail('must not be checked') }, (m) => m.message);
    assert.deepEqual(await lint(viewOf(text)), []);
    assert.equal(useDefinitionSession.getState().status, 'tooLarge');
  });

  it('opens a file with Windows line breaks unchanged to the eye and not as an edit', () => {
    openDefinition('a.json', '{\r\n}');
    const { text, savedText } = useDefinitionSession.getState();
    assert.deepEqual([text, savedText], ['{\n}', '{\n}']);
  });
});
