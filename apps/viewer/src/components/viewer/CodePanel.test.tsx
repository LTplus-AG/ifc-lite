/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { after, afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createBimContext } from '@ifc-lite/sdk';
import { BimReactContext } from '@/sdk/BimProvider';
import { ExtensionHostContext } from '@/sdk/ExtensionHostProvider';
import { resetFeaturesForTest } from '@/lib/features';
import { anchorSelector, TOUR_ANCHORS } from '@/lib/tours/anchors';
import { resolveAnchor } from '@/lib/tours/anchor-resolver';
import { SCRIPTING_TOUR } from '@/lib/tours/tours/scripting';
import { NativeScriptRunner } from '@/lib/scripts/native-script-runner';
import { LocalBackend } from '@/sdk/local-backend';
import { ExtensionHostService } from '@/services/extensions/host';
import { useViewerStore } from '@/store';
import { cleanup, click, render, waitFor } from '@/test/render';
import { requiredModule } from '@/i18n/__tests__/required-module';
import { AuthorTab } from './ribbon/tabs/AuthorTab';
import { paletteSurfaceCommands } from './surface-commands';
import { searchCommands } from './commandPaletteSearch';

// Loaded per test, so a production revert fails an assertion, not the file load (#8890).
let CodePanel: typeof import('./CodePanel').CodePanel;
beforeEach(async () => {
  ({ CodePanel } = await requiredModule(() => import('./CodePanel'), './CodePanel exists'));
});

const original = useViewerStore.getState();
const sdk = createBimContext({ backend: new LocalBackend(useViewerStore) });
const host = new ExtensionHostService({ sdk });
after(async () => { await host.dispose(); });
afterEach(() => { cleanup(); resetFeaturesForTest(); useViewerStore.setState(original); });

function mount(): HTMLElement {
  return render(
    <BimReactContext.Provider value={sdk}><ExtensionHostContext.Provider value={host}><CodePanel /></ExtensionHostContext.Provider></BimReactContext.Provider>,
  );
}

function choose(ui: HTMLElement, mode: 'script' | 'definition'): void {
  const input = ui.querySelector(`input[type="radio"][value="${mode}"]`);
  assert.ok(input);
  click(input);
}

/** The definition editor, on its empty screen. */
const definitionText = (ui: HTMLElement) => [...ui.querySelectorAll('p, h2, h3, div')].find((el) => el.childElementCount === 0 && el.textContent === 'No definition open');
const shown = (el: Element | null | undefined) => !!el && !el.closest('[hidden]');
const scriptEditor = (ui: HTMLElement) => ui.querySelector(anchorSelector(TOUR_ANCHORS.scriptEditor));

async function mountOnDefinition(): Promise<HTMLElement> {
  const ui = mount();
  choose(ui, 'definition');
  await waitFor(() => shown(definitionText(ui)), 'the definition editor');
  assert.equal(shown(scriptEditor(ui)), false);
  return ui;
}

describe('the two modes of the script panel (LTplus-AG/ifcx-param#34)', () => {
  it('loads the definition editor only when it is chosen', () => {
    const ui = mount();
    assert.equal(definitionText(ui), undefined);
    assert.ok(shown(scriptEditor(ui)));
  });

  it('keeps both editors mounted, so neither loses its undo history nor a run its sandbox', async () => {
    const ui = mount();
    const script = ui.querySelector('.cm-editor');
    assert.ok(script);
    choose(ui, 'definition');
    await waitFor(() => shown(definitionText(ui)), 'the definition editor');
    const definition = definitionText(ui);
    choose(ui, 'script');
    assert.equal(ui.querySelector('.cm-editor'), script);
    assert.ok(shown(script));
    assert.equal(definitionText(ui), definition);
    assert.equal(shown(definition), false);
  });

  const state = () => useViewerStore.getState();
  const palette = () => paletteSurfaceCommands({ canEditInSession: true }, () => {});

  it('opens the definition editor directly from Author before the panel mounts (ifcx-param#95)', async () => {
    state().setScriptPanelVisible(false);
    const ribbon = render(<AuthorTab />);
    const button = ribbon.querySelector('button[aria-label="Parametric"]');
    assert.ok(button);
    click(button);
    assert.equal(state().scriptPanelVisible, true);
    const ui = mount();
    await waitFor(() => shown(definitionText(ui)), 'the definition editor opened from Author');
    assert.equal(shown(scriptEditor(ui)), false);
  });

  it('finds Parametric in command search and switches an open Script panel without closing it (ifcx-param#95)', async () => {
    state().setScriptPanelVisible(true);
    const ui = mount();
    const [command] = searchCommands(palette(), 'ifcx-param', []);
    assert.equal(command?.label, 'Parametric');
    act(command.action);
    await waitFor(() => shown(definitionText(ui)), 'the definition editor opened from search');
    assert.equal(state().scriptPanelVisible, true);
    choose(ui, 'script');
    act(command.action);
    assert.ok(shown(definitionText(ui)));
  });

  it('hides Parametric from Author and command search when scripting is disabled (ifcx-param#95)', () => {
    resetFeaturesForTest({ default: 'all', disable: ['automate.scripting'] });
    assert.equal(render(<AuthorTab />).querySelector('button[aria-label="Parametric"]'), null);
    assert.equal(palette().some(command => command.id === 'panel:parametric'), false);
  });

  const requests: Record<string, () => void> = {
    'a script written elsewhere': () => state().setScriptEditorContent('// written by the assistant'),
    'the panel opened again, as AI Chat in the palette does': () => state().openPanelInHome('script', 'palette'),
    'the panel flag set again, as an applied chat reply does': () => state().setScriptPanelVisible(true),
    'a queued chat prompt': () => state().queueChatPrompt('make a tool'),
    'a queued repair request': () => state().queueChatRepairRequest({ error: 'x', diagnostics: [], reason: 'runtime' }),
    'a run that fails, with the script unchanged': () => { void new NativeScriptRunner(sdk).execute('bim.create.addIfcWall(') ; },
  };
  for (const [name, request] of Object.entries(requests)) {
    it(`brings the script back for ${name}`, async () => {
      state().setScriptPanelVisible(true);
      const ui = await mountOnDefinition();
      act(request);
      assert.ok(shown(scriptEditor(ui)));
      assert.equal(shown(definitionText(ui)), false);
    });
  }

  it('lets the tour reach its script steps from the definition editor', async () => {
    state().setScriptPanelVisible(true);
    const ui = await mountOnDefinition();
    const step = SCRIPTING_TOUR.steps.find(({ id }) => id === 'workbench');
    assert.ok(step);
    let found: HTMLElement | null = null;
    await act(async () => { found = (await resolveAnchor(useViewerStore, step, () => true, async () => {})).el; });
    assert.ok(found);
    assert.equal(found, scriptEditor(ui));
    assert.ok(shown(found));
  });
});
