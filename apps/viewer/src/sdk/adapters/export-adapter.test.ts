/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resolveVisibilityFilterSets, injectScheduleIntoStep, createExportAdapter } from './export-adapter.js';
import { spliceScheduleIntoExport } from './export-schedule-splice.js';
import { LEGACY_MODEL_ID } from './model-compat.js';
import { LEGACY_MUTATION_MODEL_ID } from './mutation-view.js';
import type { StoreApi } from './types.js';
import type { ScheduleExtraction, IfcDataStore, WasmScanApi } from '@ifc-lite/parser';
import { asSourceBytes, scanIfcEntities } from '@ifc-lite/parser';
import { createBimContext } from '@ifc-lite/sdk';
import { LocalBackend } from '../local-backend.js';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { useViewerStore } from '../../store/index.js';

test('resolveVisibilityFilterSets honors legacy single-model hidden and isolated state (routed through resolveExportVisibility, #4333 follow-up)', () => {
  useViewerStore.getState().resetViewerState();
  useViewerStore.setState({
    models: new Map(),
    hiddenEntities: new Set([11, 12]),
    isolatedEntities: new Set([21, 22]),
    classFilter: null,
  });

  const result = resolveVisibilityFilterSets(
    useViewerStore.getState(),
    LEGACY_MODEL_ID,
    new Set([1, 2, 3]),
    3,
    (expressId) => [1, 2, 3].includes(expressId),
  );

  assert.equal(result.visibleOnly, false);
  assert.deepEqual([...result.hiddenEntityIds].sort(), [11, 12]);
  assert.deepEqual(result.isolatedEntityIds ? [...result.isolatedEntityIds].sort() : null, [21, 22]);
});

// ─── injectScheduleIntoStep ─────────────────────────────────────────────

const STUB_STORE: IfcDataStore = {
  entities: {
    getExpressIdByGlobalId: (gid: string) => {
      const map: Record<string, number> = { 'wall-A': 11, 'wall-B': 12 };
      return map[gid] ?? -1;
    },
  } as unknown as IfcDataStore['entities'],
} as unknown as IfcDataStore;

const SAMPLE_STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('test'),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#10=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);
#11=IFCWALL('wall-A-gid',#10,'A',$,$,$,$,$,$);
#12=IFCWALL('wall-B-gid',#10,'B',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;

const RECORD_BOUNDARY_DETAIL = 'has a string literal that spans a record boundary';
const MISSING_SEMICOLON_DETAIL = 'is missing its terminating semicolon before the next record';
const BARE_EQUALS_DETAIL = "has a bare '=' outside string literals and comments";

/** Matches the refusal for a malformed record `#idKey` of type `typeLabel`. */
function malformedRecordRefusal(
  idKey: string | number,
  typeLabel: string,
  detail = 'has an unescaped apostrophe',
): RegExp {
  return new RegExp(
    `Cannot rewrite the schedule: record #${idKey} \\(${typeLabel}\\) ${detail}, so the file cannot be parsed reliably\\. Fix the source file or discard schedule edits to export\\.`,
  );
}

function makeGeneratedSchedule(): ScheduleExtraction {
  return {
    hasSchedule: true, workCalendars: [],
    workSchedules: [{
      expressId: 0, globalId: 'sched-gid', kind: 'WorkSchedule',
      name: 'Generated', startTime: '2024-05-01T08:00:00',
      finishTime: '2024-05-30T17:00:00', predefinedType: 'PLANNED',
      taskGlobalIds: ['task-1'],
    }],
    tasks: [{
      expressId: 0, globalId: 'task-1', name: 'Install walls',
      isMilestone: false, predefinedType: 'INSTALLATION',
      childGlobalIds: [],
      productExpressIds: [0, 0],
      productGlobalIds: ['wall-A', 'wall-B'],
      controllingScheduleGlobalIds: ['sched-gid'],
      taskTime: {
        scheduleStart: '2024-05-01T08:00:00',
        scheduleFinish: '2024-05-06T17:00:00',
        scheduleDuration: 'P5D',
      },
    }],
    sequences: [],
  };
}

test('injectScheduleIntoStep is a no-op when scheduleData is null', () => {
  const out = injectScheduleIntoStep(SAMPLE_STEP, null, STUB_STORE);
  assert.equal(out, SAMPLE_STEP);
});

test('injectScheduleIntoStep is a no-op when every task has a positive expressId (parsed schedule already in STEP)', () => {
  const parsed: ScheduleExtraction = {
    hasSchedule: true, workCalendars: [], workSchedules: [], sequences: [],
    tasks: [{
      expressId: 999, globalId: 'task-x', name: 'Already in file',
      isMilestone: false, childGlobalIds: [],
      productExpressIds: [], productGlobalIds: [],
      controllingScheduleGlobalIds: [],
    }],
  };
  const out = injectScheduleIntoStep(SAMPLE_STEP, parsed, STUB_STORE);
  assert.equal(out, SAMPLE_STEP);
});

test('injectScheduleIntoStep splices generated schedule entities before the DATA section ENDSEC', () => {
  const out = injectScheduleIntoStep(SAMPLE_STEP, makeGeneratedSchedule(), STUB_STORE);
  // The new entities must appear in the file.
  assert.match(out, /=IFCWORKSCHEDULE\(/);
  assert.match(out, /=IFCTASK\(/);
  assert.match(out, /=IFCTASKTIME\(/);
  assert.match(out, /=IFCRELASSIGNSTOCONTROL\(/);
  assert.match(out, /=IFCRELASSIGNSTOPROCESS\(/);
  // Trailer must still be intact and well-formed.
  assert.ok(out.endsWith('END-ISO-10303-21;\n'));
  // Splice location must be strictly INSIDE the DATA section, not just
  // before `END-ISO-10303-21;` — entities outside the DATA block are
  // invalid STEP placement.
  const dataStartIdx = out.indexOf('DATA;');
  const dataEndIdx = out.indexOf('ENDSEC;', dataStartIdx);
  const wsIdx = out.indexOf('=IFCWORKSCHEDULE(');
  assert.ok(dataStartIdx >= 0, 'DATA; section header present');
  assert.ok(dataEndIdx > dataStartIdx, 'DATA ENDSEC comes after DATA;');
  assert.ok(wsIdx > dataStartIdx && wsIdx < dataEndIdx,
    `IfcWorkSchedule splice (${wsIdx}) must land inside DATA..ENDSEC (${dataStartIdx}..${dataEndIdx})`);
});

test('injectScheduleIntoStep partitions mixed schedules — only generated tasks are emitted', () => {
  const mixed: ScheduleExtraction = {
    hasSchedule: true, workCalendars: [],
    workSchedules: [{
      expressId: 0, globalId: 'gen-sched', kind: 'WorkSchedule',
      name: 'Gen', startTime: '2024-05-01T08:00:00',
      taskGlobalIds: ['gen-task'],
    }],
    tasks: [
      {
        // Parsed — must NOT be re-emitted (already in source STEP).
        expressId: 99, globalId: 'parsed-task', name: 'Already-in-file',
        isMilestone: false, childGlobalIds: [],
        productExpressIds: [], productGlobalIds: [],
        controllingScheduleGlobalIds: [],
      },
      {
        // Generated — must be emitted.
        expressId: 0, globalId: 'gen-task', name: 'Fresh',
        isMilestone: false, childGlobalIds: [],
        productExpressIds: [0], productGlobalIds: ['wall-A'],
        controllingScheduleGlobalIds: ['gen-sched'],
        taskTime: { scheduleStart: '2024-05-01T08:00:00', scheduleFinish: '2024-05-05T17:00:00' },
      },
    ],
    sequences: [],
  };
  const out = injectScheduleIntoStep(SAMPLE_STEP, mixed, STUB_STORE);
  // The generated task should be emitted…
  assert.match(out, /IFCTASK\('[^']+',[^)]*'Fresh'/);
  // …but the parsed task name must not appear a second time.
  assert.ok(!/Already-in-file/.test(out), 'parsed task is not re-emitted');
});

test('injectScheduleIntoStep allocates IDs above the existing maximum', () => {
  const out = injectScheduleIntoStep(SAMPLE_STEP, makeGeneratedSchedule(), STUB_STORE);
  // Existing max in SAMPLE_STEP is 12; first new entity must be #13 or higher.
  const firstNewId = out.match(/(?<=\n)#(\d+)=IFCWORKSCHEDULE\(/);
  assert.ok(firstNewId);
  assert.ok(parseInt(firstNewId![1], 10) > 12);
});

test('injectScheduleIntoStep references the existing IfcOwnerHistory', () => {
  const out = injectScheduleIntoStep(SAMPLE_STEP, makeGeneratedSchedule(), STUB_STORE);
  // Entities should reference #10 (the stub IfcOwnerHistory) for ownership.
  const ws = out.split('\n').find(l => l.includes('=IFCWORKSCHEDULE('));
  assert.ok(ws);
  assert.match(ws!, /=IFCWORKSCHEDULE\('[^']+',#10/);
});

test('injectScheduleIntoStep reads commented record heads (#13370)', () => {
  const commented = SAMPLE_STEP
    .replace('#10=IFCOWNERHISTORY(', '#10 /* owner */=IFCOWNERHISTORY(')
    .replace('#12=IFCWALL(', '#12 /* max */=IFCWALL(');
  const out = injectScheduleIntoStep(commented, makeGeneratedSchedule(), STUB_STORE);
  const ws = out.match(/(?<=\n)#(\d+)=IFCWORKSCHEDULE\('[^']+',#10/);
  assert.ok(ws);
  assert.ok(parseInt(ws![1], 10) > 12);
});

test('injectScheduleIntoStep resolves product GlobalIds via the data store', () => {
  const out = injectScheduleIntoStep(SAMPLE_STEP, makeGeneratedSchedule(), STUB_STORE);
  const proc = out.split('\n').find(l => l.includes('=IFCRELASSIGNSTOPROCESS('));
  assert.ok(proc);
  // wall-A → 11, wall-B → 12 per STUB_STORE's resolver.
  assert.match(proc!, /\(#11,#12\)/);
});

// ─── rewrite mode (P1: schedule-as-unit export) ───────────────────────

/**
 * STEP fixture with an existing parsed schedule block — exercises the
 * rewrite path that strips all schedule entities and re-emits fresh.
 */
const SAMPLE_STEP_WITH_SCHEDULE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('test'),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#10=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);
#11=IFCWALL('wall-A-gid',#10,'A',$,$,$,$,$,$);
#12=IFCWALL('wall-B-gid',#10,'B',$,$,$,$,$,$);
#20=IFCWORKSCHEDULE('orig-sched-gid',#10,'Original',$,$,$,$,$,$,$,$,$,$,$,.PLANNED.);
#21=IFCTASKTIME($,$,$,.WORKTIME.,'P3D','2024-01-01T08:00:00','2024-01-04T08:00:00',$,$,$,$,$,$,$,$,$,$,$,$,$);
#22=IFCTASK('orig-task-gid',#10,'Original task',$,$,$,$,$,$,.F.,$,#21,.CONSTRUCTION.);
#23=IFCRELASSIGNSTOCONTROL('rel-ctl',#10,$,$,(#22),$,#20);
#24=IFCRELASSIGNSTOPROCESS('rel-proc',#10,$,$,(#11,#12),$,#22);
ENDSEC;
END-ISO-10303-21;
`;

test('injectScheduleIntoStep rewrite mode strips the original schedule block', () => {
  // No in-memory schedule + edited flag → user deleted every task.
  const out = injectScheduleIntoStep(
    SAMPLE_STEP_WITH_SCHEDULE,
    null,
    STUB_STORE,
    { scheduleIsEdited: true },
  );
  assert.ok(!out.includes('IFCWORKSCHEDULE'), 'original workschedule removed');
  assert.ok(!out.includes('IFCTASK('), 'original task removed');
  assert.ok(!out.includes('IFCTASKTIME'), 'original task time removed');
  assert.ok(!out.includes('IFCRELASSIGNSTOCONTROL'), 'rel-assigns-to-control removed');
  assert.ok(!out.includes('IFCRELASSIGNSTOPROCESS'), 'rel-assigns-to-process removed');
  // Non-schedule entities must remain intact.
  assert.ok(out.includes('IFCWALL'), 'walls preserved');
  assert.ok(out.includes('IFCOWNERHISTORY'), 'owner history preserved');
  assert.ok(out.includes('IFCPROJECT'), 'project preserved');
});

test('injectScheduleIntoStep rewrite mode replaces the original schedule with the edited one', () => {
  const edited: ScheduleExtraction = {
    hasSchedule: true, workCalendars: [],
    workSchedules: [{
      expressId: 20, globalId: 'orig-sched-gid', kind: 'WorkSchedule',
      name: 'Renamed schedule',
      startTime: '2024-05-01T08:00:00',
      finishTime: '2024-05-10T17:00:00',
      predefinedType: 'PLANNED',
      taskGlobalIds: ['orig-task-gid'],
    }],
    tasks: [{
      expressId: 22, globalId: 'orig-task-gid', name: 'Renamed task',
      isMilestone: false, predefinedType: 'CONSTRUCTION',
      childGlobalIds: [],
      productExpressIds: [11],
      productGlobalIds: ['wall-A'],
      controllingScheduleGlobalIds: ['orig-sched-gid'],
      taskTime: {
        scheduleStart: '2024-05-01T08:00:00',
        scheduleFinish: '2024-05-05T17:00:00',
        scheduleDuration: 'P5D',
      },
    }],
    sequences: [],
  };
  const out = injectScheduleIntoStep(
    SAMPLE_STEP_WITH_SCHEDULE,
    edited,
    STUB_STORE,
    { scheduleIsEdited: true },
  );

  // Old names/timestamps gone.
  assert.ok(!out.includes("'Original'"), 'original schedule name stripped');
  assert.ok(!out.includes("'Original task'"), 'original task name stripped');
  assert.ok(!out.includes('P3D'), 'original duration stripped');
  assert.ok(!out.includes('2024-01-01T08:00:00'), 'original date stripped');

  // New names/timestamps present.
  assert.ok(out.includes("'Renamed schedule'"), 'new schedule name present');
  assert.ok(out.includes("'Renamed task'"), 'new task name present');
  assert.ok(out.includes('P5D'), 'new duration present');
  assert.ok(out.includes('2024-05-01T08:00:00'), 'new start date present');

  // Globalids must be preserved (same identity).
  assert.ok(out.includes("'orig-sched-gid'"), 'work-schedule globalId preserved');
  assert.ok(out.includes("'orig-task-gid'"), 'task globalId preserved');

  // No duplicate emission.
  const workScheduleCount = (out.match(/=IFCWORKSCHEDULE\(/g) ?? []).length;
  const taskCount = (out.match(/=IFCTASK\(/g) ?? []).length;
  assert.equal(workScheduleCount, 1, 'exactly one work schedule in output');
  assert.equal(taskCount, 1, 'exactly one task in output');
});

test('injectScheduleIntoStep rewrite mode leaves non-schedule entities byte-identical', () => {
  // Input has project, owner history, two walls, plus a schedule block.
  // After rewrite with empty schedule, the non-schedule lines should be
  // intact (aside from re-ordering they don't do).
  const out = injectScheduleIntoStep(
    SAMPLE_STEP_WITH_SCHEDULE,
    null,
    STUB_STORE,
    { scheduleIsEdited: true },
  );
  // Each non-schedule line from the input must appear in the output.
  for (const line of [
    "#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);",
    '#10=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);',
    "#11=IFCWALL('wall-A-gid',#10,'A',$,$,$,$,$,$);",
    "#12=IFCWALL('wall-B-gid',#10,'B',$,$,$,$,$,$);",
  ]) {
    assert.ok(out.includes(line), `preserved line: ${line}`);
  }
});

test('injectScheduleIntoStep without scheduleIsEdited preserves append-only legacy behaviour', () => {
  // Mixed schedule (one parsed, one generated) without the edit flag →
  // only the generated tail is emitted, original parsed task stays intact.
  const mixed: ScheduleExtraction = {
    hasSchedule: true, workCalendars: [],
    workSchedules: [],
    tasks: [
      {
        expressId: 99, globalId: 'parsed', name: 'Parsed task', isMilestone: false,
        childGlobalIds: [], productExpressIds: [], productGlobalIds: [],
        controllingScheduleGlobalIds: [],
      },
      {
        expressId: 0, globalId: 'fresh', name: 'Fresh', isMilestone: false,
        childGlobalIds: [], productExpressIds: [0], productGlobalIds: ['wall-A'],
        controllingScheduleGlobalIds: [],
        taskTime: { scheduleStart: '2024-05-01T08:00:00', scheduleFinish: '2024-05-05T17:00:00' },
      },
    ],
    sequences: [],
  };
  // Legacy (no options): only generated should splice in, parsed name
  // must not re-appear.
  const legacy = injectScheduleIntoStep(SAMPLE_STEP_WITH_SCHEDULE, mixed, STUB_STORE);
  assert.match(legacy, /'Fresh'/);
  // The original schedule block stays untouched because we're in append mode.
  assert.ok(legacy.includes("'Original'"), 'original schedule block preserved in append mode');
});

// ─── edge cases flagged in the retrospective ────────────────────────

test('stripScheduleEntities preserves IFCTASK as substring inside non-task strings', () => {
  // Defensive: an IFC file could (unusually) contain a string attribute
  // whose text literally spells "IFCTASK" or "IFCWORKSCHEDULE". The
  // line-regex is anchored to leading whitespace + `#N=TYPE` so it
  // shouldn't match substrings, but let's verify.
  const stepWithTrickyString = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('test'),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('proj',$,'P',$,$,$,$,(#2),#3);
#10=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);
#11=IFCWALL('wall-A',#10,'Description mentions IFCTASK for context',$,$,$,$,$,$);
#20=IFCWORKSCHEDULE('real-ws',#10,'Real',$,$,$,$,$,$,$,$,$,$,.PLANNED.);
#22=IFCTASK('real-task',#10,'Real task',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);
ENDSEC;
END-ISO-10303-21;
`;
  const out = injectScheduleIntoStep(stepWithTrickyString, null, STUB_STORE, {
    scheduleIsEdited: true,
  });
  // Real schedule entities stripped…
  assert.ok(!out.includes("'real-ws'"), 'real workschedule stripped');
  assert.ok(!out.includes("'real-task'"), 'real task stripped');
  // …but the wall with "IFCTASK" in its description must survive.
  assert.ok(
    out.includes('Description mentions IFCTASK for context'),
    'wall with IFCTASK substring in string attribute preserved',
  );
});

test('stripScheduleEntities handles \\r\\n line endings', () => {
  // Some STEP writers emit CRLF; node tests typically run with LF.
  // Verify the splitter treats \r\n correctly — each line ends up with
  // its trailing \r, gets the same regex treatment, and rejoins.
  const crlf = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('proj',$,'P',$,$,$,$,(#2),#3);",
    "#10=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);",
    "#11=IFCWALL('wall-A',#10,'A',$,$,$,$,$,$);",
    "#20=IFCWORKSCHEDULE('ws',#10,'WS',$,$,$,$,$,$,$,$,$,$,.PLANNED.);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\r\n');
  const out = injectScheduleIntoStep(crlf, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!out.includes('IFCWORKSCHEDULE'), 'CRLF workschedule stripped');
  assert.ok(out.includes('IFCWALL'), 'CRLF non-schedule line preserved');
  // \r\n preservation not strictly required; as long as each kept line
  // survives with its content, we pass.
});

test('stripScheduleEntities handles multi-line STEP entities', () => {
  // Valid STEP allows entities to span multiple lines (whitespace is
  // tolerated anywhere outside string literals). The old line-by-line
  // regex would have stripped only the first line of a multi-line
  // IFCTASK, leaving its attribute-list continuation as orphan garbage.
  // The statement-level tokenizer handles this correctly.
  const multiLine = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('proj',$,'P',$,$,$,$,(#2),#3);",
    "#10=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);",
    "#11=IFCWALL('wall-A',#10,'A',$,$,$,$,$,$);",
    // Split the IFCTASK across 3 lines. Valid STEP.
    "#20=IFCTASK(",
    "  'multi-task',#10,'Multi-line task',",
    "  $,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    // Multi-line workschedule too.
    "#30=IFCWORKSCHEDULE('ws-multi',",
    "  #10,'WS multi',$,$,$,$,$,$,$,$,$,$,.PLANNED.);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  const out = injectScheduleIntoStep(multiLine, null, STUB_STORE, { scheduleIsEdited: true });
  // Every schedule artifact must be gone — no orphan attribute lines
  // left behind.
  assert.ok(!out.includes("'multi-task'"), 'multi-line task stripped');
  assert.ok(!out.includes("'ws-multi'"), 'multi-line workschedule stripped');
  assert.ok(!out.includes('Multi-line task'), 'orphan attribute line not left behind');
  assert.ok(!out.includes('WS multi'), 'orphan workschedule continuation not left behind');
  // Non-schedule entities stay.
  assert.ok(out.includes("'wall-A'"), 'wall survives multi-line strip');
  assert.ok(out.includes('IFCPROJECT'), 'project survives multi-line strip');
});

test("stripScheduleEntities respects ';' inside string literals", () => {
  // A string attribute that literally contains `;` must not confuse
  // the statement tokenizer — STEP terminates statements with `;`
  // outside string literals only.
  const trickySemicolon = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('proj',$,'P',$,$,$,$,(#2),#3);",
    "#10=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);",
    // IFC string-escape: `''` means a single quote. `;` inside a
    // string literal is NOT a statement terminator.
    "#11=IFCWALL('w;all','B','A;B;C',$,$,$,$,$,$);",
    "#20=IFCWORKSCHEDULE('ws',#10,'note;with;semis',$,$,$,$,$,$,$,$,$,$,.PLANNED.);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  const out = injectScheduleIntoStep(trickySemicolon, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!out.includes("'ws'"), 'workschedule stripped despite semicolons in string');
  assert.ok(out.includes("'w;all'"), 'wall with semicolon in name preserved');
  assert.ok(out.includes('A;B;C'), 'wall attribute with semicolons preserved');
});

test('stripScheduleEntities preserves non-schedule children in mixed IfcRelNests', () => {
  const mixedNest = SAMPLE_STEP.replace(
    'ENDSEC;\nEND-ISO-10303-21;',
    [
      "#20=IFCWORKSCHEDULE('ws',#10,'WS',$,$,$,$,$,$,$,$,$,$,.PLANNED.);",
      "#21=IFCTASK('task',#10,'Task',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      "#30=IFCRELNESTS('mixed',#10,$,$,#11,(#21,#12));",
      "#31=IFCRELNESTS('schedule-parent',#10,$,$,#20,(#11,#12));",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n'),
  );
  const out = injectScheduleIntoStep(mixedNest, null, STUB_STORE, { scheduleIsEdited: true });

  assert.ok(out.includes("#30=IFCRELNESTS('mixed',#10,$,$,#11,(#12));"));
  assert.ok(!out.includes("'schedule-parent'"));
  assert.ok(out.includes("#12=IFCWALL('wall-B-gid'"));
});

// ─── createExportAdapter().csv() — CWE-1236 formula-injection defense ──

/**
 * Build a minimal legacy-single-model StoreApi whose entities resolve
 * `Name` to whatever the caller wants, so the CSV escaping path in
 * `escapeCsv()` (private to export-adapter.ts) can be exercised through
 * the real `csv()` method rather than reimplemented in the test.
 */
function makeCsvFixtureStore(names: Record<number, string>): StoreApi {
  const dataStore = {
    entities: {
      getGlobalId: (id: number) => `gid-${id}`,
      getName: (id: number) => names[id] ?? '',
      getDescription: () => '',
      getObjectType: () => '',
      getTypeName: () => 'IfcWall',
    },
    getProperties: () => [],
    getQuantities: () => [],
    // Description/ObjectType are empty ('') for every fixture entity, which
    // is falsy — EntityNode falls back to on-demand extraction from the raw
    // entity in that case, so getEntity() must exist (returning nothing is
    // fine: extractRootAttributesFromEntity then yields blank strings).
    getEntity: () => undefined,
  } as unknown as IfcDataStore;

  const state = { models: new Map(), ifcDataStore: dataStore };
  return {
    getState: () => state as never,
    subscribe: () => () => {},
  };
}

function csvCellsFor(names: Record<number, string>): string[] {
  const adapter = createExportAdapter(makeCsvFixtureStore(names));
  const refs = Object.keys(names).map((id) => ({ modelId: LEGACY_MODEL_ID, expressId: Number(id) }));
  const out = adapter.csv(refs, { columns: ['Name'] }) as string;
  const lines = out.split('\n');
  assert.equal(lines[0], 'Name', 'header row is the requested column');
  // One data line per ref, in ref order.
  return lines.slice(1);
}

test('export.csv escapeCsv prefixes a leading = with an apostrophe (CWE-1236)', () => {
  const [cell] = csvCellsFor({ 1: '=SUM(A1:A9)' });
  assert.equal(cell, "'=SUM(A1:A9)");
});

test('export.csv escapeCsv prefixes leading +, -, @ with an apostrophe (CWE-1236)', () => {
  const [plus, minus, at] = csvCellsFor({ 1: '+1+1', 2: '-2+3', 3: '@SUM(1+1)' });
  assert.equal(plus, "'+1+1");
  assert.equal(minus, "'-2+3");
  assert.equal(at, "'@SUM(1+1)");
});

test('export.csv escapeCsv prefixes a leading TAB with an apostrophe and leaves it unquoted', () => {
  const [cell] = csvCellsFor({ 1: '\tstartsWithTab' });
  // No separator/quote/newline present besides the leading tab itself, so
  // the apostrophe defense fires without also triggering CSV quoting.
  assert.equal(cell, "'\tstartsWithTab");
});

test('export.csv escapeCsv prefixes a leading CR and also quotes it (CR triggers both defenses)', () => {
  const [cell] = csvCellsFor({ 1: '\rstartsWithCR' });
  // The apostrophe defuses the formula; the CR itself still forces
  // RFC4180 quoting because it's a raw control character in the cell.
  assert.equal(cell, '"\'\rstartsWithCR"');
});

// The adapter used to keep its own copy of the guard, one that anchored the
// trigger characters at offset 0, while the SDK's `ExportNamespace` had the
// hardened one
// that looks PAST leading invisibles (#1944) -- so the same name exported
// guarded through `bim.export.csv()` and unguarded through this adapter, and
// deleting this copy's guard outright left the whole file green. Both now call
// `escapeCsvCell` from `@ifc-lite/export` -- the one canonical TS escaper,
// reached via `export-adapter.ts:114`. This pins that it is reached.
test('export.csv guards a trigger hidden behind an invisible character (#1944)', () => {
  for (const prefix of ['\u{FEFF}', '\u{200B}', '\u{200E}', '\u{00A0}', '\u{2028}']) {
    const [cell] = csvCellsFor({ 1: `${prefix}=HYPERLINK("http://evil")` });
    assert.equal(
      cell.replace(/^"/, '').startsWith("'"),
      true,
      `prefix U+${prefix.codePointAt(0)!.toString(16).toUpperCase()} must still be guarded, got ${JSON.stringify(cell)}`,
    );
  }
});

test('export.csv escapeCsv leaves a benign value unprefixed and unquoted', () => {
  const [cell] = csvCellsFor({ 1: 'NormalValue' });
  assert.equal(cell, 'NormalValue');
});

test('export.csv escapeCsv quotes a value containing the separator', () => {
  const [cell] = csvCellsFor({ 1: 'Contains, comma' });
  assert.equal(cell, '"Contains, comma"');
});

test('export.csv escapeCsv quotes and doubles embedded double-quotes', () => {
  const [cell] = csvCellsFor({ 1: 'Has "quotes" inside' });
  assert.equal(cell, '"Has ""quotes"" inside"');
});

test('export.csv escapeCsv quotes a value containing a newline', () => {
  // The escaped cell itself carries a raw '\n', so it can't be recovered
  // by splitting the whole CSV output on '\n' (that's exactly what RFC4180
  // quoting protects against) — assert on the full output string instead.
  const adapter = createExportAdapter(makeCsvFixtureStore({ 1: 'Line1\nLine2' }));
  const out = adapter.csv([{ modelId: LEGACY_MODEL_ID, expressId: 1 }], { columns: ['Name'] }) as string;
  assert.equal(out, 'Name\n"Line1\nLine2"');
});

// ─── sdk.export.ifc() must honor the Class-tab filter (#4328 follow-up) ──
//
// #4333 fixed the dialog paths (ExportDialog/GLBExportDialog) by routing
// them through `resolveExportVisibility`, the single resolver that combines
// hidden/isolated state with `classFilter` (Class tab), `selectedStoreys`,
// and `typeVisibility`. This adapter's own `resolveVisibilityFilterSets`
// was left untouched — it only ever read the hidden/isolated sets and
// never `classFilter` at all, so `sdk.export.ifc(refs, { visibleOnly: true })` still reproduced
// the original #4328 bug for the scripting/extension surface: filter the
// Class tab to `IfcWallStandardCase` and the whole model still comes out.

type MockEntityRef = {
  expressId: number;
  type: string;
  byteOffset: number;
  byteLength: number;
  lineNumber: number;
};

/** Same synthetic-store shape `exportVisibility.classfilter-e2e.test.ts` uses. */
function buildParsedStore(entries: Array<[number, string, string]>): IfcDataStore {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const byId = new Map<number, MockEntityRef>();
  const byType = new Map<string, number[]>();
  let offset = 0;

  for (const [id, type, text] of entries) {
    const encoded = encoder.encode(text);
    const upper = type.toUpperCase();
    byId.set(id, { expressId: id, type: upper, byteOffset: offset, byteLength: encoded.byteLength, lineNumber: 0 });
    if (!byType.has(upper)) byType.set(upper, []);
    byType.get(upper)!.push(id);
    parts.push(encoded);
    offset += encoded.byteLength;
  }

  const source = new Uint8Array(offset);
  let position = 0;
  for (const part of parts) {
    source.set(part, position);
    position += part.byteLength;
  }

  return {
    fileSize: offset,
    schemaVersion: 'IFC4',
    entityCount: entries.length,
    parseTime: 0,
    source: asSourceBytes(source),
    entityIndex: { byId, byType },
  } as unknown as IfcDataStore;
}

const PROJECT = "#1=IFCPROJECT('0proj0000000000000000',$,'P',$,$,$,$,$,$);\n";
const STOREY = "#2=IFCBUILDINGSTOREY('0stor0000000000000000',$,'S',$,$,$,$,$,$,0.);\n";
const WALL = "#3=IFCWALLSTANDARDCASE('0wall0000000000000000',$,'Wall',$,$,$,$,$);\n";
const DOOR = "#4=IFCDOOR('0door0000000000000000',$,'Door',$,$,$,$,$,$,$,$);\n";

/** `adapter.ifc()` returns `string | Uint8Array` depending on caller
 *  option — decode to a plain string for content assertions either way. */
function decodeIfcOutput(out: string | Uint8Array): string {
  return typeof out === 'string' ? out : new TextDecoder().decode(out);
}

function buildFourEntityStore(): IfcDataStore {
  return buildParsedStore([
    [1, 'IFCPROJECT', PROJECT],
    [2, 'IFCBUILDINGSTOREY', STOREY],
    [3, 'IFCWALLSTANDARDCASE', WALL],
    [4, 'IFCDOOR', DOOR],
  ]);
}

describe('sdk.export.ifc() must honor classFilter when refs cover the whole model (#4328)', () => {
  beforeEach(() => {
    useViewerStore.getState().resetViewerState();
  });

  it('classFilter=IfcWallStandardCase + visibleOnly + all-model refs -> only the wall (plus structural scaffolding) is exported', () => {
    const dataStore = buildFourEntityStore();
    useViewerStore.setState({
      models: new Map(),
      ifcDataStore: dataStore,
      hiddenEntities: new Set(),
      isolatedEntities: null,
      classFilter: { ids: new Set([3]), label: 'IfcWallStandardCase' },
    });

    const adapter = createExportAdapter(useViewerStore as unknown as StoreApi);
    const allRefs = [1, 2, 3, 4].map((expressId) => ({ modelId: LEGACY_MODEL_ID, expressId }));
    const out = decodeIfcOutput(adapter.ifc(allRefs, { visibleOnly: true }));

    assert.ok(out.includes('IFCPROJECT'), 'IfcProject must survive visibleOnly (structural scaffolding)');
    assert.ok(out.includes('IFCBUILDINGSTOREY'), 'IfcBuildingStorey must survive visibleOnly (structural scaffolding)');
    assert.ok(out.includes('IFCWALLSTANDARDCASE'), 'the class-filtered wall must be exported');
    assert.ok(!out.includes('IFCDOOR'), '#4328: the door excluded by the class filter must NOT be exported');
  });

  it('no filter active + visibleOnly + all-model refs -> full export, unchanged (both directions)', () => {
    const dataStore = buildFourEntityStore();
    useViewerStore.setState({
      models: new Map(),
      ifcDataStore: dataStore,
      hiddenEntities: new Set(),
      isolatedEntities: null,
      classFilter: null,
    });

    const adapter = createExportAdapter(useViewerStore as unknown as StoreApi);
    const allRefs = [1, 2, 3, 4].map((expressId) => ({ modelId: LEGACY_MODEL_ID, expressId }));
    const out = decodeIfcOutput(adapter.ifc(allRefs, { visibleOnly: true }));

    assert.ok(out.includes('IFCPROJECT'));
    assert.ok(out.includes('IFCBUILDINGSTOREY'));
    assert.ok(out.includes('IFCWALLSTANDARDCASE'), 'no filter must not drop the wall');
    assert.ok(out.includes('IFCDOOR'), 'no filter must not drop the door either');
  });

  it('explicit refs (a subset) win over an active classFilter — selection-limiting is unaffected', () => {
    const dataStore = buildFourEntityStore();
    useViewerStore.setState({
      models: new Map(),
      ifcDataStore: dataStore,
      hiddenEntities: new Set(),
      isolatedEntities: null,
      // Class filter says "only walls" — but the caller explicitly asked
      // for the door (id 4). An explicit selection must not be narrowed
      // (or broadened) by a filter the caller never mentioned.
      classFilter: { ids: new Set([3]), label: 'IfcWallStandardCase' },
    });

    const adapter = createExportAdapter(useViewerStore as unknown as StoreApi);
    // Explicit subset: just the door. entityCount is 4, so this is < 4 and
    // hits the "shouldLimitToSelection" branch — untouched by this fix.
    const doorRef = [{ modelId: LEGACY_MODEL_ID, expressId: 4 }];
    const out = decodeIfcOutput(adapter.ifc(doorRef, {}));

    assert.ok(out.includes('IFCDOOR'), 'explicitly-requested door must be exported despite the class filter');
  });
});

describe('sdk.export.ifc() classifies refs against the edited model (#5249)', () => {
  beforeEach(() => useViewerStore.getState().resetViewerState());

  it('applies class visibility when refs cover a created entity and omit a deleted source entity', () => {
    const dataStore = buildFourEntityStore();
    const view = new MutablePropertyView(null, LEGACY_MODEL_ID);
    view.setExpressIdWatermark(4);
    view.deleteEntity(4);
    const created = view.createEntity('IfcDoor', ['0newdoor0000000000000', null, 'New door']);
    useViewerStore.setState({
      models: new Map(), ifcDataStore: dataStore,
      mutationViews: new Map([[LEGACY_MUTATION_MODEL_ID, view]]),
      hiddenEntities: new Set(), isolatedEntities: null,
      classFilter: { ids: new Set([3]), label: 'IfcWallStandardCase' },
    });

    const refs = [1, 2, 3, created.expressId].map(expressId => ({ modelId: LEGACY_MODEL_ID, expressId }));
    const out = decodeIfcOutput(createExportAdapter(useViewerStore as unknown as StoreApi).ifc(refs, { visibleOnly: true }));
    assert.ok(out.includes('IFCWALLSTANDARDCASE'));
    assert.ok(!out.includes('0newdoor0000000000000'), 'created door must obey the class filter for full-model refs');
  });

  it('isolates source-only refs when a created entity makes them a partial selection', () => {
    const dataStore = buildFourEntityStore();
    const view = new MutablePropertyView(null, LEGACY_MODEL_ID);
    view.setExpressIdWatermark(4);
    view.createEntity('IfcDoor', ['0newdoor0000000000001', null, 'New door']);
    useViewerStore.setState({
      models: new Map(), ifcDataStore: dataStore,
      mutationViews: new Map([[LEGACY_MUTATION_MODEL_ID, view]]),
      hiddenEntities: new Set(), isolatedEntities: null, classFilter: null,
    });

    const refs = [1, 2, 3, 4].map(expressId => ({ modelId: LEGACY_MODEL_ID, expressId }));
    const out = decodeIfcOutput(createExportAdapter(useViewerStore as unknown as StoreApi).ifc(refs, {}));
    assert.ok(out.includes('IFCDOOR'), 'selected source door still exports');
    assert.ok(!out.includes('0newdoor0000000000001'), 'unselected created door must not be exported');
  });
});

// ─── resolveVisibilityFilterSets: "full model" is coverage, not cardinality
// ───────────────────────────────────────────────────────────────────────
//
// The bare `selectedExpressIds.size < entityCount` check that predates this
// PR classifies ANY refs set that isn't smaller than the model as "full
// model" — including one made entirely of ids that don't exist in the
// model, which satisfies "not smaller" while covering none of the model.
// That silently routed into `resolveExportVisibility()` and dumped the
// whole model regardless of what the caller named (reproduced live:
// nonexistent ids against a 4-entity model produced a full export).
// Membership (`hasEntity`) is now required alongside cardinality before a
// refs set counts as "full model".

describe('resolveVisibilityFilterSets: full-model classification requires membership, not just cardinality', () => {
  it('refs == entityCount but none of the ids exist -> isolates (not full model)', () => {
    const hasEntity = (id: number) => [1, 2, 3, 4].includes(id);
    const result = resolveVisibilityFilterSets(
      useViewerStore.getState(),
      LEGACY_MODEL_ID,
      new Set([901, 902, 903, 904]), // 4 bogus ids, entityCount is 4
      4,
      hasEntity,
    );
    assert.equal(result.visibleOnly, true, 'must NOT be classified as full model');
    assert.deepEqual([...(result.isolatedEntityIds ?? [])].sort(), [901, 902, 903, 904]);
  });

  it('refs == entityCount, mixed real + nonexistent ids -> isolates to exactly the named refs', () => {
    const hasEntity = (id: number) => [1, 2, 3, 4].includes(id);
    const result = resolveVisibilityFilterSets(
      useViewerStore.getState(),
      LEGACY_MODEL_ID,
      new Set([1, 2, 3, 999]), // 3 real + 1 bogus, entityCount is 4
      4,
      hasEntity,
    );
    assert.equal(result.visibleOnly, true, 'a set with even one non-member id is not a full-model cover');
    assert.deepEqual([...(result.isolatedEntityIds ?? [])].sort(), [1, 2, 3, 999]);
  });

  it('refs.size > entityCount (bogus ids) -> isolates (the predating `size < entityCount` check fell through to "full" here too — also fixed)', () => {
    const hasEntity = (id: number) => [1, 2, 3, 4].includes(id);
    const result = resolveVisibilityFilterSets(
      useViewerStore.getState(),
      LEGACY_MODEL_ID,
      new Set([901, 902, 903, 904, 905]),
      4,
      hasEntity,
    );
    assert.equal(result.visibleOnly, true);
    assert.deepEqual([...(result.isolatedEntityIds ?? [])].sort(), [901, 902, 903, 904, 905]);
  });

  it('refs a true subset of real ids -> isolates to exactly those refs', () => {
    const hasEntity = (id: number) => [1, 2, 3, 4].includes(id);
    const result = resolveVisibilityFilterSets(
      useViewerStore.getState(),
      LEGACY_MODEL_ID,
      new Set([3]),
      4,
      hasEntity,
    );
    assert.equal(result.visibleOnly, true);
    assert.deepEqual([...(result.isolatedEntityIds ?? [])], [3]);
  });

  it('refs exactly the real full set -> routes through resolveExportVisibility (genuine full model)', () => {
    useViewerStore.getState().resetViewerState();
    useViewerStore.setState({
      models: new Map(),
      hiddenEntities: new Set([2]),
      isolatedEntities: null,
      classFilter: null,
    });
    const hasEntity = (id: number) => [1, 2, 3, 4].includes(id);
    const result = resolveVisibilityFilterSets(
      useViewerStore.getState(),
      LEGACY_MODEL_ID,
      new Set([1, 2, 3, 4]),
      4,
      hasEntity,
    );
    assert.equal(result.visibleOnly, false, 'a verified full-model cover must route through resolveExportVisibility');
    assert.deepEqual([...result.hiddenEntityIds].sort(), [2]);
  });

  it('sdk.export.ifc(): nonexistent ids sized to entityCount must NOT dump the full model (#4333 defect)', () => {
    const dataStore = buildFourEntityStore();
    useViewerStore.getState().resetViewerState();
    useViewerStore.setState({
      models: new Map(),
      ifcDataStore: dataStore,
      hiddenEntities: new Set(),
      isolatedEntities: null,
      classFilter: null,
    });

    const adapter = createExportAdapter(useViewerStore as unknown as StoreApi);
    const bogusRefs = [901, 902, 903, 904].map((expressId) => ({ modelId: LEGACY_MODEL_ID, expressId }));
    const out = decodeIfcOutput(adapter.ifc(bogusRefs, { visibleOnly: true }));

    assert.ok(!out.includes('IFCDOOR'), 'door must not appear: it was never named and refs do not cover the model');
    assert.ok(!out.includes('IFCWALLSTANDARDCASE'), 'wall must not appear: it was never named and refs do not cover the model');
  });
});

/**
 * #4738: `bim.export.ifc()` with no ref list means "no isolation filter", the
 * whole model. The namespace refuses an EMPTY list (a filter that matched
 * nothing) and this adapter refuses one too, so "absent" has to arrive here as
 * something other than `[]` or the viewer is the one backend where the
 * documented whole-model call always throws.
 *
 * Driven through `createBimContext` rather than the adapter alone, because the
 * defect lives in the handover: the namespace is what turns an omitted
 * argument into whatever the adapter sees.
 */
describe('sdk.export.ifc() hands on the warnings of the export (#14672)', () => {
  beforeEach(() => useViewerStore.getState().resetViewerState());

  it('calls onWarnings for a value saved without its unit', () => {
    const view = new MutablePropertyView(null, LEGACY_MODEL_ID);
    view.setProperty(3, 'Pset_New', 'A', 2, PropertyValueType.Real, 'furlong', false, 'IFCLENGTHMEASURE');
    useViewerStore.setState({ models: new Map(), ifcDataStore: buildFourEntityStore(), mutationViews: new Map([[LEGACY_MUTATION_MODEL_ID, view]]) });
    const store = useViewerStore as unknown as StoreApi;
    const warnings: string[] = [];
    createExportAdapter(store).ifc(undefined, { onWarnings: (list: readonly string[]) => warnings.push(...list) });
    assert.equal(warnings.filter(warning => warning.includes('The unit "furlong" could not be written for Pset_New.A of ')).length, 1);
    assert.throws(() => createExportAdapter(store).ifc(undefined, { onWarnings: 'no function' }), /onWarnings\?/);
  });
});

describe('sdk.export.ifc() with no ref list exports the whole model (#4738)', () => {
  beforeEach(() => {
    useViewerStore.getState().resetViewerState();
  });

  /** The shipping assembly: the real namespace over the real viewer backend. */
  function bimOverViewer() {
    return createBimContext({ backend: new LocalBackend(useViewerStore as unknown as StoreApi) });
  }

  it('omitting the argument exports every entity of the active model', () => {
    const dataStore = buildFourEntityStore();
    useViewerStore.setState({
      models: new Map(),
      ifcDataStore: dataStore,
      hiddenEntities: new Set(),
      isolatedEntities: null,
      classFilter: null,
    });

    // RED before the fix: threw "export.ifc: expected at least one entity
    // reference", because the namespace handed the adapter `[]`.
    const out = decodeIfcOutput(bimOverViewer().export.ifc());

    assert.ok(out.includes('IFCWALLSTANDARDCASE'), 'no filter must export the wall');
    assert.ok(out.includes('IFCDOOR'), 'no filter must export the door too');
    assert.ok(out.includes('IFCPROJECT'));
  });

  it('an empty ref list is still refused, so the distinction is real', () => {
    useViewerStore.setState({
      models: new Map(),
      ifcDataStore: buildFourEntityStore(),
      hiddenEntities: new Set(),
      isolatedEntities: null,
      classFilter: null,
    });

    assert.throws(() => bimOverViewer().export.ifc([]), /matched nothing/);
  });
});

it('#11247 returns STEP synchronously from a standalone adapter without preparation', () => {
  useViewerStore.getState().resetViewerState();
  try {
    useViewerStore.setState({ ifcDataStore: buildFourEntityStore() });
    const content = createExportAdapter(useViewerStore as unknown as StoreApi).ifc(undefined, { schema: 'IFC2X3' });
    assert.match(decodeIfcOutput(content), /FILE_SCHEMA\(\('IFC2X3'\)\)/);
    assert.match(decodeIfcOutput(content), /IFCWALL(?:STANDARDCASE)?\(/);
  } finally {
    useViewerStore.getState().resetViewerState();
  }
});

test('schedule ids over-reserve declaration text in strings and comments (#13370, edited=false)', () => {
  const source = SAMPLE_STEP.replace('#10=IFCOWNERHISTORY', `#2=IFCTEXT('first
#999/**/=IFCOWNERHISTORY($);
last');
/* comment ;
#998=IFCOWNERHISTORY($);
*/
#10=/**/IFCOWNERHISTORY`);
  const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
  assert.match(out, /#1000=IFCWORKSCHEDULE\('[^']+',#10,/);
  // On edited exports, `#N=TYPE(` anywhere inside a literal hits the accepted false refusal.
  assert.throws(
    () => injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
    malformedRecordRefusal('2', 'IFCTEXT', RECORD_BOUNDARY_DETAIL),
  );
});

test('schedule ids over-reserve non-boundary declaration text in strings and comments (#13370, edited=true)', () => {
  const spaceLeadRecordLike = SAMPLE_STEP.replace('#10=IFCOWNERHISTORY', `#2=IFCTEXT('first #999/**/=IFCOWNERHISTORY($);
last');
/* comment ;
#998=IFCOWNERHISTORY($);
*/
#10=/**/IFCOWNERHISTORY`);
  const uneditedOut = injectScheduleIntoStep(spaceLeadRecordLike, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
  assert.match(uneditedOut, /#1000=IFCWORKSCHEDULE\('[^']+',#10,/);
  assert.throws(
    () => injectScheduleIntoStep(spaceLeadRecordLike, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
    malformedRecordRefusal('2', 'IFCTEXT', RECORD_BOUNDARY_DETAIL),
  );

  const source = SAMPLE_STEP.replace('#10=IFCOWNERHISTORY', `#2=IFCTEXT('first #999/**/=IFCOWNERHISTORY;
last');
/* comment ;
#998=IFCOWNERHISTORY($);
*/
#10=/**/IFCOWNERHISTORY`);
  const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true });
  assert.match(out, /#1000=IFCWORKSCHEDULE\('[^']+',#10,/);
});

for (const head of ['#77/**/=', '#77=/**/']) {
  test(`deleting the schedule removes ${head}IFCTASK and its relation (#13370)`, () => {
    const source = SAMPLE_STEP.replace('#12=IFCWALL', `${head}IFCTASK('task',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);
#78=IFCRELASSIGNSTOPROCESS('rel',#10,$,$,(#11),$,#77,$);
#12=IFCWALL`);
    assert.equal(injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true }), SAMPLE_STEP);
  });
}

test('scheduleSourceIds resyncs past an undoubled apostrophe on unedited exports while edited exports refuse (#13370 code review 1)', () => {
  const cases = [
    {
      label: 'following records on new lines',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('it's',$);
#6=IFCWALL('wall-A-gid',#900,'W',$,$,$,$,$,$);
#900=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);`,
    },
    {
      label: 'commented owner head after stray apostrophe',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('it's',$);
#6=IFCWALL('wall-A-gid',#900,'W',$,$,$,$,$,$);
#900 /* id */=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);`,
    },
    {
      label: 'following record on same line after semicolon',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('it's',$);#900=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);`,
    },
  ];
  for (const { label, body } of cases) {
    const source = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('test'),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${body}\nENDSEC;\nEND-ISO-10303-21;\n`;
    const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
    assert.match(out, /#901=IFCWORKSCHEDULE\('[^']+',\$,/, label);
    assert.throws(
      () => injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
      malformedRecordRefusal('5', 'IFCWALL'),
      `${label} refuses when scheduleIsEdited=true`,
    );
  }
});

test('resync after an undoubled apostrophe accepts leading STEP comments on unedited exports while edited exports refuse (#13370 code review round 2 finding 2)', () => {
  const cases = [
    {
      label: 'commented declaration after newline',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCTASK('it's',#900,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);
/* owner */ #900=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);`,
    },
    {
      label: 'commented declaration on same line after semicolon',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCTASK('it's',#900,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.); /* owner */ #900=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);`,
    },
  ];
  for (const { label, body } of cases) {
    const source = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('test'),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${body}\nENDSEC;\nEND-ISO-10303-21;\n`;
    const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
    assert.match(out, /#901=IFCWORKSCHEDULE\('[^']+',\$,/, `${label} (edited=false)`);
    assert.ok(out.includes('/* owner */ #900=IFCOWNERHISTORY('), `${label} preserves #900 (edited=false)`);
    for (const schedule of [makeGeneratedSchedule(), null] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        malformedRecordRefusal('5', 'IFCTASK'),
        `${label} refuses #5 when scheduleIsEdited=true`,
      );
    }
  }
});

test('stepDeclarations stops on unclosed comments and unterminated quotes on unedited exports while edited exports refuse (#13370 code review round 4 finding 3)', async () => {
  const cases = [
    {
      label: 'unclosed comment after string literal (closed < 0)',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('Note' /* x',$);
#900=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);`,
      expectedIds: [1],
      expectedScheduleHead: '#901=IFCWORKSCHEDULE(',
      refusalPattern: /Cannot rewrite the schedule: record #5 \(IFCWALL\) has an unclosed comment/,
    },
    {
      label: 'unclosed comment inside declaration',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('g',$,/* unclosed comment);
#900=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);`,
      expectedIds: [1],
      expectedScheduleHead: '#901=IFCWORKSCHEDULE(',
      refusalPattern: /Cannot rewrite the schedule: record #5 \(IFCWALL\) has an unclosed comment/,
    },
    {
      label: 'unclosed comment outside declaration',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('g',$,$);
/* stray unclosed comment
#900=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);`,
      expectedIds: [1, 5],
      expectedScheduleHead: '#901=IFCWORKSCHEDULE(',
      refusalPattern: /Cannot rewrite the schedule: malformed STEP text at character offset \d+ has an unclosed comment/,
    },
    {
      label: 'unclosed comment inside IFCOWNERHISTORY reserves #5 without resolving OwnerHistory',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,/* unclosed);`,
      expectedIds: [1],
      expectedScheduleHead: '#6=IFCWORKSCHEDULE(',
      refusalPattern: /Cannot rewrite the schedule: record #5 \(IFCOWNERHISTORY\) has an unclosed comment/,
    },
    {
      label: 'unterminated string literal with no closing quote',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('unterminated,$);
#900=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);`,
      expectedIds: [1],
      expectedScheduleHead: '#901=IFCWORKSCHEDULE(',
      refusalPattern: /Cannot rewrite the schedule: record #5 \(IFCWALL\) has an unterminated string literal/,
    },
    {
      label: 'trivia between #digits and = in stopped tail',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('unterminated,$);
#900 /* id */ = IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);`,
      expectedIds: [1],
      expectedScheduleHead: '#901=IFCWORKSCHEDULE(',
      refusalPattern: /Cannot rewrite the schedule: record #5 \(IFCWALL\) has an unterminated string literal/,
    },
    {
      label: 'closed leading comment before stopped statement conservatively reserves commented id without resolving owner',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
/* #9999=IFCWALL(1); */
#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,/* unclosed);`,
      expectedIds: [1],
      expectedScheduleHead: '#10000=IFCWORKSCHEDULE(',
      refusalPattern: /Cannot rewrite the schedule: record #5 \(IFCOWNERHISTORY\) has an unclosed comment/,
    },
  ];
  for (const { label, body, expectedIds, expectedScheduleHead, refusalPattern } of cases) {
    const source = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('test'),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${body}\nENDSEC;\nEND-ISO-10303-21;\n`;
    const scan = await scanIfcEntities(new TextEncoder().encode(source).buffer as ArrayBuffer, { disableWorkerScan: true });
    assert.deepEqual(scan.entityRefs.map(r => r.expressId), expectedIds, `${label}: core scanner parity`);
    const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
    assert.ok(out.includes(expectedScheduleHead), `${label} allocates ${expectedScheduleHead} (edited=false)`);
    const scheduleLine = out.split('\n').find(line => line.startsWith(expectedScheduleHead));
    assert.ok(scheduleLine && /IFCWORKSCHEDULE\('[^']+',\$,/.test(scheduleLine), `${label} leaves OwnerHistory as $ (edited=false)`);
    for (const schedule of [makeGeneratedSchedule(), null] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        refusalPattern,
        `${label} refuses when scheduleIsEdited=true`,
      );
    }
  }

  const stripSource = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('test'),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);\n#5=IFCWALL('g',$,/* unclosed);\n#900=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\nENDSEC;\nEND-ISO-10303-21;\n`;
  assert.throws(
    () => injectScheduleIntoStep(stripSource, null, STUB_STORE, { scheduleIsEdited: true }),
    /Cannot rewrite the schedule: record #5 \(IFCWALL\) has an unclosed comment/,
    'early-stop before trailing #900=IFCTASK refuses when stripping',
  );
  assert.equal(
    injectScheduleIntoStep(stripSource, null, STUB_STORE, { scheduleIsEdited: false }),
    stripSource,
    'unedited null export stays untouched when file has unclosed comment',
  );
});

test('resyncStatement ignores fake heads inside later string literals on unedited exports while edited exports refuse (#13370 code review round 2 finding 4)', () => {
  const semiLiteral = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCTASK('it's',#10,'see;#9999=x',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL",
  );
  const semiOut = injectScheduleIntoStep(semiLiteral, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
  assert.match(semiOut, /#10000=IFCWORKSCHEDULE\('[^']+',#10,/, 'semi fake head over-reserved safely (edited=false)');
  assert.throws(
    () => injectScheduleIntoStep(semiLiteral, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
    malformedRecordRefusal('5', 'IFCTASK'),
    'semi fake head refuses (edited=true)',
  );

  const newlineLiteral = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCTASK('it's',#10,'see\n#9999=IFCWALL(1)',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL",
  );
  const newlineOut = injectScheduleIntoStep(newlineLiteral, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
  assert.match(newlineOut, /#10000=IFCWORKSCHEDULE\('[^']+',#10,/, 'newline fake head over-reserved safely (edited=false)');
  assert.throws(
    () => injectScheduleIntoStep(newlineLiteral, null, STUB_STORE, { scheduleIsEdited: true }),
    malformedRecordRefusal('5', 'IFCTASK'),
    'newline fake head refuses (edited=true)',
  );

  const complexSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCWALL('it's',$);\n#900=(IFCA(1)IFCB(2));\n#12=IFCWALL",
  );
  const complexOut = injectScheduleIntoStep(complexSource, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
  assert.match(complexOut, /#901=IFCWORKSCHEDULE\('[^']+',#10,/, 'complex instance still reserved (edited=false)');
  assert.throws(
    () => injectScheduleIntoStep(complexSource, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
    malformedRecordRefusal('5', 'IFCWALL'),
    'complex source with malformed #5 refuses (edited=true)',
  );
});

test('resyncStatement ends at non-ASCII and user-defined record heads on unedited exports while edited exports refuse (#13370 code review round 3 finding 3)', () => {
  const heads = [
    { label: 'non-ASCII keyword', line: '#6=ÄWALL(1);' },
    { label: 'user-defined ! keyword', line: '#6=!USERDEF(1);' },
    { label: 'NBSP before keyword', line: "#6=\u00a0IFCWALL('g',$);" },
    { label: 'NBSP after keyword', line: "#6=IFCWALL\u00a0('g',$);" },
    { label: 'non-ASCII keyword with comment before paren', line: '#6=ÄWALL/* c */(1);' },
  ];
  for (const { label, line } of heads) {
    const body = `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);\n#5=IFCWALL('it's',$);\n${line}`;
    const source = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('test'),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${body}\nENDSEC;\nEND-ISO-10303-21;\n`;
    const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
    assert.match(out, /#7=IFCWORKSCHEDULE\(/, `${label} must reserve #6 (edited=false)`);
    assert.throws(
      () => injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
      malformedRecordRefusal('5', 'IFCWALL'),
      `${label} refuses #5 (edited=true)`,
    );
  }

  const fakeHeadInUncleanLiteral = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCWALL('it's; #9999=x',$);\n#12=IFCWALL",
  );
  const out = injectScheduleIntoStep(fakeHeadInUncleanLiteral, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
  assert.match(out, /#10000=IFCWORKSCHEDULE\('[^']+',#10,/, 'fake #9999=x inside unclean literal is over-reserved safely (edited=false)');
  assert.throws(
    () => injectScheduleIntoStep(fakeHeadInUncleanLiteral, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
    malformedRecordRefusal('5', 'IFCWALL'),
    'fake #9999=x in malformed #5 refuses (edited=true)',
  );
});

test('followsArgDelimiter skips STEP comments before a literal during resync on unedited exports while edited exports refuse (#13370 code review round 3 finding 4)', () => {
  const taskCases = [
    {
      label: 'comment after comma before single-line fake head literal',
      line: "#5=IFCTASK('it's',#10,/* c */'see;#9999=IFCWALL(1)',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    },
    {
      label: 'comment after comma before single-line non-head literal',
      line: "#5=IFCTASK('it's',#10,/* c */'see;#9999=done',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    },
    {
      label: 'nested-opener comment after comma before multiline fake head literal',
      line: "#5=IFCTASK('it's',#10, /* a /* b */ 'see\n#9999=IFCWALL(1)',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    },
    {
      label: 'fake opener inside prior unclean literal before real comment and fake head literal',
      line: "#5=IFCTASK('it's /* fake', /* real */ 'see;#9999=IFCWALL(1)',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    },
  ];
  for (const { label, line } of taskCases) {
    const source = SAMPLE_STEP.replace('#12=IFCWALL', `${line}\n#12=IFCWALL`);
    const appendOut = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
    assert.match(appendOut, /#10000=IFCWORKSCHEDULE\('[^']+',#10,/, `${label} reserves #9999 safely (edited=false)`);
    for (const schedule of [makeGeneratedSchedule(), null] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        malformedRecordRefusal('5', 'IFCTASK'),
        `${label} refuses #5 when scheduleIsEdited=true`,
      );
    }
  }

  const twoRecordSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCTASK('it's,');#2=IFCWALL(',',1);\n#12=IFCWALL",
  );
  assert.throws(
    () => injectScheduleIntoStep(twoRecordSource, null, STUB_STORE, { scheduleIsEdited: true }),
    malformedRecordRefusal('5', 'IFCTASK'),
    'resynced two-record #5 refuses when scheduleIsEdited=true',
  );

  const parenSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCWALL('it's',(/* c */'see\n#9999=IFCWALL(1)'));\n#12=IFCWALL",
  );
  const parenOut = injectScheduleIntoStep(parenSource, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
  assert.match(parenOut, /#10000=IFCWORKSCHEDULE\('[^']+',#10,/, 'comment after open paren reserves #9999 safely (edited=false)');
  assert.throws(
    () => injectScheduleIntoStep(parenSource, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
    malformedRecordRefusal('5', 'IFCWALL'),
    'comment after open paren with malformed #5 refuses (edited=true)',
  );
});

test('followsArgDelimiter skips nested-opener comments after unclean literals on unedited exports while edited exports refuse (#13370 code review round 4 finding 4)', () => {
  const cases = [
    {
      label: 'repro with */ and /* in unclean literal before nested-opener comment',
      line: "#5=IFCTASK('it's */ x /* y', /* a /* b */ 'see;#9999=IFCWALL(1)',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    },
    {
      label: 'consecutive comments after unclean literal with */ and /*',
      line: "#5=IFCTASK('it's */ x /* y', /* a */ /* b /* c */ 'see;#9999=IFCWALL(1)',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    },
    {
      label: 'multiline fake head literal after */ and /* in unclean literal and nested-opener comment',
      line: "#5=IFCTASK('it's */ x /* y', /* a /* b */ 'see\n#9999=IFCWALL(1)',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    },
  ];
  for (const { label, line } of cases) {
    const source = SAMPLE_STEP.replace('#12=IFCWALL', `${line}\n#12=IFCWALL`);
    const appendOut = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
    assert.match(appendOut, /#10000=IFCWORKSCHEDULE\('[^']+',#10,/, `${label} reserves #9999 safely (edited=false)`);
    for (const schedule of [makeGeneratedSchedule(), null] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        malformedRecordRefusal('5', 'IFCTASK'),
        `${label} refuses #5 when scheduleIsEdited=true`,
      );
    }
  }
});

test('maxReservedIdFrom requires record-head context and shares safe-integer validity (#13370 code review round 5 finding 2)', () => {
  const cases = [
    {
      label: 'fake assignment inside unterminated string literal',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('unterminated #9999=IFCWALL(1),$);`,
      expectedScheduleHead: '#10000=IFCWORKSCHEDULE(',
    },
    {
      label: 'fake head inside unclosed comment',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('g',$,/* unclosed #9999=IFCWALL(1));`,
      expectedScheduleHead: '#10000=IFCWORKSCHEDULE(',
    },
    {
      label: 'non-head semicolon assignment inside unclosed comment',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('g',$,/* unclosed; #9999=done);`,
      expectedScheduleHead: '#10000=IFCWORKSCHEDULE(',
    },
    {
      label: 'clean literal with semicolon fake head before unclosed comment',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('see;#9999=IFCWALL(1)',/* unclosed);`,
      expectedScheduleHead: '#10000=IFCWORKSCHEDULE(',
    },
    {
      label: 'clean literal with newline fake head before unclosed comment',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('see\n#9999=IFCWALL(1)',/* unclosed);`,
      expectedScheduleHead: '#10000=IFCWORKSCHEDULE(',
    },
    {
      label: 'real record head after semicolon on same line in stopped tail',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('unterminated,$);#900=IFCWALL(1);`,
      expectedScheduleHead: '#901=IFCWORKSCHEDULE(',
    },
    {
      label: 'unsafe integer express id in normal scan is ignored',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('ok',$);
#99999999999999999999=IFCWALL('a',$);`,
      expectedScheduleHead: '#6=IFCWORKSCHEDULE(',
    },
    {
      label: 'unsafe integer express id in early-stop tail is ignored',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('unterminated,$);
#99999999999999999999=IFCWALL(1);`,
      expectedScheduleHead: '#6=IFCWORKSCHEDULE(',
    },
  ];
  for (const { label, body, expectedScheduleHead } of cases) {
    const source = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('test'),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${body}\nENDSEC;\nEND-ISO-10303-21;\n`;
    const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
    assert.ok(out.includes(expectedScheduleHead), `${label} allocates ${expectedScheduleHead} (edited=false)`);
    if (label === 'unsafe integer express id in normal scan is ignored') {
      const editedOut = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true });
      assert.ok(editedOut.includes(expectedScheduleHead), `${label} allocates ${expectedScheduleHead} (edited=true)`);
    } else {
      assert.throws(
        () => injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
        /Cannot rewrite the schedule: record #5 \(IFCWALL\) has (?:an unterminated string literal|an unclosed comment)/,
        `${label} refuses malformed #5 (edited=true)`,
      );
    }
  }
});

test('maxReservedIdFrom reserves record heads immediately after skipped comments on unedited exports while edited exports refuse (#13370 code review round 6 finding 1)', () => {
  const cases = [
    {
      label: 'single-line comment followed by newline and record head with no later apostrophe',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('note /* x */
#6=IFCWALL(1);`,
      expectedScheduleHead: '#7=IFCWORKSCHEDULE(',
    },
    {
      label: 'CRLF and chained comment before record head',
      body: "#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);\n#5=IFCWALL('note /* x */\r\n/* y */#6=IFCWALL(1);",
      expectedScheduleHead: '#7=IFCWORKSCHEDULE(',
    },
    {
      label: 'multiline comment before complex instance record head',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('note /* x
*/#6=(IFCA(1)IFCB(2));`,
      expectedScheduleHead: '#7=IFCWORKSCHEDULE(',
    },
  ];
  for (const { label, body, expectedScheduleHead } of cases) {
    const source = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('test'),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${body}\nENDSEC;\nEND-ISO-10303-21;\n`;
    const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
    assert.ok(out.includes(expectedScheduleHead), `${label} allocates ${expectedScheduleHead} (edited=false)`);
    assert.throws(
      () => injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
      /Cannot rewrite the schedule: record #5 \(IFCWALL\) has an unterminated string literal/,
      `${label} refuses #5 (edited=true)`,
    );
  }
});

test('stepDeclarations yields unsafe-integer declarations for stripping while reserving only safe-integer maxId/ownerHistoryId (#13370 code review round 6 finding 5)', () => {
  const unsafeTask = "#99999999999999999999=IFCTASK('t',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";
  const unsafeTaskRel = "#6=IFCRELASSIGNSTOPROCESS('r1',#10,$,$,(#11),$,#99999999999999999999,$);";
  const unsafeWall = "#99999999999999999998=IFCWALL('w',#10,'W',$,$,$,$,$,$);";
  const unsafeWallRel = "#7=IFCRELASSIGNSTOPROCESS('r2',#10,$,$,(#11),$,#99999999999999999998,$);";
  const source = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    `${unsafeTask}\n${unsafeTaskRel}\n${unsafeWall}\n${unsafeWallRel}\n#12=IFCWALL`,
  );

  const stripped = injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!stripped.includes('#99999999999999999999=IFCTASK'), 'strips unsafe-integer IFCTASK');
  assert.ok(!stripped.includes('#6=IFCRELASSIGNSTOPROCESS'), 'drops relation referencing unsafe-integer IFCTASK');
  assert.ok(stripped.includes(unsafeWall), 'preserves distinct unsafe-integer IFCWALL');
  assert.ok(stripped.includes(unsafeWallRel), 'preserves relation referencing distinct unsafe-integer IFCWALL without IEEE-754 collision');

  const rewritten = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!rewritten.includes('#99999999999999999999=IFCTASK'), 'rewritten export strips unsafe-integer IFCTASK');
  assert.match(rewritten, /#13=IFCWORKSCHEDULE\('[^']+',#10,/, 'unsafe-integer ids do not bump maxId past #12');

  const unsafeOwnerStep = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('test'),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#99999999999999999999=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);
#11=IFCWALL('wall-A-gid',$,'A',$,$,$,$,$,$);
#12=IFCWALL('wall-B-gid',$,'B',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;
  const ownerOut = injectScheduleIntoStep(unsafeOwnerStep, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true });
  assert.match(ownerOut, /#13=IFCWORKSCHEDULE\('[^']+',\$,/, 'unsafe-integer IFCOWNERHISTORY is ignored and emitted as $');
  assert.ok(!ownerOut.includes('#1e+20'), 'never emits scientific-notation owner history id');
});

function makeParsedTask5Schedule(): ScheduleExtraction {
  return {
    hasSchedule: true,
    workCalendars: [],
    workSchedules: [],
    sequences: [],
    tasks: [{
      expressId: 5,
      globalId: 'task-1',
      name: 'T1',
      isMilestone: false,
      childGlobalIds: [],
      productExpressIds: [11],
      productGlobalIds: ['wall-A'],
      controllingScheduleGlobalIds: [],
    }],
  };
}

test('stripScheduleEntities refuses any malformed apostrophe record when schedule is edited and leaves non-edited exports unchanged (#13370)', () => {
  const framedTask = "#5=IFCTASK('t',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";
  const cases = [
    {
      label: 'non-resynced stray pair hiding #5 in IfcRelSequence',
      idKey: '30',
      typeLabel: 'IFCRELSEQUENCE',
      snippet: `${framedTask}\n#30=IFCRELSEQUENCE('g',#10,'Note', see',$,#5,#21,$,.USERDEFINED.,',x', y');`,
    },
    {
      label: 'non-resynced stray pair hiding #5 in IfcRelNests',
      idKey: '31',
      typeLabel: 'IFCRELNESTS',
      snippet: `${framedTask}\n#31=IFCRELNESTS('g',#10,'Note', see',$,#40,(#5,#41),',x', y');`,
    },
    {
      label: 'resynced stray pair hiding #5 in IfcRelSequence',
      idKey: '30',
      typeLabel: 'IFCRELSEQUENCE',
      snippet: `${framedTask}\n#30=IFCRELSEQUENCE('g',#10,'Note', see',$,#5,#21,$,.USERDEFINED.,',x');`,
    },
    {
      label: "'Bob's door #12' in unrelated IfcWall alongside task",
      idKey: '40',
      typeLabel: 'IFCWALL',
      snippet: "#12=IFCTASK('t12',#10,'T12',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#40=IFCWALL('g',#10,'Bob's door #12',$,$,$,$,$,$);",
    },
    {
      label: "'Bob's door #12' in unrelated IfcWall in schedule-free file",
      idKey: '40',
      typeLabel: 'IFCWALL',
      snippet: "#40=IFCWALL('g',#10,'Bob's door #12',$,$,$,$,$,$);",
    },
    {
      label: 'swallowed IFCTASK head under IfcRelAssignsToControl',
      idKey: '40',
      typeLabel: 'IFCRELASSIGNSTOCONTROL',
      snippet: "#40=IFCRELASSIGNSTOCONTROL('Owner's ctrl,',#10,$,$,(#11),$,#20);#6=IFCTASK(',',#10,$,$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);#2=ÄWALL(',',1);",
    },
    {
      label: 'swallowed IFCTASK head under IfcWall',
      idKey: '2',
      typeLabel: 'IFCWALL',
      snippet: "#2=IFCWALL('Owner's wall,',#10,$);#6=IFCTASK(',',#10,$,$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);#3=ÄWALL(',',1);",
    },
    {
      label: 'swallowed IFCTASK head under complex instance',
      idKey: '40',
      typeLabel: 'complex instance',
      snippet: "#40=(IFCA('Owner's a,')IFCB(1));#6=IFCTASK(',',#10,$,$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);#2=ÄWALL(',',1);",
    },
    {
      label: 'comment-marked resynced span in IfcRelSequence',
      idKey: '30',
      typeLabel: 'IFCRELSEQUENCE',
      snippet: `${framedTask}\n#30=IFCRELSEQUENCE('it's',#10,/* x;#9999=IFCWALL(1) */$,$,#5,#11,$,.FINISH_START.,$);`,
    },
    {
      label: 'comment-marked resynced span in IfcWall',
      idKey: '2',
      typeLabel: 'IFCWALL',
      snippet: "#2=IFCWALL('Owner's wall,',#10,'C:/*tmp');#3=ÄWALL(',',1);",
    },
    {
      label: 'resynced always-schedule IfcTask',
      idKey: '77',
      typeLabel: 'IFCTASK',
      snippet: "#77=IFCTASK('Pour slab's base',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    },
    {
      label: 'unsafe-integer malformed record',
      idKey: '99999999999999999999',
      typeLabel: 'IFCRELASSIGNSTOPROCESS',
      snippet: `${framedTask}\n#99999999999999999999=IFCRELASSIGNSTOPROCESS('it's',#10,/* c */'see;#9999=IFCWALL(1)',$,(#11),$,#5,$);`,
    },
    {
      label: 'multiple malformed records report the first malformed record',
      idKey: '40',
      typeLabel: 'IFCWALL',
      snippet: "#40=IFCWALL('g',#10,'Bob's door #12',$,$,$,$,$,$);\n#41=IFCRELSEQUENCE('g',#10,'Note's #5',$,#5,#21,$,$,.FINISH_START.);",
    },
  ] as const;

  const parsedSchedule = makeParsedTask5Schedule();
  for (const { label, idKey, typeLabel, snippet } of cases) {
    const source = SAMPLE_STEP.replace('#12=IFCWALL', `${snippet}\n#12=IFCWALL`);
    for (const [scheduleLabel, schedule] of [
      ['cleared schedule', null],
      ['edited generated schedule', makeGeneratedSchedule()],
      ['edited parsed schedule', parsedSchedule],
    ] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, malformedRecordRefusal(idKey, typeLabel));
          assert.ok(!err.message.includes('#1e+20'), 'never formats unsafe-integer id in scientific notation');
          return true;
        },
        `${label} (${scheduleLabel}): refuses with #${idKey} (${typeLabel})`,
      );
    }

    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited null export stays untouched`,
    );
    assert.equal(
      injectScheduleIntoStep(source, parsedSchedule, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited parsed export stays untouched`,
    );

    const bytes = new TextEncoder().encode(source);
    assert.equal(
      spliceScheduleIntoExport(
        { content: source },
        'model-1',
        STUB_STORE,
        { scheduleData: parsedSchedule, scheduleIsEdited: false, scheduleSourceModelId: 'model-1', loadedModelCount: 1 },
        'IFC4',
      ).content,
      source,
      `${label}: spliceScheduleIntoExport unedited string stays untouched`,
    );
    assert.deepEqual(
      spliceScheduleIntoExport(
        { content: bytes },
        'model-1',
        STUB_STORE,
        { scheduleData: null, scheduleIsEdited: false, scheduleSourceModelId: null, loadedModelCount: 1 },
        'IFC4',
      ).content,
      bytes,
      `${label}: spliceScheduleIntoExport unedited Uint8Array stays untouched`,
    );
    for (const content of [source, bytes] as const) {
      assert.throws(
        () => spliceScheduleIntoExport(
          { content },
          'model-1',
          STUB_STORE,
          { scheduleData: makeGeneratedSchedule(), scheduleIsEdited: true, scheduleSourceModelId: 'model-1', loadedModelCount: 1 },
          'IFC4',
        ),
        malformedRecordRefusal(idKey, typeLabel),
        `${label}: spliceScheduleIntoExport propagates refusal for ${typeof content === 'string' ? 'string' : 'Uint8Array'}`,
      );
    }
  }
});

test('stripScheduleEntities handles well-formed files with STEP comments around =, comments inside records, and escaped apostrophes (#13370)', () => {
  const stepWithCommentsAndEscapes = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    [
      "#5 /* id */ = /* eq */ IFCTASK /* t */ ('t',#10,'Task''s name',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.) /* end */ ;",
      "#30=IFCRELSEQUENCE('g',#10,/* don't #5 */'Bob''s door #5',$,#20,#21,$,.USERDEFINED.,'x');",
      "#31=IFCRELSEQUENCE('g',#10,'Bob'\n's #5',$,#20,#21,$,.USERDEFINED.,'x');",
      "#32=IFCRELSEQUENCE('g',#10,'Bob''s',$,#5,#21,$,$,.FINISH_START.);",
      "#33=IFCRELNESTS('mixed',#10,/* ' #5 */'Bob''s nest',$,#1,(#5 /* task */,#11));",
      "#34=IFCRELASSIGNSTOPRODUCT('prod',#10,'Bob''s prod',$,(#5,#11),$,#12);",
      "#900=(IFCA('Bob''s')IFCB(2));",
      '#12=IFCWALL',
    ].join('\n'),
  );

  const stripped = injectScheduleIntoStep(stepWithCommentsAndEscapes, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!stripped.includes('#5 /* id */ ='), 'strips always-schedule task with comments around = and escaped apostrophe');
  assert.ok(
    stripped.includes("#30=IFCRELSEQUENCE('g',#10,/* don't #5 */'Bob''s door #5',$,#20,#21,$,.USERDEFINED.,'x');"),
    'keeps sequence mentioning #5 only inside comment and escaped-quote literal',
  );
  assert.ok(
    stripped.includes("#31=IFCRELSEQUENCE('g',#10,'Bob'\n's #5',$,#20,#21,$,.USERDEFINED.,'x');"),
    'keeps sequence with wrapped literal continuation mentioning #5',
  );
  assert.ok(!stripped.includes('#32=IFCRELSEQUENCE'), 'drops sequence with real #5 reference outside strings/comments');
  assert.ok(
    stripped.includes("#33=IFCRELNESTS('mixed',#10,'Bob''s nest',$,#1,(#11));"),
    'prunes #5 from IfcRelNests with comments and escaped apostrophe while keeping #11',
  );
  assert.ok(
    stripped.includes("#34=IFCRELASSIGNSTOPRODUCT('prod',#10,'Bob''s prod',$,(#11),$,#12);"),
    'prunes #5 from IfcRelAssignsToProduct while preserving #11',
  );
  assert.ok(stripped.includes("#900=(IFCA('Bob''s')IFCB(2));"), 'preserves well-formed complex instance');

  const rewritten = injectScheduleIntoStep(stepWithCommentsAndEscapes, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!rewritten.includes('#5 /* id */ ='), 'rewritten export strips original task');
  assert.match(rewritten, /#901=IFCWORKSCHEDULE\('[^']+',#10,/, 'rewritten export reserves #900 complex instance');
});

test('stripScheduleEntities scans 100k quote-free records before a quoted record in linear time (#13370 refusal review finding 1)', () => {
  const quoteFreeCount = 100_000;
  const quoteFreeLines: string[] = [];
  for (let i = 1; i <= quoteFreeCount; i++) {
    quoteFreeLines.push(`#${i}=IFCWALL(1);`);
  }
  const makeSynthetic = (tailRecord: string) => [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    ...quoteFreeLines,
    "#100001=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    tailRecord,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');

  const synthetic = makeSynthetic("#100002=IFCWALL('ok');");
  const origIndexOf = String.prototype.indexOf;
  let quoteIndexOfCalls = 0;
  let quoteScannedChars = 0;
  let stripped = '';

  // Temporary prototype spy to measure O(1) quote-scan calls without wall-clock flakiness.
  String.prototype.indexOf = function indexOfSpy(this: string, search: string, fromIndex?: number): number {
    const start = fromIndex === undefined ? 0 : Math.max(0, Math.min(this.length, Math.trunc(Number(fromIndex) || 0)));
    const hit = origIndexOf.call(this, search, fromIndex);
    if (search === "'") {
      quoteIndexOfCalls++;
      quoteScannedChars += hit >= 0 ? hit - start + 1 : this.length - start;
    }
    return hit;
  };
  try {
    stripped = injectScheduleIntoStep(synthetic, null, STUB_STORE, { scheduleIsEdited: true });
  } finally {
    String.prototype.indexOf = origIndexOf;
  }

  assert.ok(quoteIndexOfCalls < 100, `expected O(1) quote indexOf calls across 100k quote-free records, got ${quoteIndexOfCalls}`);
  assert.ok(quoteScannedChars <= synthetic.length * 4, `expected linear quote scan <= ${synthetic.length * 4} chars, got ${quoteScannedChars}`);
  assert.ok(!stripped.includes('#100001=IFCTASK'), 'trailing IFCTASK must be stripped');
  assert.ok(stripped.includes('#1=IFCWALL(1);'), 'first quote-free record survives');
  assert.ok(stripped.includes('#100000=IFCWALL(1);'), 'last quote-free record survives');
  assert.ok(stripped.includes("#100002=IFCWALL('ok');"), 'trailing quoted record survives');

  const malformed = makeSynthetic("#100002=IFCWALL('Owner's wall');");
  assert.throws(
    () => injectScheduleIntoStep(malformed, null, STUB_STORE, { scheduleIsEdited: true }),
    malformedRecordRefusal('100002', 'IFCWALL'),
    'malformed quoted record after 100k quote-free records still refuses',
  );
});

test('stripScheduleEntities refuses when stepDeclarations stops early before trailing quote-free schedule records (#13370 refusal review finding 2)', () => {
  const source = SAMPLE_STEP.replace(
    'ENDSEC;\nEND-ISO-10303-21;',
    [
      "#40=IFCWALL('g',#10,O'Brien,$);",
      '#50=IFCTASKTIME($,.NORMAL.,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);',
      '#51=IFCRECURRENCEPATTERN(.DAILY.,$,$,$,$,$,$,$,$);',
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n'),
  );
  const earlyLiteralRefusal = /Cannot rewrite the schedule: record #40 \(IFCWALL\) has an unterminated string literal, so the file cannot be parsed reliably\. Fix the source file or discard schedule edits to export\./;

  for (const schedule of [null, makeGeneratedSchedule(), makeParsedTask5Schedule()] as const) {
    assert.throws(
      () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
      earlyLiteralRefusal,
      'edited export refuses when stepDeclarations stops early before trailing schedule records',
    );
  }
  assert.throws(
    () => spliceScheduleIntoExport(
      { content: source },
      'model-1',
      STUB_STORE,
      { scheduleData: makeGeneratedSchedule(), scheduleIsEdited: true, scheduleSourceModelId: 'model-1', loadedModelCount: 1 },
      'IFC4',
    ),
    earlyLiteralRefusal,
    'spliceScheduleIntoExport propagates early-stop refusal when edited',
  );

  assert.equal(
    injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
    source,
    'unedited null export stays unchanged',
  );
  const uneditedAppend = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
  assert.match(uneditedAppend, /#52=IFCWORKSCHEDULE\('[^']+',#10,/, 'unedited append reserves trailing #50/#51 ids');
});

test('stripScheduleEntities refuses malformed unmatched statements in DATA and HEADER while allowing well-formed HEADERs (#13370 refusal review finding 3)', () => {
  const unmatchedRefusal = /Cannot rewrite the schedule: malformed STEP statement at character offset \d+ has an unescaped apostrophe, so the file cannot be parsed reliably\. Fix the source file or discard schedule edits to export\./;

  const dataCases = [
    {
      label: 'resynced DATA junk swallowing IFCTASK',
      snippet: "#4=IFCWALL(1);x'\n#5=IFCTASK(',',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    },
    {
      label: 'non-resynced DATA junk with clean quote-pairs swallowing IFCTASK',
      snippet: "#4=IFCWALL(1);x'\n#5=IFCTASK(',',');",
    },
  ];
  for (const { label, snippet } of dataCases) {
    const source = SAMPLE_STEP.replace('#12=IFCWALL', `${snippet}\n#12=IFCWALL`);
    assert.throws(
      () => injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true }),
      unmatchedRefusal,
      `${label}: edited strip refuses`,
    );
    assert.throws(
      () => injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
      unmatchedRefusal,
      `${label}: edited rewrite refuses`,
    );
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited null export stays unchanged`,
    );
  }

  const malformedHeader = SAMPLE_STEP.replace(
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_NAME('Owner's model.ifc','',(''),(''),'','','');",
  );
  assert.throws(
    () => injectScheduleIntoStep(malformedHeader, null, STUB_STORE, { scheduleIsEdited: true }),
    unmatchedRefusal,
    'malformed HEADER FILE_NAME refuses when edited',
  );
  assert.equal(
    injectScheduleIntoStep(malformedHeader, null, STUB_STORE, { scheduleIsEdited: false }),
    malformedHeader,
    'malformed HEADER stays unchanged when unedited',
  );

  const wellFormedHeader = SAMPLE_STEP
    .replace(
      "FILE_NAME('','',(''),(''),'','','');",
      "/* header don't */\nFILE_NAME('model.ifc','2024-01-01',('Author'),('Org'),'Pre','Orig','Auth');",
    )
    .replace(
      '#12=IFCWALL',
      "#20=IFCTASK('t20',#10,'T20',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL",
    );
  const out = injectScheduleIntoStep(wellFormedHeader, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!out.includes('#20=IFCTASK'), 'well-formed HEADER allows schedule strip');
  assert.ok(out.includes("FILE_NAME('model.ifc','2024-01-01',('Author'),('Org'),'Pre','Orig','Auth');"), 'well-formed HEADER preserved');
});

test('stripScheduleEntities refuses a literal spanning a record boundary while allowing benign semicolons in strings (#13370 refusal review finding 4)', () => {
  const malformedCases = [
    {
      label: 'valid-position literal spanning IFCTASK and trailing IFCWALL',
      snippet: "#5=IFCWALL('5'',$);\n#6=IFCTASK(',',#10,',',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#7=IFCWALL(',',');",
    },
    {
      label: 'minimal valid-position literal swallowing IFCTASK across newline',
      snippet: "#5=IFCWALL('5'',$);\n#6=IFCTASK(',',');",
    },
    {
      label: 'valid-position literal swallowing IFCTASK on same line',
      snippet: "#5=IFCWALL('5'',$);#6=IFCTASK(',',');",
    },
    {
      label: 'valid-position literal swallowing IFCTASK with STEP comments around id and =',
      snippet: "#5=IFCWALL('5'',$); /* c */ #6 /* id */ = IFCTASK(',',');",
    },
  ];
  for (const { label, snippet } of malformedCases) {
    const source = SAMPLE_STEP.replace('#12=IFCWALL', `${snippet}\n#12=IFCWALL`);
    assert.throws(
      () => injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true }),
      malformedRecordRefusal('5', 'IFCWALL', RECORD_BOUNDARY_DETAIL),
      `${label}: edited strip refuses`,
    );
    assert.throws(
      () => injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
      malformedRecordRefusal('5', 'IFCWALL', RECORD_BOUNDARY_DETAIL),
      `${label}: edited rewrite refuses`,
    );
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited null export stays unchanged`,
    );
  }

  const benignStep = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    [
      "#11=IFCWALL('w',#10,'item 1; #22 note; #abc=1; 2;1',$,$,$,$,$,$);",
      "#20=IFCTASK('t20',#10,'T20',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      '#12=IFCWALL',
    ].join('\n'),
  );
  const stripped = injectScheduleIntoStep(benignStep, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!stripped.includes('#20=IFCTASK'), 'benign semicolons in string still allow stripping #20=IFCTASK');
  assert.ok(stripped.includes("'item 1; #22 note; #abc=1; 2;1'"), 'benign semicolons in string preserved');
});

test('stripScheduleEntities labels non-ASCII and unparsed record heads accurately instead of complex instance (#13370 refusal review finding 6)', () => {
  const cases = [
    {
      label: 'non-ASCII keyword record',
      line: "#2=ÄWALL('Owner's wall',1);",
      idKey: '2',
      typeLabel: 'ÄWALL',
      expectNoComplexLabel: true,
    },
    {
      label: 'user-defined ! keyword record',
      line: "#2=!USERDEF('Owner's',1);",
      idKey: '2',
      typeLabel: '!USERDEF',
      expectNoComplexLabel: true,
    },
    {
      label: 'unparsed literal right after equals',
      line: "#2='Owner's';",
      idKey: '2',
      typeLabel: 'unknown type',
      expectNoComplexLabel: true,
    },
    {
      label: 'true complex instance still uses complex instance label',
      line: "#40=(IFCA('Owner's a,')IFCB(1));",
      idKey: '40',
      typeLabel: 'complex instance',
      expectNoComplexLabel: false,
    },
  ];
  for (const { label, line, idKey, typeLabel, expectNoComplexLabel } of cases) {
    const source = SAMPLE_STEP.replace('#12=IFCWALL', `${line}\n#12=IFCWALL`);
    assert.throws(
      () => injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, malformedRecordRefusal(idKey, typeLabel));
        if (expectNoComplexLabel) {
          assert.ok(!err.message.includes('complex instance'), `${label}: must not claim complex instance`);
        }
        return true;
      },
      `${label}: edited strip reports #${idKey} (${typeLabel})`,
    );
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited null export stays unchanged`,
    );
  }

  const earlyStopNonAscii = SAMPLE_STEP.replace(
    'ENDSEC;\nEND-ISO-10303-21;',
    "#2=ÄWALL('unterminated,1);\nENDSEC;\nEND-ISO-10303-21;",
  );
  assert.throws(
    () => injectScheduleIntoStep(earlyStopNonAscii, null, STUB_STORE, { scheduleIsEdited: true }),
    /Cannot rewrite the schedule: record #2 \(ÄWALL\) has an unterminated string literal, so the file cannot be parsed reliably\. Fix the source file or discard schedule edits to export\./,
    'early-stop non-ASCII record reports raw ÄWALL type label',
  );

  const validNonAscii = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#2=ÄWALL('ok',1);\n#20=IFCTASK('t20',#10,'T20',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL",
  );
  const out = injectScheduleIntoStep(validNonAscii, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(out.includes("#2=ÄWALL('ok',1);"), 'well-formed non-ASCII record survives edited strip');
  assert.ok(!out.includes('#20=IFCTASK'), 'schedule task still stripped alongside well-formed non-ASCII record');
});

test('stripScheduleEntities allows valid literals with ;#id= while refusing literals spanning a real record boundary (#13370 code review round 14 finding 1)', () => {
  const validLines = [
    "#11=IFCWALL('w',#10,'note;#5=old',$,$,$,$,$,$);",
    "#11=IFCWALL('w',#10,'a;/*c*/#5=b',$,$,$,$,$,$);",
    "#11=IFCWALL('w',#10,'a);/*c*/#5=b',$,$,$,$,$,$);",
  ];
  for (const wallLine of validLines) {
    const source = SAMPLE_STEP
      .replace("#11=IFCWALL('wall-A-gid',#10,'A',$,$,$,$,$,$);", wallLine)
      .replace('#12=IFCWALL', "#20=IFCTASK('t20',#10,'T20',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL");
    const stripped = injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true });
    assert.ok(stripped.includes(wallLine), `valid literal survives null edited export: ${wallLine}`);
    assert.ok(!stripped.includes('#20=IFCTASK'), `strips schedule task alongside: ${wallLine}`);

    const rewritten = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true });
    assert.ok(rewritten.includes(wallLine), `valid literal survives rewritten edited export: ${wallLine}`);
    assert.ok(!rewritten.includes('#20=IFCTASK'), `rewritten export strips #20 alongside: ${wallLine}`);
  }

  const refusalCases = [
    {
      label: 'valid-position literal spanning into IFCTASK across newline',
      snippet: "#5=IFCWALL('5'',$);\n#6=IFCTASK(',',');",
    },
    {
      label: 'valid-position literal spanning into IFCTASK with trivia around every token',
      snippet: "#5=IFCWALL('5'',$) /* c */ ; /* d */ #6 /* e */ = /* f */ IFCTASK /* g */ (',',');",
    },
    {
      label: 'valid-position literal spanning into complex instance directly after equals',
      snippet: "#5=IFCWALL('5'',$);#6=(IFCA(',','));",
    },
    {
      label: 'valid-position literal spanning into complex instance with trivia',
      snippet: "#5=IFCWALL('5'',$) /* c */ ; #6 = /* d */ (IFCA(',','));",
    },
    {
      label: 'valid-position literal spanning into user-defined !KEYWORD record head',
      snippet: "#5=IFCWALL('5'',$);#6=!USERDEF(',',');",
    },
    {
      label: 'valid-position literal spanning into non-ASCII record head',
      snippet: "#5=IFCWALL('5'',$);#6=ÄWALL(',',');",
    },
  ];
  for (const { label, snippet } of refusalCases) {
    const source = SAMPLE_STEP.replace('#12=IFCWALL', `${snippet}\n#12=IFCWALL`);
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        malformedRecordRefusal('5', 'IFCWALL', RECORD_BOUNDARY_DETAIL),
        `${label}: edited export refuses`,
      );
    }
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited null export stays untouched`,
    );
  }
});

test('stripScheduleEntities reports full raw type label when non-ASCII or non-identifier char appears inside keyword (#13370 code review round 14 finding 3)', () => {
  const cases = [
    {
      label: 'non-ASCII character inside keyword',
      line: "#2=IFCWÄLL('Owner's wall',1);",
      typeLabel: 'IFCWÄLL',
    },
    {
      label: 'hyphen inside keyword',
      line: "#2=IFCW-ALL('Owner's wall',1);",
      typeLabel: 'IFCW-ALL',
    },
    {
      label: 'non-ASCII character inside keyword before comment',
      line: "#2=IFCWÄLL/* c */('Owner's wall',1);",
      typeLabel: 'IFCWÄLL',
    },
    {
      label: 'trivia after ASCII keyword must not merge following token',
      line: "#2=IFCWALL /* c */ JUNK('Owner's wall',1);",
      typeLabel: 'IFCWALL',
    },
  ];
  for (const { label, line, typeLabel } of cases) {
    const source = SAMPLE_STEP.replace('#12=IFCWALL', `${line}\n#12=IFCWALL`);
    assert.throws(
      () => injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true }),
      malformedRecordRefusal('2', typeLabel),
      `${label}: reports #2 (${typeLabel})`,
    );
  }

  const earlyStopLiteral = SAMPLE_STEP.replace(
    'ENDSEC;\nEND-ISO-10303-21;',
    "#2=IFCWÄLL('unterminated,1);\nENDSEC;\nEND-ISO-10303-21;",
  );
  assert.throws(
    () => injectScheduleIntoStep(earlyStopLiteral, null, STUB_STORE, { scheduleIsEdited: true }),
    /Cannot rewrite the schedule: record #2 \(IFCWÄLL\) has an unterminated string literal, so the file cannot be parsed reliably\. Fix the source file or discard schedule edits to export\./,
    'early-stop non-ASCII inside keyword reports full IFCWÄLL label',
  );

  const earlyStopComment = SAMPLE_STEP.replace(
    'ENDSEC;\nEND-ISO-10303-21;',
    '#2=IFCWALL/*unclosed\nENDSEC;\nEND-ISO-10303-21;',
  );
  assert.throws(
    () => injectScheduleIntoStep(earlyStopComment, null, STUB_STORE, { scheduleIsEdited: true }),
    /Cannot rewrite the schedule: record #2 \(IFCWALL\) has an unclosed comment, so the file cannot be parsed reliably\. Fix the source file or discard schedule edits to export\./,
    'early-stop unclosed comment immediately after keyword keeps IFCWALL label',
  );

  const validSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#2=IFCWÄLL('ok',1);\n#20=IFCTASK('t20',#10,'T20',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL",
  );
  const out = injectScheduleIntoStep(validSource, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(out.includes("#2=IFCWÄLL('ok',1);"), 'valid record with non-ASCII keyword survives edited strip');
  assert.ok(!out.includes('#20=IFCTASK'), 'schedule task still stripped alongside valid non-ASCII keyword record');
});

test('stripScheduleEntities skips STEP trivia before reporting character offset on unmatched and early-stop refusals (#13370 code review round 14 finding 4)', () => {
  const unmatchedHeader = SAMPLE_STEP.replace(
    "FILE_NAME('','',(''),(''),'','','');",
    "/* header note */\n  FILE_NAME('Owner's model.ifc','',(''),(''),'','','');",
  );
  const headerOffset = unmatchedHeader.indexOf("FILE_NAME('Owner's");
  assert.throws(
    () => injectScheduleIntoStep(unmatchedHeader, null, STUB_STORE, { scheduleIsEdited: true }),
    new RegExp(`Cannot rewrite the schedule: malformed STEP statement at character offset ${headerOffset} has an unescaped apostrophe`),
    'unmatched HEADER refusal reports first non-trivia character offset',
  );

  const unmatchedData = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#4=IFCWALL(1);\n/* note */  x'\n#5=IFCTASK(',',');\n#12=IFCWALL",
  );
  const dataOffset = unmatchedData.indexOf("x'");
  assert.throws(
    () => injectScheduleIntoStep(unmatchedData, null, STUB_STORE, { scheduleIsEdited: true }),
    new RegExp(`Cannot rewrite the schedule: malformed STEP statement at character offset ${dataOffset} has an unescaped apostrophe`),
    'unmatched DATA refusal reports first non-trivia character offset',
  );

  const earlyComment = SAMPLE_STEP.replace(
    'ENDSEC;\nEND-ISO-10303-21;',
    '/* closed */\n  /* stray unclosed\nENDSEC;\nEND-ISO-10303-21;',
  );
  const commentOffset = earlyComment.indexOf('/* stray unclosed');
  assert.throws(
    () => injectScheduleIntoStep(earlyComment, null, STUB_STORE, { scheduleIsEdited: true }),
    new RegExp(`Cannot rewrite the schedule: malformed STEP text at character offset ${commentOffset} has an unclosed comment`),
    'early-stop unclosed comment reports first non-trivia character offset',
  );

  const earlyLiteral = SAMPLE_STEP.replace(
    'ENDSEC;\nEND-ISO-10303-21;',
    "/* note */\n  STRAY('unterminated\nENDSEC;\nEND-ISO-10303-21;",
  );
  const literalOffset = earlyLiteral.indexOf("STRAY('unterminated");
  assert.throws(
    () => injectScheduleIntoStep(earlyLiteral, null, STUB_STORE, { scheduleIsEdited: true }),
    new RegExp(`Cannot rewrite the schedule: malformed STEP text at character offset ${literalOffset} has an unterminated string literal`),
    'early-stop unterminated literal reports first non-trivia character offset',
  );
});

test('hasLiteralRecordBoundary bounds comment-closer search to each literal in linear time (#13370 code review round 14 finding 6)', () => {
  const literalCount = 2_000;
  const lines: string[] = [];
  for (let i = 1; i <= literalCount; i++) {
    lines.push(i % 2 === 1 ? `#${i}=IFCWALL('#1/*  ');` : `#${i}=IFCWALL('#1=/*  ');`);
  }
  const source = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    ...lines,
    "#2001=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    '/* trailing comment */',
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');

  const origIndexOf = String.prototype.indexOf;
  let closerScannedChars = 0;
  let closerSearchCalls = 0;
  let stripped = '';

  // Temporary prototype spy to measure bounded comment-closer scanning without wall-clock flakiness.
  String.prototype.indexOf = function indexOfSpy(this: string, search: string, fromIndex?: number): number {
    const start = fromIndex === undefined ? 0 : Math.max(0, Math.min(this.length, Math.trunc(Number(fromIndex) || 0)));
    const hit = origIndexOf.call(this, search, fromIndex);
    if (search === '*/') {
      closerSearchCalls++;
      closerScannedChars += hit >= 0 ? hit - start + 1 : this.length - start;
    }
    return hit;
  };
  try {
    stripped = injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true });
  } finally {
    String.prototype.indexOf = origIndexOf;
  }

  assert.ok(
    closerSearchCalls >= literalCount,
    `expected every literal to exercise comment-closer search (>= ${literalCount}), got ${closerSearchCalls}`,
  );
  assert.ok(
    closerScannedChars <= source.length * 4,
    `expected bounded comment-closer scan <= ${source.length * 4} chars, got ${closerScannedChars}`,
  );
  assert.ok(!stripped.includes('#2001=IFCTASK'), 'trailing IFCTASK must be stripped');
  assert.ok(stripped.includes("#1=IFCWALL('#1/*  ');"), 'first literal survives');
  assert.ok(stripped.includes("#2000=IFCWALL('#1=/*  ');"), 'last literal survives');

  const swallowedWithComments = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCWALL('5'',$) /* c */ ; /* d */ #6 = IFCTASK(',',');\n#12=IFCWALL",
  );
  assert.throws(
    () => injectScheduleIntoStep(swallowedWithComments, null, STUB_STORE, { scheduleIsEdited: true }),
    malformedRecordRefusal('5', 'IFCWALL', RECORD_BOUNDARY_DETAIL),
    'swallowed boundary with closed trivia comments still refuses #5',
  );
});

test('stripScheduleEntities refuses a header literal swallowing a section boundary into IFCTASK (#13370)', () => {
  const makeHeaderSwallowStep = (dataHead: string) => [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4''));",
    'ENDSEC;',
    dataHead,
    '#10=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);',
    "#11=IFCWALL('wall-A-gid',#10,'A',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');

  const headerSwallowingTask = makeHeaderSwallowStep(
    "DATA;\n#1=IFCTASK(',',#10,$,$,$,$,$,$,$,.F.,$,$,');",
  );
  const schemaOffset = headerSwallowingTask.indexOf("FILE_SCHEMA(('IFC4''));");
  const headerRefusal = new RegExp(
    `Cannot rewrite the schedule: malformed STEP statement at character offset ${schemaOffset} ${RECORD_BOUNDARY_DETAIL}, so the file cannot be parsed reliably\\. Fix the source file or discard schedule edits to export\\.`,
  );

  for (const schedule of [makeGeneratedSchedule(), null] as const) {
    assert.throws(
      () => injectScheduleIntoStep(headerSwallowingTask, schedule, STUB_STORE, { scheduleIsEdited: true }),
      headerRefusal,
      'edited export must refuse when header literal swallows DATA; #1=IFCTASK(',
    );
  }
  assert.equal(
    injectScheduleIntoStep(headerSwallowingTask, null, STUB_STORE, { scheduleIsEdited: false }),
    headerSwallowingTask,
    'unedited null export stays untouched',
  );

  for (const [label, dataHead] of [
    ['minimal task across section boundary', "DATA;\n#1=IFCTASK(',',');"],
    ['complex instance across section boundary', "DATA;\n#1=(IFCA(',','));"],
    ['trivia-padded record head across section boundary', "DATA; /* c */ #1 /* id */ = /* t */ IFCTASK /* p */ (',',');"],
  ] as const) {
    const source = makeHeaderSwallowStep(dataHead);
    assert.throws(
      () => injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
      headerRefusal,
      `${label}: edited export must refuse`,
    );
  }

  const acceptedFalseRefusal = SAMPLE_STEP
    .replace("#11=IFCWALL('wall-A-gid',#10,'A',$,$,$,$,$,$);", "#11=IFCWALL('w',#10,'note;#5=IFCWALL(',$,$,$,$,$,$);")
    .replace('#12=IFCWALL', "#20=IFCTASK('t20',#10,'T20',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL");
  assert.throws(
    () => injectScheduleIntoStep(acceptedFalseRefusal, null, STUB_STORE, { scheduleIsEdited: true }),
    malformedRecordRefusal('11', 'IFCWALL', RECORD_BOUNDARY_DETAIL),
    'well-formed literal matching ;#id=TYPE( triggers accepted false refusal',
  );
});

test('stripScheduleEntities uppercases raw keyword type labels consistently (#13370)', () => {
  const cases = [
    {
      label: 'mixed-case hyphenated keyword',
      line: "#2=IfcWall-x('Owner's',1);",
      typeLabel: 'IFCWALL-X',
    },
    {
      label: 'mixed-case non-ASCII character inside keyword',
      line: "#2=IfcWäll('Owner's',1);",
      typeLabel: 'IFCWÄLL',
    },
    {
      label: 'mixed-case non-ASCII leading keyword',
      line: "#2=äWall('Owner's',1);",
      typeLabel: 'ÄWALL',
    },
    {
      label: 'mixed-case user-defined ! keyword',
      line: "#2=!userDef('Owner's',1);",
      typeLabel: '!USERDEF',
    },
  ];
  for (const { label, line, typeLabel } of cases) {
    const source = SAMPLE_STEP.replace('#12=IFCWALL', `${line}\n#12=IFCWALL`);
    assert.throws(
      () => injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true }),
      malformedRecordRefusal('2', typeLabel),
      `${label}: reports #2 (${typeLabel})`,
    );
  }
});

test('stripScheduleEntities refuses literals spanning a line-break record boundary while allowing benign multi-line strings (#13370)', () => {
  const makeMinimalStep = (body: string): string => [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    body,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');

  const boundaryCases = [
    {
      label: 'LF boundary before IFCTASK',
      snippet: "#5=IFCWALL('5'',$)\n#6=IFCTASK(',',');",
    },
    {
      label: 'CR boundary before IFCTASK',
      snippet: "#5=IFCWALL('5'',$)\r#6=IFCTASK(',',');",
    },
    {
      label: 'CRLF boundary before IFCTASK',
      snippet: "#5=IFCWALL('5'',$)\r\n#6=IFCTASK(',',');",
    },
    {
      label: 'LF boundary with STEP trivia around head',
      snippet: "#5=IFCWALL('5'',$)\n /* c */ #6 /* id */ = /* t */ IFCTASK /* p */ (',',');",
    },
    {
      label: 'LF boundary before complex instance',
      snippet: "#5=IFCWALL('5'',$)\n#6=(IFCA(',','));",
    },
    {
      label: 'LF boundary before user-defined !KEYWORD',
      snippet: "#5=IFCWALL('5'',$)\n#6=!USERDEF(',',');",
    },
    {
      label: 'LF boundary before non-ASCII keyword',
      snippet: "#5=IFCWALL('5'',$)\n#6=ÄWALL(',',');",
    },
    {
      label: 'well-formed literal matching line-break boundary triggers accepted false refusal',
      snippet: "#5=IFCWALL('w',#10,'note\n#6=IFCWALL(',$,$,$,$,$,$);",
    },
  ];
  for (const { label, snippet } of boundaryCases) {
    const source = makeMinimalStep(snippet);
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        malformedRecordRefusal('5', 'IFCWALL', RECORD_BOUNDARY_DETAIL),
        `${label}: edited export must refuse`,
      );
    }
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited null export stays untouched`,
    );
  }

  // Odd 5th quote stops early in stepDeclarations before boundary checking, whereas the 6-quote
  // #6=IFCTASK(',','); cases above reach hasLiteralRecordBoundary directly.
  const oddQuoteMinimal = makeMinimalStep("#5=IFCWALL('5'',$)\n#6=IFCTASK(',');");
  for (const schedule of [makeGeneratedSchedule(), null] as const) {
    assert.throws(
      () => injectScheduleIntoStep(oddQuoteMinimal, schedule, STUB_STORE, { scheduleIsEdited: true }),
      /Cannot rewrite the schedule: record #5 \(IFCWALL\) has an unterminated string literal/,
      'minimal file with odd quote after line-break IFCTASK still refuses on edited export',
    );
  }
  assert.equal(
    injectScheduleIntoStep(oddQuoteMinimal, null, STUB_STORE, { scheduleIsEdited: false }),
    oddQuoteMinimal,
    'minimal odd-quote file stays untouched when unedited',
  );

  const headerNewline = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4''))",
    "#1=IFCTASK(',',');",
    'ENDSEC;',
    'DATA;',
    '#10=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);',
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  const headerOffset = headerNewline.indexOf("FILE_SCHEMA(('IFC4''))");
  const headerRefusal = new RegExp(
    `Cannot rewrite the schedule: malformed STEP statement at character offset ${headerOffset} ${RECORD_BOUNDARY_DETAIL}, so the file cannot be parsed reliably\\. Fix the source file or discard schedule edits to export\\.`,
  );
  for (const schedule of [makeGeneratedSchedule(), null] as const) {
    assert.throws(
      () => injectScheduleIntoStep(headerNewline, schedule, STUB_STORE, { scheduleIsEdited: true }),
      headerRefusal,
      'unmatched HEADER statement spanning line-break record boundary refuses when edited',
    );
  }
  assert.equal(
    injectScheduleIntoStep(headerNewline, null, STUB_STORE, { scheduleIsEdited: false }),
    headerNewline,
    'unmatched HEADER line-break boundary stays untouched when unedited',
  );

  const benignMultilineLines = [
    "#11=IFCWALL('w',#10,'line 1\nline 2',$,$,$,$,$,$);",
    "#11=IFCWALL('w',#10,'line 1\r\n#5=old\r#abc=IFCWALL(1)\n#5 note\n#5=IFCWALL',$,$,$,$,$,$);",
    "#11=IFCWALL('w',#10,'line 1\n/* comment */\n#5=old',$,$,$,$,$,$);",
  ];
  for (const wallLine of benignMultilineLines) {
    const source = SAMPLE_STEP
      .replace("#11=IFCWALL('wall-A-gid',#10,'A',$,$,$,$,$,$);", wallLine)
      .replace('#12=IFCWALL', "#20=IFCTASK('t20',#10,'T20',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL");
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      const out = injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true });
      assert.ok(out.includes(wallLine), `benign multi-line literal survives edited export: ${JSON.stringify(wallLine)}`);
      assert.ok(!out.includes('#20=IFCTASK'), `benign multi-line literal still strips #20=IFCTASK: ${JSON.stringify(wallLine)}`);
    }
  }
});

test('stripScheduleEntities refuses record boundaries in literals without a semicolon or line-break lead while allowing benign #N text (#13370)', () => {
  const makeMinimalStep = (body: string): string => [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    body,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');

  const refusalCases = [
    {
      label: 'space lead before IFCTASK',
      snippet: "#5=IFCWALL('5'',$) #6=IFCTASK(',',');",
    },
    {
      label: 'tab lead before IFCTASK',
      snippet: "#5=IFCWALL('5'',$)\t#6=IFCTASK(',',');",
    },
    {
      label: 'adjacent paren without separator before IFCTASK',
      snippet: "#5=IFCWALL('5'',$)#6=IFCTASK(',',');",
    },
    {
      label: 'space lead before complex instance',
      snippet: "#5=IFCWALL('5'',$) #6=(IFCA(',','));",
    },
    {
      label: 'space lead with STEP trivia around tokens',
      snippet: "#5=IFCWALL('5'',$) /* c */ #6 /* id */ = /* t */ IFCTASK /* p */ (',',');",
    },
    {
      label: 'record head at start of literal',
      snippet: "#5=IFCWALL('#6=IFCTASK(',',');",
    },
    {
      label: 'accepted false refusal without lead',
      snippet: "#5=IFCWALL('w',#10,'see #6=IFCWALL(',$,$,$,$,$,$);",
    },
  ];
  for (const { label, snippet } of refusalCases) {
    const source = makeMinimalStep(snippet);
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        malformedRecordRefusal('5', 'IFCWALL', RECORD_BOUNDARY_DETAIL),
        `${label}: edited export must refuse`,
      );
    }
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited null export stays untouched`,
    );
  }

  const validWallLines = [
    "#11=IFCWALL('w',#10,'note;#5=old',$,$,$,$,$,$);",
    "#11=IFCWALL('w',#10,'a;/*c*/#5=b',$,$,$,$,$,$);",
    "#11=IFCWALL('w',#10,'item #5 done',$,$,$,$,$,$);",
    "#11=IFCWALL('w',#10,'#12',$,$,$,$,$,$);",
    "#11=IFCWALL('w',#10,'line 1\nitem #5 done\r\n#12\n#5=old',$,$,$,$,$,$);",
  ];
  for (const wallLine of validWallLines) {
    const source = SAMPLE_STEP
      .replace("#11=IFCWALL('wall-A-gid',#10,'A',$,$,$,$,$,$);", wallLine)
      .replace('#12=IFCWALL', "#20=IFCTASK('t20',#10,'T20',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL");
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      const out = injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true });
      assert.ok(out.includes(wallLine), `valid literal survives edited export: ${JSON.stringify(wallLine)}`);
      assert.ok(!out.includes('#20=IFCTASK'), `valid literal still strips #20=IFCTASK: ${JSON.stringify(wallLine)}`);
    }
  }
});

test('hasLiteralRecordBoundary scans 100k repeated comment and #1/**/ literals in linear time (#13370)', () => {
  const cases = [
    {
      label: '100k \\n/**/ repeats',
      payload: '\n/**/'.repeat(100_000),
      minHashCalls: 1,
    },
    {
      label: '100k #1/**/ repeats (no =)',
      payload: '#1/**/'.repeat(100_000),
      minHashCalls: 100_000,
    },
    {
      label: '20k nested /* #1 /* */ repeats',
      payload: '/* #1 /* */'.repeat(20_000),
      minHashCalls: 20_000,
    },
  ];

  for (const { label, payload, minHashCalls } of cases) {
    const source = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('test'),'2;1');",
      "FILE_NAME('','',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      `#1=IFCWALL('${payload}');`,
      "#2=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      'ENDSEC;',
      'END-ISO-10303-21;',
      '',
    ].join('\n');

    const budget = source.length * 10;
    const origIndexOf = String.prototype.indexOf;
    const origCharCodeAt = String.prototype.charCodeAt;
    let indexOfScannedChars = 0;
    let charCodeAtCalls = 0;
    let hashCalls = 0;
    const restorePrototypes = () => {
      String.prototype.indexOf = origIndexOf;
      String.prototype.charCodeAt = origCharCodeAt;
    };

    // Temporary prototype spy to enforce O(n) character scanning without wall-clock assertions.
    String.prototype.indexOf = function indexOfSpy(this: string, search: string, fromIndex?: number): number {
      const start = fromIndex === undefined ? 0 : Math.max(0, Math.min(this.length, Math.trunc(Number(fromIndex) || 0)));
      const hit = origIndexOf.call(this, search, fromIndex);
      if (search === '#') hashCalls++;
      indexOfScannedChars += hit >= 0 ? hit - start + 1 : this.length - start;
      if (indexOfScannedChars + charCodeAtCalls > budget) {
        restorePrototypes();
        assert.fail(
          `${label}: exceeded linear scan budget ${budget} (${indexOfScannedChars} indexOf + ${charCodeAtCalls} charCodeAt chars)`,
        );
      }
      return hit;
    };

    // Temporary prototype spy to enforce O(n) character reads without wall-clock assertions.
    String.prototype.charCodeAt = function charCodeAtSpy(this: string, index: number): number {
      charCodeAtCalls++;
      if (indexOfScannedChars + charCodeAtCalls > budget) {
        restorePrototypes();
        assert.fail(
          `${label}: exceeded linear scan budget ${budget} (${indexOfScannedChars} indexOf + ${charCodeAtCalls} charCodeAt chars)`,
        );
      }
      return origCharCodeAt.call(this, index);
    };

    let out = '';
    try {
      out = injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true });
    } finally {
      restorePrototypes();
    }

    assert.ok(
      hashCalls >= minHashCalls,
      `${label}: expected at least ${minHashCalls} '#' indexOf calls, got ${hashCalls}`,
    );
    assert.ok(
      indexOfScannedChars + charCodeAtCalls <= budget,
      `${label}: expected <= ${budget} scanned chars, got ${indexOfScannedChars} + ${charCodeAtCalls}`,
    );
    assert.ok(!out.includes('#2=IFCTASK'), `${label}: trailing IFCTASK must be stripped`);
    assert.ok(out.includes('#1=IFCWALL('), `${label}: benign IFCWALL must survive`);
  }
});

test('stripScheduleEntities refuses incomplete records containing an apostrophe while keeping quote-free incomplete records skipped (#13370)', () => {
  const makeMinimalStep = (body: string): string => [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    body,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');

  const incompleteWithQuote = makeMinimalStep(
    "#5=IFCLABEL('abc);\n/* a', */\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
  );
  for (const schedule of [makeGeneratedSchedule(), null] as const) {
    assert.throws(
      () => injectScheduleIntoStep(incompleteWithQuote, schedule, STUB_STORE, { scheduleIsEdited: true }),
      malformedRecordRefusal('5', 'IFCLABEL', MISSING_SEMICOLON_DETAIL),
      'incomplete IFCLABEL record containing apostrophe must refuse edited export',
    );
  }
  assert.equal(
    injectScheduleIntoStep(incompleteWithQuote, null, STUB_STORE, { scheduleIsEdited: false }),
    incompleteWithQuote,
    'unedited null export stays untouched for incomplete IFCLABEL record',
  );

  const strayParenWithQuote = makeMinimalStep(
    "#5=IFCLABEL('abc);\n/* a', */)\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
  );
  for (const schedule of [makeGeneratedSchedule(), null] as const) {
    assert.throws(
      () => injectScheduleIntoStep(strayParenWithQuote, schedule, STUB_STORE, { scheduleIsEdited: true }),
      malformedRecordRefusal('5', 'IFCLABEL', MISSING_SEMICOLON_DETAIL),
      'incomplete IFCLABEL record with stray closing paren and apostrophe must refuse edited export',
    );
  }

  const incompleteComplex = makeMinimalStep(
    "#5=(IFCA('abc);\n/* a', */\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
  );
  assert.throws(
    () => injectScheduleIntoStep(incompleteComplex, null, STUB_STORE, { scheduleIsEdited: true }),
    malformedRecordRefusal('5', 'complex instance', MISSING_SEMICOLON_DETAIL),
    'incomplete complex instance containing apostrophe refuses with complex instance label',
  );

  const incompleteNonAscii = makeMinimalStep(
    "#5=ÄWALL('abc);\n/* a', */\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
  );
  assert.throws(
    () => injectScheduleIntoStep(incompleteNonAscii, null, STUB_STORE, { scheduleIsEdited: true }),
    malformedRecordRefusal('5', 'ÄWALL', MISSING_SEMICOLON_DETAIL),
    'incomplete non-ASCII record containing apostrophe refuses with ÄWALL label',
  );

  const validSpecialRecords = [
    "#5=!USERDEF('ok',1);\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    "#5=IFCTASKÄ('ok',1);\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
  ];
  for (const body of validSpecialRecords) {
    const source = makeMinimalStep(body);
    const firstLine = body.split('\n')[0];
    const out = injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true });
    assert.ok(out.includes(firstLine), `well-formed record survives edited strip: ${firstLine}`);
    assert.ok(!out.includes('#6=IFCTASK'), `trailing IFCTASK stripped alongside ${firstLine}`);
  }

  const quoteFreeIncompleteCases = [
    {
      label: 'incomplete quote-free record with semicolon before IFCTASK',
      body: "#5=IFCWALL(1, 2;\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      kept: '#5=IFCWALL(1, 2;',
    },
    {
      label: 'incomplete quote-free record missing semicolon before ENDSEC',
      body: "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#5=IFCWALL(1, 2)",
      kept: '#5=IFCWALL(1, 2)',
    },
  ];
  for (const { label, body, kept } of quoteFreeIncompleteCases) {
    const source = makeMinimalStep(body);
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      const out = injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true });
      assert.ok(out.includes(kept), `${label}: quote-free incomplete record stays skipped without refusal`);
      assert.ok(!out.includes('#6=IFCTASK'), `${label}: IFCTASK still stripped`);
    }
  }
});

test('hasLiteralRecordBoundary matches parser case-insensitive and non-ASCII keywords while allowing non-boundary #N text (#13370)', () => {
  const makeMinimalStep = (body: string): string => [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    body,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');

  const passWallLines = [
    "#11=IFCWALL('w',#10,'note;#5=old',$,$,$,$,$,$);",
    "#11=IFCWALL('w',#10,'item #5 done',$,$,$,$,$,$);",
    "#11=IFCWALL('w',#10,'#12',$,$,$,$,$,$);",
    "#11=IFCWALL('w',#10,'see #5=_WALL(x)',$,$,$,$,$,$);",
  ];
  for (const wallLine of passWallLines) {
    const source = SAMPLE_STEP
      .replace("#11=IFCWALL('wall-A-gid',#10,'A',$,$,$,$,$,$);", wallLine)
      .replace('#12=IFCWALL', "#20=IFCTASK('t20',#10,'T20',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL");
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      const out = injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true });
      assert.ok(out.includes(wallLine), `non-boundary/non-keyword literal survives edited export: ${wallLine}`);
      assert.ok(!out.includes('#20=IFCTASK'), `trailing #20=IFCTASK must be stripped alongside: ${wallLine}`);
    }
  }

  const refuseSnippets = [
    "#5=IFCWALL('w',#10,'see #5=!(x)',$,$,$,$,$,$);",
    "#5=IFCWALL('w',#10,'see #6=!1(x)',$,$,$,$,$,$);",
    "#5=IFCWALL('w',#10,'Ref #6=Rev.3 (draft)',$,$,$,$,$,$);",
    "#5=IFCWALL('w',#10,'#5=IFCWALL(',$,$,$,$,$,$);",
    "#5=IFCWALL('w',#10,'#5=IFCWALL_2(',$,$,$,$,$,$);",
    "#5=IFCWALL('w',#10,'#6 = IFCTASK (',$,$,$,$,$,$);",
    "#5=IFCWALL('w',#10,'#6 /* id */ = /* kw */ IFCTASK /* p */ (',$,$,$,$,$,$);",
    "#5=IFCWALL('w',#10,'#6=(',$,$,$,$,$,$);",
    "#5=IFCWALL('w',#10,'#6 = /* c */ (',$,$,$,$,$,$);",
    "#5=IFCWALL('w',#10,'#6=!USERDEF(',$,$,$,$,$,$);",
    "#5=IFCWALL('w',#10,'#6 = /* c */ !USER_DEF2 /* d */ (',$,$,$,$,$,$);",
    "#5=IFCWALL('5'',$);#6=!USERDEF(',',');",
    "#5=IFCWALL('w',#10,'Room #3 = Kitchen (north)',$,$,$,$,$,$);",
    "#5=IFCWALL('w',#10,'see #5=IfcWall(x)',$,$,$,$,$,$);",
    "#5=IFCWALL('w',#10,'see #5=ifcwall(x)',$,$,$,$,$,$);",
    "#5=IFCWALL('w',#10,'see #5=!userDef(x)',$,$,$,$,$,$);",
    "#5=IFCWALL('w',#10,'see #5=IFCWALL_a(x)',$,$,$,$,$,$);",
    "#5=IFCWALL('5'',$);#6=ifcwall(',',');",
    "#5=IFCWALL('5'',$);#6=IfcTask(',',');",
    "#5=IFCWALL('5'',$);#6=ifctask(',',');",
    "#5=IFCWALL('5'',$);#6=!userDef(',',');",
    "#5=IFCWALL('5'',$);#6=ÄWALL(',',');",
    "#5=IFCWALL('5'',$);#6=äWall(',',');",
    "#5=IFCWALL('5'',$);#6=IFCWÄLL(',',');",
  ];
  for (const snippet of refuseSnippets) {
    const source = makeMinimalStep(snippet);
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        malformedRecordRefusal('5', 'IFCWALL', RECORD_BOUNDARY_DETAIL),
        `STEP-keyword record head inside literal must refuse edited export: ${snippet}`,
      );
    }
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `unedited null export stays untouched: ${snippet}`,
    );
  }
});

test('hasLiteralRecordBoundary tracks failed equals and failed head offsets separately (#13370)', () => {
  const makeMinimalStep = (body: string): string => [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    body,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');

  const refusalSnippets = [
    "#5=IFCWALL('w',#10,'#1=/*#2/**/=IFCTASK(',$,$,$,$,$,$);",
    "#5=IFCWALL('w',#10,'#1=/*#2/**/=(',$,$,$,$,$,$);",
    "#5=IFCWALL('w',#10,'#1=/*#2/**/=/*c*/IFCTASK(',$,$,$,$,$,$);",
    "#5=IFCWALL('5'',#1=/*#2/**/=IFCTASK(',',');",
  ];
  for (const snippet of refusalSnippets) {
    const source = makeMinimalStep(snippet);
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        malformedRecordRefusal('5', 'IFCWALL', RECORD_BOUNDARY_DETAIL),
        `failed head/eq offset aliasing must refuse edited export: ${snippet}`,
      );
    }
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `unedited null export stays untouched: ${snippet}`,
    );
  }

  const wallLine = "#11=IFCWALL('w',#10,'#1=/*#2/**/=OLD',$,$,$,$,$,$);";
  const benignSource = SAMPLE_STEP
    .replace("#11=IFCWALL('wall-A-gid',#10,'A',$,$,$,$,$,$);", wallLine)
    .replace('#12=IFCWALL', "#20=IFCTASK('t20',#10,'T20',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL");
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    const out = injectScheduleIntoStep(benignSource, schedule, STUB_STORE, { scheduleIsEdited: true });
    assert.ok(out.includes(wallLine), 'benign literal without opening paren survives edited export');
    assert.ok(!out.includes('#20=IFCTASK'), 'trailing #20=IFCTASK must be stripped');
  }
});

test('stripScheduleEntities refuses unmatched DATA statements with an apostrophe outside comments while keeping HEADER, ENDSEC, and quote-free junk intact (#13370)', () => {
  const makeMinimalStep = (body: string, dataHeader = 'DATA;'): string => [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    dataHeader,
    body,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');

  const refusalCases = [
    {
      label: 'unmatched #5 head missing equals before swallowed IFCTASK',
      source: makeMinimalStep(
        "#5 IFCWALL(1,2\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      ),
      marker: '#5 IFCWALL(1,2',
      detail: MISSING_SEMICOLON_DETAIL,
    },
    {
      label: 'preceding block comment before unmatched #5 head in DATA',
      source: makeMinimalStep(
        "/* c */ #5 IFCWALL(1,2\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      ),
      marker: '#5 IFCWALL(1,2',
      detail: MISSING_SEMICOLON_DETAIL,
    },
    {
      label: 'unmatched keyword call with valid string literal in DATA',
      source: makeMinimalStep(
        "JUNK('a');\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      ),
      marker: "JUNK('a');",
      detail: 'has an unescaped apostrophe',
    },
    {
      label: 'unmatched DATA statement after ed.3 DATA(name, schema) header',
      source: makeMinimalStep(
        "#5 IFCWALL(1,2\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
        "DATA('section_1', ('IFC4'));",
      ),
      marker: '#5 IFCWALL(1,2',
      detail: MISSING_SEMICOLON_DETAIL,
    },
    {
      label: 'DATA directive missing semicolon before IFCTASK',
      source: makeMinimalStep(
        "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
        'DATA',
      ),
      marker: 'DATA\n#6=IFCTASK',
      detail: MISSING_SEMICOLON_DETAIL,
    },
  ];

  for (const { label, source, marker, detail } of refusalCases) {
    const offset = source.indexOf(marker);
    assert.ok(offset >= 0, `${label}: marker present`);
    const expected = new RegExp(
      `Cannot rewrite the schedule: malformed STEP statement at character offset ${offset} ${detail}, so the file cannot be parsed reliably\\. Fix the source file or discard schedule edits to export\\.`,
    );
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        expected,
        `${label}: edited export must refuse at offset ${offset}`,
      );
    }
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited null export stays untouched`,
    );
  }

  const validCases = [
    {
      label: 'ed.3 DATA(name, schema) with HEADER comments',
      source: [
        'ISO-10303-21;',
        'HEADER;',
        "/* header it's fine */",
        "FILE_DESCRIPTION(('test'),'2;1');",
        "FILE_NAME('','',(''),(''),'','','');",
        "FILE_SCHEMA(('IFC4'));",
        'ENDSEC;',
        "DATA('section_1', ('IFC4'));",
        "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
        "#11=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);",
        'ENDSEC;',
        'END-ISO-10303-21;',
        '',
      ].join('\n'),
      kept: "DATA('section_1', ('IFC4'));",
    },
    {
      label: 'quote-free unmatched junk in DATA',
      source: makeMinimalStep(
        "#5 IFCWALL(1, 2);\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      ),
      kept: '#5 IFCWALL(1, 2);',
    },
    {
      label: 'unmatched DATA junk with apostrophe only inside block comment',
      source: makeMinimalStep(
        "#5 IFCWALL(1, 2 /* it's */ );\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      ),
      kept: "#5 IFCWALL(1, 2 /* it's */ );",
    },
    {
      label: 'comment with apostrophe before ENDSEC closing DATA',
      source: [
        'ISO-10303-21;',
        'HEADER;',
        "FILE_DESCRIPTION(('test'),'2;1');",
        "FILE_NAME('','',(''),(''),'','','');",
        "FILE_SCHEMA(('IFC4'));",
        'ENDSEC;',
        'DATA;',
        "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
        "#11=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);",
        "/* it's done */ ENDSEC;",
        'END-ISO-10303-21;',
        '',
      ].join('\n'),
      kept: "/* it's done */",
    },
  ];
  for (const { label, source, kept } of validCases) {
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      const out = injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true });
      assert.ok(out.includes(kept), `${label}: expected snippet survives edited export`);
      assert.ok(out.includes('ENDSEC;'), `${label}: ENDSEC survives edited export`);
      assert.ok(!out.includes('#6=IFCTASK'), `${label}: #6=IFCTASK must be stripped`);
    }
  }
});

test('stripScheduleEntities ignores apostrophes inside block comments on incomplete records and unmatched DATA statements while refusing outside-comment apostrophes (#13370)', () => {
  const makeMinimalStep = (body: string): string => [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    body,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');

  const commentOnlyPassCases = [
    {
      label: 'incomplete record with apostrophe only inside block comment',
      body: "#5=IFCWALL(1, 2 /* it's */;\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      kept: "#5=IFCWALL(1, 2 /* it's */;",
    },
    {
      label: 'incomplete quote-free record with semicolon',
      body: "#5=IFCWALL(1, 2;\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      kept: '#5=IFCWALL(1, 2;',
    },
    {
      label: 'incomplete record missing semicolon before ENDSEC with comment-only apostrophe',
      body: "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#5=IFCWALL(1, 2 /* it's */)",
      kept: "#5=IFCWALL(1, 2 /* it's */)",
    },
    {
      label: 'incomplete record with stray trailing token and comment-only apostrophe',
      body: "#5=IFCWALL(1, 2) /* it's */ JUNK;\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      kept: "#5=IFCWALL(1, 2) /* it's */ JUNK;",
    },
    {
      label: 'unmatched DATA statement with comment-only apostrophe',
      body: "#5 IFCWALL(1, 2 /* it's */);\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      kept: "#5 IFCWALL(1, 2 /* it's */);",
    },
  ];
  for (const { label, body, kept } of commentOnlyPassCases) {
    const source = makeMinimalStep(body);
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      const out = injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true });
      assert.ok(out.includes(kept), `${label}: comment-only/quote-free snippet survives edited export`);
      assert.ok(!out.includes('#6=IFCTASK'), `${label}: #6=IFCTASK still stripped`);
    }
  }

  const outsideCommentRecordRefusals = [
    {
      label: 'incomplete record with apostrophe outside comment',
      body: "#5=IFCWALL(1, /* it's */ 'a';\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    },
    {
      label: 'incomplete record with clean literal after unclosed outer paren',
      body: "#5=IFCWALL(1, /* it's */ ('a');\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    },
    {
      label: 'incomplete record with stray trailing token and apostrophe outside comment',
      body: "#5=IFCWALL(1, 2) /* it's */ 'a';\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    },
  ];
  for (const { label, body } of outsideCommentRecordRefusals) {
    const source = makeMinimalStep(body);
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        malformedRecordRefusal('5', 'IFCWALL'),
        `${label}: edited export must refuse`,
      );
    }
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited null export stays untouched`,
    );
  }

  const unmatchedOutsideBody = "#5 IFCWALL(1, /* it's */ 'a');\n#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";
  const unmatchedOutsideSource = makeMinimalStep(unmatchedOutsideBody);
  const unmatchedOffset = unmatchedOutsideSource.indexOf('#5 IFCWALL');
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    assert.throws(
      () => injectScheduleIntoStep(unmatchedOutsideSource, schedule, STUB_STORE, { scheduleIsEdited: true }),
      new RegExp(
        `Cannot rewrite the schedule: malformed STEP statement at character offset ${unmatchedOffset} has an unescaped apostrophe, so the file cannot be parsed reliably\\. Fix the source file or discard schedule edits to export\\.`,
      ),
      'unmatched DATA statement with apostrophe outside comment refuses edited export',
    );
  }
  assert.equal(
    injectScheduleIntoStep(unmatchedOutsideSource, null, STUB_STORE, { scheduleIsEdited: false }),
    unmatchedOutsideSource,
    'unmatched DATA statement stays untouched when unedited',
  );
});

test('stripScheduleEntities aligns unmatched DATA-section tracking with parser data_section_start (#13370)', () => {
  const expectUnmatchedRefusal = (label: string, source: string, marker: string): void => {
    const offset = source.indexOf(marker);
    assert.ok(offset >= 0, `${label}: marker present`);
    const expected = new RegExp(
      `Cannot rewrite the schedule: malformed STEP statement at character offset ${offset} ${MISSING_SEMICOLON_DETAIL}, so the file cannot be parsed reliably\\. Fix the source file or discard schedule edits to export\\.`,
    );
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        expected,
        `${label}: edited export must refuse at offset ${offset}`,
      );
    }
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited null export stays untouched`,
    );
  };

  const expectAcceptedStrip = (label: string, source: string, keptSnippets: string[], strippedSnippets: string[]): void => {
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      const out = injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true });
      for (const kept of keptSnippets) {
        assert.ok(out.includes(kept), `${label}: expected snippet survives edited export: ${kept}`);
      }
      for (const stripped of strippedSnippets) {
        assert.ok(!out.includes(stripped), `${label}: schedule snippet must be stripped: ${stripped}`);
      }
    }
  };

  // (a1) ENDSEC missing ';' before DATA; still enters DATA like the parser
  const missingEndsecSemiSource = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC',
    'DATA;',
    '#5 IFCWALL(1,2',
    "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal('ENDSEC missing semicolon before DATA;', missingEndsecSemiSource, '#5 IFCWALL(1,2');

  // (a2) Later section markers after DATA; do not suppress DATA tracking
  for (const trailingMarker of [
    'ENDSEC;\nREFERENCE;',
    'ENDSEC;\nHEADER;',
    'ENDSEC;\nANCHOR;',
    'ENDSEC;\nSIGNATURE;',
    'ENDSEC;',
  ]) {
    const source = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION(('test'),'2;1');",
      "FILE_NAME('','',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      trailingMarker,
      '#5 IFCWALL(1,2',
      "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      'ENDSEC;',
      'END-ISO-10303-21;',
      '',
    ].join('\n');
    expectUnmatchedRefusal(`trailing marker ${JSON.stringify(trailingMarker)} after DATA;`, source, '#5 IFCWALL(1,2');
  }

  // (b) HEADER missing its ';' must NOT be refused
  const missingHeaderSemiSource = [
    'ISO-10303-21;',
    'HEADER',
    "FILE_DESCRIPTION(('x'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    "#11=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectAcceptedStrip(
    'HEADER missing semicolon',
    missingHeaderSemiSource,
    ["HEADER\nFILE_DESCRIPTION(('x'),'2;1');", "#11=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);"],
    ['#1=IFCTASK'],
  );

  // Additional parser-parity cases: FILE_SCHEMA(('IFC4'))\nDATA; without ENDSEC
  const schemaBeforeDataValid = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('x'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'))",
    'DATA;',
    "#1=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    "#11=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectAcceptedStrip(
    'FILE_SCHEMA missing semicolon before DATA; (valid body)',
    schemaBeforeDataValid,
    ["FILE_SCHEMA(('IFC4'))\nDATA;", "#11=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);"],
    ['#1=IFCTASK'],
  );

  const schemaBeforeDataSwallowed = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('x'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'))",
    'DATA;',
    '#5 IFCWALL(1,2',
    "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal('FILE_SCHEMA missing semicolon before DATA; (swallowed task)', schemaBeforeDataSwallowed, '#5 IFCWALL(1,2');

  // DATA marker variants with header decoys
  for (const dataMarker of ['DATA ;', 'data;', 'DATA /* c */ ;', "Data ( 'm' , ( 'IFC4' ) ) ;"]) {
    const validWithDecoys = [
      'ISO-10303-21;',
      'HEADER;',
      'METADATA;',
      "FILE_DESCRIPTION(('DATA;'),'2;1');",
      '/* DATA; */',
      "FILE_NAME('','',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      dataMarker,
      "#1=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      "#11=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);",
      'ENDSEC;',
      'END-ISO-10303-21;',
      '',
    ].join('\n');
    expectAcceptedStrip(
      `DATA variant ${dataMarker} with decoys (valid body)`,
      validWithDecoys,
      [dataMarker, "#11=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);"],
      ['#1=IFCTASK'],
    );

    const swallowedWithDecoys = [
      'ISO-10303-21;',
      'HEADER;',
      'METADATA;',
      "FILE_DESCRIPTION(('DATA;'),'2;1');",
      '/* DATA; */',
      "FILE_NAME('','',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      dataMarker,
      '#5 IFCWALL(1,2',
      "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
      'ENDSEC;',
      'END-ISO-10303-21;',
      '',
    ].join('\n');
    expectUnmatchedRefusal(`DATA variant ${dataMarker} with decoys (swallowed task)`, swallowedWithDecoys, '#5 IFCWALL(1,2');
  }

  // Headerless file with #7=DATA('x');
  const headerlessDataEntityValid = [
    "#1=IFCWALL('w',$,'W',$,$,$,$,$,$);",
    "#7=DATA('x');",
    "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    'ENDSEC;',
    '',
  ].join('\n');
  expectAcceptedStrip(
    'headerless file with #7=DATA record (valid)',
    headerlessDataEntityValid,
    ["#1=IFCWALL('w',$,'W',$,$,$,$,$,$);", "#7=DATA('x');"],
    ['#6=IFCTASK'],
  );

  const headerlessDataEntitySwallowed = [
    '#5 IFCWALL(1,2',
    "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    "#7=DATA('x');",
    'ENDSEC;',
    '',
  ].join('\n');
  expectUnmatchedRefusal('headerless file with #7=DATA record (swallowed before #7)', headerlessDataEntitySwallowed, '#5 IFCWALL(1,2');

  // Missing DATA; marker where FILE_DESCRIPTION swallows #6=IFCTASK
  const missingDataMarkerSwallowed = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1')",
    "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal('missing DATA; marker with FILE_DESCRIPTION swallowing task', missingDataMarkerSwallowed, "FILE_DESCRIPTION(('test'),'2;1')");

  // DATA missing ';' with quote-free header
  const dataMissingSemiQuoteFreeHeader = [
    'ISO-10303-21;',
    'HEADER;',
    'ENDSEC;',
    'DATA',
    "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal('DATA missing semicolon with quote-free header', dataMissingSemiQuoteFreeHeader, 'DATA\n#6=IFCTASK');

  // Long header (> 256 KiB) before ENDSEC;\nDATA;
  const longPad = 'x'.repeat(260 * 1024);
  const longHeaderValid = [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION(('${longPad}'),'2;1');`,
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#1=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    "#11=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectAcceptedStrip(
    'long header (>256 KiB) before DATA; (valid body)',
    longHeaderValid,
    [`FILE_DESCRIPTION(('${longPad}'),'2;1');`, "#11=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);"],
    ['#1=IFCTASK'],
  );

  const longHeaderSwallowed = [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION(('${longPad}'),'2;1');`,
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    '#5 IFCWALL(1,2',
    "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal('long header (>256 KiB) before DATA; (swallowed task)', longHeaderSwallowed, '#5 IFCWALL(1,2');

  // dataStart < 0 fallback cases (no DATA; marker present)
  const missingDataAfterHeaderSource = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    '#5 IFCWALL(1,2',
    "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal('missing DATA; marker after HEADER/ENDSEC', missingDataAfterHeaderSource, '#5 IFCWALL(1,2');

  const missingDataHeaderRefInArgs = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.));",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal('missing DATA; marker with bare #6 record inside HEADER statement', missingDataHeaderRefInArgs, 'FILE_DESCRIPTION(#6=IFCTASK');
});

test('stripScheduleEntities allows well-formed subsequent ed.3 DATA markers after ENDSEC while refusing malformed or non-section markers (#13370)', () => {
  const expectUnmatchedRefusal = (
    label: string,
    source: string,
    marker: string,
    detail = 'has an unescaped apostrophe',
  ): void => {
    const offset = source.indexOf(marker);
    assert.ok(offset >= 0, `${label}: marker present`);
    const expected = new RegExp(
      `Cannot rewrite the schedule: malformed STEP statement at character offset ${offset} ${detail}, so the file cannot be parsed reliably\\. Fix the source file or discard schedule edits to export\\.`,
    );
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        expected,
        `${label}: edited export must refuse at offset ${offset}`,
      );
    }
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited null export stays untouched`,
    );
  };

  const multiDataValid = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    "DATA('a',('IFC4'));",
    "#1=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    "#2=IFCWALL('w1',$,'W1',$,$,$,$,$,$);",
    'ENDSEC;',
    "DATA('b',('IFC4'));",
    "#3=IFCWALL('w',$,'W2',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    const out = injectScheduleIntoStep(multiDataValid, schedule, STUB_STORE, { scheduleIsEdited: true });
    assert.ok(out.includes("DATA('a',('IFC4'));"), 'first ed.3 DATA marker preserved');
    assert.ok(out.includes("#2=IFCWALL('w1',$,'W1',$,$,$,$,$,$);"), 'first DATA section wall preserved');
    assert.ok(out.includes("DATA('b',('IFC4'));"), 'second ed.3 DATA marker preserved');
    assert.ok(out.includes("#3=IFCWALL('w',$,'W2',$,$,$,$,$,$);"), 'second DATA section wall preserved');
    assert.ok(!out.includes('#1=IFCTASK'), '#1=IFCTASK stripped');
  }

  const threeDataTriviaValid = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    "DATA('a',('IFC4'));",
    "#1=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    "#2=IFCWALL('w1',$,'W1',$,$,$,$,$,$);",
    "/* it's done */ ENDSEC;",
    "data /* c */ ( 'b' , ( 'IFC4' ) ) ;",
    "#3=IFCWALL('w2',$,'W2',$,$,$,$,$,$);",
    'ENDSEC;',
    "DATA('c''1',('IFC4'));",
    "#4=IFCWALL('w3',$,'W3',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    const out = injectScheduleIntoStep(threeDataTriviaValid, schedule, STUB_STORE, { scheduleIsEdited: true });
    assert.ok(out.includes("data /* c */ ( 'b' , ( 'IFC4' ) ) ;"), 'case-insensitive DATA marker with comment trivia preserved');
    assert.ok(out.includes("DATA('c''1',('IFC4'));"), 'third ed.3 DATA marker with escaped quote preserved');
    assert.ok(out.includes("#4=IFCWALL('w3',$,'W3',$,$,$,$,$,$);"), 'third DATA section wall preserved');
    assert.ok(!out.includes('#1=IFCTASK'), '#1=IFCTASK stripped');
  }

  const midDataMarker = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    "DATA('a',('IFC4'));",
    "#1=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    "#2=IFCWALL('w1',$,'W1',$,$,$,$,$,$);",
    "DATA('b',('IFC4'));",
    "#3=IFCWALL('w',$,'W2',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal('DATA marker not preceded by ENDSEC', midDataMarker, "DATA('b',('IFC4'));");

  const unescapedQuoteInSecondData = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    "DATA('a',('IFC4'));",
    "#1=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    'ENDSEC;',
    "DATA('b's',('IFC4'));",
    "#3=IFCWALL('w',$,'W2',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal('second DATA marker with unescaped apostrophe', unescapedQuoteInSecondData, "DATA('b's',('IFC4'));");

  const recordBoundaryInSecondData = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    "DATA('a',('IFC4'));",
    "#1=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    'ENDSEC;',
    "DATA('#9=IFCTASK(',('IFC4'));",
    "#3=IFCWALL('w',$,'W2',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal(
    'second DATA marker with literal spanning record boundary',
    recordBoundaryInSecondData,
    "DATA('#9=IFCTASK(',('IFC4'));",
    RECORD_BOUNDARY_DETAIL,
  );

  const missingSemiInSecondData = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    "DATA('a',('IFC4'));",
    "#1=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    'ENDSEC;',
    "DATA('b',('IFC4'))",
    "#3=IFCTASK('t2',$,'T2',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal(
    'second DATA marker missing semicolon before task record',
    missingSemiInSecondData,
    "DATA('b',('IFC4'))\n#3=IFCTASK",
    MISSING_SEMICOLON_DETAIL,
  );

  const bareHashInSecondDataArgs = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    "DATA('a',('IFC4'));",
    "#1=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    'ENDSEC;',
    "DATA(#3=IFCTASK('t2',$,'T2',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.));",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal(
    'second DATA marker with bare # record inside args',
    bareHashInSecondDataArgs,
    'DATA(#3=IFCTASK',
    MISSING_SEMICOLON_DETAIL,
  );

  const joinedExchangeFile = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('first'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    "DATA('a',('IFC4'));",
    "#1=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    "#2=IFCWALL('w1',$,'W1',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('second'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    "DATA('b',('IFC4'));",
    "#3=IFCWALL('w2',$,'W2',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal('joined exchange file with second header after END-ISO-10303-21', joinedExchangeFile, "FILE_DESCRIPTION(('second'),'2;1');");
  // Rust next_entity ignores quotes between records: '/*' inside a marker literal opens a comment,
  // and '#N=' inside one indexes a phantom record. Both must refuse instead of exporting.
  const lateMarkerWith = (args: string): string => [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    "DATA('a',('IFC4'));",
    "#1=IFCWALL('w1',$,'W1',$,$,$,$,$,$);",
    'ENDSEC;',
    `DATA(${args});`,
    "#10=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    "#11=IFCWALL('w2',$,'W2',$,$,$,$,$,$);",
    'ENDSEC;',
    '/* note */',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  const commentOpener = lateMarkerWith("'/*',('IFC4')");
  expectUnmatchedRefusal('late DATA marker with comment opener inside a literal', commentOpener, "DATA('/*'");
  const phantomHead = lateMarkerWith("'#5=IFCTASK x',('IFC4')");
  expectUnmatchedRefusal('late DATA marker with record head inside a literal', phantomHead, "DATA('#5=");

  // With no DATA marker the parser scans from offset 0, so a header literal holding '/*' refuses too.
  const noDataHeaderComment = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('/*','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    "#10=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    "#11=IFCWALL('w2',$,'W2',$,$,$,$,$,$);",
    '/* note */',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal('no-DATA header literal with comment opener', noDataHeaderComment, "FILE_NAME('/*'");
});

test('findDataSectionStart applies header byte caps in UTF-8 bytes to match Rust data_section_start (#13370)', () => {
  const expectUnmatchedRefusal = (label: string, source: string, marker: string): void => {
    const offset = source.indexOf(marker);
    assert.ok(offset >= 0, `${label}: marker present`);
    const expected = new RegExp(
      `Cannot rewrite the schedule: malformed STEP statement at character offset ${offset} ${MISSING_SEMICOLON_DETAIL}, so the file cannot be parsed reliably\\. Fix the source file or discard schedule edits to export\\.`,
    );
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        expected,
        `${label}: edited export must refuse at offset ${offset}`,
      );
    }
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited null export stays untouched`,
    );
  };

  // 90,000 x U+4E2D = 90,000 UTF-16 code units (< 256 KiB), 270,000 UTF-8 bytes (> 256 KiB).
  // Rust data_section_start cuts the 256 KiB UTF-8 window inside FILE_DESCRIPTION, walks past it,
  // stops at `#5`, and falls back to 0 so `#6` is loaded.
  const cjkPad = '\u4e2d'.repeat(90_000);
  const cjkSwallowedBeforeEndsec = [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION(('${cjkPad}'),'2;1');`,
    '#5 IFCWALL(1,2',
    "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    'ENDSEC;',
    'DATA;',
    "#11=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal(
    '270 KB UTF-8 CJK header followed by #5/#6 before ENDSEC; DATA;',
    cjkSwallowedBeforeEndsec,
    '#5 IFCWALL(1,2',
  );

  // Valid file with the same 270 KB UTF-8 CJK header walks past the 256 KiB window to DATA;
  const cjkValid = [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION(('${cjkPad}'),'2;1');`,
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    "#11=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    const out = injectScheduleIntoStep(cjkValid, schedule, STUB_STORE, { scheduleIsEdited: true });
    assert.ok(out.includes(`FILE_DESCRIPTION(('${cjkPad}'),'2;1');`), '270 KB CJK header survives');
    assert.ok(out.includes("#11=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);"), 'wall survives');
    assert.ok(!out.includes('#6=IFCTASK'), '#6=IFCTASK stripped');
  }

  // 66,000 x U+1F600 = 132,000 UTF-16 code units (< 256 KiB), 264,000 UTF-8 bytes (> 256 KiB).
  const emojiPad = '\u{1F600}'.repeat(66_000);
  const emojiSwallowedBeforeEndsec = [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION(('${emojiPad}'),'2;1');`,
    '#5 IFCWALL(1,2',
    "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    'ENDSEC;',
    'DATA;',
    "#11=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal(
    '264 KB UTF-8 surrogate-pair header followed by #5/#6 before ENDSEC; DATA;',
    emojiSwallowedBeforeEndsec,
    '#5 IFCWALL(1,2',
  );

  // 1,400,000 x U+4E2D = 1,400,000 UTF-16 code units (< 4 MiB), 4,200,000 UTF-8 bytes (> 4 MiB walk cap).
  const walkCapPad = '\u4e2d'.repeat(1_400_000);
  const walkCapExceeded = [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION(('${walkCapPad}'),'2;1');`,
    'ENDSEC;',
    "BAD_STMT('x')",
    "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    'DATA;',
    "#11=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  expectUnmatchedRefusal(
    '4.2 MB UTF-8 CJK header exceeding 4 MiB walk cap before BAD_STMT and DATA;',
    walkCapExceeded,
    "BAD_STMT('x')",
  );
});

test('dataMarkerEnd ignores bare semicolons inside ed.3 DATA parameter lists like Rust close_paren (#13370)', () => {
  const validWithSemicolonInDataList = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    "DATA('x',(IFC4;IFC2X3));",
    "#1=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    "#2=IFCWALL('w',$,'W',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    const out = injectScheduleIntoStep(validWithSemicolonInDataList, schedule, STUB_STORE, {
      scheduleIsEdited: true,
    });
    assert.ok(out.includes("DATA('x',(IFC4;IFC2X3));"), 'ed.3 DATA marker with bare semicolon preserved');
    assert.ok(out.includes("#2=IFCWALL('w',$,'W',$,$,$,$,$,$);"), 'wall preserved');
    assert.ok(!out.includes('#1=IFCTASK'), '#1=IFCTASK stripped');
  }

  const malformedInDataAfterSemicolonMarker = [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    "DATA('x',(IFC4;IFC2X3));",
    '#5 IFCWALL(1,2',
    "#6=IFCTASK('x',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
  const offset = malformedInDataAfterSemicolonMarker.indexOf('#5 IFCWALL(1,2');
  assert.ok(offset >= 0);
  const expected = new RegExp(
    `Cannot rewrite the schedule: malformed STEP statement at character offset ${offset} ${MISSING_SEMICOLON_DETAIL}, so the file cannot be parsed reliably\\. Fix the source file or discard schedule edits to export\\.`,
  );
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    assert.throws(
      () => injectScheduleIntoStep(malformedInDataAfterSemicolonMarker, schedule, STUB_STORE, {
        scheduleIsEdited: true,
      }),
      expected,
      'swallowed task after ed.3 DATA marker with bare semicolon must still refuse',
    );
  }
  assert.equal(
    injectScheduleIntoStep(malformedInDataAfterSemicolonMarker, null, STUB_STORE, {
      scheduleIsEdited: false,
    }),
    malformedInDataAfterSemicolonMarker,
    'unedited null export stays untouched',
  );
});

class LinearBudgetExceededError extends Error {}

function runWithLinearScanBudget<T>(
  label: string,
  budget: number,
  fn: () => T,
): { result: T; ops: number } {
  const origIndexOf = String.prototype.indexOf;
  const origLastIndexOf = String.prototype.lastIndexOf;
  const origCharCodeAt = String.prototype.charCodeAt;
  let ops = 0;
  let exceeded: LinearBudgetExceededError | undefined;
  const restorePrototypes = (): void => {
    String.prototype.indexOf = origIndexOf;
    String.prototype.lastIndexOf = origLastIndexOf;
    String.prototype.charCodeAt = origCharCodeAt;
  };
  const charge = (cost: number): void => {
    ops += cost;
    if (ops > budget && exceeded === undefined) {
      exceeded = new LinearBudgetExceededError(`${label}: exceeded linear scan budget ${budget} (${ops} ops)`);
      restorePrototypes();
      throw exceeded;
    }
  };
  // Temporary prototype spy to enforce O(n) indexOf scanning without wall-clock assertions.
  String.prototype.indexOf = function indexOfSpy(this: string, search: string, fromIndex?: number): number {
    const start = fromIndex === undefined ? 0 : Math.max(0, Math.min(this.length, Math.trunc(Number(fromIndex) || 0)));
    const hit = origIndexOf.call(this, search, fromIndex);
    charge(hit >= 0 ? hit - start + 1 : this.length - start + 1);
    return hit;
  };
  // Temporary prototype spy to enforce O(n) lastIndexOf scanning without wall-clock assertions.
  String.prototype.lastIndexOf = function lastIndexOfSpy(this: string, search: string, fromIndex?: number): number {
    const num = fromIndex === undefined ? Number.NaN : Number(fromIndex);
    const start = Number.isNaN(num) ? this.length : Math.max(0, Math.min(this.length, Math.trunc(num)));
    const hit = origLastIndexOf.call(this, search, fromIndex);
    charge(hit >= 0 ? start - hit + 1 : start + 1);
    return hit;
  };
  // Temporary prototype spy to enforce O(n) charCodeAt reads without wall-clock assertions.
  String.prototype.charCodeAt = function charCodeAtSpy(this: string, index: number): number {
    charge(1);
    return origCharCodeAt.call(this, index);
  };
  try {
    const result = fn();
    if (exceeded !== undefined) throw exceeded;
    return { result, ops };
  } catch (err) {
    if (exceeded !== undefined) throw exceeded;
    throw err;
  } finally {
    restorePrototypes();
  }
}

function makeMinimalStep(body: string): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('','',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    body,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}

/** Under a linear scan budget: unedited export appends the schedule, edited export refuses `#1=IFCWALL`. */
function assertLinearAppendAndRefusal(label: string, source: string, expectedScheduleId: string): void {
  const budget = source.length * 24;
  const { result: appendOut } = runWithLinearScanBudget(`${label} (edited=false)`, budget, () =>
    injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false }),
  );
  assert.ok(appendOut.includes(expectedScheduleId), `${label}: expected ${expectedScheduleId}`);

  const { result: err } = runWithLinearScanBudget(`${label} (edited=true)`, budget, () => {
    try {
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true });
      return undefined;
    } catch (e) {
      return e;
    }
  });
  assert.ok(err instanceof Error, `${label}: expected refusal`);
  assert.match(err.message, malformedRecordRefusal('1', 'IFCWALL'));
}

test('B1 A6: maxReservedIdFrom skips repeated newlines in linear time (#13370 Neon r2 B1 A6)', () => {
  const n = 2_000;
  const cases = [
    {
      label: 'unterminated quote followed by N newlines and X',
      body: `#1=IFCWALL('unterminated\n${'\n'.repeat(n)}X\n`,
      expectedScheduleId: '#2=IFCWORKSCHEDULE(',
    },
    {
      label: 'unterminated quote followed by N newlines and #50 record',
      body: `#1=IFCWALL('unterminated\n${'\n'.repeat(n)}#50=IFCWALL($);\n`,
      expectedScheduleId: '#51=IFCWORKSCHEDULE(',
    },
  ];

  for (const { label, body, expectedScheduleId } of cases) {
    const source = makeMinimalStep(body);
    const budget = source.length * 24;
    const { result: out } = runWithLinearScanBudget(label, budget, () =>
      injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false }),
    );
    assert.ok(out.includes(expectedScheduleId), `${label}: expected ${expectedScheduleId}`);
  }
});

test('B1 A4: resyncStatement skips repeated newlines in linear time (#13370 Neon r2 B1 A4)', () => {
  const n = 2_000;
  const cases = [
    {
      label: 'unclean apostrophe followed by N newlines and X);',
      body: `#1=IFCWALL('a'b${'\n'.repeat(n)}X);`,
      expectedScheduleId: '#2=IFCWORKSCHEDULE(',
    },
    {
      label: 'unclean apostrophe followed by N newlines, X);, and #2',
      body: `#1=IFCWALL('a'b${'\n'.repeat(n)}X);\n#2=IFCWALL($);`,
      expectedScheduleId: '#3=IFCWORKSCHEDULE(',
    },
  ];

  for (const { label, body, expectedScheduleId } of cases) {
    assertLinearAppendAndRefusal(label, makeMinimalStep(body), expectedScheduleId);
  }
});

test('B1 A3: resyncStatement skips repeated newline-comment trivia in linear time (#13370 Neon r2 B1 A3)', () => {
  const n = 2_000;
  const cases = [
    {
      label: 'unclean apostrophe followed by N newline-comments and X);',
      body: `#1=IFCWALL('a'b${'\n/*c*/'.repeat(n)}X);`,
      expectedScheduleId: '#2=IFCWORKSCHEDULE(',
    },
    {
      label: 'unclean apostrophe followed by N newline-comments, X);, and #2',
      body: `#1=IFCWALL('a'b${'\n/*c*/'.repeat(n)}X);\n#2=IFCWALL($);`,
      expectedScheduleId: '#3=IFCWORKSCHEDULE(',
    },
  ];

  for (const { label, body, expectedScheduleId } of cases) {
    assertLinearAppendAndRefusal(label, makeMinimalStep(body), expectedScheduleId);
  }
});

test('B1 A5: resyncStatement skips repeated semicolon-comment-openers before distant closer in linear time (#13370 Neon r2 B1 A5)', () => {
  const cases = [
    {
      label: 'N ;/* repeats before */X);',
      body: `#1=IFCWALL('a'b${';/*'.repeat(2_000)}*/X);\n#2=IFCWALL($);`,
      expectedScheduleId: '#3=IFCWORKSCHEDULE(',
    },
    {
      label: 'combined ;/*, /*;/*/, and long #111...X); adversary',
      body: `#1=IFCWALL('a'b${';/*'.repeat(1_000)}*/${'/*;/*/'.repeat(1_000)}#${'1'.repeat(1_000)}X);\n#2=IFCWALL($);`,
      expectedScheduleId: '#3=IFCWORKSCHEDULE(',
    },
  ];

  for (const { label, body, expectedScheduleId } of cases) {
    assertLinearAppendAndRefusal(label, makeMinimalStep(body), expectedScheduleId);
  }
});

test('B1 A1: resyncStatement advances cleanly past non-delimiter quotes in linear time (#13370 Neon r2 B1 A1)', () => {
  const source = makeMinimalStep(`#1=IFCWALL('a'b${"' /*c*/".repeat(2_000)});\n#2=IFCWALL($);`);
  assertLinearAppendAndRefusal('A1', source, '#3=IFCWORKSCHEDULE(');
});

test('B1 A2: resyncStatement tracks delimiter targets without backward comment scans (#13370 Neon r2 B1 A2)', () => {
  const cases = [
    {
      label: 'A2: unclean apostrophe + comma + N comments + x + N comment-quote pairs',
      body: `#1=IFCWALL('a'b,${'/*c*/'.repeat(1_500)}x${"/*c*/'".repeat(1_500)});\n#2=IFCWALL($);`,
      expectedScheduleId: '#3=IFCWORKSCHEDULE(',
    },
    {
      label: 'A2: clean-literal-after-comma with N repeated comment openers',
      body: `#1=IFCWALL('a'b,${"'a'/*,'a'".repeat(1_500)}*/x);\n#2=IFCWALL($);`,
      expectedScheduleId: '#3=IFCWORKSCHEDULE(',
    },
  ];

  for (const { label, body, expectedScheduleId } of cases) {
    assertLinearAppendAndRefusal(label, makeMinimalStep(body), expectedScheduleId);
  }
});

test('r23 finding 1: repeated resyncStatement calls share trivia skipper in linear time (#13370 code review r23 finding 1)', () => {
  const cases = [
    {
      label: 'comma-comment across repeated statements',
      body: `#1=IFCWALL('a'b${"\n#9=X('a'b,/*".repeat(1_500)}*/);`,
      expectedScheduleId: '#10=IFCWORKSCHEDULE(',
    },
    {
      label: 'newline-comment across repeated statements',
      body: `#1=IFCWALL('a'b${"\n#9=X('a'b\n/*".repeat(1_500)}*/);`,
      expectedScheduleId: '#10=IFCWORKSCHEDULE(',
    },
    {
      label: 'literal-close comment across repeated statements',
      body: `#1=IFCWALL('a'/*${"\n#9=X('a'/*".repeat(1_500)}*/X);`,
      expectedScheduleId: '#10=IFCWORKSCHEDULE(',
    },
    {
      label: 'repeated newline-comment before long failed head',
      body: `#1=IFCWALL('a'b${"\n#9=X('a'b\n/*".repeat(1_000)}*/#${'1'.repeat(1_000)}X);`,
      expectedScheduleId: '#10=IFCWORKSCHEDULE(',
    },
  ];

  for (const { label, body, expectedScheduleId } of cases) {
    assertLinearAppendAndRefusal(label, makeMinimalStep(body), expectedScheduleId);
  }
});

test('r23 finding 2: scheduleSourceIds reserves raw #digits= ids inside literals so unedited appends avoid core duplicates (#13370 code review r23 finding 2)', async () => {
  const cases = [
    {
      label: 'newline-anchored #101= inside literal after stray apostrophe',
      body: "#100=IFCWALL('w',$,'W',$,$,$,$,$,$);\n#1=IFCLABEL('it's','\n#101=IFCWALL($);');",
    },
    {
      label: 'semicolon-anchored #101= inside literal after stray apostrophe',
      body: "#100=IFCWALL('w',$,'W',$,$,$,$,$,$);\n#1=IFCLABEL('it's',';#101=IFCWALL($);');",
    },
  ];
  for (const { label, body } of cases) {
    const source = makeMinimalStep(body);
    const scan = await scanIfcEntities(new TextEncoder().encode(source).buffer as ArrayBuffer, { disableWorkerScan: true });
    assert.deepEqual(scan.entityRefs.map(r => r.expressId), [100, 101], `${label}: core indexes #100 and #101`);

    const appendOut = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, {
      scheduleIsEdited: false,
    });
    assert.ok(!appendOut.includes('#101=IFCWORKSCHEDULE('), `${label}: must not emit duplicate #101`);
    assert.match(appendOut, /#102=IFCWORKSCHEDULE\('[^']+',\$,/, `${label}: allocates #102`);
    assert.throws(
      () => injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true }),
      malformedRecordRefusal('1', 'IFCLABEL'),
      `${label}: edited strip still refuses #1`,
    );
  }
});

test('r23 finding 3: scheduleSourceIds ignores incomplete or post-resync IFCOWNERHISTORY on unedited appends (#13370 code review r23 finding 3)', async () => {
  const cases = [
    {
      label: 'missing semicolon on IFCOWNERHISTORY before next record',
      body: '#1=IFCOWNERHISTORY(#2,#3,$,.ADDED.,$,$,$,0)\n#4=IFCWALL($);',
      expectedIds: [4],
      expectedScheduleLine: /#5=IFCWORKSCHEDULE\('[^']+',\$,/,
      forbiddenOwnerId: 1,
    },
    {
      label: 'comment between resynced record and IFCOWNERHISTORY',
      body: "#1=X('it's');/* c */#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n#6=IFCWALL($);",
      expectedIds: [6],
      expectedScheduleLine: /#7=IFCWORKSCHEDULE\('[^']+',\$,/,
      forbiddenOwnerId: 5,
    },
    {
      label: 'intermediate record behind comment after resync before IFCOWNERHISTORY',
      body: "#1=X('it's');/* c */#4=IFCWALL($);/* d */#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n#6=IFCWALL($);",
      expectedIds: [6],
      expectedScheduleLine: /#7=IFCWORKSCHEDULE\('[^']+',\$,/,
      forbiddenOwnerId: 5,
    },
    {
      label: 'incomplete IFCOWNERHISTORY skips to later complete IFCOWNERHISTORY',
      body: '#1=IFCOWNERHISTORY(#2,#3,$,.ADDED.,$,$,$,0)\n#4=IFCWALL($);\n#10=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);',
      expectedIds: [4, 10],
      expectedScheduleLine: /#11=IFCWORKSCHEDULE\('[^']+',#10,/,
      forbiddenOwnerId: 1,
    },
  ];

  for (const { label, body, expectedIds, expectedScheduleLine, forbiddenOwnerId } of cases) {
    const source = makeMinimalStep(body);
    const scan = await scanIfcEntities(new TextEncoder().encode(source).buffer as ArrayBuffer, { disableWorkerScan: true });
    assert.deepEqual(scan.entityRefs.map(r => r.expressId), expectedIds, `${label}: core scanner parity`);

    const appendOut = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, {
      scheduleIsEdited: false,
    });
    assert.match(appendOut, expectedScheduleLine, `${label}: expected schedule owner`);
    assert.doesNotMatch(
      appendOut,
      new RegExp(`IFCWORKSCHEDULE\\('[^']+',#${forbiddenOwnerId},`),
      `${label}: must not reference #${forbiddenOwnerId}`,
    );
  }
});

test('B2.1: quote-free unmatched spans holding a record head reserve ids/owners on unedited append and refuse edited strip (#13370 Neon r2 B2.1)', () => {
  const cases = [
    {
      label: 'X\\n#1=IFCWALL($);',
      body: 'X\n#1=IFCWALL($);',
      expectedScheduleLine: /#2=IFCWORKSCHEDULE\('[^']+',\$,/,
    },
    {
      label: 'X #900=IFCTASK(...);',
      body: 'X #900=IFCTASK($,$,$,$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);',
      expectedScheduleLine: /#901=IFCWORKSCHEDULE\('[^']+',\$,/,
    },
    {
      label: 'X #900=IFCLAGTIME(...);',
      body: 'X #900=IFCLAGTIME($,$,.WORK.,IFCRATIOMEASURE(0.5));',
      expectedScheduleLine: /#901=IFCWORKSCHEDULE\('[^']+',\$,/,
    },
    {
      label: 'X #5=IFCOWNERHISTORY(...);',
      body: 'X #5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);',
      expectedScheduleLine: /#6=IFCWORKSCHEDULE\('[^']+',#5,/,
    },
    {
      label: 'commented head after quote-free prefix X',
      body: 'X /* c */ #900 /* id */ = /* kw */ IFCTASK($,$,$,$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);',
      expectedScheduleLine: /#901=IFCWORKSCHEDULE\('[^']+',\$,/,
    },
  ];

  for (const { label, body, expectedScheduleLine } of cases) {
    const source = makeMinimalStep(body);
    const appendOut = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, {
      scheduleIsEdited: false,
    });
    assert.match(appendOut, expectedScheduleLine, `${label}: unedited append reserves ids and ownerHistoryId`);
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited null export stays untouched`,
    );

    const offset = source.indexOf(body);
    assert.ok(offset >= 0);
    const expectedRefusal = new RegExp(
      `Cannot rewrite the schedule: malformed STEP statement at character offset ${offset} ${MISSING_SEMICOLON_DETAIL}, so the file cannot be parsed reliably\\. Fix the source file or discard schedule edits to export\\.`,
    );
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        expectedRefusal,
        `${label}: edited path refuses rather than leaving schedule entities or colliding`,
      );
    }
  }
});

test('B2.2: records missing semicolon before next #id= reserve ids/owners on unedited append and refuse edited strip (#13370 Neon r2 B2.2)', () => {
  const cases = [
    {
      label: 'missing semicolon before #2=IFCWALL($);',
      body: '#1=IFCWALL($)\n#2=IFCWALL($);',
      expectedScheduleLine: /#3=IFCWORKSCHEDULE\('[^']+',\$,/,
    },
    {
      label: 'missing semicolon before #5=IFCOWNERHISTORY(...);',
      body: '#1=IFCWALL($)\n#5=IFCOWNERHISTORY(#1,#2,$,.NOCHANGE.,$,$,$,0);',
      expectedScheduleLine: /#6=IFCWORKSCHEDULE\('[^']+',#5,/,
    },
    {
      label: 'missing semicolon before #900=IFCTASK(...);',
      body: '#1=IFCWALL($)\n#900=IFCTASK($,$,$,$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);',
      expectedScheduleLine: /#901=IFCWORKSCHEDULE\('[^']+',\$,/,
    },
    {
      label: 'missing closing paren and semicolon before #2=IFCWALL($);',
      body: '#1=IFCWALL(1,2\n#2=IFCWALL($);',
      expectedScheduleLine: /#3=IFCWORKSCHEDULE\('[^']+',\$,/,
    },
    {
      label: 'missing semicolon before commented #5=IFCOWNERHISTORY(...);',
      body: '#1=IFCWALL($) #5 /* id */ = IFCOWNERHISTORY(#1,#2,$,.NOCHANGE.,$,$,$,0);',
      expectedScheduleLine: /#6=IFCWORKSCHEDULE\('[^']+',#5,/,
    },
  ];

  for (const { label, body, expectedScheduleLine } of cases) {
    const source = makeMinimalStep(body);
    const appendOut = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, {
      scheduleIsEdited: false,
    });
    assert.match(appendOut, expectedScheduleLine, `${label}: unedited append reserves ids and ownerHistoryId`);
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited null export stays untouched`,
    );

    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        malformedRecordRefusal('1', 'IFCWALL', MISSING_SEMICOLON_DETAIL),
        `${label}: edited path refuses #1 rather than swallowing #2/#5/#900`,
      );
    }
  }
});

test('r23 nit 4: stoppedAtRecordHead refusals report missing terminating semicolon instead of unescaped apostrophe (#13370 code review r23 nit 4)', () => {
  const entitySource = makeMinimalStep('#1=IFCWALL($)\n#2=IFCWALL($);');
  assert.throws(
    () => injectScheduleIntoStep(entitySource, null, STUB_STORE, { scheduleIsEdited: true }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, malformedRecordRefusal('1', 'IFCWALL', MISSING_SEMICOLON_DETAIL));
      assert.ok(!err.message.includes('has an unescaped apostrophe'));
      return true;
    },
    'entity stoppedAtRecordHead reports missing terminating semicolon',
  );

  const unmatchedSource = makeMinimalStep('X\n#1=IFCWALL($);');
  const offset = unmatchedSource.indexOf('X\n#1=IFCWALL($);');
  assert.ok(offset >= 0);
  assert.throws(
    () => injectScheduleIntoStep(unmatchedSource, null, STUB_STORE, { scheduleIsEdited: true }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(
        err.message,
        new RegExp(
          `Cannot rewrite the schedule: malformed STEP statement at character offset ${offset} ${MISSING_SEMICOLON_DETAIL}, so the file cannot be parsed reliably\\. Fix the source file or discard schedule edits to export\\.`,
        ),
      );
      assert.ok(!err.message.includes('has an unescaped apostrophe'));
      return true;
    },
    'unmatched stoppedAtRecordHead reports missing terminating semicolon',
  );
});

const CORE_WASM_URL = new URL('../../../../../packages/wasm/pkg/ifc-lite_bg.wasm', import.meta.url);
let coreWasmScanApi: WasmScanApi | null | undefined;

async function getCoreWasmScanApi(): Promise<WasmScanApi | null> {
  if (coreWasmScanApi !== undefined) return coreWasmScanApi;
  if (!existsSync(CORE_WASM_URL)) {
    coreWasmScanApi = null;
    return null;
  }
  const { IfcAPI, initSync } = await import('@ifc-lite/wasm');
  initSync({ module: readFileSync(CORE_WASM_URL) });
  const api = new IfcAPI();
  coreWasmScanApi = { scanEntitiesFastBytes: api.scanEntitiesFastBytes.bind(api) };
  return coreWasmScanApi;
}

async function scanCoreExpressIds(source: string): Promise<number[] | null> {
  const wasmApi = await getCoreWasmScanApi();
  if (!wasmApi) return null;
  const scan = await scanIfcEntities(new TextEncoder().encode(source).buffer as ArrayBuffer, {
    disableWorkerScan: true,
    wasmApi,
  });
  assert.equal(scan.scanPath, 'wasm');
  return scan.entityRefs.map(r => r.expressId);
}

test('r24 finding 1: maxRawExpressId skips STEP trivia between #digits and = in linear time (#13370 code review r24 finding 1)', async () => {
  const cases = [
    {
      label: 'commented record head after literal newline in resynced record',
      body: "#10=IFCLABEL('it's',(\n'\n#50=IFCWALL($);\n#51/*c*/=IFCWALL($);\n'));\n#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('g',$,$,$,(#51),#1);",
      expectedIds: [50, 51, 20],
      refusedId: '10',
    },
    {
      label: 'chained comments and whitespace between #51 and =',
      body: "#10=IFCLABEL('it's',(\n'\n#50=IFCWALL($);\n#51 /* a */ /* b */ =IFCWALL($);\n'));\n#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('g',$,$,$,(#51),#1);",
      expectedIds: [50, 51, 20],
      refusedId: '10',
    },
    {
      label: 'earlier #2 /* inside clean literal before resynced #10 and #51/*c*/=',
      body: "#1=IFCLABEL('#2 /*');\n#10=IFCLABEL('it's',(\n'\n#50=IFCWALL($);\n#51/*c*/=IFCWALL($);\n'));\n#3=IFCLABEL('*/');",
      expectedIds: [1, 50, 51, 3],
      refusedId: '10',
    },
  ];

  for (const { label, body, expectedIds, refusedId } of cases) {
    const source = makeMinimalStep(body);
    const coreIds = await scanCoreExpressIds(source);
    if (coreIds !== null) assert.deepEqual(coreIds, expectedIds, `${label}: core scanner parity`);

    const appendOut = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, {
      scheduleIsEdited: false,
    });
    assert.ok(!appendOut.includes('#51=IFCWORKSCHEDULE('), `${label}: must reserve 51`);
    assert.match(appendOut, /#52=IFCWORKSCHEDULE\('[^']+',\$,/, `${label}: allocates #52`);
    assert.throws(
      () => injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true }),
      malformedRecordRefusal(refusedId, 'IFCLABEL'),
      `${label}: edited strip refuses #${refusedId}`,
    );
  }

  const linearCases = [
    {
      label: 'repeated #9/* before single */=IFCWALL($);',
      body: `#1=IFCWALL('a'b${'\n#9/*'.repeat(1_500)}*/=IFCWALL($););`,
      expectedScheduleId: '#10=IFCWORKSCHEDULE(',
    },
    {
      label: 'repeated #9/* before */ and spaces and =IFCWALL($);',
      body: `#1=IFCWALL('a'b${'#9/*'.repeat(1_000)}*/${' '.repeat(1_000)}=IFCWALL($););`,
      expectedScheduleId: '#10=IFCWORKSCHEDULE(',
    },
    {
      label: 'repeated unclosed #9/* without closer',
      body: `#1=IFCWALL('a'b${'#9/*'.repeat(1_500)}X);`,
      expectedScheduleId: '#2=IFCWORKSCHEDULE(',
    },
  ];
  for (const { label, body, expectedScheduleId } of linearCases) {
    assertLinearAppendAndRefusal(label, makeMinimalStep(body), expectedScheduleId);
  }
});

test('r24 finding 2: ignore express IDs above 0xFFFFFFFF and refuse schedule overflow past u32 (#13370 code review r24 finding 2)', async () => {
  const ignoreCases = [
    {
      label: 'oversized id inside block comment',
      body: '/* old #4294967296=IFCWALL($); */\n#3=IFCWALL($);',
    },
    {
      label: 'oversized id inside string literal',
      body: "#3=IFCLABEL('#5000000000=x');",
    },
    {
      label: 'oversized IFCOWNERHISTORY record',
      body: '#4294967296=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n#3=IFCWALL($);',
    },
  ];
  for (const { label, body } of ignoreCases) {
    const source = makeMinimalStep(body);
    for (const scheduleIsEdited of [false, true] as const) {
      const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, {
        scheduleIsEdited,
      });
      assert.match(out, /#4=IFCWORKSCHEDULE\('[^']+',\$,/, `${label} (edited=${scheduleIsEdited}): allocates #4 with $ owner`);
      const coreIds = await scanCoreExpressIds(out);
      if (coreIds !== null) {
        assert.deepEqual(coreIds, [3, 4, 5, 6, 7, 8], `${label} (edited=${scheduleIsEdited}): core indexes all emitted records`);
      }
    }
  }

  const earlyStopOversized = makeMinimalStep("#3=IFCWALL('unterminated,$);\n#4294967296=IFCWALL(1);");
  const earlyStopOut = injectScheduleIntoStep(earlyStopOversized, makeGeneratedSchedule(), STUB_STORE, {
    scheduleIsEdited: false,
  });
  assert.ok(earlyStopOut.includes('#4=IFCWORKSCHEDULE('), 'early-stop tail ignores oversized id above 0xFFFFFFFF');

  const fitSource = makeMinimalStep('#4294967290=IFCWALL($);');
  for (const scheduleIsEdited of [false, true] as const) {
    const out = injectScheduleIntoStep(fitSource, makeGeneratedSchedule(), STUB_STORE, {
      scheduleIsEdited,
    });
    assert.ok(out.includes('#4294967291=IFCWORKSCHEDULE('), `exact u32 fit (edited=${scheduleIsEdited}): starts at #4294967291`);
    assert.ok(out.includes('#4294967295='), `exact u32 fit (edited=${scheduleIsEdited}): ends at #4294967295`);
    const coreIds = await scanCoreExpressIds(out);
    if (coreIds !== null) {
      assert.deepEqual(
        coreIds,
        [4294967290, 4294967291, 4294967292, 4294967293, 4294967294, 4294967295],
        `exact u32 fit (edited=${scheduleIsEdited}): core indexes all 6 records up to 0xFFFFFFFF`,
      );
    }
  }

  for (const [label, body] of [
    ['overflow by 1 record past 0xFFFFFFFF', '#4294967291=IFCWALL($);'],
    ['source already at 0xFFFFFFFF', '#4294967295=IFCWALL($);'],
  ] as const) {
    const source = makeMinimalStep(body);
    for (const scheduleIsEdited of [false, true] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited }),
        /exceed.*4294967295/,
        `${label} (edited=${scheduleIsEdited}): refuses overflow past u32`,
      );
    }
  }

  const maxOnly = makeMinimalStep('#4294967295=IFCWALL($);');
  assert.equal(
    injectScheduleIntoStep(maxOnly, null, STUB_STORE, { scheduleIsEdited: true }),
    maxOnly,
    'zero emitted records at 0xFFFFFFFF succeeds on delete-only edit',
  );

  const strippedMaxTask = makeMinimalStep(
    "#4294967295=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#3=IFCWALL($);",
  );
  const strippedOut = injectScheduleIntoStep(strippedMaxTask, makeGeneratedSchedule(), STUB_STORE, {
    scheduleIsEdited: true,
  });
  assert.ok(!strippedOut.includes('#4294967295=IFCTASK'), 'strips oversized u32 boundary IFCTASK before computing maxId');
  assert.match(strippedOut, /#4=IFCWORKSCHEDULE\('[^']+',\$,/, 're-emits after remaining #3');
});

test('r24 finding 4: scheduleSourceIds stops accepting owners after a quoted statement whose literal holds /* or # (#13370 code review r24 finding 4)', async () => {
  const exactReproducer = makeMinimalStep(
    "FOO('/*');\n#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n#6=IFCLABEL('*/');\n#7=IFCWALL($);",
  );
  const exactCoreIds = await scanCoreExpressIds(exactReproducer);
  if (exactCoreIds !== null) assert.deepEqual(exactCoreIds, [7], 'exact reproducer: core indexes only #7');
  const exactOut = injectScheduleIntoStep(exactReproducer, makeGeneratedSchedule(), STUB_STORE, {
    scheduleIsEdited: false,
  });
  assert.match(exactOut, /#8=IFCWORKSCHEDULE\('[^']+',\$,/, 'exact reproducer: unedited append omits #5 owner');
  assert.doesNotMatch(exactOut, /IFCWORKSCHEDULE\('[^']+',#5,/, 'exact reproducer: must not reference #5');
  assert.throws(
    () => injectScheduleIntoStep(exactReproducer, null, STUB_STORE, { scheduleIsEdited: true }),
    /Cannot rewrite the schedule: malformed STEP statement at character offset \d+ has an unescaped apostrophe/,
    'exact reproducer: edited export refuses quoted unmatched DATA statement',
  );

  const quotedUnmatched = makeMinimalStep(
    "FOO('note');\n#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n#7=IFCWALL($);",
  );
  // No `/*` or `#` in the literal, so core still indexes #5 and the owner is kept.
  const quotedCoreIds = await scanCoreExpressIds(quotedUnmatched);
  if (quotedCoreIds !== null) assert.deepEqual(quotedCoreIds, [5, 7], 'quoted unmatched DATA: core indexes #5 and #7');
  const quotedOut = injectScheduleIntoStep(quotedUnmatched, makeGeneratedSchedule(), STUB_STORE, {
    scheduleIsEdited: false,
  });
  assert.match(quotedOut, /#8=IFCWORKSCHEDULE\('[^']+',#5,/, 'quoted unmatched DATA without hazard keeps the #5 owner');

  // An incomplete entity (its `;` does not follow `)`) hides later records the same way once core re-hunts past it.
  const incompleteHazard = makeMinimalStep(
    "#1=IFCLABEL('/*',;\n#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n#6=IFCLABEL('*/');\n#7=IFCWALL($);",
  );
  const incompleteCoreIds = await scanCoreExpressIds(incompleteHazard);
  if (incompleteCoreIds !== null) assert.ok(!incompleteCoreIds.includes(5), 'incomplete entity hazard: core does not index #5');
  const incompleteOut = injectScheduleIntoStep(incompleteHazard, makeGeneratedSchedule(), STUB_STORE, {
    scheduleIsEdited: false,
  });
  assert.doesNotMatch(incompleteOut, /IFCWORKSCHEDULE\('[^']+',#5,/, 'incomplete entity hazard: must not reference #5');

  const preExistingOwner = makeMinimalStep(
    "#2=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\nFOO('/*');\n#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n#6=IFCLABEL('*/');\n#7=IFCWALL($);",
  );
  const preExistingCoreIds = await scanCoreExpressIds(preExistingOwner);
  if (preExistingCoreIds !== null) assert.deepEqual(preExistingCoreIds, [2, 7], 'pre-hazard owner: core indexes #2 and #7');
  const preExistingOut = injectScheduleIntoStep(preExistingOwner, makeGeneratedSchedule(), STUB_STORE, {
    scheduleIsEdited: false,
  });
  assert.match(preExistingOut, /#8=IFCWORKSCHEDULE\('[^']+',#2,/, 'pre-hazard #2 IFCOWNERHISTORY is preserved');

  const commentQuoteControl = makeMinimalStep(
    "FOO(/* ' */);\n#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n#7=IFCWALL($);",
  );
  const controlCoreIds = await scanCoreExpressIds(commentQuoteControl);
  if (controlCoreIds !== null) assert.deepEqual(controlCoreIds, [5, 7], 'comment-only quote control: core indexes #5 and #7');
  const controlOut = injectScheduleIntoStep(commentQuoteControl, makeGeneratedSchedule(), STUB_STORE, {
    scheduleIsEdited: false,
  });
  assert.match(controlOut, /#8=IFCWORKSCHEDULE\('[^']+',#5,/, 'comment-only quote in unmatched DATA allows #5');
});

test('r24 finding 5: scheduleSourceIds ignores IFCOWNERHISTORY with a bare = outside literals and comments (#13370 code review r24 finding 5)', async () => {
  const exactReproducer = makeMinimalStep(
    '#5=IFCOWNERHISTORY(#2,#3,$,.ADDED.,$,$,$,1=0);\n#6=IFCWALL($);',
  );
  const exactCoreIds = await scanCoreExpressIds(exactReproducer);
  if (exactCoreIds !== null) assert.deepEqual(exactCoreIds, [6], 'exact reproducer: core indexes only #6');
  const exactOut = injectScheduleIntoStep(exactReproducer, makeGeneratedSchedule(), STUB_STORE, {
    scheduleIsEdited: false,
  });
  assert.match(exactOut, /#7=IFCWORKSCHEDULE\('[^']+',\$,/, 'exact reproducer: unedited append omits #5 owner');
  assert.doesNotMatch(exactOut, /IFCWORKSCHEDULE\('[^']+',#5,/, 'exact reproducer: must not reference #5');

  const fallbackOwner = makeMinimalStep(
    '#5=IFCOWNERHISTORY(#2,#3,$,.ADDED.,$,$,$,1=0);\n#10=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);',
  );
  const fallbackCoreIds = await scanCoreExpressIds(fallbackOwner);
  if (fallbackCoreIds !== null) assert.deepEqual(fallbackCoreIds, [10], 'fallback owner: core indexes #10');
  const fallbackOut = injectScheduleIntoStep(fallbackOwner, makeGeneratedSchedule(), STUB_STORE, {
    scheduleIsEdited: false,
  });
  assert.match(fallbackOut, /#11=IFCWORKSCHEDULE\('[^']+',#10,/, 'skips #5 with bare = to later clean #10');
  assert.doesNotMatch(fallbackOut, /IFCWORKSCHEDULE\('[^']+',#5,/, 'must not reference #5');

  const allowedEqualsCases = [
    {
      label: 'equals inside string literal',
      body: "#5=IFCOWNERHISTORY(#2,#3,$,.ADDED.,'a=b',$,$,0);",
    },
    {
      label: 'equals inside block comment in attribute span',
      body: '#5=IFCOWNERHISTORY(#2,#3,$,.ADDED.,/* a=b */$,$,$,0);',
    },
    {
      label: 'equals inside trailing block comment before semicolon',
      body: '#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0) /* a=b */ ;',
    },
  ];
  for (const { label, body } of allowedEqualsCases) {
    const source = makeMinimalStep(body);
    const coreIds = await scanCoreExpressIds(source);
    if (coreIds !== null) assert.deepEqual(coreIds, [5], `${label}: core indexes #5`);
    const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, {
      scheduleIsEdited: false,
    });
    assert.match(out, /#6=IFCWORKSCHEDULE\('[^']+',#5,/, `${label}: preserves #5 owner`);
  }
});

test('B2-A: bare-equals entities disable owner selection on literal hazards and refuse edited strip (#13370 Neon r3 B2-A)', async () => {
  const tail = "\n#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n#6=IFCLABEL('*/');\n#7=IFCWALL($);";
  const hazardVariants = [
    {
      label: 'simple bare-equals entity with /* hazard',
      body: `#1=IFCLABEL('/*',1=0);${tail}`,
      expectedCoreIds: [7],
      expectedScheduleLine: /#8=IFCWORKSCHEDULE\('[^']+',\$,/,
      typeLabel: 'IFCLABEL',
      refusalDetail: BARE_EQUALS_DETAIL,
    },
    {
      label: 'complex bare-equals entity with /* hazard',
      body: `#1=(IFCA('/*')IFCB(1=0));${tail}`,
      expectedCoreIds: [7],
      expectedScheduleLine: /#8=IFCWORKSCHEDULE\('[^']+',\$,/,
      typeLabel: 'complex instance',
      refusalDetail: BARE_EQUALS_DETAIL,
    },
    {
      label: 'simple bare-equals entity with # record-boundary hazard',
      body: `#1=IFCLABEL('#99=IFCWALL(',1=0);${tail}`,
      expectedCoreIds: [7],
      expectedScheduleLine: /#100=IFCWORKSCHEDULE\('[^']+',\$,/,
      typeLabel: 'IFCLABEL',
      refusalDetail: RECORD_BOUNDARY_DETAIL,
    },
    {
      label: 'simple bare-equals entity with non-boundary # hazard',
      body: `#1=IFCLABEL('#99',1=0);${tail}`,
      expectedCoreIds: undefined,
      expectedScheduleLine: /#8=IFCWORKSCHEDULE\('[^']+',\$,/,
      typeLabel: 'IFCLABEL',
      refusalDetail: BARE_EQUALS_DETAIL,
    },
  ];

  for (const { label, body, expectedCoreIds, expectedScheduleLine, typeLabel, refusalDetail } of hazardVariants) {
    const source = makeMinimalStep(body);
    if (expectedCoreIds !== undefined) {
      const coreIds = await scanCoreExpressIds(source);
      if (coreIds !== null) assert.deepEqual(coreIds, expectedCoreIds, `${label}: core parity`);
    }
    const appendOut = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, {
      scheduleIsEdited: false,
    });
    assert.match(appendOut, expectedScheduleLine, `${label}: unedited append omits #5 owner`);
    assert.doesNotMatch(appendOut, /IFCWORKSCHEDULE\('[^']+',#5,/, `${label}: must not reference #5`);
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited null export stays untouched`,
    );
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        malformedRecordRefusal('1', typeLabel, refusalDetail),
        `${label}: edited strip refuses`,
      );
    }
  }

  const quoteFreeBareEquals = makeMinimalStep(
    '#1=IFCWALL(1=0);\n#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n#7=IFCWALL($);',
  );
  const quoteFreeCoreIds = await scanCoreExpressIds(quoteFreeBareEquals);
  if (quoteFreeCoreIds !== null) {
    assert.deepEqual(quoteFreeCoreIds, [5, 7], 'quote-free bare-equals entity: core indexes #5 and #7');
  }
  const quoteFreeAppend = injectScheduleIntoStep(quoteFreeBareEquals, makeGeneratedSchedule(), STUB_STORE, {
    scheduleIsEdited: false,
  });
  assert.match(
    quoteFreeAppend,
    /#8=IFCWORKSCHEDULE\('[^']+',#5,/,
    'quote-free bare-equals entity keeps following #5 owner on unedited append',
  );
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    assert.throws(
      () => injectScheduleIntoStep(quoteFreeBareEquals, schedule, STUB_STORE, { scheduleIsEdited: true }),
      malformedRecordRefusal('1', 'IFCWALL', BARE_EQUALS_DETAIL),
      'quote-free bare-equals non-owner entity refuses edited strip',
    );
  }

  const preHazardOwner = makeMinimalStep(
    `#2=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n#1=IFCLABEL('/*',1=0);${tail}`,
  );
  const preHazardCoreIds = await scanCoreExpressIds(preHazardOwner);
  if (preHazardCoreIds !== null) {
    assert.deepEqual(preHazardCoreIds, [2, 7], 'pre-hazard owner before bare-equals hazard: core indexes #2 and #7');
  }
  const preHazardAppend = injectScheduleIntoStep(preHazardOwner, makeGeneratedSchedule(), STUB_STORE, {
    scheduleIsEdited: false,
  });
  assert.match(preHazardAppend, /#8=IFCWORKSCHEDULE\('[^']+',#2,/, 'pre-hazard #2 owner is preserved');
  assert.doesNotMatch(preHazardAppend, /IFCWORKSCHEDULE\('[^']+',#5,/, 'must not pick swallowed #5 owner');

  const allowedStripCases = [
    {
      label: 'equals inside string literal',
      line: "#1=IFCLABEL('a=b');",
    },
    {
      label: 'equals inside attribute block comment',
      line: '#1=IFCLABEL(/* a=b */$);',
    },
    {
      label: 'equals inside trailing block comment before semicolon',
      line: '#1=IFCLABEL($) /* a=b */ ;',
    },
  ];
  for (const { label, line } of allowedStripCases) {
    const source = makeMinimalStep(
      `${line}\n#20=IFCTASK('t20',$,'T20',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);`,
    );
    const strippedNull = injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true });
    assert.ok(strippedNull.includes(line), `${label}: survives null edited strip`);
    assert.ok(!strippedNull.includes('#20=IFCTASK'), `${label}: strips #20 on null edited strip`);

    const strippedEdit = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, {
      scheduleIsEdited: true,
    });
    assert.ok(strippedEdit.includes(line), `${label}: survives edited rewrite`);
    assert.ok(!strippedEdit.includes('#20=IFCTASK'), `${label}: strips #20 on edited rewrite`);
  }
});

test('B2-B: digit- and underscore-led heads are unmatched while keywords and any ! lead stay entities (#13370 Neon r3 B2-B)', async () => {
  const tail = "\n#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n#6=IFCLABEL('*/');\n#7=IFCWALL($);";

  const coreRejectedHeads = [
    { label: 'digit-led head #1=123', body: `#1=123('/*');${tail}` },
    { label: 'underscore-led head #1=_FOO', body: `#1=_FOO('/*');${tail}` },
    { label: 'digit-led head with trivia', body: `#1 /* id */ = /* kw */ 123 /* p */ ('/*');${tail}` },
    { label: 'underscore-led head with trivia', body: `#1 /* id */ = /* kw */ _FOO /* p */ ('/*');${tail}` },
    { label: 'digit-led non-ASCII tail #1=123Ä', body: `#1=123Ä('/*');${tail}` },
    { label: 'underscore-led non-ASCII tail #1=_FOOÄ', body: `#1=_FOOÄ('/*');${tail}` },
  ];

  for (const { label, body } of coreRejectedHeads) {
    const source = makeMinimalStep(body);
    const coreIds = await scanCoreExpressIds(source);
    if (coreIds !== null) assert.deepEqual(coreIds, [7], `${label}: core indexes only #7`);

    const appendOut = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, {
      scheduleIsEdited: false,
    });
    assert.match(appendOut, /#8=IFCWORKSCHEDULE\('[^']+',\$,/, `${label}: unedited append omits #5 owner`);
    assert.doesNotMatch(appendOut, /IFCWORKSCHEDULE\('[^']+',#5,/, `${label}: must not reference #5`);
    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: unedited null export stays untouched`,
    );

    const offset = source.indexOf('#1');
    assert.ok(offset >= 0);
    const expectedRefusal = new RegExp(
      `Cannot rewrite the schedule: malformed STEP statement at character offset ${offset} has an unescaped apostrophe, so the file cannot be parsed reliably\\. Fix the source file or discard schedule edits to export\\.`,
    );
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        expectedRefusal,
        `${label}: edited strip refuses unmatched statement`,
      );
    }
  }

  // Core's record-head check accepts any `!` lead (scanner.rs next_entity), so these stay entities.
  const bangHeads = [
    { label: 'bang + digits #1=!123', body: `#1=!123('/*');${tail}` },
    { label: 'bang + underscore #1=!_FOO', body: `#1=!_FOO('/*');${tail}` },
    { label: 'bare bang #1=!', body: `#1=!('/*');${tail}` },
  ];
  for (const { label, body } of bangHeads) {
    const source = makeMinimalStep(body);
    const coreIds = await scanCoreExpressIds(source);
    if (coreIds !== null) assert.deepEqual(coreIds, [1, 5, 6, 7], `${label}: core indexes every record`);
    const appendOut = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, {
      scheduleIsEdited: false,
    });
    assert.match(appendOut, /#8=IFCWORKSCHEDULE\('[^']+',#5,/, `${label}: unedited append keeps the #5 owner`);
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.doesNotThrow(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        `${label}: edited strip accepts the record`,
      );
    }
  }

  const preHazardOwner = makeMinimalStep(
    `#2=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n#1=123('/*');${tail}`,
  );
  const preHazardCoreIds = await scanCoreExpressIds(preHazardOwner);
  if (preHazardCoreIds !== null) {
    assert.deepEqual(preHazardCoreIds, [2, 7], 'pre-hazard owner before #1=123: core indexes #2 and #7');
  }
  const preHazardAppend = injectScheduleIntoStep(preHazardOwner, makeGeneratedSchedule(), STUB_STORE, {
    scheduleIsEdited: false,
  });
  assert.match(preHazardAppend, /#8=IFCWORKSCHEDULE\('[^']+',#2,/, 'pre-hazard #2 owner is preserved');
  assert.doesNotMatch(preHazardAppend, /IFCWORKSCHEDULE\('[^']+',#5,/, 'must not pick swallowed #5 owner');

  const quoteWithoutHazard = makeMinimalStep(
    "#1=123('note');\n#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n#7=IFCWALL($);",
  );
  const noHazardCoreIds = await scanCoreExpressIds(quoteWithoutHazard);
  if (noHazardCoreIds !== null) {
    assert.deepEqual(noHazardCoreIds, [5, 7], 'quote-without-hazard #1=123: core indexes #5 and #7');
  }
  const noHazardAppend = injectScheduleIntoStep(quoteWithoutHazard, makeGeneratedSchedule(), STUB_STORE, {
    scheduleIsEdited: false,
  });
  assert.match(
    noHazardAppend,
    /#8=IFCWORKSCHEDULE\('[^']+',#5,/,
    'quote-without-hazard #1=123 keeps #5 owner on unedited append',
  );
  const noHazardOffset = quoteWithoutHazard.indexOf('#1=123');
  assert.ok(noHazardOffset >= 0);
  const noHazardRefusal = new RegExp(
    `Cannot rewrite the schedule: malformed STEP statement at character offset ${noHazardOffset} has an unescaped apostrophe, so the file cannot be parsed reliably\\. Fix the source file or discard schedule edits to export\\.`,
  );
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    assert.throws(
      () => injectScheduleIntoStep(quoteWithoutHazard, schedule, STUB_STORE, { scheduleIsEdited: true }),
      noHazardRefusal,
      'quote-without-hazard #1=123 refuses edited strip',
    );
  }

  const validKeywordControls = [
    { label: 'lowercase ifcwall', line: "#1=ifcwall('/*');" },
    { label: 'mixed-case IfcLabel', line: "#1=IfcLabel('/*');" },
    { label: 'user-defined !USERDEF', line: "#1=!USERDEF('/*');" },
    { label: 'lowercase user-defined !userDef', line: "#1=!userDef('/*');" },
    { label: 'non-ASCII user-defined !ÄWALL', line: "#1=!ÄWALL('/*');" },
    { label: 'non-ASCII ÄWALL', line: "#1=ÄWALL('/*');" },
    { label: 'complex instance', line: "#1=(IFCA('/*')IFCB(1));" },
  ];
  for (const { label, line } of validKeywordControls) {
    const appendSource = makeMinimalStep(`${line}${tail}`);
    const coreIds = await scanCoreExpressIds(appendSource);
    if (coreIds !== null) {
      assert.deepEqual(coreIds, [1, 5, 6, 7], `${label}: core indexes #1, #5, #6, #7`);
    }
    const appendOut = injectScheduleIntoStep(appendSource, makeGeneratedSchedule(), STUB_STORE, {
      scheduleIsEdited: false,
    });
    assert.match(appendOut, /#8=IFCWORKSCHEDULE\('[^']+',#5,/, `${label}: unedited append keeps #5 owner`);

    const stripSource = makeMinimalStep(
      `${line}\n#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);\n#6=IFCLABEL('*/');\n#20=IFCTASK('t20',#5,'T20',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#7=IFCWALL($);`,
    );
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      const stripped = injectScheduleIntoStep(stripSource, schedule, STUB_STORE, { scheduleIsEdited: true });
      assert.ok(stripped.includes(line), `${label}: survives edited strip`);
      assert.ok(!stripped.includes('#20=IFCTASK'), `${label}: strips #20=IFCTASK`);
    }
  }
});

describe('resyncRecordHeadIdWith caches failed eq and afterEq offsets in linear time (#13370 Neon r4 blocker 2)', () => {
  const n = 2_000;

  it('caches failed afterEq type token across shared comment (long !AAAA... head)', () => {
    const body = `#1=IFCWALL('a'b${'\n#9=/*'.repeat(n)}*/!${'A'.repeat(n)};);\n#2=IFCWALL($);`;
    assertLinearAppendAndRefusal('shared comment to long !AAAA... afterEq', makeMinimalStep(body), '#10=IFCWORKSCHEDULE(');
  });

  it('caches failed eq across shared comment before spaced token', () => {
    const body = `#1=IFCWALL('a'b${'\n#9/*'.repeat(n)}*/=${' '.repeat(n)}X;);\n#2=IFCWALL($);`;
    assertLinearAppendAndRefusal('shared comment to spaced = X afterEq', makeMinimalStep(body), '#10=IFCWORKSCHEDULE(');
  });

  it('caches failed afterEq before spaced non-paren tail', () => {
    const body = `#1=IFCWALL('a'b${'\n#9=/*'.repeat(n)}*/!${' '.repeat(n)}X;);\n#2=IFCWALL($);`;
    assertLinearAppendAndRefusal('shared comment to ! + spaces + X afterEq', makeMinimalStep(body), '#10=IFCWORKSCHEDULE(');
  });

  it('#9=/*...*/ENDSEC; stays linear and still matches ENDSEC;', () => {
    const controls = [
      {
        label: 'single #9=/*c*/ before newline ENDSEC;',
        body: "#1=IFCWALL('a'b\n#9=/*c*/\nENDSEC;\n#2=IFCWALL($);",
      },
      {
        label: 'repeated #9=/* before */ENDSEC;',
        body: `#1=IFCWALL('a'b${'\n#9=/*'.repeat(n)}*/ENDSEC;\n#2=IFCWALL($);`,
      },
      {
        label: 'repeated #9=/* before */ newline ENDSEC;',
        body: `#1=IFCWALL('a'b${'\n#9=/*'.repeat(n)}*/\nENDSEC;\n#2=IFCWALL($);`,
      },
    ];
    for (const { label, body } of controls) {
      assertLinearAppendAndRefusal(label, makeMinimalStep(body), '#10=IFCWORKSCHEDULE(');
    }
  });
});
