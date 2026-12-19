/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { downloadedNames } from '@/test/download-capture.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import { registerEnglish } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { advance, cleanup, click, press, render, waitFor } from '@/test/render';
import { requiredModule } from '@/i18n/__tests__/required-module';

// Loaded per test, so a production revert fails an assertion, not the file load (#8890).
let paramDefinitionEn: typeof import('@/i18n/catalogues/param-definition.en').paramDefinitionEn;
let DEFINITION_BYTE_LIMIT: typeof import('@/lib/param-definition/check').DEFINITION_BYTE_LIMIT;
let embeddedDefinitions: typeof import('@/lib/param-definition/embedded-definitions').embeddedDefinitions;
let openDefinition: typeof import('@/lib/param-definition/session').openDefinition;
let recordDefinitionCheck: typeof import('@/lib/param-definition/session').recordDefinitionCheck;
let setDefinitionText: typeof import('@/lib/param-definition/session').setDefinitionText;
let useDefinitionSession: typeof import('@/lib/param-definition/session').useDefinitionSession;
let DefinitionPanel: typeof import('./DefinitionPanel').DefinitionPanel;
beforeEach(async () => {
  ({ paramDefinitionEn } = await requiredModule(() => import('@/i18n/catalogues/param-definition.en'), '@/i18n/catalogues/param-definition.en exists'));
  ({ DEFINITION_BYTE_LIMIT } = await requiredModule(() => import('@/lib/param-definition/check'), '@/lib/param-definition/check exists'));
  ({ openDefinition, recordDefinitionCheck, setDefinitionText, useDefinitionSession } = await requiredModule(() => import('@/lib/param-definition/session'), '@/lib/param-definition/session exists'));
  ({ embeddedDefinitions } = await requiredModule(() => import('@/lib/param-definition/embedded-definitions'), '@/lib/param-definition/embedded-definitions exists'));
  ({ DefinitionPanel } = await requiredModule(() => import('./DefinitionPanel'), './DefinitionPanel exists'));
  registerEnglish(paramDefinitionEn);
});

const original = useViewerStore.getState();
afterEach(() => { cleanup(); useViewerStore.setState(original); useDefinitionSession?.setState(useDefinitionSession.getInitialState(), true); });

/** Stands in for both workers: answers a check with one error, and a model read with its definitions. */
class FakeWorker {
  static checks: { text: string; documents: readonly string[] }[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  postMessage(message: Uint8Array[] | { id: number; text: string; documents: readonly string[] }): void {
    if (Array.isArray(message)) {
      const definitions = embeddedDefinitions(message);
      queueMicrotask(() => this.onmessage?.({ data: { definitions } }));
      return;
    }
    FakeWorker.checks.push(message);
    const error = { severity: 'error', from: 0, to: 1, line: 1, column: 1, message: 'bad start' };
    queueMicrotask(() => this.onmessage?.({ data: { id: message.id, check: { messages: [error] } } }));
  }
  terminate(): void {}
}
const platformWorker = globalThis.Worker;
beforeEach(() => { FakeWorker.checks = []; Object.assign(globalThis, { Worker: FakeWorker }); });
afterEach(() => { Object.assign(globalThis, { Worker: platformWorker }); });

const editorView = (ui: HTMLElement) => {
  const view = EditorView.findFromDOM(ui.querySelector<HTMLElement>('.cm-editor')!);
  assert.ok(view);
  return view;
};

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
    const { from, to } = editorView(ui).state.selection.main;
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

  it('checks the text in the editor and marks what comes back', async () => {
    openDefinition('a.json', '{"id":"a"}');
    const ui = mount();
    await waitFor(() => ui.querySelector('.cm-lintRange-error') !== null, 'the mark');
    assert.equal(ui.querySelector('.cm-lintRange-error')?.textContent, '{');
    assert.ok(button(ui, 'bad start'));
  });

  it('says an edit is being checked at once, not after the typing delay', async () => {
    openDefinition('a.json', '{}');
    const ui = mount();
    await waitFor(() => /1 error/.test(ui.querySelector('output')?.textContent ?? ''), 'the first result');
    act(() => editorView(ui).dispatch({ changes: { from: 1, insert: ' ' } }));
    assert.equal(ui.querySelector('output')?.textContent, 'Checking…');
  });

  /** Opens "Copy from model" on a model with these definitions and picks the one called `label`. */
  async function copyFromModel(ui: HTMLElement, definitions: string[], label: string) {
    const data = definitions.map((definition, i) => ({ path: `node ${i}`, attributes: { 'ifcxparam::definition': definition } }));
    const buffer = new TextEncoder().encode(JSON.stringify({ data })).buffer;
    act(() => useViewerStore.setState({ ifcDataStore: { schemaVersion: 'IFC5', _federatedBuffers: [{ buffer, name: 'a.ifcx' }] } as never }));
    const trigger = button(ui, 'Copy from model');
    act(() => { trigger.focus(); });
    press(trigger, 'Enter');
    await waitFor(() => document.querySelectorAll('[role="menuitem"]').length === definitions.length, 'the definitions');
    const item = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent === label);
    assert.ok(item);
    click(item);
  }

  /** A file whose bytes arrive when `finish` is called. */
  function slowFile(name: string) {
    let finish: () => void = () => assert.fail('not read');
    const file = new File([''], name);
    Object.defineProperty(file, 'arrayBuffer', { value: () => new Promise((resolve) => {
      finish = () => resolve(new TextEncoder().encode('"slow"').buffer);
    }) });
    return { file, finish: async () => { finish(); await advance(20); } };
  }

  it('checks a copy from the model with the other definitions there, so its pins resolve', async () => {
    await copyFromModel(mount(), ['{"id":"first"}', '{"id":"second"}'], 'first');
    await waitFor(() => FakeWorker.checks.length > 0, 'the check');
    const { text, documents } = FakeWorker.checks[0];
    assert.equal(JSON.parse(text).id, 'first');
    assert.deepEqual(documents, ['{"id":"second"}']);
  });

  it('refuses a copy from the model over the size limit, and says so', async () => {
    const ui = mount();
    await copyFromModel(ui, [`{"id":"big","x":"${'x'.repeat(DEFINITION_BYTE_LIMIT)}"}`], 'big');
    assert.match(ui.querySelector('[role="alert"]')?.textContent ?? '', /big\.json was not opened: it is larger than 4 MiB/);
    assert.equal(useDefinitionSession.getState().name, null);
  });

  it('drops a file read that a copy from the model overtook', async () => {
    const ui = mount();
    const slow = slowFile('slow.json');
    choose(ui, slow.file);
    await copyFromModel(ui, ['{"id":"copy"}'], 'copy');
    await waitFor(() => useDefinitionSession.getState().name === 'copy.json', 'the copy');
    await slow.finish();
    assert.equal(useDefinitionSession.getState().name, 'copy.json');
  });

  it('drops a file read when the panel closes, also once it is open again', async () => {
    const slow = slowFile('slow.json');
    choose(mount(), slow.file);
    cleanup();
    await slow.finish();
    assert.equal(useDefinitionSession.getState().name, null);

    const late = slowFile('late.json');
    choose(mount(), late.file);
    cleanup();
    choose(mount(), new File(['"new"'], 'new.json'));
    await waitFor(() => useDefinitionSession.getState().name === 'new.json', 'the newer file');
    await late.finish();
    assert.equal(useDefinitionSession.getState().name, 'new.json');
  });

  it('no longer calls the text unsaved once it is saved', () => {
    openDefinition('a.json', '{}');
    const ui = mount();
    act(() => setDefinitionText('{ }'));
    assert.match(ui.textContent ?? '', /unsaved changes/);
    click(button(ui, 'Save as file'));
    assert.deepEqual(downloadedNames(), ['a.json']);
    assert.doesNotMatch(ui.textContent ?? '', /unsaved changes/);
  });

  it('keeps the file chosen last when an earlier one is read after it', async () => {
    const ui = mount();
    const slow = slowFile('slow.json');
    choose(ui, slow.file);
    choose(ui, new File(['"fast"'], 'fast.json'));
    await waitFor(() => useDefinitionSession.getState().name === 'fast.json', 'the second file');
    await slow.finish();
    assert.equal(useDefinitionSession.getState().name, 'fast.json');
  });

  it('starts a new undo history with each document', () => {
    openDefinition('a.json', '"first"');
    const ui = mount();
    act(() => openDefinition('b.json', '"second"'));
    act(() => { undo(editorView(ui)); });
    assert.equal(useDefinitionSession.getState().text, '"second"');
  });
});
