/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** What the Flow panel and the activity tray say about a failed run follows a language switch (#14911). */

import '@/test/setup-dom.js';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act, type ReactElement } from 'react';
import type { RunLogEntry, RunResult } from '@ifc-lite/flow';
import { registerLocale, setLocale } from '@/i18n';
import de from '@/i18n/locales/de';
import { BimProvider } from '@/sdk/BimProvider';
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render.js';
import { flowRunDiagnostics } from '@/lib/assistant/flow-run-evidence';
import { beginActivity, finishActivity, useActivityJournal, ACTIVITY_STORAGE_KEY } from '@/lib/activity/activity-journal';
import { flowRefusal, unavailableNodes } from '@/lib/flow/flow-refusals';
import { newFlowDocument } from '@/lib/flow/persistence';
import { rememberRunRefusal } from '@/lib/flow/run-refusals';
import { flowStorageProblems } from '@/lib/flow/storage-problems';
import { shownRefusal, type Refusal } from '@/lib/refusal';
import { ActivityTrayList } from '../activity/ActivityTrayList';
import { FlowPanel } from './FlowPanel';

registerLocale('de', de);
const initialState = useViewerStore.getState();
afterEach(() => { cleanup(); act(() => setLocale('en')); localStorage.clear(); useActivityJournal.setState({ jobs: [] }); useViewerStore.setState(initialState, true); });

/** The words on screen in both languages, without mounting twice. */
async function bothLanguages(element: ReactElement, refused: Refusal): Promise<void> {
  const container = render(element);
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  assert.ok(container.textContent?.includes(refused.reason), container.textContent ?? '');
  await act(async () => setLocale('de'));
  const german = shownRefusal(refused);
  assert.notEqual(german, refused.reason);
  assert.ok(container.textContent?.includes(german), container.textContent ?? '');
  assert.ok(!container.textContent?.includes(refused.reason), 'the English is gone');
}

const openGraph = () => { const doc = newFlowDocument('Checks'); useViewerStore.setState({ savedFlows: [{ doc, updatedAt: 1 }], activeFlowId: doc.id, flowDoc: doc, flowView: 'player' }); return doc; };

test('a refused run follows the language on screen and stays English for the assistant', async () => {
  openGraph();
  const refused = flowRefusal('selectFiles');
  useViewerStore.getState().setFlowLastRun(null, refused);
  await bothLanguages(<BimProvider><FlowPanel /></BimProvider>, refused);
  assert.equal(flowRunDiagnostics(useViewerStore.getState())?.refusal, 'Select workflow files');
});

test('the log line of a failed node and a storage problem follow the language too', async () => {
  openGraph();
  const refused = flowRefusal('noModels');
  const entry: RunLogEntry = { nodeId: 'load', laneKey: null, level: 'error', message: refused.reason };
  rememberRunRefusal(entry, refused);
  const run: RunResult = { ok: false, writes: 0, outputs: new Map(), graphOutputs: [], reports: [], log: [entry], review: [] };
  useViewerStore.getState().setFlowLastRun(run);
  await bothLanguages(<BimProvider><FlowPanel /></BimProvider>, refused);
  await act(async () => useViewerStore.setState({ flowStorageError: flowStorageProblems.notDeleted }));
  assert.ok(document.body.textContent?.includes(shownRefusal(flowStorageProblems.notDeleted)));
});

test('the hint about a missing model depends on the reason, not on English words', async () => {
  openGraph();
  const nodes = [{ nodeId: 'n', type: 'ai.classify', status: 'unavailable' as const, reasons: ['anything'] }] as unknown as Parameters<typeof unavailableNodes>[0];
  useViewerStore.getState().setFlowLastRun(null, unavailableNodes(nodes).refusal);
  const container = render(<BimProvider><FlowPanel /></BimProvider>);
  await act(async () => { await Promise.resolve(); });
  assert.ok(container.querySelector('[data-flow-run-bar] .text-warn'));
});

test('the tray keeps English in the journal and shows the chosen language', async () => {
  const refused = flowRefusal('nodesFailed');
  const id = beginActivity({ kind: 'flow', title: 'activityTray.job.flow' });
  finishActivity(id, 'failed', { detail: refused.reason, detailMessage: refused.message });
  const stored = sessionStorage.getItem(ACTIVITY_STORAGE_KEY) ?? '';
  assert.ok(stored.includes(refused.reason) && !stored.includes('detailMessage'));
  await bothLanguages(<ActivityTrayList />, refused);
});
