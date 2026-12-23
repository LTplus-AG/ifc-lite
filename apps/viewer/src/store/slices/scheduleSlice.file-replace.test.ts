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

const edits = {
  'an edited': () => state().updateTask(TASK, { name: 'Pour in two lifts' }),
  'an emptied': () => state().deleteTask(TASK),
  'a generated': () => state().commitGeneratedSchedule({
    ...state().scheduleData!, tasks: state().scheduleData!.tasks.map((task) => ({ ...task, expressId: 0, name: 'Generated' })),
  }, '__legacy__'),
};
const replacements = {
  'put in its place': () => {},
  'opened after a reset': () => state().resetViewerState(),
};

describe('schedule of a file without a registered model', () => {
  for (const [kind, edit] of Object.entries(edits)) {
    for (const [how, prepare] of Object.entries(replacements)) {
      it(`does not take ${kind} schedule into the next file ${how}`, async () => {
        const next = step('Excavate');
        const [first, second] = await Promise.all([parse(step('Pour')), parse(next)]);
        useViewerStore.setState({ models: new Map(), activeModelId: null, ifcDataStore: first });
        state().setScheduleData(extractScheduleOnDemand(first));
        edit();
        assert.equal(collectChangedModels(state()).models.length, 1, 'the change is pending in its own file');

        prepare();
        state().setIfcDataStore(second);

        assert.deepEqual(collectChangedModels(state()).models, [], 'the next file has no changes');
        const { scheduleData, scheduleIsEdited, scheduleSourceModelId } = state();
        const exported = spliceScheduleIntoExport({ content: next }, '__legacy__', second,
          { scheduleData, scheduleIsEdited, scheduleSourceModelId: scheduleSourceModelId ?? null, loadedModelCount: 0 });
        assert.equal(exported.content, next, 'the next file is written with its own schedule');
        state().undoScheduleEdit();
        state().redoScheduleEdit();
        assert.equal(taskNames(), undefined, 'undo does not bring the first schedule back');
      });
    }
  }

  it('keeps an edit when the same bytes are read more fully', async () => {
    const first = await parse(step('Pour'));
    useViewerStore.setState({ models: new Map(), activeModelId: null, ifcDataStore: first });
    state().setScheduleData(extractScheduleOnDemand(first));
    edits['an edited']();
    state().setIfcDataStore({ ...first });
    assert.deepEqual(taskNames(), ['Pour in two lifts']);
    assert.equal(state().scheduleUndoStack.length, 1);
  });

  it('tells two files without bytes apart, although they share the empty source', async () => {
    const [first, second] = await Promise.all([parse(step('Pour')), parse(step('Excavate'))]);
    useViewerStore.setState({ models: new Map(), activeModelId: null, ifcDataStore: { ...first, source: EMPTY_SOURCE_BYTES } });
    state().setScheduleData(extractScheduleOnDemand(first));
    edits['an edited']();
    state().setIfcDataStore({ ...second, source: EMPTY_SOURCE_BYTES });
    assert.equal(taskNames(), undefined);
    assert.equal(state().scheduleIsEdited, false);
  });

  it('keeps the edits of a registered model when its data is read again', async () => {
    const [first, again] = await Promise.all([parse(step('Pour')), parse(step('Pour'))]);
    useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('a'), ifcDataStore: first }), activeModelId: 'a', ifcDataStore: first });
    state().setScheduleData(extractScheduleOnDemand(first));
    edits['an edited']();
    state().setIfcDataStore(again);
    assert.deepEqual(taskNames(), ['Pour in two lifts']);
  });
});
