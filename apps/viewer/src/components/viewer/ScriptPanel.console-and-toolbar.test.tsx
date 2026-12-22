/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mounted behavioral tests for ScriptPanel toolbar and output console:
 * - Sandbox browser-global error hint and "Fix with LLM" repair trigger
 * - Output console log formatting, JSON return value, and collapse toggle
 * - Toolbar execution status, Undo/Redo disabled states, and Save action
 * - Saved-script delete confirmation dialog removes the active script
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { after, afterEach, beforeEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createBimContext } from '@ifc-lite/sdk';
import { cleanup, click, render, waitFor } from '@/test/render.js';
import { resolve } from '@/i18n/registry.js';
import { BimReactContext } from '@/sdk/BimProvider';
import { ExtensionHostContext } from '@/sdk/ExtensionHostProvider';
import { LocalBackend } from '@/sdk/local-backend';
import { ExtensionHostService } from '@/services/extensions/host';
import { useViewerStore } from '@/store';
import { ScriptPanel } from './ScriptPanel';

const originalState = useViewerStore.getState();
const sdk = createBimContext({ backend: new LocalBackend(useViewerStore) });
const host = new ExtensionHostService({ sdk });

function mountScriptPanel(): HTMLElement {
  return render(
    <BimReactContext.Provider value={sdk}>
      <ExtensionHostContext.Provider value={host}>
        <ScriptPanel />
      </ExtensionHostContext.Provider>
    </BimReactContext.Provider>,
  );
}

beforeEach(() => {
  mock.method(globalThis, 'fetch', () => Promise.reject(new Error('network disabled in test')));
  localStorage.clear();
  localStorage.setItem('ifc-lite-chat-panel-visible', 'false');
  useViewerStore.setState({
    ...originalState,
    savedScripts: [],
    activeScriptId: null,
    scriptEditorContent: '',
    scriptEditorDirty: false,
    scriptExecutionState: 'idle',
    scriptLastResult: null,
    scriptLastError: null,
    scriptLastDiagnostics: [],
    scriptDeleteConfirmId: null,
    scriptCanUndo: false,
    scriptCanRedo: false,
    chatPanelVisible: false,
    chatStatus: 'idle',
    chatPendingRepairRequest: null,
    chatToolReady: null,
  });
});

afterEach(() => {
  cleanup();
  mock.restoreAll();
  useViewerStore.setState(originalState);
  localStorage.clear();
});

after(async () => {
  await host.dispose();
});

describe('ScriptPanel — toolbar and output console', () => {
  it('shows the sandbox browser-global hint and dispatches Fix with LLM on browser-global errors', () => {
    useViewerStore.setState({
      scriptExecutionState: 'error',
      scriptLastError: 'ReferenceError: fetch is not defined',
      chatPanelVisible: false,
      chatStatus: 'sending',
      chatPendingRepairRequest: null,
    });

    const ui = mountScriptPanel();
    const hintPrefix = resolve('scriptPanel.output.sandboxHintPrefix');
    assert.ok(ui.textContent?.includes('ReferenceError: fetch is not defined'), 'renders raw error text');
    assert.ok(ui.textContent?.includes(hintPrefix), 'renders sandbox browser-global hint');
    assert.ok(ui.textContent?.includes(resolve('scriptPanel.output.fetchCode')));

    const fixLabel = resolve('scriptPanel.output.fixWithLlmButton');
    const fixButton = [...ui.querySelectorAll('button')].find((b) => b.textContent?.trim() === fixLabel);
    assert.ok(fixButton, 'renders Fix with LLM action');
    click(fixButton);

    const state = useViewerStore.getState();
    assert.equal(state.chatPanelVisible, true);
    assert.equal(state.chatPendingRepairRequest?.error, 'ReferenceError: fetch is not defined');
    assert.equal(state.chatPendingRepairRequest?.reason, 'runtime');
  });

  it('omits the sandbox browser-global hint for ordinary runtime errors', () => {
    useViewerStore.setState({
      scriptExecutionState: 'error',
      scriptLastError: 'TypeError: wall is not a function',
    });

    const ui = mountScriptPanel();
    assert.ok(ui.textContent?.includes('TypeError: wall is not a function'));
    assert.equal(
      ui.textContent?.includes(resolve('scriptPanel.output.sandboxHintPrefix')),
      false,
      'non-browser runtime error must not display browser-global hint',
    );
  });

  it('gives Output one row without a toggle until a run has something to show (same fault as #14517)', () => {
    const ui = mountScriptPanel();
    const toggle = () => [...ui.querySelectorAll('button[aria-expanded]')].find((b) => b.textContent?.includes(resolve('scriptPanel.output.header')));
    assert.ok(ui.textContent?.includes(resolve('scriptPanel.output.header')));
    // Compare a boolean: printing a failing DOM element drags in the whole React tree and never ends.
    assert.equal(toggle() === undefined, true, 'an empty Output has nothing to fold');

    act(() => useViewerStore.getState().setScriptError('Fire rating is missing'));
    assert.ok(toggle(), 'an error opens Output');
    assert.ok(ui.textContent?.includes('Fire rating is missing'));
  });

  it('renders formatted log entries, return JSON, and toggles console collapse', () => {
    useViewerStore.setState({
      scriptExecutionState: 'success',
      scriptLastResult: {
        value: { walls: 4 },
        durationMs: 42,
        logs: [
          { level: 'log', args: ['plain line'], timestamp: 1 },
          { level: 'info', args: ['info line'], timestamp: 2 },
          { level: 'warn', args: ['warn line'], timestamp: 3 },
          { level: 'error', args: ['error line'], timestamp: 4 },
        ],
      },
    });

    const ui = mountScriptPanel();
    assert.ok(ui.textContent?.includes('(4)'), 'shows log count badge');
    assert.ok(ui.textContent?.includes('plain line'));
    assert.ok(ui.textContent?.includes('warn line'));
    assert.ok(ui.textContent?.includes('"walls": 4'), 'renders serialized return value');

    const headerLabel = resolve('scriptPanel.output.header');
    const toggleBtn = [...ui.querySelectorAll('button')].find((b) =>
      b.textContent?.includes(headerLabel),
    );
    assert.ok(toggleBtn, 'output header toggle button renders');
    click(toggleBtn);
    assert.equal(ui.textContent?.includes('plain line'), false, 'collapsing hides console body');

    click(toggleBtn);
    assert.ok(ui.textContent?.includes('plain line'), 'expanding restores console body');
  });

  it('reflects Undo/Redo availability and creates an Untitled Script on Save', () => {
    useViewerStore.setState({
      activeScriptId: null,
      savedScripts: [],
      scriptEditorContent: 'const count = 1;',
      scriptExecutionState: 'success',
      scriptLastResult: { value: 1, logs: [], durationMs: 25 },
    });

    const ui = mountScriptPanel();
    // CodeEditor resets history availability on mount; update after mount to test button bindings.
    act(() => {
      useViewerStore.setState({ scriptCanUndo: false, scriptCanRedo: true });
    });
    const undoBtn = ui.querySelector<HTMLButtonElement>(`button[aria-label="${resolve('common.undo')}"]`);
    const redoBtn = ui.querySelector<HTMLButtonElement>(
      `button[aria-label="${resolve('scriptPanel.toolbar.redoAriaLabel')}"]`,
    );
    const saveBtn = ui.querySelector<HTMLButtonElement>(
      `button[aria-label="${resolve('scriptPanel.toolbar.saveAriaLabel')}"]`,
    );

    assert.equal(undoBtn?.disabled, true);
    assert.equal(redoBtn?.disabled, false);
    assert.ok(ui.textContent?.includes('25ms'), 'toolbar shows execution duration on success');
    assert.ok(saveBtn, 'toolbar renders Save button');
    click(saveBtn);

    const saved = useViewerStore.getState().savedScripts;
    assert.equal(saved.length, 1);
    assert.equal(saved[0]?.name, 'Untitled Script');
    assert.ok(saved[0]?.code.includes('bim.model.list()'), 'new Untitled Script starts with default template code');
  });

  it('opens the delete confirmation dialog from the script menu and deletes the script', async () => {
    act(() => {
      useViewerStore.getState().createScript('Beam Check', 'console.log(1);');
    });
    assert.equal(useViewerStore.getState().savedScripts.length, 1);

    const ui = mountScriptPanel();
    const selector = ui.querySelector<HTMLButtonElement>(
      `button[aria-label="${resolve('scriptPanel.header.selectScriptAriaLabel')}"]`,
    );
    assert.ok(selector, 'script selector trigger renders when saved scripts exist');
    act(() => {
      selector.dispatchEvent(
        new window.PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }),
      );
    });

    await waitFor(
      () => document.body.querySelectorAll('[role="menuitem"]').length >= 2,
      'saved script menu items open',
    );
    const deleteLabel = resolve('common.delete');
    const deleteMenuItem = [...document.body.querySelectorAll('[role="menuitem"]')].find(
      (item) => item.textContent?.trim() === deleteLabel,
    );
    assert.ok(deleteMenuItem, 'dropdown includes Delete menu item');
    click(deleteMenuItem);

    await waitFor(
      () => document.body.querySelector('[role="dialog"]') !== null,
      'delete confirmation dialog opens',
    );
    const dialog = document.body.querySelector('[role="dialog"]');
    assert.ok(dialog, 'delete confirmation dialog renders');
    assert.ok(dialog.textContent?.includes('Beam Check'), 'dialog names the script to delete');

    const confirmBtn = [...dialog.querySelectorAll('button')].find(
      (btn) => btn.textContent?.trim() === deleteLabel,
    );
    assert.ok(confirmBtn, 'dialog renders destructive Delete action');
    click(confirmBtn);

    assert.equal(useViewerStore.getState().savedScripts.length, 0);
  });
});
