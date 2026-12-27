/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Schedule changes that cannot be written are left out of the export with one
 * message, while the schedule of the source file and all other edits stay.
 */
import '@/test/setup-dom.js';
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser, extractScheduleOnDemand, type IfcDataStore, type ScheduleExtraction } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import { createEffectiveRecordOverlay } from '@ifc-lite/sdk';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { exportModelStep } from '@/lib/export/model-step-export';
import { defaultBuildArtifactsDeps, exportChangedModelToStep } from '@/lib/export/changed-model-export';
import { buildChangedArtifacts } from '@/lib/export/changed-artifacts';
import type { ChangesExportState } from '@/lib/export/model-changes';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import type { ExportScheduleState } from './export-schedule-splice.js';
import { createExportAdapter } from './export-adapter.js';

type Schema = 'IFC2X3' | 'IFC4' | 'IFC4X3';

const step = (schema: Schema, records: string): string => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${records}
ENDSEC;
END-ISO-10303-21;`;

const PROJECT = `#1=IFCPROJECT('0GUID00000000000000001',#2,'P',$,$,$,$,$,$);
#2=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,1);
#3=IFCPERSONANDORGANIZATION(#5,#6,$);
#4=IFCAPPLICATION(#6,'1','A','a');
#5=IFCPERSON($,'x',$,$,$,$,$,$);
#6=IFCORGANIZATION($,'o',$,$,$);`;

const SCHEDULE = `#10=IFCCALENDARDATE(8,1,2024);
#11=IFCLOCALTIME(8,0,0.,$,$);
#12=IFCDATEANDTIME(#10,#11);
#21=IFCTASK('0GUID00000000000000021',#2,'Pour',$,$,'T1','STARTED','Pump',.F.,5);
#22=IFCWORKSCHEDULE('0GUID00000000000000022',#2,'Plan',$,$,'S1',#12,$,$,$,$,#12,$,.PLANNED.,$);
#25=IFCSCHEDULETIMECONTROL('0GUID00000000000000025',#2,$,$,$,$,$,$,#12,$,$,$,$,345600.,$,$,$,$,.F.,$,$,$,$);
#26=IFCRELASSIGNSTASKS('0GUID00000000000000026',#2,$,$,(#21),$,#22,#25);`;

const WITH_SCHEDULE = step('IFC2X3', `${PROJECT}\n${SCHEDULE}`);

const NEW_SCHEDULE: ScheduleExtraction = {
  hasSchedule: true, workSchedules: [], sequences: [], workCalendars: [],
  tasks: [{
    expressId: 0, globalId: '0GEN000000000000000001', name: 'Generated', isMilestone: false, childGlobalIds: [],
    productExpressIds: [], productGlobalIds: [], controllingScheduleGlobalIds: [],
    taskTime: { scheduleStart: '2024-01-01T08:00:00', scheduleFinish: '2024-01-02T08:00:00' },
  }],
};

const REASON = 'Schedule changes are not exported, because a schedule cannot be written to an IFC2X3 file.';
const NOT_IN_IFC2X3 = `${REASON} Everything else is exported.`;
const DATES_LOST = 'Schedule changes are not exported, because the dates of the IFC2X3 schedule would be lost. Everything else is exported.';

const parse = (text: string): Promise<IfcDataStore> =>
  new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer, { disableWorkerScan: true });

const asText = (content: string | Uint8Array): string =>
  typeof content === 'string' ? content : new TextDecoder().decode(content);

/** Every message as often as it was raised: equal ones are merged and counted. */
const messages = (): string[] => getToasts().flatMap((toast) => Array<string>(toast.count).fill(toast.message));
const clearMessages = (): void => getToasts().forEach((toast) => dismiss(toast.id));

const scheduleRecords = (text: string): string[] =>
  text.split('\n').filter((line) => /IFC(TASK|WORK|SCHEDULE|REL|CALENDARDATE|DATEANDTIME|LOCALTIME)/.test(line));

/** The store with one edit that is not about the schedule: the project gets a new name. */
async function editedModel(text: string) {
  const dataStore = await parse(text);
  const mutationView = new MutablePropertyView(null, 'm');
  mutationView.setAttribute(1, 'Name', 'Renamed', 'P');
  return { dataStore, mutationView };
}

function editedSchedule(dataStore: IfcDataStore) {
  const scheduleData = extractScheduleOnDemand(dataStore);
  scheduleData.tasks[0].name = 'Edited';
  return { scheduleData, scheduleIsEdited: true, scheduleSourceModelId: 'm' };
}

const newSchedule = { scheduleData: NEW_SCHEDULE, scheduleIsEdited: false, scheduleSourceModelId: 'm' };

describe('schedule changes that cannot be exported', () => {
  beforeEach(clearMessages);

  it('leaves an edited schedule out of an IFC2X3 file and writes the other edits', async () => {
    const model = await editedModel(WITH_SCHEDULE);
    const result = await exportModelStep({ modelId: 'm', ...model, options: { schema: 'IFC2X3' }, scheduleState: editedSchedule(model.dataStore) });
    const text = asText(result.content);
    assert.deepEqual(scheduleRecords(text), SCHEDULE.split('\n'), 'the schedule of the source file is unchanged');
    assert.match(text, /IFCPROJECT\([^\n]*'Renamed'/, 'the other edit is in the file');
    assert.deepEqual(messages(), [NOT_IN_IFC2X3]);
  });

  it('leaves a new schedule out of an IFC2X3 file and writes the other edits', async () => {
    for (const source of [step('IFC2X3', PROJECT), WITH_SCHEDULE, step('IFC4', PROJECT)]) {
      clearMessages();
      const model = await editedModel(source);
      const result = await exportModelStep({ modelId: 'm', ...model, options: { schema: 'IFC2X3' }, scheduleState: newSchedule });
      const text = asText(result.content);
      assert.doesNotMatch(text, /Generated/);
      assert.deepEqual(scheduleRecords(text), source === WITH_SCHEDULE ? SCHEDULE.split('\n') : []);
      assert.match(text, /IFCPROJECT\([^\n]*'Renamed'/, 'the other edit is in the file');
      assert.deepEqual(messages(), [NOT_IN_IFC2X3]);
    }
  });

  it('leaves the edited schedule of an IFC2X3 file out of later versions, as if it had no edits', async () => {
    for (const schema of ['IFC4', 'IFC4X3'] as const) {
      clearMessages();
      const model = await editedModel(WITH_SCHEDULE);
      const input = { modelId: 'm', ...model, options: { schema } };
      const plain = asText((await exportModelStep({ ...input, scheduleState: null })).content);
      const text = asText((await exportModelStep({ ...input, scheduleState: editedSchedule(model.dataStore) })).content);
      assert.deepEqual(scheduleRecords(text), scheduleRecords(plain));
      assert.doesNotMatch(text, /'Edited'/);
      assert.match(text, /IFCPROJECT\([^\n]*'Renamed'/, 'the other edit is in the file');
      assert.deepEqual(messages(), [DATES_LOST]);
    }
  });

  it('still writes a new schedule of an IFC2X3 model to IFC4', async () => {
    const model = await editedModel(step('IFC2X3', PROJECT));
    const result = await exportModelStep({ modelId: 'm', ...model, options: { schema: 'IFC4' }, scheduleState: newSchedule });
    assert.match(asText(result.content), /IFCTASK\([^\n]*'Generated'/);
    assert.equal(result.scheduleRefused, undefined);
    assert.deepEqual(messages(), []);
  });

  it('says nothing when the schedule of an IFC2X3 file has no changes', async () => {
    const dataStore = await parse(WITH_SCHEDULE);
    const scheduleState = { scheduleData: extractScheduleOnDemand(dataStore), scheduleIsEdited: false, scheduleSourceModelId: 'm' };
    const result = await exportModelStep({ modelId: 'm', dataStore, options: { schema: 'IFC2X3' }, scheduleState });
    assert.deepEqual(scheduleRecords(asText(result.content)), SCHEDULE.split('\n'));
    assert.deepEqual(messages(), []);
  });

  it('leaves the schedule out when one changed model is exported or uploaded', async () => {
    const model = await editedModel(WITH_SCHEDULE);
    const file = await exportChangedModelToStep('m', model.dataStore, model.mutationView, { schema: 'IFC2X3', scheduleState: editedSchedule(model.dataStore), description: '' });
    assert.deepEqual(scheduleRecords(asText(file.content)), SCHEDULE.split('\n'));
    assert.match(asText(file.content), /'Renamed'/);
    assert.deepEqual(messages(), [NOT_IN_IFC2X3]);
  });

  it('finds the version in a header that also has ENDSEC; in a text or spaces around the name', async () => {
    const quoted = WITH_SCHEDULE.replace("FILE_NAME('','',(''),(''),", "FILE_NAME('','',('Example ENDSEC; Company'),(''),");
    const named = WITH_SCHEDULE.replace("FILE_NAME('','',(''),(''),", "FILE_NAME('','',('FILE_SCHEMA((''IFC4''))'),(''),");
    const spaced = WITH_SCHEDULE.replace("(('IFC2X3'))", "(( ' IFC2X3 ' ))");
    for (const source of [quoted, named, spaced]) {
      assert.notEqual(source, WITH_SCHEDULE);
      clearMessages();
      const model = await editedModel(source);
      assert.equal(model.dataStore.schemaVersion, 'IFC2X3');
      const result = await changes(model);
      assert.deepEqual(scheduleRecords(asText(result.files[0].content)), SCHEDULE.split('\n'));
      assert.deepEqual([result.scheduleSpliced, result.scheduleRefused], [false, REASON]);
      assert.deepEqual(messages(), [NOT_IN_IFC2X3]);
    }
  });

  it('goes by the version it writes, also when the header is too long to read the version from', async () => {
    // The parser reads 256 KiB of a header. A file whose version stands behind that is opened as IFC4.
    // Opening it that way is a known fault that loses the dates of its tasks, not correct behaviour.
    const long = WITH_SCHEDULE.replace("FILE_DESCRIPTION((''),", `FILE_DESCRIPTION(('${'x'.repeat(262_144)}'),`);
    const model = await editedModel(long);
    assert.equal(model.dataStore.schemaVersion, 'IFC4');
    for (const [schema, refused] of [['IFC2X3', 'notices.export.scheduleNotInIfc2x3'], ['IFC4', undefined]] as const) {
      const result = await exportModelStep({ modelId: 'm', ...model, options: { schema }, scheduleState: editedSchedule(model.dataStore) });
      const content = asText(result.content);
      assert.equal(content.includes(`FILE_SCHEMA(('${schema}'))`), true, schema);
      assert.equal(result.scheduleRefused, refused, schema);
      assert.equal(/=IFCTASK\([^\n]*'Edited'/.test(content), refused === undefined, schema);
    }
  });

  it('has nothing to export after the only new task is deleted again', async () => {
    const empty: ExportScheduleState = { scheduleData: { ...NEW_SCHEDULE, hasSchedule: false, tasks: [] }, scheduleIsEdited: true, scheduleSourceModelId: 'm' };
    // A work schedule without tasks in the file is not something the person deleted either.
    const plan = `${PROJECT}\n#22=IFCWORKSCHEDULE('0GUID00000000000000022',#2,'Plan',$,$,'S1','2024-01-01T08:00:00',$,$,$,$,'2024-01-01T08:00:00',$,.PLANNED.);`;
    for (const source of [step('IFC2X3', PROJECT), step('IFC4', PROJECT), step('IFC4', plan)]) {
      const alone = await changes({ dataStore: await parse(source) }, empty);
      assert.deepEqual([alone.files, alone.skipped, alone.scheduleSpliced, alone.scheduleRefused], [[], [], false, null]);
      const model = await editedModel(source);
      const result = await changes(model, empty);
      assert.equal(result.files[0].changeCount, 1);
      assert.deepEqual([result.scheduleSpliced, result.scheduleRefused], [false, null]);
      const single = await exportModelStep({ modelId: 'm', ...model, options: { schema: model.dataStore.schemaVersion as Schema }, scheduleState: empty });
      assert.equal(asText(single.content).includes('IFCWORKSCHEDULE'), source.includes('IFCWORKSCHEDULE'));
      assert.deepEqual(messages(), []);
    }
  });

  it('never deletes the schedule of another model for an emptied schedule without an owner', async () => {
    const task = "#21=IFCTASK('0GUID00000000000000021',$,'Pour',$,$,'T1',$,$,$,.F.,$,$,.CONSTRUCTION.);";
    const stores = new Map([['a', await parse(step('IFC4', PROJECT))], ['b', await parse(step('IFC4', `${PROJECT}\n${task}`))]]);
    const view = new MutablePropertyView(null, 'b');
    view.setAttribute(1, 'Name', 'Renamed', 'P');
    for (const ids of [['a', 'b'], ['b', 'a'], ['b']]) {
      for (const views of [new Map(), new Map([['b', view]])]) {
        const result = await buildChangedArtifacts({
          models: new Map(ids.map((id) => [id, { ...fixtureModel(id), ifcDataStore: stores.get(id)!, schemaVersion: 'IFC4' as const }])),
          ifcDataStore: null, geometryResult: null, georefMutations: new Map(), mutationViews: views,
          scheduleData: { ...NEW_SCHEDULE, hasSchedule: false, tasks: [] }, scheduleIsEdited: true, scheduleSourceModelId: null,
          collabRoomId: null, collabRoomModels: new Map(),
        }, { ...defaultBuildArtifactsDeps, resolveStepDataStore: async (id) => stores.get(id)! });
        assert.deepEqual(result.files.map((file) => [file.modelId, file.changeCount, asText(file.content).includes(task)]), views.size ? [['b', 1, true]] : []);
        assert.deepEqual([result.scheduleTargetModelId, result.scheduleSpliced], [null, false]);
      }
    }
  });

  it('still removes the tasks of the file when the person deleted them', async () => {
    const task = "#21=IFCTASK('0GUID00000000000000021',$,'Pour',$,$,'T1',$,$,$,.F.,$,$,.CONSTRUCTION.);";
    const deleted: ExportScheduleState = { scheduleData: { ...NEW_SCHEDULE, hasSchedule: false, tasks: [] }, scheduleIsEdited: true, scheduleSourceModelId: 'm' };
    const result = await changes({ dataStore: await parse(step('IFC4', `${PROJECT}\n${task}`)) }, deleted);
    assert.doesNotMatch(asText(result.files[0].content), /IFCTASK/);
    assert.deepEqual([result.scheduleSpliced, result.scheduleRefused], [true, null]);
    const refused = await changes({ dataStore: await parse(WITH_SCHEDULE) }, deleted);
    assert.deepEqual([refused.files, refused.scheduleRefused], [[], REASON]);
  });

  it('removes tasks that a script added when the person deleted them', async () => {
    const dataStore = await parse(step('IFC4', PROJECT));
    const mutationView = new MutablePropertyView(null, 'm');
    new StoreEditor(dataStore, mutationView).addEntity('IFCTASK', ['0GUID00000000000000021', null, 'Pour', null, null, 'T1', null, null, null, '.F.', null, null, '.CONSTRUCTION.']);
    const deleted: ExportScheduleState = { scheduleData: { ...NEW_SCHEDULE, hasSchedule: false, tasks: [] }, scheduleIsEdited: true, scheduleSourceModelId: 'm' };
    const { files } = await changes({ dataStore, mutationView }, deleted);
    assert.doesNotMatch(asText(files[0].content), /IFCTASK/);
    const single = await exportModelStep({ modelId: 'm', dataStore, mutationView, options: { schema: 'IFC4' }, scheduleState: deleted });
    assert.doesNotMatch(asText(single.content), /IFCTASK/);
  });

  it('also refuses changes to a task that a script added to an IFC2X3 model', async () => {
    const dataStore = await parse(step('IFC2X3', PROJECT));
    const mutationView = new MutablePropertyView(null, 'm');
    new StoreEditor(dataStore, mutationView).addEntity('IFCTASK', ['0GUID00000000000000021', '#2', 'Pour', null, null, 'T1', null, null, '.F.', null]);
    const scheduleData = extractScheduleOnDemand(dataStore, { overlay: createEffectiveRecordOverlay(mutationView, dataStore) });
    assert.deepEqual(scheduleData.tasks.map((task) => task.name), ['Pour']);
    const deleted = { ...scheduleData, hasSchedule: false, tasks: [] };
    scheduleData.tasks[0].name = 'Edited';
    for (const [schema, schedule, message] of [['IFC4', scheduleData, DATES_LOST], ['IFC2X3', scheduleData, NOT_IN_IFC2X3], ['IFC2X3', deleted, NOT_IN_IFC2X3]] as const) {
      clearMessages();
      const { content } = await exportModelStep({
        modelId: 'm', dataStore, mutationView, options: { schema }, scheduleState: { scheduleData: schedule, scheduleIsEdited: true, scheduleSourceModelId: 'm' },
      });
      assert.match(asText(content), /IFCTASK\([^;]*'Pour'/);
      assert.doesNotMatch(asText(content), /'Edited'/);
      assert.deepEqual(messages(), [message]);
    }
  });

  it('still refuses an edited IFC2X3 schedule after a script deleted its records', async () => {
    const dataStore = await parse(WITH_SCHEDULE);
    const scheduleState = editedSchedule(dataStore);
    const mutationView = new MutablePropertyView(null, 'm');
    const editor = new StoreEditor(dataStore, mutationView);
    for (const id of [26, 25, 22, 21]) editor.removeEntity(id);
    const { content } = await exportModelStep({ modelId: 'm', dataStore, mutationView, options: { schema: 'IFC4' }, scheduleState });
    assert.doesNotMatch(asText(content), /IFCTASK/);
    assert.deepEqual(messages(), [DATES_LOST]);
  });

  it('leaves the schedule out without a message when a script asks for no changes', async () => {
    for (const schema of ['IFC2X3', 'IFC4'] as const) {
      const dataStore = await parse(step(schema, PROJECT));
      useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: dataStore, schemaVersion: schema }), ...newSchedule });
      const text = (options: object) => asText(createExportAdapter(useViewerStore as never).ifc(undefined, options) as string | Uint8Array);
      clearMessages();
      assert.doesNotMatch(text({ includeMutations: false }), /IFCTASK/);
      assert.deepEqual(messages(), []);
      assert.equal(/IFCTASK/.test(text({})), schema === 'IFC4');
      assert.deepEqual(messages(), schema === 'IFC4' ? [] : [NOT_IN_IFC2X3]);
    }
  });

  const changes = ({ dataStore, mutationView }: { dataStore: IfcDataStore; mutationView?: MutablePropertyView }, schedule: ExportScheduleState = editedSchedule(dataStore)) => {
    const state: ChangesExportState = {
      models: new Map([['m', { ...fixtureModel('m'), ifcDataStore: dataStore, schemaVersion: dataStore.schemaVersion }]]),
      ifcDataStore: null, geometryResult: null, georefMutations: new Map(),
      mutationViews: new Map(mutationView ? [['m', mutationView]] : []),
      ...schedule, collabRoomId: null, collabRoomModels: new Map(),
    };
    return buildChangedArtifacts(state, { ...defaultBuildArtifactsDeps, resolveStepDataStore: async () => dataStore });
  };

  it('exports the other changes of a model and does not count the refused schedule', async () => {
    const result = await changes(await editedModel(WITH_SCHEDULE));
    assert.equal(result.files.length, 1);
    assert.match(asText(result.files[0].content), /'Renamed'/);
    assert.equal(result.files[0].changeCount, 1);
    assert.match(asText(result.files[0].content), /Exported from IFClite with 1 modifications/);
    assert.equal(result.scheduleSpliced, false);
    assert.equal(result.scheduleRefused, REASON);
    assert.deepEqual(messages(), [NOT_IN_IFC2X3]);
  });

  it('counts and writes a schedule that the file can hold', async () => {
    const result = await changes(await editedModel(step('IFC4', PROJECT)), newSchedule);
    assert.equal(result.files[0].changeCount, 2);
    assert.match(asText(result.files[0].content), /Exported from IFClite with 2 modifications/);
    assert.deepEqual([result.scheduleSpliced, result.scheduleRefused], [true, null]);
    assert.deepEqual(messages(), []);
  });

  it('exports no file when the refused schedule is the only change', async () => {
    const result = await changes({ dataStore: await parse(WITH_SCHEDULE) });
    assert.deepEqual(result.files, []);
    assert.deepEqual(result.skipped, [{ name: 'm', reason: REASON, deliberate: true }], 'without a claim about everything else');
    assert.equal(result.scheduleSpliced, false);
    assert.equal(result.scheduleRefused, REASON);
    assert.deepEqual(messages(), [], 'the caller shows the reason');
  });
});
