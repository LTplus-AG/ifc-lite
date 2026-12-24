/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14860: Refresh reads the files again under the same model ids, and unsaved edits name their elements by
 * record number. In a file that changed on disk those numbers can be other elements, so no edit may reach it.
 */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { act } from 'react';
import { MutablePropertyView, type Mutation } from '@ifc-lite/mutations';
import { cleanup, render, waitFor } from '@/test/render.js';
import { latestToast } from '@/test/toasts.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog.js';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { Toaster } from '@/components/ui/toast';
import { placementSourceIdentity } from '@/lib/model-placement/source-identity.js';
import { useViewerStore, type FederatedModel } from '@/store';
import { useFileCommands, type FileCommands } from './useFileCommands.js';

let commands: FileCommands | null = null;
function Host() {
  commands = useFileCommands();
  return <>{commands.fileInputs}<Toaster /><ConfirmDialogHost /></>;
}

/** A file that loads here. An IFC file needs the geometry engine, which these tests do not have. */
const LOADS = readFileSync(new URL('../../../../public/samples/hello-wall.ifcx', import.meta.url), 'utf8');
/** What is on disk now, by file name. */
let disk: Record<string, string>;
/** Runs when a file is read again. */
let onRead: () => void;
/** The models that still had edits each time the scene was cleared. */
let clearedWithEdits: string[][];
const original = useViewerStore.getState();
const edited = () => [...useViewerStore.getState().mutationViews].filter(([, view]) => view.hasPendingChanges()).map(([id]) => id);

async function model(id: string, loadedAt: number, name = `${id}.ifc`): Promise<FederatedModel> {
  const sourceHandle = { kind: 'file', name, getFile: async () => { onRead(); return new File([disk[name]], name); } } as unknown as FileSystemFileHandle;
  return { ...fixtureModel(id), name, loadedAt, sourceHandle, sourceContentHash: await placementSourceIdentity(new Blob([disk[name]])) };
}

function editProperty(id: string): void {
  const view = useViewerStore.getState().mutationViews.get(id) ?? new MutablePropertyView(null, id);
  view.setProperty(1, 'Pset_WallCommon', 'FireRating', 'EI60');
  useViewerStore.setState((s) => ({ mutationViews: new Map(s.mutationViews).set(id, view), dirtyModels: new Set(s.dirtyModels).add(id), mutationVersion: s.mutationVersion + 1 }));
}

let running = false;
/** Until the refresh is done or waits for an answer: a load takes as long as the machine needs. */
const settled = () => waitFor(() => !running || document.querySelector('[role="alertdialog"], [role="dialog"]') !== null, 'the refresh is done or asks');

/** Click Refresh and let it run until it is done, or waits for an answer. */
async function refresh(): Promise<void> {
  running = true;
  act(() => { void commands!.handleRefresh().finally(() => { running = false; }); });
  await settled();
}

/** Answer the question that is open, and let the refresh run on. */
async function answer(label: string): Promise<void> {
  const button = [...document.body.querySelectorAll('button')].find((b) => b.textContent === label);
  assert.ok(button, `the question offers "${label}"`);
  act(() => button.click());
  await waitFor(() => !running, 'the refresh is done');
}

beforeEach(async () => {
  disk = { 'a.ifc': 'first version of a', 'b.ifc': 'first version of b' };
  onRead = () => {};
  clearedWithEdits = [];
  useViewerStore.setState({
    ...fixtureModels(await model('a', 1), await model('b', 2)),
    loading: false, mutationViews: new Map(), dirtyModels: new Set(), georefMutations: new Map(),
    undoStacks: new Map(), redoStacks: new Map(), scheduleData: null, scheduleIsEdited: false, scheduleSourceModelId: null,
    clearAllModels: () => { clearedWithEdits.push(edited()); },
    resetViewerState: () => {},
  });
  render(<Host />);
});

afterEach(() => {
  cleanup();
  for (const { id } of getToasts()) dismiss(id); // a message of an earlier test would answer for this one
  useViewerStore.setState(original, true);
});

const EDITS: Record<string, { make: () => void; kept: () => unknown }> = {
  'a property edit': { make: () => editProperty('a'), kept: () => edited().includes('a') },
  'a georeference edit': {
    make: () => useViewerStore.setState({ georefMutations: new Map([['a', { mapConversion: { eastings: 1 } }]]) }),
    kept: () => useViewerStore.getState().georefMutations.get('a')?.mapConversion?.eastings === 1,
  },
  'an edited schedule': {
    make: () => useViewerStore.setState({ scheduleIsEdited: true, scheduleSourceModelId: 'a', scheduleData: {
      hasSchedule: true, workCalendars: [], workSchedules: [], sequences: [], tasks: [{ expressId: 42, globalId: 'task', name: 'Edited', isMilestone: false,
        childGlobalIds: [], productExpressIds: [1], productGlobalIds: [], controllingScheduleGlobalIds: [] }] } }),
    kept: () => useViewerStore.getState().scheduleIsEdited,
  },
};

describe('Refresh of several models with unsaved edits (#14860)', () => {
  for (const [what, { make, kept }] of Object.entries(EDITS)) {
    it(`${what} never reaches a file that changed on disk`, async () => {
      make();
      disk['a.ifc'] = 'another version of a';
      await refresh();
      assert.deepEqual(clearedWithEdits, [], 'nothing was replaced');
      assert.ok(kept(), 'and nothing was lost');
      assert.equal(useViewerStore.getState().models.size, 2);
      assert.match(document.body.textContent ?? '', /a\.ifc/, 'the person is told which model it is');
      assert.doesNotMatch(document.body.textContent ?? '', /b\.ifc/);
    });
  }

  it('an edit made while the files are read counts too', async () => {
    disk['a.ifc'] = 'another version of a';
    onRead = () => { onRead = () => {}; editProperty('a'); };
    await refresh();
    assert.deepEqual(clearedWithEdits, [], 'nothing was replaced');
    assert.deepEqual(edited(), ['a'], 'and nothing was lost');
  });

  it('a model whose contents cannot be compared counts as changed', async () => {
    useViewerStore.getState().updateModel('a', { sourceContentHash: undefined });
    editProperty('a');
    await refresh();
    assert.deepEqual(clearedWithEdits, []);
    assert.deepEqual(edited(), ['a']);
  });

  it('an unchanged file keeps its edits, also when another one changed', async () => {
    editProperty('a');
    disk['b.ifc'] = 'another version of b';
    await refresh();
    assert.deepEqual(clearedWithEdits, [['a']], 'the models were read again, with the edits of a in place');
  });

  for (const [what, { make, kept }] of Object.entries(EDITS)) {
    it(`"Discard and refresh" drops ${what} before the changed file is loaded, and keeps the edits of the other model`, async () => {
      make();
      editProperty('b');
      disk['a.ifc'] = 'another version of a';
      await refresh();
      let left: unknown, others: string[] = [];
      const stop = useViewerStore.subscribe(({ loading }) => { if (loading) { stop(); left = kept(); others = edited(); } });
      await answer('Discard and refresh');
      stop();
      assert.equal(left, false, 'the edit is gone when the first file is loaded');
      assert.deepEqual(others, ['b']);
    });
  }

  it('"Cancel" leaves the models and the edits alone', async () => {
    editProperty('a');
    disk['a.ifc'] = 'another version of a';
    await refresh();
    await answer('Cancel');
    assert.deepEqual(clearedWithEdits, []);
    assert.deepEqual(edited(), ['a']);
  });

  it('an edit made while the question is open is not discarded with the others', async () => {
    editProperty('a');
    disk['a.ifc'] = 'another version of a';
    await refresh();
    act(() => editProperty('b'));
    await answer('Discard and refresh');
    assert.deepEqual(clearedWithEdits, [], 'nothing was replaced');
    assert.deepEqual(edited().sort(), ['a', 'b']);
    assert.match(latestToast(), /nothing was replaced/);
  });

  it('nor is a second edit of a schedule that no export can write', async () => {
    const task = (name: string) => ({ expressId: 42, globalId: 'task', name, isMilestone: false, childGlobalIds: [], productExpressIds: [1], productGlobalIds: [], controllingScheduleGlobalIds: [] });
    const plan = (name: string) => useViewerStore.setState({ scheduleIsEdited: true, scheduleSourceModelId: 'a',
      scheduleData: { hasSchedule: true, workCalendars: [], workSchedules: [], sequences: [], tasks: [task(name)] } });
    useViewerStore.getState().updateModel('a', { schemaVersion: 'IFC5' });
    plan('Pour');
    disk['a.ifc'] = 'another version of a';
    await refresh();
    act(() => plan('Cast'));
    await answer('Discard and refresh');
    assert.deepEqual(clearedWithEdits, [], 'nothing was replaced');
    assert.equal(useViewerStore.getState().scheduleData?.tasks[0].name, 'Cast');
    assert.match(latestToast(), /nothing was replaced/);
  });

  it('a file that cannot be read any more when the question is answered costs no edit', async () => {
    editProperty('a');
    disk['a.ifc'] = 'another version of a';
    await refresh();
    const slice = Blob.prototype.slice;
    Blob.prototype.slice = () => { throw new DOMException('changed after it was handed out', 'NotReadableError'); };
    try { await answer('Discard and refresh'); } finally { Blob.prototype.slice = slice; }
    assert.deepEqual(clearedWithEdits, []);
    assert.deepEqual(edited(), ['a']);
    assert.match(latestToast(), /Keeping the loaded models|Couldn't re-read/);
  });

  it('an undone edit cannot be redone in a file that changed', async () => {
    const redo = { id: 'r', type: 'UPDATE_PROPERTY', modelId: 'a', entityId: 1, psetName: 'P', propName: 'X', newValue: 1, timestamp: 1 } as unknown as Mutation;
    useViewerStore.setState({ redoStacks: new Map([['a', [redo]], ['b', [{ ...redo, modelId: 'b' }]]]) });
    disk['a.ifc'] = 'another version of a';
    await refresh();
    assert.equal(clearedWithEdits.length, 1, 'nothing unsaved, so no question');
    assert.deepEqual([...useViewerStore.getState().redoStacks.keys()], ['b']);
  });

  it('changed files without edits are refreshed as before', async () => {
    disk = { 'a.ifc': 'another version of a', 'b.ifc': 'another version of b' };
    await refresh();
    assert.deepEqual(clearedWithEdits, [[]], 'without a question');
  });
});

describe('What Refresh says when a file does not load again (#14860)', () => {
  const CASES = [
    { what: 'no file', broken: [], says: /Refreshed 2 models/, not: /Could not load again/ },
    { what: 'one file', broken: ['b.ifcx'], says: /Could not load again: "b\.ifcx"/, not: /Refreshed 2|a\.ifcx/ },
    { what: 'every file', broken: ['a.ifcx', 'b.ifcx'], says: /Could not load again: "a\.ifcx", "b\.ifcx"/, not: /Refreshed \d/ },
  ];
  for (const { what, broken, says, not } of CASES) {
    it(`counts the models that are there when ${what} failed`, async () => {
      disk = { 'a.ifcx': LOADS, 'b.ifcx': LOADS };
      const models = fixtureModels(await model('a', 1, 'a.ifcx'), await model('b', 2, 'b.ifcx'));
      act(() => useViewerStore.setState({ ...models, clearAllModels: original.clearAllModels }));
      for (const name of broken) disk[name] = 'not an IFCX file';
      await refresh();
      const shown = document.body.textContent ?? '';
      assert.match(shown, says);
      assert.doesNotMatch(shown, not);
      if (broken.length === 1) assert.match(shown, /Refreshed 1 model(?!s)/);
      assert.equal([...useViewerStore.getState().models.values()].filter((m) => m.ifcDataStore).length, 2 - broken.length);
    });
  }
});

describe('Refresh of a single model with unsaved edits (#14860)', () => {
  // Real contents and the real reset: a file that does not load would leave the edits alone by itself.
  beforeEach(async () => {
    disk['a.ifcx'] = LOADS;
    const models = fixtureModels(await model('a', 1, 'a.ifcx'));
    act(() => useViewerStore.setState({ ...models, clearAllModels: original.clearAllModels, resetViewerState: original.resetViewerState }));
    editProperty('a');
  });
  const isOpen = () => useViewerStore.getState().models.has('a');

  it('leaves the model and its edits alone when the file did not change, and says so', async () => {
    await refresh();
    assert.ok(isOpen(), 'the model was not replaced');
    assert.deepEqual(edited(), ['a']);
    assert.match(latestToast(), /"a\.ifcx" has not changed on disk/);
  });

  it('asks when the file changed, and replaces the model only after "Discard and refresh"', async () => {
    disk['a.ifcx'] = `${LOADS} `;
    await refresh();
    assert.ok(isOpen(), 'the model was not replaced');
    assert.deepEqual(edited(), ['a']);
    assert.match(document.body.textContent ?? '', /Changed on disk, or not comparable: "a\.ifcx"/);

    await answer('Discard and refresh');
    assert.equal(isOpen(), false);
    assert.deepEqual([...useViewerStore.getState().models.values()].map(({ name }) => name), ['a.ifcx'], 'read again');
    assert.deepEqual(edited(), []);
    assert.match(latestToast(), /Refreshed "a\.ifcx"/);
  });

  it('refreshes it without a question when there are no edits', async () => {
    act(() => { useViewerStore.getState().clearMutations('a'); useViewerStore.getState().clearMutationView('a'); });
    await refresh();
    assert.equal(isOpen(), false);
    assert.match(latestToast(), /Refreshed "a\.ifcx"/);
  });
});
