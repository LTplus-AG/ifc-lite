/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Opening a `.checklist.json` reads the file asynchronously. A slow file A
 * picked first must not replace the checklist of a fast file B picked after
 * it, nor land in "Recent" or the open checklist's place.
 */

import '@/test/setup-dom.js';
import '@/test/content-fixture.js';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { cleanup, click, render } from '@/test/render.js';
import { deferred } from '@/test/race.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore, type FederatedModel } from '@/store';
import { setValidationSourceChoice } from '@/lib/validation/validation-source-choice';
import { emptyManualLibrary } from '@/lib/validation/manual/library';
import { addRecentChecklist, loadRecentChecklists } from '@/lib/validation/manual/recent-checklists';
import { ValidationPanel } from './ValidationPanel.js';

const initial = useViewerStore.getState();

function checklistJson(name: string): string {
  return JSON.stringify({ version: 1, name, groups: [{ id: 'g', name: 'G', items: [{ id: 'i', text: 'Item' }] }] });
}

/** A File whose `text()` the test settles. */
function slowFile(name: string): { file: File; read: ReturnType<typeof deferred<string>> } {
  const read = deferred<string>();
  const file = new File(['x'], `${name}.checklist.json`, { type: 'application/json' });
  Object.defineProperty(file, 'text', { value: () => read.promise });
  return { file, read };
}

async function pick(input: HTMLInputElement, file: File): Promise<void> {
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
}

async function land(read: ReturnType<typeof deferred<string>>, text: string): Promise<void> {
  await act(async () => { read.resolve(text); await new Promise((r) => setTimeout(r, 0)); });
}

const storeName = () => useViewerStore.getState().manualChecklist?.name ?? null;

beforeEach(() => {
  localStorage.clear();
  setValidationSourceChoice('manual');
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel('m1'), name: 'm1.ifc', sourceFingerprint: 'fp-1' } as FederatedModel),
    manualLibrary: emptyManualLibrary(), manualChecklist: null, manualAnswers: {}, manualSaveError: null,
  });
});

afterEach(() => {
  cleanup();
  useViewerStore.setState({ ...initial, models: new Map(), manualChecklist: null, manualAnswers: {} });
});

describe('Manual validation: opening a file while an earlier pick is still reading', () => {
  it('control: two picks that finish in pick order leave the second open', async () => {
    const ui = render(<ValidationPanel />);
    const input = ui.querySelector<HTMLInputElement>('[data-testid="manual-checklist-input"]')!;
    const a = slowFile('a');
    const b = slowFile('b');
    await pick(input, a.file);
    await pick(input, b.file);
    await land(a.read, checklistJson('Alpha'));
    await land(b.read, checklistJson('Bravo'));
    assert.equal(storeName(), 'Bravo');
  });

  it('a slow file A that lands after the fast file B does not replace B', async () => {
    const ui = render(<ValidationPanel />);
    const input = ui.querySelector<HTMLInputElement>('[data-testid="manual-checklist-input"]')!;
    const a = slowFile('a');
    const b = slowFile('b');
    await pick(input, a.file);
    await pick(input, b.file);
    await land(b.read, checklistJson('Bravo'));
    assert.equal(storeName(), 'Bravo');
    await land(a.read, checklistJson('Alpha'));
    assert.equal(storeName(), 'Bravo', 'B stays open');
    assert.deepEqual(loadRecentChecklists().map((e) => e.name), ['Bravo'], 'A is not listed under Recent');
  });

  it('a slow invalid file A does not leave its error against the open B', async () => {
    const ui = render(<ValidationPanel />);
    const input = ui.querySelector<HTMLInputElement>('[data-testid="manual-checklist-input"]')!;
    const a = slowFile('a');
    const b = slowFile('b');
    await pick(input, a.file);
    await pick(input, b.file);
    await land(b.read, checklistJson('Bravo'));
    await land(a.read, 'not json');
    // Closing B returns to the entry view, which would show a stale error for A.
    await act(async () => { useViewerStore.getState().setManualChecklist(null); });
    assert.equal(ui.querySelector('[role="alert"]')?.textContent?.includes('a.checklist.json') ?? false, false);
  });

  it('a slow file A that lands after a Recent entry was chosen does not replace it', async () => {
    addRecentChecklist('Charlie', checklistJson('Charlie'));
    const ui = render(<ValidationPanel />);
    const input = ui.querySelector<HTMLInputElement>('[data-testid="manual-checklist-input"]')!;
    const a = slowFile('a');
    await pick(input, a.file);
    const recent = [...ui.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Charlie')!;
    click(recent);
    assert.equal(storeName(), 'Charlie');
    await land(a.read, checklistJson('Alpha'));
    assert.equal(storeName(), 'Charlie', 'the chosen Recent entry stays open');
  });

  it('a slow file A that lands after "New checklist" does not replace the new one', async () => {
    const ui = render(<ValidationPanel />);
    const input = ui.querySelector<HTMLInputElement>('[data-testid="manual-checklist-input"]')!;
    const a = slowFile('a');
    await pick(input, a.file);
    click([...ui.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'New checklist')!);
    const fresh = storeName();
    await land(a.read, checklistJson('Alpha'));
    assert.equal(storeName(), fresh, 'the new checklist stays open');
    assert.notEqual(storeName(), 'Alpha');
  });

  it('a slow file A that lands after the open checklist was closed does not reopen one', async () => {
    const ui = render(<ValidationPanel />);
    const input = ui.querySelector<HTMLInputElement>('[data-testid="manual-checklist-input"]')!;
    const a = slowFile('a');
    await pick(input, a.file);
    // Another route (the library) opens a checklist while A is still reading; the user then closes it.
    await act(async () => { useViewerStore.getState().newManualChecklist(); });
    assert.ok(storeName() !== null);
    click(ui.querySelector<HTMLElement>('[aria-label="Close checklist"]')!);
    assert.equal(storeName(), null);
    await land(a.read, checklistJson('Alpha'));
    assert.equal(storeName(), null, 'closing the checklist abandons the pending file');
  });

  it('a slow file A that lands after a library entry was selected does not replace it', async () => {
    const ui = render(<ValidationPanel />);
    await act(async () => { useViewerStore.getState().newManualChecklist(); });
    await act(async () => { useViewerStore.getState().renameManualChecklist('Delta'); });
    const delta = useViewerStore.getState().manualLibrary.activeId;
    await act(async () => { useViewerStore.getState().setManualChecklist(null); });
    const a = slowFile('a');
    await pick(ui.querySelector<HTMLInputElement>('[data-testid="manual-checklist-input"]')!, a.file);
    const library = ui.querySelector<HTMLSelectElement>('[data-manual-checklist-library] select')!;
    await act(async () => {
      library.value = delta!;
      library.dispatchEvent(new Event('change', { bubbles: true }));
    });
    assert.equal(storeName(), 'Delta');
    await land(a.read, checklistJson('Alpha'));
    assert.equal(storeName(), 'Delta', 'the selected library entry stays open');
    assert.deepEqual(loadRecentChecklists().map((e) => e.name), [], 'A is not listed under Recent');
  });

  it('a corrupt Recent entry does not drop a file still being read', async () => {
    addRecentChecklist('Broken', 'not json');
    const ui = render(<ValidationPanel />);
    const a = slowFile('a');
    await pick(ui.querySelector<HTMLInputElement>('[data-testid="manual-checklist-input"]')!, a.file);
    click([...ui.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Broken')!);
    assert.equal(storeName(), null);
    await land(a.read, checklistJson('Alpha'));
    assert.equal(storeName(), 'Alpha');
  });
});
