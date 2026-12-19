/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { after, afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createBimContext } from '@ifc-lite/sdk';
import { BimReactContext } from '@/sdk/BimProvider';
import { ExtensionHostContext } from '@/sdk/ExtensionHostProvider';
import { LocalBackend } from '@/sdk/local-backend';
import { ExtensionHostService } from '@/services/extensions/host';
import { useViewerStore } from '@/store';
import { cleanup, click, render, waitFor } from '@/test/render';
import { requiredModule } from '@/i18n/__tests__/required-module';

// Loaded per test, so a production revert fails an assertion, not the file load (#8890).
let CodePanel: typeof import('./CodePanel').CodePanel;
beforeEach(async () => {
  ({ CodePanel } = await requiredModule(() => import('./CodePanel'), './CodePanel exists'));
});

const original = useViewerStore.getState();
const sdk = createBimContext({ backend: new LocalBackend(useViewerStore) });
const host = new ExtensionHostService({ sdk });
after(async () => { await host.dispose(); });
afterEach(() => { cleanup(); useViewerStore.setState(original); });

it('switches to definitions and returns to the script when it changes elsewhere (LTplus-AG/ifcx-param#34)', async () => {
  const ui = render(
    <BimReactContext.Provider value={sdk}><ExtensionHostContext.Provider value={host}><CodePanel /></ExtensionHostContext.Provider></BimReactContext.Provider>,
  );
  const definitions = ui.querySelector('input[type="radio"][value="definition"]');
  assert.ok(definitions);
  assert.doesNotMatch(ui.textContent ?? '', /No definition open/);
  click(definitions);
  await waitFor(() => /No definition open/.test(ui.textContent ?? ''), 'the definition editor');
  act(() => useViewerStore.getState().setScriptEditorContent('// written by the assistant'));
  assert.doesNotMatch(ui.textContent ?? '', /No definition open/);
  assert.match(ui.querySelector('.cm-content')?.textContent ?? '', /written by the assistant/);
});
