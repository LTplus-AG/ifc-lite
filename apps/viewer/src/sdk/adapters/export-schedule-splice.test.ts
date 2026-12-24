/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Integration tests for `spliceScheduleIntoExport` — the single entry
 * point every export surface routes through.
 *
 * Guards the bug classes that hit production:
 *   • Uint8Array content path silently skipping injection
 *   • `scheduleSourceModelId === null` single-model sessions not
 *     matching the model id
 *   • Edited parsed schedules not triggering the rewrite branch
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { spliceScheduleIntoExport } from './export-schedule-splice.js';
import { IfcParser, extractScheduleOnDemand, type ScheduleExtraction, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { dismiss, getToasts } from '@/components/ui/toast-store';

const SAMPLE_STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('test'),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('proj',$,'P',$,$,$,$,(#2),#3);
#10=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);
#11=IFCWALL('wall-A',#10,'A',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;

const STUB_STORE: IfcDataStore = {
  entities: {
    getExpressIdByGlobalId: (gid: string) => (gid === 'wall-A' ? 11 : -1),
  } as unknown as IfcDataStore['entities'],
  entityIndex: { byId: new Map(), byType: new Map([['IFCTASK', [12]]]) },
} as unknown as IfcDataStore;

function genSchedule(): ScheduleExtraction {
  return {
    hasSchedule: true, workCalendars: [],
    workSchedules: [{
      expressId: 0, globalId: 'ws', kind: 'WorkSchedule',
      name: 'Gen', startTime: '2024-05-01T08:00:00',
      taskGlobalIds: ['t1'],
    }],
    tasks: [{
      expressId: 0, globalId: 't1', name: 'Install',
      isMilestone: false, predefinedType: 'INSTALLATION',
      childGlobalIds: [],
      productExpressIds: [0],
      productGlobalIds: ['wall-A'],
      controllingScheduleGlobalIds: ['ws'],
      taskTime: {
        scheduleStart: '2024-05-01T08:00:00',
        scheduleFinish: '2024-05-05T17:00:00',
      },
    }],
    sequences: [],
  };
}

// ─── the bug we actually shipped ──────────────────────────────────────

test('splices into Uint8Array content (the regression that shipped)', () => {
  // StepExporter sometimes returns bytes; every string-only short
  // circuit we shipped silently dropped the splice on this path.
  const bytes = new TextEncoder().encode(SAMPLE_STEP);
  const result = { content: bytes as string | Uint8Array };
  const out = spliceScheduleIntoExport(result, 'modelA', STUB_STORE, {
    scheduleData: genSchedule(),
    scheduleIsEdited: false,
    scheduleSourceModelId: 'modelA',
  }, 'IFC4');
  // Output must remain bytes (contract: preserve caller's content type)…
  assert.ok(out.content instanceof Uint8Array, 'bytes in → bytes out');
  // …and the schedule lines must be present in the decoded text.
  const decoded = new TextDecoder('utf-8').decode(out.content as Uint8Array);
  assert.match(decoded, /=IFCWORKSCHEDULE\(/);
  assert.match(decoded, /=IFCTASK\(/);
});

test('preserves string content type when exporter returns text', () => {
  const result = { content: SAMPLE_STEP as string | Uint8Array };
  const out = spliceScheduleIntoExport(result, 'modelA', STUB_STORE, {
    scheduleData: genSchedule(),
    scheduleIsEdited: false,
    scheduleSourceModelId: 'modelA',
  }, 'IFC4');
  assert.strictEqual(typeof out.content, 'string', 'string in → string out');
  assert.match(out.content as string, /=IFCWORKSCHEDULE\(/);
});

test('null sourceModelId + in-memory schedule still splices (single-model fallback)', () => {
  // Regression: single-model sessions generated with the Generate
  // dialog left sourceModelId as null. Strict equality against the
  // export target's model id missed every time.
  const result = { content: SAMPLE_STEP as string | Uint8Array };
  const out = spliceScheduleIntoExport(result, '__legacy__', STUB_STORE, {
    scheduleData: genSchedule(),
    scheduleIsEdited: false,
    scheduleSourceModelId: null,
  }, 'IFC4');
  assert.match(out.content as string, /=IFCTASK\(/);
  const multi = spliceScheduleIntoExport(result, 'modelB', STUB_STORE, {
    scheduleData: genSchedule(), scheduleIsEdited: false, scheduleSourceModelId: null, loadedModelCount: 2,
  }, 'IFC4');
  assert.strictEqual(multi.content, SAMPLE_STEP);
});

test('sourceModelId mismatch skips the splice (federation safety)', () => {
  const result = { content: SAMPLE_STEP as string | Uint8Array };
  const out = spliceScheduleIntoExport(result, 'modelB', STUB_STORE, {
    scheduleData: genSchedule(),
    scheduleIsEdited: false,
    scheduleSourceModelId: 'modelA', // different model!
  }, 'IFC4');
  assert.strictEqual(out.content, SAMPLE_STEP, 'foreign schedule is not spliced');
});

test('no schedule + no edit flag is a no-op', () => {
  const result = { content: SAMPLE_STEP as string | Uint8Array };
  const out = spliceScheduleIntoExport(result, 'modelA', STUB_STORE, {
    scheduleData: null,
    scheduleIsEdited: false,
    scheduleSourceModelId: null,
  }, 'IFC4');
  assert.strictEqual(out.content, SAMPLE_STEP);
});


test('an attributed but untouched schedule preserves the original STEP bytes', () => {
  const bytes = new TextEncoder().encode(`\uFEFF${SAMPLE_STEP}`);
  const schedule = genSchedule();
  schedule.tasks[0].expressId = 42;
  const out = spliceScheduleIntoExport({ content: bytes }, 'modelA', STUB_STORE, {
    scheduleData: schedule, scheduleIsEdited: false, scheduleSourceModelId: 'modelA',
  }, 'IFC4');
  assert.deepEqual(out.content, bytes);
});

test('unattributed edited empty schedule strips only in the single-model store', () => {
  const withTask = SAMPLE_STEP.replace('#11=IFCWALL', "#12=IFCTASK('t1',#10,'Old',$,$,$,$,$,$,.F.,$,$,$);\n#11=IFCWALL");
  const empty = { hasSchedule: true, workCalendars: [], workSchedules: [], tasks: [], sequences: [] };
  for (const loadedModelCount of [0]) {
    const out = spliceScheduleIntoExport({ content: withTask }, 'modelA', STUB_STORE, { scheduleData: empty, scheduleIsEdited: true, scheduleSourceModelId: null, loadedModelCount }, 'IFC4');
    assert.doesNotMatch(out.content as string, /=IFCTASK\(/);
  }
  for (const loadedModelCount of [1, 2, undefined]) {
    const out = spliceScheduleIntoExport({ content: withTask }, 'modelB', STUB_STORE, { scheduleData: empty, scheduleIsEdited: true, scheduleSourceModelId: null, loadedModelCount }, 'IFC4');
    assert.strictEqual(out.content, withTask);
  }
});

/** Four tasks in a row; `lags` are the values of `TimeLag` between them. */
function lagStep(schema: 'IFC4' | 'IFC4X3', lags: [string, string, string]): string {
  const task = (id: number, name: string) => `#${id}=IFCTASK('0Task000000000000000${id}',#10,'${name}',$,$,$,$,$,$,.F.,$,$,$);`;
  const link = (id: number, from: number, lag: string) => `#${id}=IFCRELSEQUENCE('0Link000000000000000${id}',#10,$,$,#${from},#${from + 1},${lag},.FINISH_START.,$);`;
  return SAMPLE_STEP.replace("(('IFC4'))", `(('${schema}'))`).replace('(#2),#3', '(#2),$').replace('#11=IFCWALL', [
    task(20, 'Excavate'), task(21, 'Pour'), task(22, 'Cure'), task(23, 'Strip'),
    '#30=IFCLAGTIME($,$,$,IFCRATIOMEASURE(0.5),.WORKTIME.);', "#31=IFCLAGTIME($,$,$,IFCDURATION('P2D'),.ELAPSEDTIME.);",
    ...lags.map((lag, n) => link(40 + n, 20 + n, lag)), '#11=IFCWALL',
  ].join('\n'));
}

const parseStep = (step: string) => new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer, { disableWorkerScan: true });
const clearToasts = (): void => { for (const item of getToasts()) dismiss(item.id); };
/** The lags as the file gives them, whatever the record numbers are. */
const writtenLags = (step: string): string[] => [...step.matchAll(/=IFCRELSEQUENCE\((?:[^,]*,){6}([^,]*),/g)]
  .map(([, lag]) => (lag!.startsWith('#') ? new RegExp(`${lag}=IFCLAGTIME\\(\\$,\\$,\\$,(.*)\\);`).exec(step)![1]! : lag!));

for (const [schema, lags, expected, notice] of [
  ['IFC4', ['#30', '#31', '$'], ['IFCRATIOMEASURE(0.5),.WORKTIME.', "IFCDURATION('P2D'),.ELAPSEDTIME.", '$'], undefined],
  ['IFC4X3', ['#30', '#31', '$'], ['IFCRATIOMEASURE(0.5),.WORKTIME.', "IFCDURATION('P2D'),.ELAPSEDTIME.", '$'], undefined],
  // A number is no lag in IFC4.
  ['IFC4', ['#30', '3600.', '$'], ['IFCRATIOMEASURE(0.5),.WORKTIME.', '$', '$'], /^1 dependency was exported without its lag/],
] as const) {
  test(`an edit keeps the lags of an ${schema} file${notice ? ', or says that it cannot' : ''}, also after undo and redo`, async () => {
    const step = lagStep(schema, [...lags]);
    const store = await parseStep(step);
    const original = useViewerStore.getState();
    clearToasts();
    try {
      useViewerStore.setState({ models: new Map(), activeModelId: null, ifcDataStore: store });
      useViewerStore.getState().setScheduleData(extractScheduleOnDemand(store));
      const exported = (): string => {
        const { scheduleData, scheduleIsEdited } = useViewerStore.getState();
        return spliceScheduleIntoExport({ content: step }, 'm', store, { scheduleData, scheduleIsEdited, scheduleSourceModelId: 'm' }, 'IFC4').content as string;
      };
      const rename = (name: string): void => useViewerStore.getState().updateTask('0Task00000000000000020', { name });
      const check = async (name: string): Promise<void> => {
        const content = exported();
        assert.deepEqual(writtenLags(content), [...expected]);
        const reopened = extractScheduleOnDemand(await parseStep(content));
        assert.equal(reopened.tasks[0]!.name, name);
        assert.deepEqual(reopened.sequences.map((s) => [s.timeLagSeconds, s.timeLagRatio, s.timeLagDurationType]),
          extractScheduleOnDemand(store).sequences.map((s) => [s.timeLagSeconds, s.timeLagRatio, s.timeLagDurationType]));
      };
      rename('Excavate, phase 1');
      rename('Excavate, phase 2');
      await check('Excavate, phase 2');
      useViewerStore.getState().undoScheduleEdit();
      await check('Excavate, phase 1');
      useViewerStore.getState().undoScheduleEdit();
      assert.equal(exported(), step, 'a schedule without edits is left alone');
      useViewerStore.getState().redoScheduleEdit();
      await check('Excavate, phase 1');
      if (notice) {
        assert.match(getToasts()[0]!.message, notice);
        assert.equal(getToasts()[0]!.type, 'error', 'stays until it is dismissed');
      }
      else assert.deepEqual(getToasts(), []);
    } finally {
      useViewerStore.setState(original, true);
      clearToasts();
    }
  });
}

test('an export that could not write the schedule does not report lost lags', async () => {
  const step = lagStep('IFC4', ['3600.', '$', '$']);
  const store = await parseStep(step);
  const schedule = { scheduleData: extractScheduleOnDemand(store), scheduleIsEdited: true, scheduleSourceModelId: 'm' };
  clearToasts();
  const { content } = spliceScheduleIntoExport({ content: step.replaceAll('ENDSEC;', '') }, 'm', store, schedule, 'IFC4');
  assert.doesNotMatch(content as string, /IFCRELSEQUENCE/);
  assert.deepEqual(getToasts(), []);
  spliceScheduleIntoExport({ content: step }, 'm', store, schedule, 'IFC4');
  assert.equal(getToasts().length, 1);
  clearToasts();
});

test('says whether the schedule is in the file', () => {
  const state = { scheduleData: genSchedule(), scheduleIsEdited: false, scheduleSourceModelId: 'm' };
  assert.equal(spliceScheduleIntoExport({ content: SAMPLE_STEP }, 'm', STUB_STORE, state, 'IFC4').scheduleWritten, true);
  const unclosed = SAMPLE_STEP.replaceAll('ENDSEC;', '');
  const out = spliceScheduleIntoExport({ content: unclosed }, 'm', STUB_STORE, state, 'IFC4');
  assert.deepEqual([out.content, out.scheduleWritten], [unclosed, false]);
});

test('hands a file back without decoding it when its schedule is left out', (t) => {
  // A decoded file must fit into one string, which a very large model does not.
  t.mock.method(TextDecoder.prototype, 'decode', () => { throw new RangeError('Invalid string length'); });
  const content = new TextEncoder().encode(SAMPLE_STEP);
  const state = { scheduleData: genSchedule(), scheduleIsEdited: false, scheduleSourceModelId: 'm' };
  const out = spliceScheduleIntoExport({ content }, 'm', STUB_STORE, state, 'IFC2X3');
  assert.equal(out.content === content, true);
  assert.equal(out.scheduleRefused, 'notices.export.scheduleNotInIfc2x3');
});
