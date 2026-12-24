/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14927: a schedule can outlive its model, so the sample buttons shown without a model can lead to the question too. */
import '@/test/setup-dom.js';
import { afterEach, it, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { act, type ReactNode } from 'react';
import { cleanup, click, render, settle, waitFor } from '@/test/render.js';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import type { TranslationKey } from '@/i18n';
import { resolve } from '@/i18n/registry';
import { useViewerStore } from '@/store';
import { PanelModelGate } from './PanelModelGate.js';
import { useFileCommands } from './toolbar/useFileCommands.js';
import { ViewportWelcomeCard } from './ViewportWelcomeCard.js';

const initial = useViewerStore.getState();
const state = () => useViewerStore.getState();
const Files = () => <>{useFileCommands().fileInputs}</>;
const button = (label: string) => [...document.querySelectorAll('button')].find(({ textContent }) => textContent?.includes(label));

afterEach(() => {
  cleanup();
  for (const { id } of getToasts()) dismiss(id);
  useViewerStore.setState(initial, true);
});

const BUTTONS: [string, TranslationKey, ReactNode][] = [
  ['the layer stack on the welcome card', 'viewportLighting.container.emptyState.layersDemo', <ViewportWelcomeCard key="card" webgpu={{ supported: true, checking: false }}
    recentFiles={[]} onOpenClick={() => assert.fail('not asked for')} onStartBlank={() => assert.fail('not asked for')} loadFile={async () => assert.fail('not asked for')} />],
  ['the demo project in a panel without a model', 'tours.tourHost.loadDemoProject', <PanelModelGate key="gate" id="lens" mode="takeover" onClose={() => {}}>{null}</PanelModelGate>],
];
for (const [what, label, surface] of BUTTONS) {
  it(`Cancel after ${what} keeps the schedule and reports no error`, async (t: TestContext) => {
    const sample = readFileSync(new URL('../../../public/samples/hello-wall.ifcx', import.meta.url));
    t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array(sample)));
    const logged = t.mock.method(console, 'error', () => {});
    render(<><Files />{surface}<ConfirmDialogHost /></>);
    act(() => useViewerStore.setState({ scheduleIsEdited: true, scheduleSourceModelId: null,
      scheduleData: { hasSchedule: true, workCalendars: [], workSchedules: [], sequences: [], tasks: [{ expressId: 42, globalId: 'task', name: 'Cast',
        isMilestone: false, childGlobalIds: [], productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [] }] } }));
    const text = resolve(label);
    assert.ok(button(text), 'the button is offered');
    click(button(text)!);
    await waitFor(() => document.querySelector('[role="alertdialog"]') !== null || getToasts().length > 0 || state().loading, 'the viewer reacts');
    const dialog = document.querySelector('[role="alertdialog"]');
    assert.ok(dialog, 'the viewer asks');
    click([...dialog.querySelectorAll('button')].find(({ textContent }) => textContent?.trim() === resolve('common.cancel'))!);
    await settle();
    await waitFor(() => button(text)?.disabled === false, 'the button can be used again');
    assert.deepEqual(getToasts().map(({ message }) => message), []);
    assert.equal(logged.mock.callCount(), 0);
    assert.equal(state().loading, false);
    assert.deepEqual(state().scheduleData?.tasks.map(({ name }) => name), ['Cast']);
  });
}
