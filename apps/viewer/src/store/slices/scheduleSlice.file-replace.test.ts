/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A session without a registered model has no id to name the owner of the
 * schedule, so the schedule has to leave together with its file. It used to
 * stay: exporting the next file wrote the edited tasks of the first one into
 * it, or deleted the schedule the next file came with.
 */

import '@/test/setup-dom.js';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { EMPTY_SOURCE_BYTES, IfcParser, extractScheduleOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { collectChangedModels } from '@/lib/export/model-changes.js';
import { spliceScheduleIntoExport } from '@/sdk/adapters/export-schedule-splice.js';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';

const original = useViewerStore.getState();
const TASK = '0GUID00000000000000021';
const state = () => useViewerStore.getState();
const taskNames = () => state().scheduleData?.tasks.map((task) => task.name);

afterEach(() => useViewerStore.setState(original, true));

const step = (task: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0GUID00000000000000001',$,'P',$,$,$,$,$,$);
#21=IFCTASK('${TASK}',$,'${task}',$,$,'T1',$,$,$,.F.,$,$,.CONSTRUCTION.);
#22=IFCWORKSCHEDULE('0GUID00000000000000022',$,'Plan',$,$,$,'2024-01-01T00:00:00',$,$,$,$,'2024-01-01T00:00:00',$,.PLANNED.);
#23=IFCRELASSIGNSTOCONTROL('0GUID00000000000000023',$,$,$,(#21),$,#22);
ENDSEC;
END-ISO-10303-21;`;

const parse = (text: string): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);

/** A session whose only file has no registered model, with its schedule loaded; a store without bytes names the parsed one. */
function openUnregistered(ifcDataStore: IfcDataStore, parsed = ifcDataStore): void {
  useViewerStore.setState({ models: new Map(), activeModelId: null, ifcDataStore });
  state().setScheduleData(extractScheduleOnDemand(parsed));
  assert.deepEqual(taskNames(), ['Pour']);
}
const model = (id: string, ifcDataStore: IfcDataStore) => ({ ...fixtureModel(id), ifcDataStore });

const edits = {
  'an edited': () => state().updateTask(TASK, { name: 'Pour in two lifts' }),
  'an emptied': () => state().deleteTask(TASK),
  'a generated': () => state().commitGeneratedSchedule({
    ...state().scheduleData!, tasks: state().scheduleData!.tasks.map((task) => ({ ...task, expressId: 0, name: 'Generated' })),
  }, '__legacy__'),
};
/** Every way another file can become the open one. */
const replacements: Record<string, (next: IfcDataStore) => void> = {
  'put in its place': (next) => state().setIfcDataStore(null, next),
  'opened after a reset': (next) => { state().resetViewerState(); state().setIfcDataStore(null, next); },
  'opened after all models were cleared': (next) => { state().clearAllModels(); state().setIfcDataStore(null, next); },
  'added as the first model': (next) => state().addModel(model('b', next)),
  'upserted as the first model': (next) => state().upsertModel(model('b', next)),
  'added after all models were cleared': (next) => { state().clearAllModels(); state().addModel(model('b', next)); },
};

function assertNoSchedule(): void {
  const { scheduleData, scheduleSourceModelId, scheduleIsEdited, scheduleUndoStack, scheduleRedoStack, scheduleTransaction } = state();
  assert.deepEqual(
    { scheduleData, scheduleSourceModelId, scheduleIsEdited, scheduleUndoStack, scheduleRedoStack, active: scheduleTransaction.active },
    { scheduleData: null, scheduleSourceModelId: null, scheduleIsEdited: false, scheduleUndoStack: [], scheduleRedoStack: [], active: false },
  );
}

/** The text of a file as an export of `id` writes it. */
function exported(id: string, content: string, store: IfcDataStore): string {
  const { scheduleData, scheduleIsEdited, scheduleSourceModelId, models } = state();
  return spliceScheduleIntoExport({ content }, id, store,
    { scheduleData, scheduleIsEdited, scheduleSourceModelId, loadedModelCount: models.size }, 'IFC4').content as string;
}

describe('schedule of a file without a registered model', () => {
  for (const [kind, edit] of Object.entries(edits)) {
    for (const [how, replace] of Object.entries(replacements)) {
      it(`does not take ${kind} schedule into the next file ${how}`, async () => {
        const next = step('Excavate');
        const [first, second] = await Promise.all([parse(step('Pour')), parse(next)]);
        openUnregistered(first);
        edit();
        assert.equal(collectChangedModels(state()).models.length, 1, 'the change is pending in its own file');
        const before = state().mutationVersion;

        replace(second);

        assertNoSchedule();
        assert.deepEqual(collectChangedModels(state()).models, [], 'the next file has no changes');
        assert.deepEqual([...state().dirtyModels], [], 'nothing counts as unsaved');
        assert.equal(state().hasChanges('__legacy__'), false);
        assert.ok(state().mutationVersion > before, 'readers of the unsaved changes look again');
        assert.equal(exported(state().activeModelId ?? '__legacy__', next, second), next, 'the next file keeps its own schedule');
        state().undoScheduleEdit();
        assert.equal(taskNames(), undefined, 'undo does not bring the first schedule back');
        state().redoScheduleEdit();
        assert.equal(taskNames(), undefined, 'nor does redo');
      });
    }
  }

  for (const [how, leave] of Object.entries({
    'a reset': () => state().resetViewerState(),
    'clearing all models': () => state().clearAllModels(),
  })) {
    it(`leaves no redo history after ${how}`, async () => {
      openUnregistered(await parse(step('Pour')));
      state().updateTask(TASK, { name: 'One' });
      state().updateTask(TASK, { name: 'Two' });
      state().undoScheduleEdit();
      assert.equal(state().scheduleUndoStack.length, 1);
      assert.equal(state().scheduleRedoStack.length, 1);
      leave();
      assertNoSchedule();
    });

    it(`leaves no open transaction and no animation after ${how}`, async () => {
      openUnregistered(await parse(step('Pour')));
      state().playSchedule();
      state().beginScheduleTransaction('Drag');
      assert.equal(state().scheduleTransaction.active, true);
      leave();
      assertNoSchedule();
      const { animationEnabled, playbackIsPlaying, playbackTime } = state();
      assert.deepEqual({ animationEnabled, playbackIsPlaying, playbackTime }, { animationEnabled: false, playbackIsPlaying: false, playbackTime: 0 });
    });
  }

  it('keeps the unsaved mark of another change in the same session', async () => {
    const [first, second] = await Promise.all([parse(step('Pour')), parse(step('Excavate'))]);
    openUnregistered(first);
    state().registerMutationView('__legacy__', new MutablePropertyView(first.properties, '__legacy__'));
    state().setProperty('__legacy__', 21, 'Pset_Test', 'Note', 'x');
    edits['a generated']();
    state().setIfcDataStore(null, second);
    assertNoSchedule();
    assert.equal(state().hasChanges('__legacy__'), true);
  });

  it('drops the unsaved mark when there is only a view without a change', async () => {
    const [first, second] = await Promise.all([parse(step('Pour')), parse(step('Excavate'))]);
    openUnregistered(first);
    state().registerMutationView('__legacy__', new MutablePropertyView(first.properties, '__legacy__'));
    edits['a generated']();
    assert.equal(state().hasChanges('__legacy__'), true);
    state().setIfcDataStore(null, second);
    assert.ok(state().mutationViews.has('__legacy__'), 'the view is still there');
    assert.equal(state().hasChanges('__legacy__'), false);
  });

  it('keeps an edit when the same bytes are read more fully', async () => {
    const first = await parse(step('Pour'));
    openUnregistered(first);
    edits['an edited']();
    state().setIfcDataStore(null, { ...first });
    assert.deepEqual(taskNames(), ['Pour in two lifts']);
    assert.equal(state().scheduleUndoStack.length, 1);
  });

  it('tells two files without bytes apart, although they share the empty source', async () => {
    const [first, second] = await Promise.all([parse(step('Pour')), parse(step('Excavate'))]);
    openUnregistered({ ...first, source: EMPTY_SOURCE_BYTES }, first);
    edits['an edited']();
    state().setIfcDataStore(null, { ...second, source: EMPTY_SOURCE_BYTES });
    assertNoSchedule();
  });

  for (const action of ['addModel', 'upsertModel'] as const) {
    for (const bytes of ['with', 'without']) {
      for (const kind of ['an edited', 'a generated'] as const) {
        it(`${action} keeps ${kind} schedule when it registers the same file, ${bytes} bytes`, async () => {
          const text = step('Pour');
          const parsed = await parse(text);
          const file = bytes === 'with' ? parsed : { ...parsed, source: EMPTY_SOURCE_BYTES };
          openUnregistered(file, parsed);
          edits[kind]();
          const names = taskNames();
          const history = state().scheduleUndoStack.length;

          state()[action](model('a', file));

          assert.deepEqual(taskNames(), names);
          assert.equal(state().scheduleUndoStack.length, history);
          assert.deepEqual(collectChangedModels(state()).models.map(({ id }) => id), ['a'], 'the edits now belong to the model');
          assert.deepEqual([...state().dirtyModels], ['a']);
          assert.ok(exported('a', text, file).includes(names![0]!));
        });
      }
    }
  }
});

describe('schedule of a registered model', () => {
  it('stays when the data of the model is read again', async () => {
    const [first, again] = await Promise.all([parse(step('Pour')), parse(step('Pour'))]);
    useViewerStore.setState({ ...fixtureModels(model('a', first)), activeModelId: 'a', ifcDataStore: first });
    state().setScheduleData(extractScheduleOnDemand(first));
    edits['an edited']();
    state().setIfcDataStore('a', again);
    assert.deepEqual(taskNames(), ['Pour in two lifts']);
  });

  it('waits for its model after all models are cleared, and does not go into another file', async () => {
    const own = step('Pour'), other = step('Excavate');
    const [first, second, again] = await Promise.all([parse(own), parse(other), parse(own)]);
    useViewerStore.setState({ ...fixtureModels(model('a', first)), activeModelId: 'a', ifcDataStore: first });
    state().setScheduleData(extractScheduleOnDemand(first));
    edits['an edited']();

    // A realignment clears all models and loads them again under their ids, in any order.
    state().clearAllModels();
    state().addModel(model('b', second));
    assert.deepEqual(collectChangedModels(state()).models, []);
    assert.equal(exported('b', other, second), other);

    state().addModel(model('a', again));
    assert.deepEqual(collectChangedModels(state()).models.map(({ id }) => id), ['a']);
    assert.ok(exported('a', own, again).includes('Pour in two lifts'));
    assert.equal(exported('b', other, second), other);

    // Opening a file resets the session first.
    state().resetViewerState();
    assertNoSchedule();
  });

  it('does not go into a file without a registered model either', async () => {
    const other = step('Excavate');
    const [first, second] = await Promise.all([parse(step('Pour')), parse(other)]);
    useViewerStore.setState({ ...fixtureModels(model('a', first)), activeModelId: 'a', ifcDataStore: first });
    state().setScheduleData(extractScheduleOnDemand(first));
    edits['an edited']();
    state().clearAllModels();
    state().setIfcDataStore(null, second);
    assert.deepEqual(collectChangedModels(state()).models, []);
    assert.equal(exported('__legacy__', other, second), other);
  });
});
