/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { EditorView } from '@codemirror/view';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import { registerEnglish } from '@/i18n/registry';
import { cleanup, click, render, waitFor } from '@/test/render';
import { requiredModule } from '@/i18n/__tests__/required-module';

// Loaded per test, so a production revert fails an assertion, not the file load (#8890).
let paramDefinitionEn: typeof import('@/i18n/catalogues/param-definition.en').paramDefinitionEn;
let DEFINITION_BYTE_LIMIT: typeof import('@/lib/param-definition/check').DEFINITION_BYTE_LIMIT;
let openDefinition: typeof import('@/lib/param-definition/session').openDefinition;
let recordDefinitionCheck: typeof import('@/lib/param-definition/session').recordDefinitionCheck;
let setDefinitionText: typeof import('@/lib/param-definition/session').setDefinitionText;
let useDefinitionSession: typeof import('@/lib/param-definition/session').useDefinitionSession;
let DefinitionPanel: typeof import('./DefinitionPanel').DefinitionPanel;
beforeEach(async () => {
  ({ paramDefinitionEn } = await requiredModule(() => import('@/i18n/catalogues/param-definition.en'), '@/i18n/catalogues/param-definition.en exists'));
  ({ DEFINITION_BYTE_LIMIT } = await requiredModule(() => import('@/lib/param-definition/check'), '@/lib/param-definition/check exists'));
  ({ openDefinition, recordDefinitionCheck, setDefinitionText, useDefinitionSession } = await requiredModule(() => import('@/lib/param-definition/session'), '@/lib/param-definition/session exists'));
  ({ DefinitionPanel } = await requiredModule(() => import('./DefinitionPanel'), './DefinitionPanel exists'));
  registerEnglish(paramDefinitionEn);
});

afterEach(() => { cleanup(); useDefinitionSession?.setState(useDefinitionSession.getInitialState(), true); });

const mount = () => render(<><DefinitionPanel /><ConfirmDialogHost /></>);
const button = (root: ParentNode, text: string) => {
  const found = [...root.querySelectorAll('button')].find((b) => b.textContent?.includes(text));
  assert.ok(found, `button "${text}"`);
  return found;
};

function choose(ui: HTMLElement, file: File) {
  const input = ui.querySelector<HTMLInputElement>('input[type="file"]');
  assert.ok(input);
  act(() => {
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
}

describe('definition panel (LTplus-AG/ifcx-param#34)', () => {
  it('opens a chosen file in a labelled editor', async () => {
    const ui = mount();
    assert.match(ui.textContent ?? '', /No definition open/);
    choose(ui, new File(['{"id":"a"}'], 'shelf.json'));
    await waitFor(() => ui.querySelector('.cm-content')?.textContent === '{"id":"a"}', 'the file text in the editor');
    assert.equal(ui.querySelector('.cm-content')?.getAttribute('aria-label'), 'Definition text');
    assert.match(ui.textContent ?? '', /shelf\.json/);
  });

  it('highlights the text', () => {
    openDefinition('a.json', '{"id":"a"}');
    const line = mount().querySelector('.cm-line');
    assert.deepEqual([...line?.querySelectorAll('span') ?? []].map((span) => span.textContent), ['{', '"id"', '"a"', '}']);
  });

  it('refuses a file that is too large or not text, and says so', async () => {
    const ui = mount();
    choose(ui, new File([new Uint8Array(DEFINITION_BYTE_LIMIT + 1)], 'big.json'));
    assert.match(ui.querySelector('[role="alert"]')?.textContent ?? '', /big\.json was not opened: it is larger than 4 MiB/);
    choose(ui, new File([new Uint8Array([0xff, 0xfe, 0x7b])], 'bytes.json'));
    await waitFor(() => /bytes\.json was not opened: it is not UTF-8/.test(ui.querySelector('[role="alert"]')?.textContent ?? ''), 'the refusal');
    assert.equal(useDefinitionSession.getState().name, null);
  });

  it('lists each message as a button that selects its place', () => {
    openDefinition('a.json', '{"id":"a"}');
    const ui = mount();
    act(() => recordDefinitionCheck('{"id":"a"}', { status: 'checked', check: { messages: [
      { severity: 'error', from: 6, to: 9, line: 1, column: 7, message: 'missing', path: '#/form' },
      { severity: 'info', from: 1, to: 5, line: 1, column: 2, message: 'sweep' },
    ] } }));
    assert.match(ui.querySelector('output')?.textContent ?? '', /1 error · 1 note/);
    assert.match(button(ui, 'sweep').textContent ?? '', /Note.*Not supported by this evaluator yet: sweep.*Line 1, column 2/);
    click(button(ui, '#/form: missing'));
    const editor = ui.querySelector<HTMLElement>('.cm-editor');
    assert.ok(editor);
    const { from, to } = EditorView.findFromDOM(editor)!.state.selection.main;
    assert.deepEqual([from, to], [6, 9]);
  });

  it('shows an interrupted check as neither an error nor clean', () => {
    openDefinition('a.json', '{}');
    const ui = mount();
    act(() => recordDefinitionCheck('{}', { status: 'checked', check: { messages: [], pending: '#/ops/0' } }));
    const status = ui.querySelector('output')?.textContent ?? '';
    assert.match(status, /stopped at #\/ops\/0/);
    assert.doesNotMatch(status, /error|No errors/);
  });

  it('asks before another file replaces unsaved edits', async () => {
    openDefinition('a.json', '{}');
    const ui = mount();
    act(() => setDefinitionText('{ }'));
    choose(ui, new File(['[]'], 'b.json'));
    await waitFor(() => /Discard and open/.test(document.body.textContent ?? ''), 'the question');
    assert.equal(useDefinitionSession.getState().text, '{ }');
    click(button(document, 'Discard and open'));
    await waitFor(() => useDefinitionSession.getState().name === 'b.json', 'the second file');
  });
});
