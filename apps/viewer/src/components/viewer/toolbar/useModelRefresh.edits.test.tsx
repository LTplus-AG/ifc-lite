/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14860: what becomes of unsaved edits when Refresh runs all the way: real files opened, read again and
 * exported through the real loader, store and Gantt panel.
 */
import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { act, useState } from 'react';
import type { CollabSession } from '@ifc-lite/collab';
import * as collab from '@ifc-lite/collab';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { cleanup, render, settle, waitFor } from '@/test/render.js';
import { ConfirmDialogHost } from '@/components/ui/confirm-dialog.js';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { Toaster } from '@/components/ui/toast';
import { GanttPanel } from '@/components/viewer/schedule/GanttPanel.js';
import { useIfcFederation } from '@/hooks/useIfcFederation';
import { useIfcLoader } from '@/hooks/useIfcLoader';
import { useUnexportedChangesGuard } from '@/hooks/useUnexportedChanges';
import { revalidateServedCache } from '@/hooks/ingest/cacheRevalidation.js';
import { installModelLoadCanceller, watchLoadSupersession } from '@/hooks/modelLoadCanceller.js';
import { isFederationRebuilding } from '@/lib/flow/run-session';
import { roomSlotRef } from '@/lib/collab/model-slot-ref.js';
import { attachRoomSpatialContextMirror } from '@/lib/collab/room-spatial-context-mirror.js';
import { defaultBuildArtifactsDeps } from '@/lib/export/changed-model-export.js';
import { buildChangedArtifacts } from '@/lib/export/changed-artifacts.js';
import { useViewerStore } from '@/store';
import { useFileCommands, type FileCommands } from './useFileCommands.js';

let commands: FileCommands | null = null;
let loadFile!: ReturnType<typeof useIfcLoader>['loadFile'];
let addModel!: ReturnType<typeof useIfcFederation>['addModel'];
let showGantt!: (shown: boolean) => void;
function Host({ gantt: initial }: { gantt: boolean }) {
  const [gantt, setGantt] = useState(initial);
  showGantt = setGantt;
  loadFile = useIfcLoader().loadFile;
  addModel = useIfcFederation(loadFile).addModel;
  commands = useFileCommands();
  useUnexportedChangesGuard();
  return <>{commands.fileInputs}{gantt && <GanttPanel />}<Toaster /><ConfirmDialogHost /></>;
}

const SAMPLE = readFileSync(new URL('../../../../public/samples/hello-wall.ifcx', import.meta.url), 'utf8');
const WALL = '93791d5d-5beb-437b-b8ec-2f1f0ba4bf3b';
const original = useViewerStore.getState();
const state = () => useViewerStore.getState();
const messages = () => getToasts().map(({ message }) => message);
const edited = () => [...state().mutationViews].filter(([, view]) => view.hasPendingChanges()).map(([id]) => id).sort();
const isOpen = (id: string) => { const model = state().models.get(id); return model !== undefined && (model.loadState ?? 'complete') === 'complete'; };
/** What is on disk now, by file name. */
const disk = new Map<string, File>();
const save = (name: string, contents: BlobPart = SAMPLE) => { disk.set(name, new File([contents], name)); };
const handle = (name: string) => ({ kind: 'file', name, getFile: async () => disk.get(name)! }) as unknown as FileSystemFileHandle;

/** Open these files, the first as the primary model. Each model has the name of its file as its id. */
async function open(names: string[], { gantt = false } = {}): Promise<void> {
  render(<Host gantt={gantt} />);
  const [first, ...others] = names;
  await act(async () => {
    await loadFile(disk.get(first)!, { kind: 'primary', modelId: first }, { sourceHandle: handle(first) });
    for (const name of others) await addModel(disk.get(name)!, { modelId: name, name, sourceHandle: handle(name) });
  });
  await waitFor(() => names.every((name) => state().models.get(name)?.sourceContentHash), 'the files are open');
}

/** The record number of the wall in a model. */
function wallIn(modelId: string): number {
  const entities = state().models.get(modelId)!.ifcDataStore!.entities;
  const id = Array.from(entities.expressId).find((expressId) => entities.getGlobalId(expressId) === WALL);
  assert.ok(id, 'the sample has the wall');
  return id;
}

const DISCARD = 'Discard and refresh';
function button(label: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll('button')].find((b) => b.textContent === label);
}
/** Close a message the way a person does. */
function closeMessage(text: RegExp): void {
  const row = [...document.body.querySelectorAll('[data-toast-seq]')].find(({ textContent }) => text.test(textContent ?? ''));
  const close = row?.querySelector<HTMLButtonElement>('[aria-label="Dismiss notification"]');
  assert.ok(close, `the message ${text} can be closed`);
  act(() => close.click());
}
function editProperty(modelId: string, expressId = 1, value = 'EI60'): void {
  act(() => {
    if (!state().mutationViews.has(modelId)) state().registerMutationView(modelId, new MutablePropertyView(null, modelId));
    state().setProperty(modelId, expressId, 'Pset_Refresh', 'FireRating', value);
  });
  assert.ok(edited().includes(modelId), 'the edit was made');
}

/** Reads of a file fail from now on, or go to other contents. */
const reads = (file: File, contents: string | null) => {
  const whole = new File([contents ?? ''], file.name);
  for (const read of ['slice', 'arrayBuffer', 'stream', 'text'] as const) {
    Object.defineProperty(file, read, { configurable: true, value: contents === null ? () => { throw new Error('out of memory'); } : whole[read].bind(whole) });
  }
  if (contents !== null) Object.defineProperty(file, 'size', { configurable: true, value: whole.size });
};

let running = false;
async function refresh(): Promise<void> {
  running = true;
  act(() => { void commands!.handleRefresh().finally(() => { running = false; }); });
  await waitFor(() => !running || button(DISCARD) !== undefined, 'the refresh is done or asks');
}
async function answer(label: string): Promise<void> {
  const choice = button(label);
  assert.ok(choice, `"${label}" is offered`);
  act(() => choice.click());
  await waitFor(() => !running, 'the refresh is done');
}

afterEach(() => {
  cleanup();
  for (const { id } of getToasts()) dismiss(id);
  state().resetViewerState();
  state().clearAllModels();
  useViewerStore.setState(original, true);
  disk.clear();
});

describe('Refresh from the edit to the exported file (#14860)', () => {
  it('an edit kept through a refresh with a changed neighbour is exported on the same element', async () => {
    save('a.ifcx'); save('b.ifcx');
    await open(['a.ifcx', 'b.ifcx']);
    const wall = wallIn('a.ifcx'), before = state().models.get('a.ifcx')!.ifcDataStore;
    editProperty('a.ifcx', wall, 'EI90');
    save('b.ifcx', `${SAMPLE} `);

    await refresh();
    assert.equal(button(DISCARD), undefined, 'the changed file has no edits, so there is no question');
    assert.deepEqual(messages(), ['Refreshed 2 models']);
    assert.notEqual(state().models.get('a.ifcx')!.ifcDataStore, before, 'the file was read again');

    const { files, skipped } = await buildChangedArtifacts(state(), defaultBuildArtifactsDeps);
    assert.deepEqual(skipped, []);
    assert.deepEqual(files.map(({ modelId }) => modelId), ['a.ifcx']);
    const { data } = JSON.parse(String(files[0].content)) as { data: { path: string; attributes?: Record<string, unknown> }[] };
    const holders = data.filter(({ attributes }) => JSON.stringify(attributes ?? {}).includes('EI90')).map(({ path }) => path);
    assert.deepEqual([...new Set(holders)], [WALL], 'the wall has the edit, and nothing else has');
  });
});

describe('An edited schedule with the Gantt panel open (#14860)', () => {
  const tasks = () => state().scheduleData?.tasks.map(({ name }) => name);

  /** Two models with the Gantt panel open, the second active and with an edited schedule, from its file (42) or generated here (0). */
  async function openWithSchedule(expressId = 42): Promise<void> {
    save('a.ifcx'); save('b.ifcx');
    await open(['a.ifcx', 'b.ifcx'], { gantt: true });
    act(() => {
      state().setActiveModel('b.ifcx');
      state().setScheduleData({ hasSchedule: true, workCalendars: [], workSchedules: [], sequences: [], tasks: [{ expressId, globalId: 'task', name: 'Pour',
        isMilestone: false, childGlobalIds: [], productExpressIds: [1], productGlobalIds: [], controllingScheduleGlobalIds: [] }] });
      state().updateTask('task', { name: 'Cast' });
    });
    assert.equal(state().scheduleSourceModelId, 'b.ifcx');
  }

  /** Refresh, where the model with the edited schedule fails to load, and the other one has a schedule of its own. */
  async function refreshWithoutTheSecond(expressId?: number): Promise<File> {
    await openWithSchedule(expressId);
    const file = disk.get('b.ifcx')!;
    const stop = useViewerStore.subscribe(({ models }) => { if (models.size === 0) { stop(); reads(file, null); } });
    await refresh();
    assert.deepEqual([...state().models.keys()].filter(isOpen), ['a.ifcx']);
    const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0GUID00000000000000001',$,'P',$,$,$,$,$,$);
#2=IFCBUILDING('0GUID00000000000000002',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#3=IFCBUILDINGSTOREY('0GUID00000000000000003',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);
#4=IFCRELAGGREGATES('0GUID00000000000000004',$,$,$,#1,(#2));
#5=IFCRELAGGREGATES('0GUID00000000000000005',$,$,$,#2,(#3));
#21=IFCTASK('0GUID00000000000000021',$,'Excavate',$,$,'T1',$,$,$,.F.,$,$,.CONSTRUCTION.);
#22=IFCWORKSCHEDULE('0GUID00000000000000022',$,'Plan',$,$,$,'2024-01-01T00:00:00',$,$,$,$,'2024-01-01T00:00:00',$,.PLANNED.);
#23=IFCRELASSIGNSTOCONTROL('0GUID00000000000000023',$,$,$,(#21),$,#22);
#30=IFCWALL('0GUID00000000000000030',$,'Wall',$,$,$,$,$,$);
#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('0GUID00000000000000031',$,$,$,(#30),#3);
ENDSEC;
END-ISO-10303-21;`;
    const ifcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer);
    act(() => state().updateModel('a.ifcx', { ifcDataStore }));
    await settle();
    return file;
  }

  it('waits for Retry when its file does not load, whatever is done in the panel meanwhile', async () => {
    const file = await refreshWithoutTheSecond();
    assert.deepEqual(tasks(), ['Cast'], 'the other model has a schedule too');
    act(() => showGantt(false));
    await settle();
    act(() => showGantt(true));
    await settle();
    assert.deepEqual(tasks(), ['Cast'], 'the panel was closed and opened');
    act(() => state().setActiveModel(null));
    await settle();
    act(() => state().setActiveModel('a.ifcx'));
    await settle();
    assert.deepEqual(tasks(), ['Cast'], 'another model was made active');

    reads(file, SAMPLE);
    act(() => button('Retry')!.click());
    await waitFor(() => isOpen('b.ifcx') && !state().loading && messages().join() === 'Refreshed 1 model', 'the file is loaded');
    await settle();
    assert.deepEqual(tasks(), ['Cast']);
    assert.equal(state().scheduleIsEdited, true);
    assert.equal(state().scheduleSourceModelId, 'b.ifcx');
    assert.equal(state().scheduleUndoStack.length, 1);
    act(() => state().setActiveModel('a.ifcx'));
    await settle();
    assert.deepEqual(tasks(), ['Cast'], 'and stays while its model is open (#14946)');
  });

  it('goes when the message is closed, and the panel shows the schedule of the other model', async () => {
    await refreshWithoutTheSecond();
    closeMessage(/Could not load again/);
    await settle();
    assert.deepEqual(tasks(), ['Excavate']);
    assert.equal(state().scheduleIsEdited, false);
    assert.equal(state().scheduleUndoStack.length, 0);
  });

  it('waits for Retry also when the last open model is removed', async () => {
    const file = await refreshWithoutTheSecond(0);
    act(() => { for (const id of [...state().models.keys()].filter(isOpen)) state().removeModel(id); });
    await settle();
    assert.deepEqual(tasks(), ['Cast']);

    reads(file, SAMPLE);
    act(() => button('Retry')!.click());
    await waitFor(() => isOpen('b.ifcx') && !state().loading, 'the file is loaded');
    await settle();
    assert.deepEqual(tasks(), ['Cast']);
    assert.equal(state().scheduleSourceModelId, 'b.ifcx');
  });

  /** A schedule that was only generated waits for its model, and the other one is active. */
  async function generatedWaits(): Promise<void> {
    await refreshWithoutTheSecond(0);
    act(() => { state().setActiveModel('a.ifcx'); useViewerStore.setState({ scheduleIsEdited: false }); });
    await settle();
    assert.deepEqual(tasks(), ['Cast']);
  }
  const press = async (label: string, within: ParentNode | null = document) => {
    const found = [...within?.querySelectorAll('button') ?? []].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === label);
    assert.ok(found, `"${label}" is offered`);
    act(() => found.click());
    await settle();
  };

  it('waits also when a schedule is generated for the other model, unless the person agrees', async () => {
    await generatedWaits();
    await press('Generate construction schedule');
    await press('Generate schedule', document.querySelector('[role="dialog"]'));
    assert.ok(document.querySelector('[role="alertdialog"]'), 'the person is asked');
    await press('Cancel', document.querySelector('[role="alertdialog"]'));
    assert.deepEqual(tasks(), ['Cast']);
    assert.equal(state().scheduleSourceModelId, 'b.ifcx');
  });

  it('waits also when a schedule is imported for the other model, unless the person agrees', async () => {
    await generatedWaits();
    const input = document.querySelector<HTMLInputElement>('input[accept=".xml,.csv,.txt"]');
    assert.ok(input);
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['Name,Start\nPainting,2026-01-05\n'], 'plan.csv')] });
    act(() => { input.dispatchEvent(new window.Event('change', { bubbles: true })); });
    await waitFor(() => /plan\.csv/.test(document.body.textContent ?? ''), 'the file was read');
    assert.match(document.body.textContent ?? '', /Importing "plan\.csv" will replace the current schedule/);
    assert.deepEqual(tasks(), ['Cast']);
    assert.equal(state().scheduleSourceModelId, 'b.ifcx');
  });

  it('highlights no element of another model while its own is not open', async () => {
    await refreshWithoutTheSecond();
    act(() => state().setSelectedTaskGlobalIds(['task']));
    await settle();
    assert.deepEqual([...state().selectedEntityIds], []);
  });

  it('highlights the elements of the selected task again when Retry brings its model back', async () => {
    const file = await refreshWithoutTheSecond();
    act(() => state().setSelectedTaskGlobalIds(['task']));
    await settle();
    reads(file, SAMPLE);
    act(() => button('Retry')!.click());
    await waitFor(() => isOpen('b.ifcx') && !state().loading && !isFederationRebuilding(), 'the file is loaded');
    await settle();
    assert.deepEqual([...state().selectedTaskGlobalIds], ['task']);
    assert.deepEqual([...state().selectedEntityIds], [state().models.get('b.ifcx')!.idOffset + 1]);
  });

  it('counts on its own, next to the other edits of its model', async () => {
    await openWithSchedule();
    editProperty('b.ifcx');
    save('b.ifcx', `${SAMPLE} `);
    await refresh();
    assert.match(document.body.textContent ?? '', /Refreshing discards 2 unexported changes/);
    await answer('Cancel');
  });

  it('is kept, with its undo history, when its file did not change', async () => {
    await openWithSchedule();

    await refresh();
    assert.deepEqual(messages(), ['Refreshed 2 models']);
    assert.deepEqual(tasks(), ['Cast']);
    assert.equal(state().scheduleIsEdited, true);
    assert.equal(state().scheduleSourceModelId, 'b.ifcx');
    assert.equal(state().scheduleUndoStack.length, 1);
    assert.equal(state().activeModelId, 'b.ifcx', 'the same model is active');
  });
});

describe('A model shown from an outdated cache entry (#14860)', () => {
  it('counts as changed: its contents are older than the file that was hashed', async () => {
    save('a.ifcx'); save('b.ifcx');
    await open(['a.ifcx', 'b.ifcx']);
    const supersession = watchLoadSupersession('any');
    installModelLoadCanceller('federated', () => {})(); // another load started, so the model is not read again
    await revalidateServedCache({ file: disk.get('a.ifcx')!, target: { kind: 'primary' }, modelId: 'a.ifcx', cacheKey: 'a', expectedHash: 'older contents',
      identity: Promise.resolve(state().models.get('a.ifcx')!.sourceContentHash), deleteEntry: async () => {}, supersession }, { reload: async () => {} });
    editProperty('a.ifcx');

    await refresh();
    assert.ok(button(DISCARD), 'the person is asked');
    await answer('Cancel');
    assert.deepEqual(edited(), ['a.ifcx']);
  });
});

describe('Refresh in a shared room (#14860)', () => {
  it('discarding edits changes nothing for the others', async () => {
    save('a.ifcx'); save('b.ifcx');
    await open(['a.ifcx', 'b.ifcx']);
    const doc = collab.createCollabDoc();
    const session: CollabSession = await collab.createCollabSession({ roomId: 'refresh', provider: 'memory', doc, user: { id: 'me', name: 'Me', color: '#123456' } });
    act(() => useViewerStore.setState({ editEnabled: true, collabSession: session, collabRoomId: 'refresh', collabRole: 'admin',
      collabRoomModels: new Map([['a.ifcx', roomSlotRef(0)], ['b.ifcx', roomSlotRef(1)]]) }));
    for (const slot of ['m0', 'm1']) doc.getMap('models').set(slot, { slotId: slot });
    const detach = attachRoomSpatialContextMirror(useViewerStore, session);
    try {
      act(() => { state().setGeorefField('a.ifcx', 'mapConversion', 'eastings', 5); });
      const shared = () => JSON.stringify(doc.getMap('models').toJSON());
      assert.match(shared(), /"eastings":5/, 'the others see the edit');
      editProperty('a.ifcx');
      save('a.ifcx', `${SAMPLE} `);
      const before = shared();
      let sent = 0;
      doc.on('update', () => { sent++; });

      await refresh();
      await answer(DISCARD);
      assert.equal(state().georefMutations.has('a.ifcx'), false, 'the edit is gone here');
      assert.equal(shared(), before);
      assert.equal(sent, 0, 'nothing was sent');

      act(() => { state().setGeorefField('b.ifcx', 'mapConversion', 'eastings', 7); });
      const file = disk.get('b.ifcx')!;
      const stop = useViewerStore.subscribe(({ models }) => { if (models.size === 0) { stop(); reads(file, null); } });
      await refresh();
      assert.equal(state().georefMutations.has('b.ifcx'), true, 'the edit waits for Retry');
      sent = 0;
      closeMessage(/Could not load again/);
      assert.equal(state().georefMutations.has('b.ifcx'), false, 'and goes with the message');
      assert.equal(sent, 0, 'nothing was sent then either');
    } finally { detach(); session.dispose(); doc.destroy(); }
  });
});

describe('When a model does not load again (#14860)', () => {
  /** Refresh, where the file of b with unsaved edits does not load. */
  async function refreshWithoutB(names: string[]): Promise<File> {
    for (const name of names) save(name);
    await open(names);
    editProperty('b.ifcx');
    const file = disk.get('b.ifcx')!;
    const stop = useViewerStore.subscribe(({ models }) => { if (models.size === 0) { stop(); reads(file, null); } });
    await refresh();
    return file;
  }

  for (const names of [['a.ifcx', 'b.ifcx'], ['a.ifcx', 'b.ifcx', 'c.ifcx']]) {
    it(`Refresh instead of Retry does not take its edits away, with ${names.length - 1} other model(s) open`, async () => {
      const file = await refreshWithoutB(names);
      const others = [...state().models.values()].map(({ ifcDataStore }) => ifcDataStore);
      await refresh();
      assert.deepEqual([...state().models.values()].map(({ ifcDataStore }) => ifcDataStore), others, 'nothing was loaded again');
      assert.match(messages().join(' '), /Use "Retry" in the message, or close that message/);
      assert.deepEqual(edited(), ['b.ifcx']);
      reads(file, SAMPLE);
      assert.ok(button('Retry'), 'Retry is still offered');
      act(() => button('Retry')!.click());
      await waitFor(() => isOpen('b.ifcx') && !state().loading, 'the file is loaded');
      assert.deepEqual(edited(), ['b.ifcx']);
      await refresh();
      assert.match(messages().join(' '), new RegExp(`Refreshed ${names.length} models`), 'and Refresh works again');
    });
  }

  /** Click Retry, and wait until it is done or asks. */
  async function clickRetry(): Promise<void> {
    const retry = button('Retry');
    assert.ok(retry, 'the message offers Retry');
    act(() => retry.click());
    await waitFor(() => !isFederationRebuilding() || button(DISCARD) !== undefined, 'Retry is done or asks');
  }

  it('Retry reads the file again, because the browser refuses one that was saved meanwhile', async () => {
    await refreshWithoutB(['a.ifcx', 'b.ifcx']);
    await clickRetry();
    assert.equal(isOpen('b.ifcx'), false, 'it still cannot be read');
    assert.deepEqual(edited(), ['b.ifcx']);

    save('b.ifcx');
    await clickRetry();
    assert.equal(button(DISCARD), undefined, 'the contents are the same, so there is no question');
    assert.ok(isOpen('b.ifcx'));
    assert.equal(messages().at(-1), 'Refreshed 1 model');
    assert.doesNotMatch(messages().join(' '), /Could not load again/);
    const { files } = await buildChangedArtifacts(state(), defaultBuildArtifactsDeps);
    assert.deepEqual(files.map(({ modelId }) => modelId), ['b.ifcx'], 'the edits can be exported');
  });

  it('Retry does not apply the edits to a file that has other contents now, and drops them only if the person agrees', async () => {
    await refreshWithoutB(['a.ifcx', 'b.ifcx']);
    save('b.ifcx', `${SAMPLE} `);
    await clickRetry();
    assert.match(document.body.textContent ?? '', /Changed on disk, or not comparable: "b\.ifcx"\. The 1 unexported change there cannot be brought back/);
    act(() => button('Cancel')!.click());
    await waitFor(() => !isFederationRebuilding(), 'Retry is done');
    assert.equal(isOpen('b.ifcx'), false);
    assert.deepEqual(edited(), ['b.ifcx'], 'the edits still wait');

    save('b.ifcx');
    await clickRetry();
    assert.ok(isOpen('b.ifcx'), 'with the earlier version back, the file is loaded');
    assert.deepEqual(edited(), ['b.ifcx']);
  });

  it('Retry loads a file with other contents without the edits when the person agrees', async () => {
    await refreshWithoutB(['a.ifcx', 'b.ifcx']);
    save('b.ifcx', `${SAMPLE} `);
    await clickRetry();
    assert.ok(button(DISCARD), 'the person is asked');
    act(() => button(DISCARD)!.click());
    await waitFor(() => !isFederationRebuilding(), 'Retry is done');
    assert.ok(isOpen('b.ifcx'));
    assert.deepEqual(edited(), []);
    assert.equal(state().undoStacks.get('b.ifcx')?.length ?? 0, 0, 'and no undo step names its elements');
    assert.equal(messages().at(-1), 'Refreshed 1 model');
    assert.doesNotMatch(messages().join(' '), /Could not load again/);
  });

  it('Retry keeps the edits when the file was saved again while the question was open', async () => {
    await refreshWithoutB(['a.ifcx', 'b.ifcx']);
    save('b.ifcx', `${SAMPLE} `);
    await clickRetry();
    assert.ok(button(DISCARD), 'the person is asked');
    reads(disk.get('b.ifcx')!, null);
    act(() => button(DISCARD)!.click());
    await waitFor(() => !isFederationRebuilding(), 'Retry is done');
    assert.equal(isOpen('b.ifcx'), false);
    assert.deepEqual(edited(), ['b.ifcx'], 'the edits still wait');
    assert.equal(state().undoStacks.get('b.ifcx')?.length, 1, 'with their undo history');

    save('b.ifcx');
    await clickRetry();
    assert.ok(isOpen('b.ifcx'), 'with the earlier version back, the file is loaded');
    assert.deepEqual(edited(), ['b.ifcx']);
  });

  it('Retry touches nothing when the session was replaced while the question was open', async () => {
    await refreshWithoutB(['a.ifcx', 'b.ifcx']);
    save('b.ifcx', `${SAMPLE} `);
    await clickRetry();
    assert.ok(button(DISCARD), 'the person is asked');
    act(() => {
      state().resetViewerState();
      state().clearAllModels();
      // Work of the new session under the same id. Registered as a whole: the store takes no edit for a model that is not open.
      const view = new MutablePropertyView(null, 'b.ifcx');
      view.setProperty(1, 'Pset_Refresh', 'FireRating', 'EI30');
      state().registerMutationView('b.ifcx', view);
    });
    assert.deepEqual(edited(), ['b.ifcx']);
    act(() => button(DISCARD)!.click());
    await waitFor(() => !isFederationRebuilding(), 'Retry is done');
    assert.deepEqual(edited(), ['b.ifcx'], 'the work of the new session stays');
    assert.deepEqual([...state().models.keys()], [], 'nothing is loaded into it');
    assert.equal(button('Retry'), undefined, 'and nothing is offered in it');
  });

  it('closing the message gives the edits up, and Retry on the error card with them', async () => {
    await refreshWithoutB(['a.ifcx', 'b.ifcx']);
    act(() => useViewerStore.setState({ georefMutations: new Map([['b.ifcx', { mapConversion: { eastings: 5 } }]]) }));
    assert.ok(state().lastLoadRetry, 'the error card offers Retry');
    closeMessage(/Closing this message discards them/);
    assert.deepEqual(edited(), []);
    assert.equal(state().mutationViews.has('b.ifcx'), false);
    assert.equal(state().georefMutations.has('b.ifcx'), false);
    assert.equal(state().undoStacks.get('b.ifcx')?.length ?? 0, 0);
    assert.equal(state().lastLoadRetry, null, 'nothing is left to bring back');
  });

  it('later errors do not push the offer off the screen', async () => {
    await refreshWithoutB(['a.ifcx', 'b.ifcx']);
    const { toast } = await import('@/components/ui/toast');
    act(() => { for (const error of ['one', 'two', 'three', 'four']) toast.error(error); });
    assert.ok(button('Retry'), 'Retry is still offered');
    assert.deepEqual(messages().slice(1), ['three', 'four']);
    assert.deepEqual(edited(), ['b.ifcx']);
  });

  it('opening another file ends the offer, and nothing is loaded into its session', async () => {
    const file = await refreshWithoutB(['a.ifcx', 'b.ifcx']);
    act(() => useViewerStore.setState({ georefMutations: new Map([['b.ifcx', { mapConversion: { eastings: 5 } }]]) }));
    const retry = state().lastLoadRetry;
    assert.ok(retry, 'the error card offers Retry');
    reads(file, SAMPLE);
    save('c.ifcx');
    await act(async () => { await loadFile(disk.get('c.ifcx')!, { kind: 'primary', modelId: 'c.ifcx' }, { sourceHandle: handle('c.ifcx') }); });
    await waitFor(() => state().models.get('c.ifcx')?.sourceContentHash !== undefined, 'the other file is open');
    assert.equal(button('Retry'), undefined, 'the offer is gone');

    await act(async () => { retry(); });
    await waitFor(() => !state().loading, 'nothing is loading');
    assert.deepEqual([...state().models.keys()], ['c.ifcx']);
    await refresh();
    assert.ok(messages().includes('Refreshed "c.ifcx"'), 'Refresh is not held up by the other session');
  });

  it('opening another file and leaving the page ask about its edits first (#14927)', async () => {
    const leavingAsks = () => !window.dispatchEvent(new window.Event('beforeunload', { cancelable: true }));
    const openOther = async (choice: string) => {
      act(() => { window.dispatchEvent(new CustomEvent('ifc-lite:load-file', { detail: disk.get('c.ifcx') })); });
      const question = () => document.querySelector('[role="alertdialog"]');
      await waitFor(() => question() !== null || state().models.has('a.ifcx') === false, 'something happens');
      assert.match(question()?.textContent ?? 'no question', /1 change has not been exported/);
      act(() => button(choice)!.click());
      await settle();
    };
    await refreshWithoutB(['a.ifcx', 'b.ifcx']);
    save('c.ifcx');
    assert.equal(leavingAsks(), true, 'the browser asks');

    await openOther('Cancel');
    assert.deepEqual([...state().models.keys()].filter(isOpen), ['a.ifcx']);
    assert.deepEqual(edited(), ['b.ifcx']);
    assert.ok(button('Retry'), 'Retry is still offered');

    await openOther('Load and discard changes');
    await waitFor(() => !state().loading && [...state().models.values()].some(({ name }) => name === 'c.ifcx'), 'the other file is open');
    assert.equal(button('Retry'), undefined);
    assert.equal(leavingAsks(), false, 'nothing is left to lose');
  });

  it('Refresh works again when the message was closed, and nothing waits for a Retry that is not offered', async () => {
    await refreshWithoutB(['a.ifcx', 'b.ifcx']);
    const { modelsAwaitingRefreshRetry } = await import('@/lib/refresh-retry');
    assert.deepEqual(modelsAwaitingRefreshRetry(), ['b.ifcx']);
    act(() => { for (const { id } of getToasts()) dismiss(id); });
    save('a.ifcx', SAMPLE.slice(0, SAMPLE.length / 2));
    await refresh();
    assert.match(messages().join(' '), /Could not load again: "a\.ifcx"/, 'a message without Retry');
    assert.deepEqual(modelsAwaitingRefreshRetry(), []);
  });

  it('Retry on the error card does not discard an edit made in the model that was opened again instead', async () => {
    save('a.ifcx');
    await open(['a.ifcx']);
    save('a.ifcx', SAMPLE.slice(0, SAMPLE.length / 2));
    await refresh();
    // Opening the old model again clears the error card for a moment.
    await waitFor(() => isOpen('a.ifcx') && !state().loading && state().lastLoadRetry !== null, 'the model that was open is back, and the error card');
    const retry = state().lastLoadRetry;
    assert.ok(retry, 'the error card offers Retry');
    editProperty('a.ifcx');
    reads(disk.get('a.ifcx')!, SAMPLE);
    act(() => retry());
    await waitFor(() => !state().loading && (!isOpen('a.ifcx') || /nothing was replaced/.test(state().error ?? '')), 'Retry is done');
    assert.deepEqual(edited(), ['a.ifcx']);
    assert.ok(isOpen('a.ifcx'));
  });

  it('Retry in the message loads an unchanged file under its id, so its edits are back', async () => {
    const file = await refreshWithoutB(['a.ifcx', 'b.ifcx']);
    assert.equal(isOpen('b.ifcx'), false);
    assert.match(messages().join(' '), /Refreshed 1 model(?!s)/);
    assert.match(messages().join(' '), /Could not load again: "b\.ifcx".*Opening the files again does not\. Closing this message discards them/);
    assert.deepEqual(edited(), ['b.ifcx']);

    reads(file, SAMPLE);
    const retry = button('Retry');
    assert.ok(retry, 'the message offers Retry');
    act(() => retry.click());
    await waitFor(() => isOpen('b.ifcx') && !state().loading, 'the file is loaded');
    assert.deepEqual([...state().models.keys()], ['a.ifcx', 'b.ifcx']);
    const { files } = await buildChangedArtifacts(state(), defaultBuildArtifactsDeps);
    assert.deepEqual(files.map(({ modelId }) => modelId), ['b.ifcx'], 'the edits can be exported');
  });

  it('so does Retry on the error card, and the message goes', async () => {
    const file = await refreshWithoutB(['a.ifcx', 'b.ifcx']);
    const retry = state().lastLoadRetry;
    assert.ok(retry, 'the error card offers Retry');
    reads(file, SAMPLE);
    act(() => retry());
    await waitFor(() => isOpen('b.ifcx') && !state().loading && messages().join() === 'Refreshed 1 model', 'the file is loaded');
    assert.deepEqual(edited(), ['b.ifcx']);
  });
});
