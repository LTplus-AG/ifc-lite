/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One request to run a chat script edits the model once. The chat panel, the
 * script runner, the sandbox and the mutation store are the real ones; the
 * tests count the edits, not the calls.
 */
import { chatFrames, chromeHost, send, serve } from '@/test/script-chat-fixture';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { createBimContext } from '@ifc-lite/sdk';
import { BimReactContext } from '@/sdk/BimProvider';
import { ExtensionHostContext } from '@/sdk/ExtensionHostProvider';
import { LocalBackend } from '@/sdk/local-backend';
import { useViewerStore } from '@/store';
import { loadStoredMessages } from '@/store/slices/chatPersistence';
import { clearApiKeys } from '@/services/api-keys';
import type { CodeExecResult } from '@/lib/llm/types';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { advance, click, render, waitFor } from '@/test/render';
import { ChatPanel } from '../ChatPanel';

const MODEL = 'model';
const SCRIPT = `bim.store.addEntity('${MODEL}', { type: 'IfcBuildingElementProxy', attributes: [null, null, 'Added', null, null, null, null, null, null] });`;
const REPLY = `Here it is:\n\n\`\`\`js\n${SCRIPT}\n\`\`\``;
const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('one.ifc','2024-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#20),#30);
#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#21,$);
#21=IFCAXIS2PLACEMENT3D(#22,$,$);
#22=IFCCARTESIANPOINT((0.,0.,0.));
#30=IFCUNITASSIGNMENT((#31));
#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
ENDSEC;
END-ISO-10303-21;
`;

const bim = createBimContext({ backend: new LocalBackend(useViewerStore) });
const state = () => useViewerStore.getState();
const added = () => bim.query().byType('IfcBuildingElementProxy').toArray().length;

beforeEach(async () => {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(SOURCE).buffer, { disableWorkerScan: true });
  act(() => {
    clearApiKeys();
    state().clearChatMessages();
    useViewerStore.setState({
      ...fixtureModels({ ...fixtureModel(MODEL), ifcDataStore: store }),
      mutationViews: new Map([[MODEL, new MutablePropertyView(store.properties, MODEL)]]),
      storeEditors: new Map(), undoStacks: new Map(), redoStacks: new Map(), editEnabled: true,
      chatActiveModel: 'openai/gpt-free', chatAutoExecute: false, scriptEditorContent: '', scriptEditorRevision: 0,
    });
  });
});

const mount = () => render(
  <BimReactContext.Provider value={bim}><ExtensionHostContext.Provider value={chromeHost}><ChatPanel /></ExtensionHostContext.Provider></BimReactContext.Provider>,
);
const button = (ui: HTMLElement, text: string) => [...ui.querySelectorAll('button')].find((b) => b.textContent === text);
function press(ui: HTMLElement, text: string): void {
  const found = button(ui, text);
  assert.ok(found, `the ${text} button`);
  assert.equal(found.disabled, false, `${text} can be pressed`);
  click(found);
}
/** A stored assistant reply with the script block, and the result its block shows. */
function reply(result?: CodeExecResult): void {
  act(() => {
    const id = state().finalizeAssistantMessage(REPLY);
    if (result) state().setCodeExecResult(id, 0, result);
  });
}
/** Wait for the first run, then long enough for a second one to land as well. */
async function runsFinished(): Promise<void> {
  await waitFor(() => added() > 0 && state().scriptExecutionState !== 'running', 'the script ran');
  await advance(300);
}

test('Run edits the model once', async () => {
  reply();
  const ui = mount();
  press(ui, 'Run');
  await runsFinished();
  assert.equal(added(), 1);
  assert.equal(state().chatMessages[0].execResults?.get(0)?.status, 'success');
});

test('Re-run edits the model once', async () => {
  reply({ status: 'error', error: 'failed before' });
  const ui = mount();
  press(ui, 'Re-run');
  await runsFinished();
  assert.equal(added(), 1);
});

test('a reply that auto-executes edits the model once', async () => {
  act(() => state().setChatAutoExecute(true));
  const sent = serve(chatFrames(REPLY));
  const ui = mount();
  send(ui, 'Add one element');
  await runsFinished();
  assert.equal(sent.length, 1);
  assert.equal(added(), 1);
});

test('a run that a reload cut off does not start again, and Run still works', async () => {
  reply({ status: 'running' });
  act(() => useViewerStore.setState({ chatMessages: loadStoredMessages(null) }));
  assert.equal(state().chatMessages.length, 1);
  const ui = mount();
  await advance(1000);
  assert.equal(added(), 0);
  press(ui, 'Run');
  await runsFinished();
  assert.equal(added(), 1);
});

test('a block that mounts while its run is marked as running does not start it again', async () => {
  reply({ status: 'running' });
  mount();
  await advance(1000);
  assert.equal(added(), 0);
});
