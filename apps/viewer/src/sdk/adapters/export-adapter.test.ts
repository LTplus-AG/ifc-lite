/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test';
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resolveVisibilityFilterSets, injectScheduleIntoStep, createExportAdapter } from './export-adapter.js';
import { spliceScheduleIntoExport } from './export-schedule-splice.js';
import { LEGACY_MODEL_ID } from './model-compat.js';
import { LEGACY_MUTATION_MODEL_ID } from './mutation-view.js';
import type { StoreApi } from './types.js';
import type { ScheduleExtraction, IfcDataStore } from '@ifc-lite/parser';
import { asSourceBytes, scanIfcEntities } from '@ifc-lite/parser';
import { createBimContext } from '@ifc-lite/sdk';
import { LocalBackend } from '../local-backend.js';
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

/** Matches the refusal for an unsplit resynced record `#idKey` of type `typeUpper`. */
function unsplitRefusal(idKey: string | number, typeUpper: string): RegExp {
  return new RegExp(
    `Cannot rewrite the schedule: record #${idKey} \\(${typeUpper}\\) has an unescaped apostrophe in a string, so its extent is ambiguous\\. Fix the source file or discard schedule edits to export\\.`,
  );
}

/** Matches the refusal for a comment-marked resynced record `#idKey` of type `typeUpper`. */
function commentMarkerRefusal(idKey: string | number, typeUpper: string): RegExp {
  return new RegExp(
    `Cannot rewrite the schedule: record #${idKey} \\(${typeUpper}\\) contains /\\* or \\*/ in an unescaped-apostrophe record\\. Fix the source file or discard schedule edits to export\\.`,
  );
}

/** Matches the refusal for a resynced record `#idKey` mentioning schedule record `#scheduleIdKey`. */
function scheduleRefRefusal(idKey: string | number, typeUpper: string, scheduleIdKey: string | number): RegExp {
  return new RegExp(
    `Cannot rewrite the schedule: record #${idKey} \\(${typeUpper}\\) mentions schedule record #${scheduleIdKey} in an unescaped-apostrophe record\\. Fix the source file or discard schedule edits to export\\.`,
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

for (const scheduleIsEdited of [false, true]) {
  test(`schedule ids ignore declaration text in strings and comments (#13370, edited=${scheduleIsEdited})`, () => {
    const source = SAMPLE_STEP.replace('#10=IFCOWNERHISTORY', `#2=IFCTEXT('first
#999/**/=IFCOWNERHISTORY($);
last');
/* comment ;
#998=IFCOWNERHISTORY($);
*/
#10=/**/IFCOWNERHISTORY`);
    const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited });
    assert.match(out, /#13=IFCWORKSCHEDULE\('[^']+',#10,/);
  });
}

for (const head of ['#77/**/=', '#77=/**/']) {
  test(`deleting the schedule removes ${head}IFCTASK and its relation (#13370)`, () => {
    const source = SAMPLE_STEP.replace('#12=IFCWALL', `${head}IFCTASK('task',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);
#78=IFCRELASSIGNSTOPROCESS('rel',#10,$,$,(#11),$,#77,$);
#12=IFCWALL`);
    assert.equal(injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true }), SAMPLE_STEP);
  });
}

for (const scheduleIsEdited of [false, true]) {
  test(`scheduleSourceIds resyncs past an undoubled apostrophe to reserve maxId and ownerHistoryId (#13370 code review 1, edited=${scheduleIsEdited})`, () => {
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
      const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited });
      assert.match(out, /#901=IFCWORKSCHEDULE\('[^']+',#900,/, label);
    }
  });
}

test('stripping a schedule record with an undoubled apostrophe does not swallow following records (#13370 code review 4)', () => {
  const source = SAMPLE_STEP.replace('#12=IFCWALL', `#77=IFCTASK('Pour slab's base',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);
#78=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);
#79=IFCRELNESTS('n',#10,$,$,#1,(#77,#78));
#12=IFCWALL`);
  const out = injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!out.includes('#77='), 'malformed schedule task should be stripped');
  assert.ok(out.includes("#78=IFCWALL('w',#10,'Wall',$,$,$,$,$,$);"), 'following wall must survive');
  assert.ok(out.includes("#79=IFCRELNESTS('n',#10,$,$,#1,(#78));"), 'nest must prune the stripped task and keep the wall');

  const trailing = SAMPLE_STEP.replace(
    'ENDSEC;\nEND-ISO-10303-21;',
    "#77=IFCTASK('Pour slab's; semi',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\nENDSEC;\nEND-ISO-10303-21;",
  );
  const trailingOut = injectScheduleIntoStep(trailing, null, STUB_STORE, { scheduleIsEdited: true });
  assert.equal(trailingOut, SAMPLE_STEP);
});

test('resync after an undoubled apostrophe accepts leading STEP comments before the next declaration head (#13370 code review round 2 finding 2)', () => {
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
    for (const scheduleIsEdited of [false, true]) {
      const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited });
      assert.match(out, /#901=IFCWORKSCHEDULE\('[^']+',#900,/, `${label} (edited=${scheduleIsEdited})`);
      assert.ok(out.includes('/* owner */ #900=IFCOWNERHISTORY('), `${label} preserves #900 (edited=${scheduleIsEdited})`);
    }
    const stripped = injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true });
    assert.ok(!stripped.includes('#5=IFCTASK'), `${label} strips #5`);
    assert.ok(stripped.includes('/* owner */ #900=IFCOWNERHISTORY('), `${label} keeps #900 after stripping #5`);
  }
});

test('stepDeclarations stops on unclosed comments and unterminated quotes to match the core scanner while still reserving trailing ids (#13370 code review round 4 finding 3)', async () => {
  const cases = [
    {
      label: 'unclosed comment after string literal (closed < 0)',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('Note' /* x',$);
#900=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);`,
      expectedIds: [1],
      expectedScheduleHead: '#901=IFCWORKSCHEDULE(',
    },
    {
      label: 'unclosed comment inside declaration',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('g',$,/* unclosed comment);
#900=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);`,
      expectedIds: [1],
      expectedScheduleHead: '#901=IFCWORKSCHEDULE(',
    },
    {
      label: 'unclosed comment outside declaration',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('g',$,$);
/* stray unclosed comment
#900=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);`,
      expectedIds: [1, 5],
      expectedScheduleHead: '#901=IFCWORKSCHEDULE(',
    },
    {
      label: 'unclosed comment inside IFCOWNERHISTORY reserves #5 without resolving OwnerHistory',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,/* unclosed);`,
      expectedIds: [1],
      expectedScheduleHead: '#6=IFCWORKSCHEDULE(',
    },
    {
      label: 'unterminated string literal with no closing quote',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('unterminated,$);
#900=IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);`,
      expectedIds: [1],
      expectedScheduleHead: '#901=IFCWORKSCHEDULE(',
    },
    {
      label: 'trivia between #digits and = in stopped tail',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('unterminated,$);
#900 /* id */ = IFCOWNERHISTORY($,$,$,.NOCHANGE.,$,$,$,0);`,
      expectedIds: [1],
      expectedScheduleHead: '#901=IFCWORKSCHEDULE(',
    },
    {
      label: 'closed leading comment before stopped statement does not reserve commented id',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
/* #9999=IFCWALL(1); */
#5=IFCOWNERHISTORY($,$,$,.NOCHANGE.,/* unclosed);`,
      expectedIds: [1],
      expectedScheduleHead: '#6=IFCWORKSCHEDULE(',
    },
  ];
  for (const { label, body, expectedIds, expectedScheduleHead } of cases) {
    const source = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('test'),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${body}\nENDSEC;\nEND-ISO-10303-21;\n`;
    const scan = await scanIfcEntities(new TextEncoder().encode(source).buffer as ArrayBuffer, { disableWorkerScan: true });
    assert.deepEqual(scan.entityRefs.map(r => r.expressId), expectedIds, `${label}: core scanner parity`);
    for (const scheduleIsEdited of [false, true]) {
      const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited });
      assert.ok(out.includes(expectedScheduleHead), `${label} allocates ${expectedScheduleHead} (edited=${scheduleIsEdited})`);
      const scheduleLine = out.split('\n').find(line => line.startsWith(expectedScheduleHead));
      assert.ok(scheduleLine && /IFCWORKSCHEDULE\('[^']+',\$,/.test(scheduleLine), `${label} leaves OwnerHistory as $ (edited=${scheduleIsEdited})`);
    }
  }

  const stripSource = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('test'),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);\n#5=IFCWALL('g',$,/* unclosed);\n#900=IFCTASK('t',$,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\nENDSEC;\nEND-ISO-10303-21;\n`;
  const stripOut = injectScheduleIntoStep(stripSource, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(stripOut.includes('#900=IFCTASK('), 'non-yielding tail leaves #900=IFCTASK untouched when stripping');
});

test('resyncStatement ignores fake heads inside later string literals while still reserving real complex instances (#13370 code review round 2 finding 4)', () => {
  for (const scheduleIsEdited of [false, true]) {
    const semiLiteral = SAMPLE_STEP.replace(
      '#12=IFCWALL',
      "#5=IFCTASK('it's',#10,'see;#9999=x',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL",
    );
    const semiOut = injectScheduleIntoStep(semiLiteral, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited });
    assert.match(semiOut, /#13=IFCWORKSCHEDULE\('[^']+',#10,/, `semi fake head ignored (edited=${scheduleIsEdited})`);

    const newlineLiteral = SAMPLE_STEP.replace(
      '#12=IFCWALL',
      "#5=IFCTASK('it's',#10,'see\n#9999=IFCWALL(1)',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL",
    );
    const newlineOut = injectScheduleIntoStep(newlineLiteral, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited });
    assert.match(newlineOut, /#13=IFCWORKSCHEDULE\('[^']+',#10,/, `newline fake head ignored (edited=${scheduleIsEdited})`);

    const complexSource = SAMPLE_STEP.replace(
      '#12=IFCWALL',
      "#5=IFCWALL('it's',$);\n#900=(IFCA(1)IFCB(2));\n#12=IFCWALL",
    );
    const complexOut = injectScheduleIntoStep(complexSource, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited });
    assert.match(complexOut, /#901=IFCWORKSCHEDULE\('[^']+',#10,/, `complex instance still reserved (edited=${scheduleIsEdited})`);
  }

  const dropNewlineLiteral = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCTASK('it's',#10,'see\n#9999=IFCWALL(1)',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL",
  );
  const stripped = injectScheduleIntoStep(dropNewlineLiteral, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!stripped.includes('#5=IFCTASK'), 'task with newline fake head in later literal is dropped');
  assert.ok(!stripped.includes('#9999=IFCWALL'), 'dropped task leaves no fake #9999 behind');
  assert.ok(stripped.includes('#12=IFCWALL'), 'following wall survives');
});

test('stripping a schedule task with a stray apostrophe and a later literal holding `; #3=done` drops #5 (#13370 code review round 3 finding 1)', () => {
  const source = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCTASK('g',#10,'Owner's task','see; #3=done',$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL",
  );
  const stripped = injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!stripped.includes('#5=IFCTASK'), 'task #5 must be stripped so no duplicate IfcTask remains');
  assert.ok(stripped.includes('#12=IFCWALL'), 'following wall must survive');
});

test('resyncStatement ends at non-ASCII and user-defined record heads while rejecting bare non-call text in literals (#13370 code review round 3 finding 3)', () => {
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
    for (const scheduleIsEdited of [false, true]) {
      const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited });
      assert.match(out, /#7=IFCWORKSCHEDULE\(/, `${label} must reserve #6 (edited=${scheduleIsEdited})`);
    }
  }

  for (const scheduleIsEdited of [false, true]) {
    const fakeHeadInUncleanLiteral = SAMPLE_STEP.replace(
      '#12=IFCWALL',
      "#5=IFCWALL('it's; #9999=x',$);\n#12=IFCWALL",
    );
    const out = injectScheduleIntoStep(fakeHeadInUncleanLiteral, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited });
    assert.match(out, /#13=IFCWORKSCHEDULE\('[^']+',#10,/, `fake #9999=x inside unclean literal is ignored (edited=${scheduleIsEdited})`);
  }
});

test('followsArgDelimiter skips STEP comments before a literal during resync (#13370 code review round 3 finding 4, updated round 10)', () => {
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
    assert.match(appendOut, /#13=IFCWORKSCHEDULE\('[^']+',#10,/, `${label} ignores #9999 (edited=false)`);
    for (const schedule of [makeGeneratedSchedule(), null] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        unsplitRefusal('5', 'IFCTASK'),
        `${label} refuses resynced #5 with comment marker when scheduleIsEdited=true (schedule=${schedule === null ? 'null' : 'generated'})`,
      );
    }
  }

  const twoRecordSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCTASK('it's,');#2=IFCWALL(',',1);\n#12=IFCWALL",
  );
  const twoRecordStripped = injectScheduleIntoStep(twoRecordSource, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!twoRecordStripped.includes('#5=IFCTASK'), 'stripping #5 removes #5 without swallowing #2=IFCWALL');
  assert.ok(twoRecordStripped.includes("#2=IFCWALL(',',1);"), 'stripping #5 must never swallow following #2=IFCWALL');

  const parenSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCWALL('it's',(/* c */'see\n#9999=IFCWALL(1)'));\n#12=IFCWALL",
  );
  for (const scheduleIsEdited of [false, true]) {
    const out = injectScheduleIntoStep(parenSource, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited });
    assert.match(out, /#13=IFCWORKSCHEDULE\('[^']+',#10,/, `comment after open paren ignores #9999 (edited=${scheduleIsEdited})`);
  }
});

test('followsArgDelimiter skips nested-opener comments after unclean literals containing */ and /* (#13370 code review round 4 finding 4, updated round 10)', () => {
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
    assert.match(appendOut, /#13=IFCWORKSCHEDULE\('[^']+',#10,/, `${label} ignores #9999 (edited=false)`);
    for (const schedule of [makeGeneratedSchedule(), null] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        unsplitRefusal('5', 'IFCTASK'),
        `${label} refuses resynced #5 with comment marker when scheduleIsEdited=true (schedule=${schedule === null ? 'null' : 'generated'})`,
      );
    }
  }
});

test('resynced unframed schedule tasks strip on clean splits while resynced schedule-referencing relations and unsplit spans refuse (#13370 code review round 5 finding 1, updated round 7 finding 2, round 12 finding 1)', () => {
  const unsplitTaskLine = "#5=IFCTASK('it's',#10,/* c */'see;#9999=IFCWALL(1)',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";
  const relProcLine = "#6=IFCRELASSIGNSTOPROCESS('rel-proc',#10,$,$,(#11),$,#5,$);";
  const unsplitSingleSource = SAMPLE_STEP.replace('#12=IFCWALL', `${unsplitTaskLine}\n${relProcLine}\n#12=IFCWALL`);
  const unsplitMultiSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    `${unsplitTaskLine}\n${relProcLine}\n#7=IFCRELSEQUENCE('rel-seq',#10,$,$,#5,#8,$,$,.FINISH_START.);\n#8=IFCTASK('task-2',#10,'T2',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL`,
  );

  assert.throws(
    () => injectScheduleIntoStep(unsplitMultiSource, null, STUB_STORE, { scheduleIsEdited: true }),
    unsplitRefusal('5', 'IFCTASK'),
    'cleared export refuses unsplit unframed task #5',
  );

  const uneditedNull = injectScheduleIntoStep(unsplitSingleSource, null, STUB_STORE, { scheduleIsEdited: false });
  assert.equal(uneditedNull, unsplitSingleSource, 'unedited export leaves source untouched');

  const parsedScheduleForTask5: ScheduleExtraction = {
    hasSchedule: true,
    workCalendars: [],
    workSchedules: [{
      expressId: 4,
      globalId: 'sched-gid',
      kind: 'WorkSchedule',
      name: 'Existing',
      startTime: '2024-05-01T08:00:00',
      finishTime: '2024-05-30T17:00:00',
      predefinedType: 'PLANNED',
      taskGlobalIds: ['task-1'],
    }],
    tasks: [{
      expressId: 5,
      globalId: 'task-1',
      name: 'Install walls',
      isMilestone: false,
      predefinedType: 'INSTALLATION',
      childGlobalIds: [],
      productExpressIds: [11],
      productGlobalIds: ['wall-A'],
      controllingScheduleGlobalIds: ['sched-gid'],
      taskTime: {
        scheduleStart: '2024-05-01T08:00:00',
        scheduleFinish: '2024-05-06T17:00:00',
        scheduleDuration: 'P5D',
      },
    }],
    sequences: [],
  };

  const uneditedParsed = injectScheduleIntoStep(unsplitSingleSource, parsedScheduleForTask5, STUB_STORE, { scheduleIsEdited: false });
  assert.equal(uneditedParsed, unsplitSingleSource, 'unedited parsed export preserves original task and relation');
  assert.equal((uneditedParsed.match(/=IFCTASK\(/g) ?? []).length, 1, 'unedited parsed export has one task');
  assert.equal((uneditedParsed.match(/=IFCRELASSIGNSTOPROCESS\(/g) ?? []).length, 1, 'unedited parsed export has one relation');

  const appendOnlyUnedited = injectScheduleIntoStep(unsplitSingleSource, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: false });
  assert.match(appendOnlyUnedited, /#13=IFCWORKSCHEDULE\('[^']+',#10,/, 'append-only unedited export ignores fake #9999 in unsplit #5');

  for (const [label, schedule] of [
    ['edited generated schedule', makeGeneratedSchedule()],
    ['cleared schedule', null],
    ['edited parsed schedule', parsedScheduleForTask5],
  ] as const) {
    assert.throws(
      () => injectScheduleIntoStep(unsplitSingleSource, schedule, STUB_STORE, { scheduleIsEdited: true }),
      unsplitRefusal('5', 'IFCTASK'),
      `${label} refuses unsplit unframed #5 instead of duplicating or leaving stale task`,
    );
  }

  const unsplitRelSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCTASK('task-1',#10,'T1',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#6=IFCRELASSIGNSTOPROCESS('it's',#10,/* c */'see;#9999=IFCWALL(1)',$,(#11),$,#5,$);\n#12=IFCWALL",
  );
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    assert.throws(
      () => injectScheduleIntoStep(unsplitRelSource, schedule, STUB_STORE, { scheduleIsEdited: true }),
      commentMarkerRefusal('6', 'IFCRELASSIGNSTOPROCESS'),
      `refuses unsplit resynced relation #6 on edited/cleared export (schedule=${schedule === null ? 'null' : 'generated'})`,
    );
  }
  assert.equal(
    injectScheduleIntoStep(unsplitRelSource, null, STUB_STORE, { scheduleIsEdited: false }),
    unsplitRelSource,
    'plain unedited export with null schedule leaves unsplit relation #6 untouched',
  );
  assert.equal(
    injectScheduleIntoStep(unsplitRelSource, parsedScheduleForTask5, STUB_STORE, { scheduleIsEdited: false }),
    unsplitRelSource,
    'plain unedited export with parsed schedule leaves unsplit relation #6 untouched',
  );

  const cleanSplitTaskSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCTASK('it's,');#2=IFCWALL(',',1);\n#6=IFCRELASSIGNSTOPROCESS('rel-proc',#10,$,$,(#11),$,#5,$);\n#12=IFCWALL",
  );
  const cleanSplitStripped = injectScheduleIntoStep(cleanSplitTaskSource, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!cleanSplitStripped.includes('#5=IFCTASK'), 'clean-split unframed #5 is stripped');
  assert.ok(!cleanSplitStripped.includes('#6=IFCRELASSIGNSTOPROCESS'), 'drops #6 referencing clean-split #5');
  assert.ok(cleanSplitStripped.includes("#2=IFCWALL(',',1);"), 'clean split preserves swallowed #2=IFCWALL');
  assert.ok(cleanSplitStripped.includes('#11=IFCWALL') && cleanSplitStripped.includes('#12=IFCWALL'), 'preserves walls');

  for (const [label, schedule] of [
    ['edited parsed schedule', parsedScheduleForTask5],
    ['edited generated schedule', makeGeneratedSchedule()],
  ] as const) {
    const editedOut = injectScheduleIntoStep(cleanSplitTaskSource, schedule, STUB_STORE, { scheduleIsEdited: true });
    assert.ok(!editedOut.includes('#5=IFCTASK'), `${label} strips old clean-split #5=IFCTASK`);
    assert.ok(!editedOut.includes('#6=IFCRELASSIGNSTOPROCESS'), `${label} drops old #6=IFCRELASSIGNSTOPROCESS`);
    assert.ok(editedOut.includes("#2=IFCWALL(',',1);"), `${label} preserves #2=IFCWALL`);
    assert.equal((editedOut.match(/=IFCTASK\(/g) ?? []).length, 1, `${label} emits exactly one task`);
    assert.equal((editedOut.match(/=IFCRELASSIGNSTOPROCESS\(/g) ?? []).length, 1, `${label} re-emits relation exactly once`);
    assert.match(editedOut, /#13=IFCWORKSCHEDULE\('[^']+',#10,/, `${label} reserves ids past #12`);
    assert.ok(editedOut.includes('#11=IFCWALL') && editedOut.includes('#12=IFCWALL'), `${label} preserves walls`);
  }

  const cleanSplitRelSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCTASK('task-1',#10,'T1',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#6=IFCRELASSIGNSTOPROCESS('it's,',#10,$,$,(#11),$,#5,$);#2=IFCWALL(',',1);\n#12=IFCWALL",
  );
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    assert.throws(
      () => injectScheduleIntoStep(cleanSplitRelSource, schedule, STUB_STORE, { scheduleIsEdited: true }),
      scheduleRefRefusal('6', 'IFCRELASSIGNSTOPROCESS', '5'),
      `refuses resynced clean-split relation #6 hitting #5 (schedule=${schedule === null ? 'null' : 'generated'})`,
    );
  }
  assert.equal(
    injectScheduleIntoStep(cleanSplitRelSource, null, STUB_STORE, { scheduleIsEdited: false }),
    cleanSplitRelSource,
    'unedited export leaves clean-split resynced relation #6 untouched',
  );
});

test('maxReservedIdFrom requires record-head context and shares safe-integer validity (#13370 code review round 5 finding 2)', () => {
  const cases = [
    {
      label: 'fake assignment inside unterminated string literal',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('unterminated #9999=IFCWALL(1),$);`,
      expectedScheduleHead: '#6=IFCWORKSCHEDULE(',
    },
    {
      label: 'fake head inside unclosed comment',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('g',$,/* unclosed #9999=IFCWALL(1));`,
      expectedScheduleHead: '#6=IFCWORKSCHEDULE(',
    },
    {
      label: 'non-head semicolon assignment inside unclosed comment',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('g',$,/* unclosed; #9999=done);`,
      expectedScheduleHead: '#6=IFCWORKSCHEDULE(',
    },
    {
      label: 'clean literal with semicolon fake head before unclosed comment',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('see;#9999=IFCWALL(1)',/* unclosed);`,
      expectedScheduleHead: '#6=IFCWORKSCHEDULE(',
    },
    {
      label: 'clean literal with newline fake head before unclosed comment',
      body: `#1=IFCPROJECT('proj-gid',$,'P',$,$,$,$,(#2),#3);
#5=IFCWALL('see\n#9999=IFCWALL(1)',/* unclosed);`,
      expectedScheduleHead: '#6=IFCWORKSCHEDULE(',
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
#99999999999999999999=IFCWALL('a',$);`,
      expectedScheduleHead: '#6=IFCWORKSCHEDULE(',
    },
  ];
  for (const { label, body, expectedScheduleHead } of cases) {
    const source = `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('test'),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n${body}\nENDSEC;\nEND-ISO-10303-21;\n`;
    for (const scheduleIsEdited of [false, true]) {
      const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited });
      assert.ok(out.includes(expectedScheduleHead), `${label} allocates ${expectedScheduleHead} (edited=${scheduleIsEdited})`);
    }
  }
});

test('maxReservedIdFrom reserves record heads immediately after skipped comments (#13370 code review round 6 finding 1)', () => {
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
    for (const scheduleIsEdited of [false, true]) {
      const out = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited });
      assert.ok(out.includes(expectedScheduleHead), `${label} allocates ${expectedScheduleHead} (edited=${scheduleIsEdited})`);
    }
  }
});

test('stripScheduleEntities classifies complete trailing declarations after a resync split (#13370 code review round 6 finding 2)', () => {
  const relSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCTASK('it's,');#6=IFCRELASSIGNSTOPROCESS(',',$,$,$,(#11),$,#5,$);\n#12=IFCWALL",
  );
  const relStripped = injectScheduleIntoStep(relSource, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!relStripped.includes('#5=IFCTASK'), 'drops split prefix task #5');
  assert.ok(!relStripped.includes('#6=IFCRELASSIGNSTOPROCESS'), 'drops swallowed #6=IFCRELASSIGNSTOPROCESS');
  assert.ok(relStripped.includes('#11=IFCWALL') && relStripped.includes('#12=IFCWALL'), 'preserves walls');

  const relRewritten = injectScheduleIntoStep(relSource, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!relRewritten.includes('#5=IFCTASK'), 'rewritten export drops old #5=IFCTASK');
  assert.ok(!relRewritten.includes('#6=IFCRELASSIGNSTOPROCESS'), 'rewritten export drops swallowed #6=IFCRELASSIGNSTOPROCESS');
  assert.equal((relRewritten.match(/=IFCRELASSIGNSTOPROCESS\(/g) ?? []).length, 1, 're-emits IFCRELASSIGNSTOPROCESS once');

  const taskTimeSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCTASK('it's,');#6=IFCTASKTIME(',',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);\n#12=IFCWALL",
  );
  const taskTimeStripped = injectScheduleIntoStep(taskTimeSource, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!taskTimeStripped.includes('#5=IFCTASK'), 'drops split prefix task #5 before TaskTime');
  assert.ok(!taskTimeStripped.includes('#6=IFCTASKTIME'), 'drops swallowed #6=IFCTASKTIME');
  assert.ok(taskTimeStripped.includes('#12=IFCWALL'), 'preserves #12 after TaskTime strip');

  const seqSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCTASK('it's,');#6=IFCTASK(',',#10,'T2',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#7=IFCRELSEQUENCE('s',#10,$,$,#5,#6,$,$,.FINISH_START.);\n#12=IFCWALL",
  );
  const seqStripped = injectScheduleIntoStep(seqSource, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!seqStripped.includes('#5=IFCTASK'), 'drops prefix #5=IFCTASK');
  assert.ok(!seqStripped.includes('#6=IFCTASK'), 'drops swallowed #6=IFCTASK');
  assert.ok(!seqStripped.includes('#7=IFCRELSEQUENCE'), 'drops #7=IFCRELSEQUENCE referencing #5/#6');
  assert.ok(seqStripped.includes('#12=IFCWALL'), 'preserves #12 after sequence strip');

  const wallPrefixSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#2=IFCWALL('it's,');#6=IFCTASK(',',#10,'T2',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);\n#12=IFCWALL",
  );
  const wallPrefixStripped = injectScheduleIntoStep(wallPrefixSource, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(wallPrefixStripped.includes("#2=IFCWALL('it's,');"), 'preserves non-schedule prefix #2=IFCWALL');
  assert.ok(!wallPrefixStripped.includes('#6=IFCTASK'), 'drops swallowed #6=IFCTASK after non-schedule prefix');
  assert.ok(wallPrefixStripped.includes('#12=IFCWALL'), 'preserves #12 after wall prefix');
});

test('stripScheduleEntities refuses unsplit resynced schedule spans while keeping clean-split trailing records intact (#13370 code review round 6 finding 3, updated round 7 finding 2)', () => {
  const unsafeWallSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCTASK('it's,');#99999999999999999999=IFCWALL(',',1);\n#12=IFCWALL",
  );
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    const out = injectScheduleIntoStep(unsafeWallSource, schedule, STUB_STORE, { scheduleIsEdited: true });
    assert.ok(!out.includes('#5=IFCTASK'), `clean-split task #5 stripped (schedule=${schedule === null ? 'null' : 'generated'})`);
    assert.ok(
      out.includes("#99999999999999999999=IFCWALL(',',1);"),
      `swallowed unsafe-id wall survives (schedule=${schedule === null ? 'null' : 'generated'})`,
    );
  }

  const nonAsciiWallSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#5=IFCTASK('it's,');#2=ÄWALL(',',1);\n#12=IFCWALL",
  );
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    assert.throws(
      () => injectScheduleIntoStep(nonAsciiWallSource, schedule, STUB_STORE, { scheduleIsEdited: true }),
      unsplitRefusal('5', 'IFCTASK'),
      `unsplit span with non-ASCII trailing wall refuses rewrite on #5 (schedule=${schedule === null ? 'null' : 'generated'})`,
    );
  }

  const framedTask = "#5=IFCTASK('t',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";
  const unsplitNonAsciiRelLine = "#6=IFCRELASSIGNSTOPROCESS('it's,');#2=ÄWALL(',',#5);";
  const unsplitNonAsciiRelSrc = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${unsplitNonAsciiRelLine}\n#12=IFCWALL`);
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    assert.throws(
      () => injectScheduleIntoStep(unsplitNonAsciiRelSrc, schedule, STUB_STORE, { scheduleIsEdited: true }),
      scheduleRefRefusal('6', 'IFCRELASSIGNSTOPROCESS', '5'),
      `non-ASCII trailing wall referencing #5: refuses unsplit relation #6 (schedule=${schedule === null ? 'null' : 'generated'})`,
    );
  }

  const unsafeSplitRelLine = "#6=IFCRELASSIGNSTOPROCESS('it's,');#99999999999999999999=IFCWALL(',',#5);";
  const unsafeSplitRelSrc = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${unsafeSplitRelLine}\n#12=IFCWALL`);
  const unsafeSplitRelOut = injectScheduleIntoStep(unsafeSplitRelSrc, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!unsafeSplitRelOut.includes('#5=IFCTASK'), 'unsafe-id trailing wall referencing #5: strips framed task #5');
  assert.ok(unsafeSplitRelOut.includes(unsafeSplitRelLine), 'unsafe-id trailing wall referencing #5: clean-split prefix without #5 keeps both records');

  const cleanSplitRelSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    `${framedTask}\n#6=IFCRELASSIGNSTOPROCESS('it's,');#2=IFCWALL(',',#5);\n#12=IFCWALL`,
  );
  const cleanSplitRelOut = injectScheduleIntoStep(cleanSplitRelSource, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!cleanSplitRelOut.includes('#5=IFCTASK'), 'clean-split relation case strips framed #5');
  assert.ok(
    cleanSplitRelOut.includes("#6=IFCRELASSIGNSTOPROCESS('it's,');#2=IFCWALL(',',#5);"),
    'clean-split relation whose prefix does not reference #5 survives without wide-span match on swallowed wall',
  );
});

test('stripScheduleEntities refuses resynced pruned relations hitting schedule ids while clean trailing pruned relations after a split still prune (#13370 code review round 6 finding 4, updated round 7 finding 1, round 12 finding 1)', () => {
  const framedTask = "#5=IFCTASK('t',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";

  const splitAssignsSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    `${framedTask}\n#30=IFCRELASSIGNSTOPRODUCT('a'b'c,',#10,$,$,(#5,#41),$,#11);#2=IFCWALL(',',1);\n#12=IFCWALL`,
  );
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    assert.throws(
      () => injectScheduleIntoStep(splitAssignsSource, schedule, STUB_STORE, { scheduleIsEdited: true }),
      scheduleRefRefusal('30', 'IFCRELASSIGNSTOPRODUCT', '5'),
      `resynced IfcRelAssignsToProduct #30 hitting #5 refuses (schedule=${schedule === null ? 'null' : 'generated'})`,
    );
  }
  assert.equal(
    injectScheduleIntoStep(splitAssignsSource, null, STUB_STORE, { scheduleIsEdited: false }),
    splitAssignsSource,
    'unedited export leaves resynced IfcRelAssignsToProduct #30 untouched',
  );

  const splitNestsSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    `${framedTask}\n#31=IFCRELNESTS('a'b'c,',#10,$,$,#40,(#5,#41));#2=IFCWALL(',',1);\n#12=IFCWALL`,
  );
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    assert.throws(
      () => injectScheduleIntoStep(splitNestsSource, schedule, STUB_STORE, { scheduleIsEdited: true }),
      scheduleRefRefusal('31', 'IFCRELNESTS', '5'),
      `resynced IfcRelNests #31 hitting #5 refuses (schedule=${schedule === null ? 'null' : 'generated'})`,
    );
  }
  assert.equal(
    injectScheduleIntoStep(splitNestsSource, null, STUB_STORE, { scheduleIsEdited: false }),
    splitNestsSource,
    'unedited export leaves resynced IfcRelNests #31 untouched',
  );

  const cleanTrailingPrunedSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    `${framedTask}\n#2=IFCWALL('it's,');#30=IFCRELASSIGNSTOPRODUCT(',',#10,$,$,(#5,#41),$,#11);\n#12=IFCWALL`,
  );
  const cleanTrailingPrunedOut = injectScheduleIntoStep(cleanTrailingPrunedSource, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!cleanTrailingPrunedOut.includes('#5=IFCTASK'), 'strips framed task #5 before split');
  assert.ok(cleanTrailingPrunedOut.includes("#2=IFCWALL('it's,');"), 'preserves clean-split non-schedule prefix #2=IFCWALL');
  assert.ok(
    cleanTrailingPrunedOut.includes("#30=IFCRELASSIGNSTOPRODUCT(',',#10,$,$,(#41),$,#11);"),
    'prunes #5 from clean trailing IfcRelAssignsToProduct while preserving #41',
  );

  const unsplitAssignsLine = "#30=IFCRELASSIGNSTOPRODUCT('it's',#10,/* c */'see;#9999=IFCWALL(1)',$,(#5,#41),$,#11);";
  const unsplitAssignsSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    `${framedTask}\n${unsplitAssignsLine}\n#12=IFCWALL`,
  );
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    assert.throws(
      () => injectScheduleIntoStep(unsplitAssignsSource, schedule, STUB_STORE, { scheduleIsEdited: true }),
      commentMarkerRefusal('30', 'IFCRELASSIGNSTOPRODUCT'),
      `unsplit IfcRelAssignsToProduct refuses rewrite (schedule=${schedule === null ? 'null' : 'generated'})`,
    );
  }
  assert.equal(
    injectScheduleIntoStep(unsplitAssignsSource, null, STUB_STORE, { scheduleIsEdited: false }),
    unsplitAssignsSource,
    'unsplit IfcRelAssignsToProduct stays untouched when schedule is not edited',
  );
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

test('stripScheduleEntities refuses unsplit resynced schedule relations and leaves non-schedule heads and unedited exports untouched (#13370 code review round 7 finding 1)', () => {
  const framedTask = "#5=IFCTASK('task-1',#10,'T1',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";
  const relationCases = [
    ['IFCRELSEQUENCE', '30', "#30=IFCRELSEQUENCE('it's',#10,/* c */'see;#9999=IFCWALL(1)',$,#5,#11,$,$,.FINISH_START.);"],
    ['IFCRELASSIGNSTOPROCESS', '31', "#31=IFCRELASSIGNSTOPROCESS('it's',#10,/* c */'see;#9999=IFCWALL(1)',$,(#11),$,#5,$);"],
    ['IFCRELASSIGNSTOCONTROL', '32', "#32=IFCRELASSIGNSTOCONTROL('it's',#10,/* c */'see;#9999=IFCWALL(1)',$,(#5),$,#4);"],
    ['IFCRELNESTS', '33', "#33=IFCRELNESTS('it's',#10,/* c */'see;#9999=IFCWALL(1)',$,#1,(#5,#11));"],
    ['IFCRELASSIGNSTOPRODUCT', '34', "#34=IFCRELASSIGNSTOPRODUCT('it's',#10,/* c */'see;#9999=IFCWALL(1)',$,(#5,#11),$,#12);"],
    ['unsafe-integer IFCRELASSIGNSTOPROCESS', '99999999999999999999', "#99999999999999999999=IFCRELASSIGNSTOPROCESS('it's',#10,/* c */'see;#9999=IFCWALL(1)',$,(#11),$,#5,$);"],
  ] as const;

  for (const [label, idKey, line] of relationCases) {
    const typeUpper = label.startsWith('unsafe-integer ') ? label.slice('unsafe-integer '.length) : label;
    const source = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${line}\n#12=IFCWALL`);
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, commentMarkerRefusal(idKey, typeUpper));
          assert.ok(!err.message.includes('#1e+20'), 'never formats unsafe-integer id in scientific notation');
          return true;
        },
        `${label} refuses when scheduleIsEdited=true (schedule=${schedule === null ? 'null' : 'generated'})`,
      );
    }

    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: plain unedited null export does not reach stripScheduleEntities`,
    );
  }

  const parsedSchedule = makeParsedTask5Schedule();

  const relSource = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${relationCases[1][2]}\n#12=IFCWALL`);
  assert.equal(
    spliceScheduleIntoExport(
      { content: relSource },
      'model-1',
      STUB_STORE,
      { scheduleData: parsedSchedule, scheduleIsEdited: false, scheduleSourceModelId: 'model-1', loadedModelCount: 1 },
    ).content,
    relSource,
    'spliceScheduleIntoExport leaves unedited parsed string export untouched',
  );
  const relBytes = new TextEncoder().encode(relSource);
  assert.deepEqual(
    spliceScheduleIntoExport(
      { content: relBytes },
      'model-1',
      STUB_STORE,
      { scheduleData: null, scheduleIsEdited: false, scheduleSourceModelId: null, loadedModelCount: 1 },
    ).content,
    relBytes,
    'spliceScheduleIntoExport leaves unedited Uint8Array export untouched',
  );
  for (const content of [relSource, relBytes] as const) {
    assert.throws(
      () => spliceScheduleIntoExport(
        { content },
        'model-1',
        STUB_STORE,
        { scheduleData: makeGeneratedSchedule(), scheduleIsEdited: true, scheduleSourceModelId: 'model-1', loadedModelCount: 1 },
      ),
      commentMarkerRefusal('31', 'IFCRELASSIGNSTOPROCESS'),
      `spliceScheduleIntoExport propagates refusal for ${typeof content === 'string' ? 'string' : 'Uint8Array'}`,
    );
  }

  const nonScheduleUnsplitSource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    [
      framedTask,
      "#2=IFCWALL('it's',#10,'see;#9999=IFCWALL(1)',$);",
      "#3=IFCWALL('it's,');#4=ÄWALL(',',1);",
      '#12=IFCWALL',
    ].join('\n'),
  );
  for (const schedule of [null, makeGeneratedSchedule()] as const) {
    const out = injectScheduleIntoStep(nonScheduleUnsplitSource, schedule, STUB_STORE, { scheduleIsEdited: true });
    assert.ok(!out.includes('#5=IFCTASK'), `non-schedule unsplit test strips framed #5 (schedule=${schedule === null ? 'null' : 'generated'})`);
    assert.ok(out.includes("#2=IFCWALL('it's',#10,'see;#9999=IFCWALL(1)',$);"), 'keeps non-schedule unsplit wall #2 untouched');
    assert.ok(out.includes("#3=IFCWALL('it's,');#4=ÄWALL(',',1);"), 'keeps non-schedule unsplit wall #3/#4 untouched');
  }
});

test('stripScheduleEntities refuses unsplit resynced always-schedule heads on edited or cleared exports (#13370 code review round 7 finding 2)', () => {
  const alwaysScheduleCases = [
    ['IFCTASK', '5', "#5=IFCTASK('it's',#10,/* c */'see;#9999=IFCWALL(1)',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);"],
    ['IFCTASKTIME', '6', "#6=IFCTASKTIME('it's',$,/* c */'see;#9999=IFCWALL(1)',$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$,$);"],
    ['IFCWORKSCHEDULE', '7', "#7=IFCWORKSCHEDULE('it's',#10,/* c */'see;#9999=IFCWALL(1)',$,$,$,$,$,$,$,$,$,$,.PLANNED.);"],
    ['IFCWORKCALENDAR', '8', "#8=IFCWORKCALENDAR('it's',#10,/* c */'see;#9999=IFCWALL(1)',$,$,$,$,$,.NOTDEFINED.);"],
  ] as const;

  for (const [label, idKey, line] of alwaysScheduleCases) {
    const source = SAMPLE_STEP.replace('#12=IFCWALL', `${line}\n#12=IFCWALL`);
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(source, schedule, STUB_STORE, { scheduleIsEdited: true }),
        (err: unknown) => {
          assert.ok(err instanceof Error);
          assert.match(err.message, unsplitRefusal(idKey, label));
          return true;
        },
        `${label} refuses when scheduleIsEdited=true (schedule=${schedule === null ? 'null' : 'generated'})`,
      );
    }

    assert.equal(
      injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: false }),
      source,
      `${label}: plain unedited null export leaves source untouched`,
    );
    assert.equal(
      spliceScheduleIntoExport(
        { content: source },
        'model-1',
        STUB_STORE,
        { scheduleData: null, scheduleIsEdited: false, scheduleSourceModelId: null, loadedModelCount: 1 },
      ).content,
      source,
      `${label}: spliceScheduleIntoExport unedited null export leaves source untouched`,
    );
  }

  const parsedTaskSchedule = makeParsedTask5Schedule();
  const taskSource = SAMPLE_STEP.replace('#12=IFCWALL', `${alwaysScheduleCases[0][2]}\n#12=IFCWALL`);
  assert.equal(
    spliceScheduleIntoExport(
      { content: taskSource },
      'model-1',
      STUB_STORE,
      { scheduleData: parsedTaskSchedule, scheduleIsEdited: false, scheduleSourceModelId: 'model-1', loadedModelCount: 1 },
    ).content,
    taskSource,
    'spliceScheduleIntoExport leaves unedited parsed IFCTASK export untouched',
  );

  const nonScheduleWithEdited = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    "#2=IFCWALL('it's',#10,/* c */'see;#9999=IFCWALL(1)',$);\n#12=IFCWALL",
  );
  const editedOut = injectScheduleIntoStep(nonScheduleWithEdited, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true });
  assert.ok(
    editedOut.includes("#2=IFCWALL('it's',#10,/* c */'see;#9999=IFCWALL(1)',$);"),
    'unsplit non-schedule wall stays untouched on edited schedule rewrite',
  );
  assert.match(editedOut, /#13=IFCWORKSCHEDULE\('[^']+',#10,/, 'schedule rewrite still emits new schedule after non-schedule unsplit wall');
});

test('stripScheduleEntities skips unsplit relation refusal when file has no schedule entities (#13370 code review round 8 finding 2)', () => {
  const cases = [
    [
      'unsplit IfcRelAssignsToControl with embedded boundary marker',
      "#40=IFCRELASSIGNSTOCONTROL('Owner's ctrl',#10,/* c */'see;#9999=IFCWALL(1)',$,(#11),$,#20);",
    ],
    [
      'unsplit IfcRelAssignsToControl swallowing non-ASCII trailing wall',
      "#40=IFCRELASSIGNSTOCONTROL('Owner's ctrl,',#10,$,$,(#11),$,#20);#2=ÄWALL(',',1);",
    ],
  ] as const;

  for (const [label, relLine] of cases) {
    const source = SAMPLE_STEP.replace('#12=IFCWALL', `${relLine}\n#12=IFCWALL`);

    const generatedOut = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true });
    assert.ok(generatedOut.includes(relLine), `${label}: generated edited export keeps #40 untouched`);
    assert.match(generatedOut, /#41=IFCWORKSCHEDULE\('[^']+',#10,/, `${label}: reserves #40 without inflating maxId`);

    const clearedOut = injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true });
    assert.equal(clearedOut, source, `${label}: cleared edited export returns source untouched`);

    const spliced = spliceScheduleIntoExport(
      { content: source },
      'model-1',
      STUB_STORE,
      { scheduleData: makeGeneratedSchedule(), scheduleIsEdited: true, scheduleSourceModelId: 'model-1', loadedModelCount: 1 },
    );
    assert.equal(typeof spliced.content, 'string');
    assert.ok((spliced.content as string).includes(relLine), `${label}: spliceScheduleIntoExport keeps #40 untouched`);
    assert.match(spliced.content as string, /#41=IFCWORKSCHEDULE\('[^']+',#10,/, `${label}: spliceScheduleIntoExport emits schedule`);
  }
});

test('stripScheduleEntities keeps unsplit non-schedule relations untouched and refuses only schedule-referencing ones (#13370 code review round 8 finding 1)', () => {
  const framedTask = "#5=IFCTASK('task-1',#10,'T1',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";
  const nonScheduleRelations = [
    "#40=IFCRELNESTS('Pump's ports',#10,'see;#9999=IFCWALL(1)',$,#20,(#21,#22));",
    "#41=IFCRELASSIGNSTOCONTROL('Owner's ctrl',#10,'see;#9999=IFCWALL(1)',$,(#11),$,#20);",
    "#42=IFCRELASSIGNSTOPROCESS('Proc's note',#10,'see;#9999=IFCWALL(1)',$,(#11),$,#20,$);",
    "#43=IFCRELASSIGNSTOPRODUCT('Cost's prod',#10,'see;#9999=IFCWALL(1)',$,(#20,#21),$,#11);",
    "#44=IFCRELSEQUENCE('Seq's note',#10,'see;#9999=IFCWALL(1)',$,#20,#21,$,$,.FINISH_START.);",
    "#45=IFCRELNESTS('Pump's ports',#10,$,$,#20,(#21,#22));",
  ];

  // Put #40 before #5 to verify ordering does not falsely trigger refusal on an earlier unsplit non-schedule relation.
  const caseASource = SAMPLE_STEP.replace(
    '#12=IFCWALL',
    `${nonScheduleRelations[0]}\n${framedTask}\n${nonScheduleRelations.slice(1).join('\n')}\n#12=IFCWALL`,
  );

  for (const [label, schedule] of [
    ['edited parsed schedule', makeParsedTask5Schedule()],
    ['edited generated schedule', makeGeneratedSchedule()],
    ['cleared schedule', null],
  ] as const) {
    const out = injectScheduleIntoStep(caseASource, schedule, STUB_STORE, { scheduleIsEdited: true });
    assert.ok(!out.includes('#5=IFCTASK'), `${label}: strips framed task #5`);
    for (const relLine of nonScheduleRelations) {
      assert.ok(out.includes(relLine), `${label}: keeps ${relLine.slice(0, 24)} byte-identical`);
    }
    assert.ok(!out.includes('#10000='), `${label}: fake #9999 inside unsplit relation never inflates next id`);
    if (schedule !== null) {
      assert.equal((out.match(/=IFCTASK\(/g) ?? []).length, 1, `${label}: re-emits task once`);
      assert.ok(out.includes('#46=IFCTASK(') || out.includes('#46=IFCWORKSCHEDULE('), `${label}: allocates next id past #45`);
    }
  }

  // Case B: forward-referencing unsplit relation placed before #5=IFCTASK must still refuse.
  const forwardRefRel = "#31=IFCRELASSIGNSTOPROCESS('it's',#10,'see;#9999=IFCWALL(1)',$,(#11),$,#5,$);";
  const caseBSource = SAMPLE_STEP.replace('#12=IFCWALL', `${forwardRefRel}\n${framedTask}\n#12=IFCWALL`);
  assert.throws(
    () => injectScheduleIntoStep(caseBSource, makeParsedTask5Schedule(), STUB_STORE, { scheduleIsEdited: true }),
    scheduleRefRefusal('31', 'IFCRELASSIGNSTOPROCESS', '5'),
    'forward-referencing unsplit relation #31 before #5 still refuses',
  );

  // Case C: unsplit relation referencing #5 with a trailing string literal (quote-parity inversion check).
  const parityTrapRel = "#30=IFCRELSEQUENCE('it's',#10,'see;#9999=IFCWALL(1)',$,#5,#11,$,.USERDEFINED.,'custom');";
  const caseCSource = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${parityTrapRel}\n#12=IFCWALL`);
  assert.throws(
    () => injectScheduleIntoStep(caseCSource, null, STUB_STORE, { scheduleIsEdited: true }),
    scheduleRefRefusal('30', 'IFCRELSEQUENCE', '5'),
    'unsplit relation #30 referencing #5 before trailing literal still refuses despite apostrophe parity',
  );

  // Case D: non-referencing unsplit #40 before unsplit always-schedule #5 refuses on #5, not #40.
  const unsplitTask = "#5=IFCTASK('it's',#10,'see;#9999=IFCWALL(1)',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";
  const caseDSource = SAMPLE_STEP.replace('#12=IFCWALL', `${nonScheduleRelations[0]}\n${unsplitTask}\n#12=IFCWALL`);
  assert.throws(
    () => injectScheduleIntoStep(caseDSource, null, STUB_STORE, { scheduleIsEdited: true }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, unsplitRefusal('5', 'IFCTASK'));
      assert.ok(!err.message.includes('#40'), `should refuse #5, not non-schedule #40: ${err.message}`);
      return true;
    },
    'non-referencing unsplit #40 before unsplit #5 refuses on #5',
  );
});

test('stripScheduleEntities refuses resynced spans truncated inside block comments and never strips or rewrites fake trailing statements (#13370 code review round 9 finding 1)', () => {
  const framedTask = "#5=IFCTASK('t',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";

  // 1. Exact repro: comment contains ;#9999=IFCWALL(1) after an unclean apostrophe.
  const commentSplitSeq = "#30=IFCRELSEQUENCE('it's',#10,/* x;#9999=IFCWALL(1) */$,$,#5,#11,$,.FINISH_START.,$);";
  const reproSource = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${commentSplitSeq}\n#12=IFCWALL`);
  for (const [label, schedule] of [
    ['cleared schedule', null],
    ['edited generated schedule', makeGeneratedSchedule()],
    ['edited parsed schedule', makeParsedTask5Schedule()],
  ] as const) {
    assert.throws(
      () => injectScheduleIntoStep(reproSource, schedule, STUB_STORE, { scheduleIsEdited: true }),
      commentMarkerRefusal('30', 'IFCRELSEQUENCE'),
      `repro (${label}): refuses resynced span truncated inside block comment`,
    );
  }
  assert.equal(
    injectScheduleIntoStep(reproSource, null, STUB_STORE, { scheduleIsEdited: false }),
    reproSource,
    'unedited export leaves comment-split repro source untouched',
  );

  // 2. Fake trailing schedule statements inside comments cannot be stripped or rewritten.
  const fakeRelSeq = "#30=IFCRELSEQUENCE('it's',#10,/* x;#9999=IFCTASK(1); */$,$,#20,#21,$,.FINISH_START.,$);";
  const fakeRelSeqSource = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${fakeRelSeq}\n#12=IFCWALL`);
  assert.throws(
    () => injectScheduleIntoStep(fakeRelSeqSource, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
    commentMarkerRefusal('30', 'IFCRELSEQUENCE'),
    'refuses #30 truncated inside comment containing fake trailing IFCTASK',
  );

  const fakeWallTask = "#2=IFCWALL('it's',#10,/* x;#9999=IFCTASK(1); */$);";
  for (const [label, prefix] of [
    ['with framed task', `${framedTask}\n`],
    ['without other schedule records', ''],
  ] as const) {
    const src = SAMPLE_STEP.replace('#12=IFCWALL', `${prefix}${fakeWallTask}\n#12=IFCWALL`);
    for (const schedule of [null, makeGeneratedSchedule()] as const) {
      assert.throws(
        () => injectScheduleIntoStep(src, schedule, STUB_STORE, { scheduleIsEdited: true }),
        commentMarkerRefusal('2', 'IFCWALL'),
        `fake trailing IFCTASK inside IFCWALL comment (${label}, schedule=${schedule === null ? 'null' : 'generated'}) refuses`,
      );
    }
  }

  const fakeWallNests = "#2=IFCWALL('it's',#10,/* x;#9999=IFCRELNESTS('n',#10,$,$,#1,(#5,#11)); */$);";
  const fakeWallNestsSource = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${fakeWallNests}\n#12=IFCWALL`);
  assert.throws(
    () => injectScheduleIntoStep(fakeWallNestsSource, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
    commentMarkerRefusal('2', 'IFCWALL'),
    'fake trailing IFCRELNESTS inside IFCWALL comment refuses instead of rewriting inside comment',
  );

  // 3. Comment containing ')' before ';' (accidentally framed by stepRecordFrame).
  const parenInCommentSeq = "#30=IFCRELSEQUENCE('it's',#10,/* x);#9999=IFCWALL(1) */$,$,#5,#11,$,.FINISH_START.,$);";
  const parenInCommentSeqSource = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${parenInCommentSeq}\n#12=IFCWALL`);
  assert.throws(
    () => injectScheduleIntoStep(parenInCommentSeqSource, null, STUB_STORE, { scheduleIsEdited: true }),
    commentMarkerRefusal('30', 'IFCRELSEQUENCE'),
    'refuses #30 when comment contains ) before ; and truncates span inside comment',
  );

  const parenInCommentWall = "#2=IFCWALL('it's',#10,/* x);#9999=IFCTASK(1); */$);";
  const parenInCommentWallSource = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${parenInCommentWall}\n#12=IFCWALL`);
  assert.throws(
    () => injectScheduleIntoStep(parenInCommentWallSource, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
    commentMarkerRefusal('2', 'IFCWALL'),
    'refuses #2=IFCWALL when comment contains ) before ; and fake IFCTASK',
  );

  // 4. /*/ edge case: unclosed comment opener followed immediately by '/'.
  const slashStarSlashSeq = "#30=IFCRELSEQUENCE('it's',#10,/*/;#9999=IFCWALL(1) */$,$,#5,#11,$,.FINISH_START.,$);";
  const slashStarSlashSource = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${slashStarSlashSeq}\n#12=IFCWALL`);
  assert.throws(
    () => injectScheduleIntoStep(slashStarSlashSource, null, STUB_STORE, { scheduleIsEdited: true }),
    commentMarkerRefusal('30', 'IFCRELSEQUENCE'),
    'refuses #30 on /*/ unclosed comment opener',
  );

  // 5. Blunt comment rule: resynced relation with closed comment refuses when schedule exists; clean non-resynced control exports cleanly.
  const closedCommentSeq = "#30=IFCRELSEQUENCE('it's',#10,/* c */'see;#9999=IFCWALL(1)',$,#20,#21,$,.FINISH_START.,$);";
  const closedCommentSource = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${closedCommentSeq}\n#12=IFCWALL`);
  assert.throws(
    () => injectScheduleIntoStep(closedCommentSource, null, STUB_STORE, { scheduleIsEdited: true }),
    commentMarkerRefusal('30', 'IFCRELSEQUENCE'),
    'blunt rule refuses resynced #30 with comment markers when schedule entities exist',
  );

  const cleanCommentSeq = "#30=IFCRELSEQUENCE('ok',#10,/* c */'see;#9999=IFCWALL(1)',$,#20,#21,$,.FINISH_START.,$);";
  const controlSource = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${cleanCommentSeq}\n#12=IFCWALL`);
  const controlOut = injectScheduleIntoStep(controlSource, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!controlOut.includes('#5=IFCTASK'), 'control strips framed task #5');
  assert.ok(controlOut.includes(cleanCommentSeq), 'control preserves clean non-resynced #30 with closed comment untouched');
});

test('stripScheduleEntities refuses unsplit resynced spans of any head type that swallow an always-schedule head even when scheduleIds is empty (#13370 code review round 9 finding 2)', () => {
  const framedTask = "#5=IFCTASK('t',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";

  // 1. Swallowed IFCTASK in an unsplit span when no other schedule entity exists (scheduleIds.size === 0 before fix).
  const swallowedTaskRel = "#40=IFCRELASSIGNSTOCONTROL('Owner's ctrl,',#10,$,$,(#11),$,#20);#6=IFCTASK(',',#10,$,$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);#2=ÄWALL(',',1);";
  const swallowedTaskRelSource = SAMPLE_STEP.replace('#12=IFCWALL', `${swallowedTaskRel}\n#12=IFCWALL`);
  for (const [label, schedule] of [
    ['edited parsed schedule', makeParsedTask5Schedule()],
    ['edited generated schedule', makeGeneratedSchedule()],
    ['cleared schedule', null],
  ] as const) {
    assert.throws(
      () => injectScheduleIntoStep(swallowedTaskRelSource, schedule, STUB_STORE, { scheduleIsEdited: true }),
      unsplitRefusal('40', 'IFCRELASSIGNSTOCONTROL'),
      `swallowed IFCTASK under unsplit #40 refuses (${label})`,
    );
  }
  assert.equal(
    injectScheduleIntoStep(swallowedTaskRelSource, null, STUB_STORE, { scheduleIsEdited: false }),
    swallowedTaskRelSource,
    'unedited export leaves swallowed IFCTASK source untouched',
  );

  // 2. Non-ASCII record before swallowed IFCTASK prevents clean split even with 'T' in IFCTASK.
  const awallBeforeTaskRel = "#40=IFCRELASSIGNSTOCONTROL('Owner's ctrl,',#10,$,$,(#11),$,#20);#2=ÄWALL(',',1);#6=IFCTASK(',',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";
  const awallBeforeTaskRelSource = SAMPLE_STEP.replace('#12=IFCWALL', `${awallBeforeTaskRel}\n#12=IFCWALL`);
  assert.throws(
    () => injectScheduleIntoStep(awallBeforeTaskRelSource, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
    unsplitRefusal('40', 'IFCRELASSIGNSTOCONTROL'),
    'unsplit #40 swallowing #2=ÄWALL then #6=IFCTASK refuses even when no other schedule entity exists',
  );

  // 3. Non-schedule IFCWALL head swallowing an always-schedule record (with and without framed #5=IFCTASK).
  const wallSwallowedCases = [
    [
      'IFCWALL swallowing IFCTASK before ÄWALL',
      "#2=IFCWALL('Owner's wall,',#10,$);#6=IFCTASK(',',#10,$,$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);#3=ÄWALL(',',1);",
    ],
    [
      'IFCWALL swallowing ÄWALL then IFCTASK',
      "#2=IFCWALL('Owner's wall,',#10,$);#3=ÄWALL(',',1);#6=IFCTASK(',',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);",
    ],
  ] as const;
  for (const [label, line] of wallSwallowedCases) {
    for (const [prefixLabel, prefix] of [
      ['no other schedule', ''],
      ['with framed task', `${framedTask}\n`],
    ] as const) {
      const src = SAMPLE_STEP.replace('#12=IFCWALL', `${prefix}${line}\n#12=IFCWALL`);
      assert.throws(
        () => injectScheduleIntoStep(src, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
        unsplitRefusal('2', 'IFCWALL'),
        `${label} (${prefixLabel}) refuses on #2`,
      );
    }
  }

  // 4. Case-insensitivity, other always-schedule types, and record-head trivia.
  const triviaCases = [
    [
      'lowercase ifcTaskTime with trivia around = and type',
      "#2=IFCWALL('Owner's wall,',#10,$);#6 /* id */ = /* eq */ ifcTaskTime /* t */ (',',$);#3=ÄWALL(',',1);",
    ],
    [
      'leading comment before lowercase ifcworkschedule after semicolon',
      "#2=IFCWALL('Owner's wall,',#10,$); /* note */ #6=ifcworkschedule(',',#10,$,$,$,$,$,$,$,$,$,$,$,.PLANNED.);#3=ÄWALL(',',1);",
    ],
  ] as const;
  for (const [label, line] of triviaCases) {
    const src = SAMPLE_STEP.replace('#12=IFCWALL', `${line}\n#12=IFCWALL`);
    assert.throws(
      () => injectScheduleIntoStep(src, null, STUB_STORE, { scheduleIsEdited: true }),
      unsplitRefusal('2', 'IFCWALL'),
      `${label} refuses on #2`,
    );
  }

  // 5. Complex-instance head swallowing an always-schedule record.
  const complexLine = "#40=(IFCA('Owner's a,')IFCB(1));#6=IFCTASK(',',#10,$,$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);#2=ÄWALL(',',1);";
  const complexSource = SAMPLE_STEP.replace('#12=IFCWALL', `${complexLine}\n#12=IFCWALL`);
  assert.throws(
    () => injectScheduleIntoStep(complexSource, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
    unsplitRefusal('40', 'complex instance'),
    'unsplit complex instance swallowing IFCTASK refuses on #40',
  );

  // 6. Non-schedule IFCWALL head swallowing a schedule relation referencing framed #5=IFCTASK.
  const wallSwallowingRefLine = "#2=IFCWALL('Owner's wall,',#10,$);#3=ÄWALL(',',1);#6=IFCRELASSIGNSTOPROCESS(',',#10,$,$,(#11),$,#5,$);";
  const wallSwallowingRefSource = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${wallSwallowingRefLine}\n#12=IFCWALL`);
  assert.throws(
    () => injectScheduleIntoStep(wallSwallowingRefSource, null, STUB_STORE, { scheduleIsEdited: true }),
    scheduleRefRefusal('2', 'IFCWALL', '5'),
    'unsplit #2=IFCWALL swallowing relation referencing #5 refuses on #2',
  );

  // 7. Positive controls: IFCTASKTYPE (non-schedule) and clean-split #6=IFCTASK export cleanly without false refusal.
  const taskTypeLine = "#40=IFCRELASSIGNSTOCONTROL('Owner's ctrl,',#10,$,$,(#11),$,#20);#6=IFCTASKTYPE(',',$);#2=ÄWALL(',',1);";
  const taskTypeSource = SAMPLE_STEP.replace('#12=IFCWALL', `${taskTypeLine}\n#12=IFCWALL`);
  const taskTypeOut = injectScheduleIntoStep(taskTypeSource, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true });
  assert.ok(taskTypeOut.includes(taskTypeLine), 'non-schedule IFCTASKTYPE in unsplit span does not trigger false refusal');

  const cleanSplitTaskLine = "#40=IFCRELASSIGNSTOCONTROL('Owner's ctrl,',#10,$,$,(#11),$,#20);#6=IFCTASK(',',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);#2=ÄWALL(',',1);";
  const cleanSplitTaskSource = SAMPLE_STEP.replace('#12=IFCWALL', `${cleanSplitTaskLine}\n#12=IFCWALL`);
  const cleanSplitTaskOut = injectScheduleIntoStep(cleanSplitTaskSource, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!cleanSplitTaskOut.includes('#6=IFCTASK('), 'cleanly split #6=IFCTASK is stripped');
  assert.ok(
    cleanSplitTaskOut.includes("#40=IFCRELASSIGNSTOCONTROL('Owner's ctrl,',#10,$,$,(#11),$,#20);"),
    'cleanly split non-schedule prefix #40 survives',
  );
  assert.ok(cleanSplitTaskOut.includes("#2=ÄWALL(',',1);"), 'trailing #2=ÄWALL after clean split survives');
});

test('stripScheduleEntities refuses split resynced spans whose trailing records contain comment markers (#13370 code review round 10 finding 1)', () => {
  const framedTask = "#5=IFCTASK('t',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";

  const splitTrailingCommentTask =
    "#40=IFCRELASSIGNSTOCONTROL('Owner's ctrl,',#10,$,$,(#11),$,#20);#6=IFCTASK(',',#10,'it's',/* x);#9999=IFCWALL(1) */$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";
  for (const [prefixLabel, prefix] of [
    ['without other schedule', ''],
    ['with framed task', `${framedTask}\n`],
  ] as const) {
    const src = SAMPLE_STEP.replace('#12=IFCWALL', `${prefix}${splitTrailingCommentTask}\n#12=IFCWALL`);
    for (const [label, schedule] of [
      ['cleared schedule', null],
      ['edited generated schedule', makeGeneratedSchedule()],
      ['edited parsed schedule', makeParsedTask5Schedule()],
    ] as const) {
      assert.throws(
        () => injectScheduleIntoStep(src, schedule, STUB_STORE, { scheduleIsEdited: true }),
        unsplitRefusal('40', 'IFCRELASSIGNSTOCONTROL'),
        `trailing task with comment marker (${prefixLabel}, ${label}) refuses on #40`,
      );
    }
    assert.equal(
      injectScheduleIntoStep(src, null, STUB_STORE, { scheduleIsEdited: false }),
      src,
      `unedited export (${prefixLabel}) leaves split trailing-comment source untouched`,
    );
  }

  const splitTrailingCommentSeq =
    "#40=IFCRELASSIGNSTOCONTROL('Owner's ctrl,',#10,$,$,(#11),$,#20);#6=IFCRELSEQUENCE(',',#10,'it's',/* x);#9999=IFCWALL(1) */$,$,#5,#11,$,.FINISH_START.,$);";
  const seqSrc = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${splitTrailingCommentSeq}\n#12=IFCWALL`);
  for (const [label, schedule] of [
    ['cleared schedule', null],
    ['edited generated schedule', makeGeneratedSchedule()],
  ] as const) {
    assert.throws(
      () => injectScheduleIntoStep(seqSrc, schedule, STUB_STORE, { scheduleIsEdited: true }),
      commentMarkerRefusal('40', 'IFCRELASSIGNSTOCONTROL'),
      `trailing relation with comment marker (${label}) refuses on #40`,
    );
  }
});

test('stripScheduleEntities refuses resynced spans containing any comment marker including nested /* openers (#13370 code review round 10 finding 2)', () => {
  const framedTask = "#5=IFCTASK('t',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";

  const nestedOpenerSeq =
    "#30=IFCRELSEQUENCE('it's',#10,/* x);#9999=IFCWALL(1) /* y */$,$,#5,#11,$,.FINISH_START.,$);";
  const seqSrc = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${nestedOpenerSeq}\n#12=IFCWALL`);
  for (const [label, schedule] of [
    ['cleared schedule', null],
    ['edited generated schedule', makeGeneratedSchedule()],
    ['edited parsed schedule', makeParsedTask5Schedule()],
  ] as const) {
    assert.throws(
      () => injectScheduleIntoStep(seqSrc, schedule, STUB_STORE, { scheduleIsEdited: true }),
      commentMarkerRefusal('30', 'IFCRELSEQUENCE'),
      `nested /* opener in still-open comment (${label}) refuses on #30`,
    );
  }
  assert.equal(
    injectScheduleIntoStep(seqSrc, null, STUB_STORE, { scheduleIsEdited: false }),
    seqSrc,
    'unedited export leaves nested /* opener source untouched',
  );

  const fakeTaskVariants = [
    [
      '30',
      'IFCRELSEQUENCE',
      "#30=IFCRELSEQUENCE('it's',#10,/* x);#9999=IFCTASK(1); /* y */$,$,#20,#21,$,.FINISH_START.,$);",
    ],
    [
      '2',
      'IFCWALL',
      "#2=IFCWALL('it's',#10,/* x);#9999=IFCTASK(1); /* y */$);",
    ],
  ] as const;
  for (const [idKey, typeUpper, line] of fakeTaskVariants) {
    for (const [prefixLabel, prefix] of [
      ['without framed task', ''],
      ['with framed task', `${framedTask}\n`],
    ] as const) {
      const src = SAMPLE_STEP.replace('#12=IFCWALL', `${prefix}${line}\n#12=IFCWALL`);
      for (const [label, schedule] of [
        ['cleared schedule', null],
        ['edited generated schedule', makeGeneratedSchedule()],
      ] as const) {
        assert.throws(
          () => injectScheduleIntoStep(src, schedule, STUB_STORE, { scheduleIsEdited: true }),
          commentMarkerRefusal(idKey, typeUpper),
          `fake IFCTASK with nested /* opener (${typeUpper}, ${prefixLabel}, ${label}) refuses on #${idKey}`,
        );
      }
    }
  }

  const fakeNestsWall =
    "#2=IFCWALL('it's',#10,/* x);#9999=IFCRELNESTS('n',#10,$,$,#1,(#5,#11)); /* y */$);";
  const fakeNestsSrc = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${fakeNestsWall}\n#12=IFCWALL`);
  for (const [label, schedule] of [
    ['cleared schedule', null],
    ['edited generated schedule', makeGeneratedSchedule()],
  ] as const) {
    assert.throws(
      () => injectScheduleIntoStep(fakeNestsSrc, schedule, STUB_STORE, { scheduleIsEdited: true }),
      commentMarkerRefusal('2', 'IFCWALL'),
      `fake IFCRELNESTS with nested /* opener (${label}) refuses on #2`,
    );
  }

  const strayCloserSeq =
    "#30=IFCRELSEQUENCE('it's',#10,'a*/b',$,#20,#21,$,.FINISH_START.,$);";
  const strayCloserSrc = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${strayCloserSeq}\n#12=IFCWALL`);
  assert.throws(
    () => injectScheduleIntoStep(strayCloserSrc, null, STUB_STORE, { scheduleIsEdited: true }),
    commentMarkerRefusal('30', 'IFCRELSEQUENCE'),
    'resynced span with stray */ closer refuses when schedule entities exist',
  );
});

test('stripScheduleEntities gates resynced comment refusals on schedule entities or schedule heads (#13370 code review round 10 finding 3)', () => {
  const wallPathLine = "#2=IFCWALL('Owner's wall,',#10,'C:/*tmp');#3=ÄWALL(',',1);";
  const swallowPathLine = "#2=IFCWALL('Owner's wall,');#3=ÄWALL(',C:/*tmp',1);";
  const closerPathLine = "#2=IFCWALL('Owner's wall,',#10,'a*/b');#3=ÄWALL(',',1);";

  for (const [label, line] of [
    ['path opener after apostrophe', wallPathLine],
    ['unsplit swallow with path opener', swallowPathLine],
    ['closer marker after apostrophe', closerPathLine],
  ] as const) {
    const source = SAMPLE_STEP.replace('#12=IFCWALL', `${line}\n#12=IFCWALL`);
    const generatedOut = injectScheduleIntoStep(source, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true });
    assert.ok(generatedOut.includes(line), `${label}: schedule-free model exports with generated schedule`);
    assert.match(generatedOut, /#13=IFCWORKSCHEDULE\('[^']+',#10,/, `${label}: emits generated schedule`);

    const clearedOut = injectScheduleIntoStep(source, null, STUB_STORE, { scheduleIsEdited: true });
    assert.equal(clearedOut, source, `${label}: cleared edited export returns schedule-free model untouched`);
  }

  // Negative controls: when something schedule-related is at stake, resynced spans with comment markers refuse.
  const framedTask = "#5=IFCTASK('t',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";
  const withScheduleSource = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${wallPathLine}\n#12=IFCWALL`);
  assert.throws(
    () => injectScheduleIntoStep(withScheduleSource, makeGeneratedSchedule(), STUB_STORE, { scheduleIsEdited: true }),
    commentMarkerRefusal('2', 'IFCWALL'),
    'same #2 line with framed IFCTASK in file refuses',
  );

  const wallWithAlwaysHead = "#2=IFCWALL('Owner's wall,C:/*tmp',#10,$);#6=IFCTASK(',',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);#3=ÄWALL(',',1);";
  const withAlwaysHeadSource = SAMPLE_STEP.replace('#12=IFCWALL', `${wallWithAlwaysHead}\n#12=IFCWALL`);
  assert.throws(
    () => injectScheduleIntoStep(withAlwaysHeadSource, null, STUB_STORE, { scheduleIsEdited: true }),
    commentMarkerRefusal('2', 'IFCWALL'),
    'resynced span with comment marker and swallowed always-schedule head refuses even with no other schedule entities',
  );
});

test('stripScheduleEntities refuses resynced records (framed or unsplit) mentioning a schedule id even in clean leading strings while non-resynced records still ignore quoted ids (#13370 code review round 10 finding 4, updated round 11 finding 1, round 12 finding 2)', () => {
  const framedTask = "#5=IFCTASK('t',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";
  const cleanLeadFramedResynced =
    "#30=IFCRELSEQUENCE('Follows #5',#10,'Owner's x',$,#20,#21,$,$,.FINISH_START.);";
  const cleanLeadSwallowed =
    "#30=IFCRELSEQUENCE('Follows #5',#10,'Owner's x,',$,#20,#21,$,$,.FINISH_START.);#2=ÄWALL(',',1);";
  const cleanLeadEmbedded =
    "#30=IFCRELSEQUENCE('Follows #5',#10,'Owner's x,','see;#9999=IFCWALL(1)',#20,#21,$,$,.FINISH_START.);";

  for (const [caseLabel, line] of [
    ['framed resynced record', cleanLeadFramedResynced],
    ['swallowed non-ASCII wall', cleanLeadSwallowed],
    ['embedded record boundary', cleanLeadEmbedded],
  ] as const) {
    const src = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${line}\n#12=IFCWALL`);
    for (const [label, schedule] of [
      ['cleared schedule', null],
      ['edited generated schedule', makeGeneratedSchedule()],
    ] as const) {
      assert.throws(
        () => injectScheduleIntoStep(src, schedule, STUB_STORE, { scheduleIsEdited: true }),
        scheduleRefRefusal('30', 'IFCRELSEQUENCE', '5'),
        `${caseLabel} (${label}): refuses on #30 when raw scan finds #5`,
      );
    }
    assert.equal(
      injectScheduleIntoStep(src, null, STUB_STORE, { scheduleIsEdited: false }),
      src,
      `${caseLabel}: unedited export leaves #30 untouched`,
    );
  }

  // Clean non-resynced records still ignore #5 inside quoted string literals.
  const framedLead = "#30=IFCRELSEQUENCE('Follows #5',#10,'clean',$,#20,#21,$,$,.FINISH_START.);";
  const framedSrc = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${framedLead}\n#12=IFCWALL`);
  const framedOut = injectScheduleIntoStep(framedSrc, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!framedOut.includes('#5=IFCTASK'), 'clean non-resynced control strips #5');
  assert.ok(framedOut.includes(framedLead), 'clean non-resynced control keeps #30 untouched');

  // Negative controls: after the first unclean apostrophe, raw scan still refuses.
  const refAfterUnclean =
    "#30=IFCRELSEQUENCE('Follows #5',#10,'Owner's x,',$,#5,#21,$,$,.FINISH_START.);#2=ÄWALL(',',1);";
  const refInsideUnclean =
    "#30=IFCRELSEQUENCE('Owner's #5',#10,'see;#9999=IFCWALL(1)',$,#20,#21,$,$,.FINISH_START.);";
  for (const [label, line] of [
    ['real #5 after unclean apostrophe', refAfterUnclean],
    ['#5 inside unclean string', refInsideUnclean],
  ] as const) {
    const src = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${line}\n#12=IFCWALL`);
    assert.throws(
      () => injectScheduleIntoStep(src, null, STUB_STORE, { scheduleIsEdited: true }),
      scheduleRefRefusal('30', 'IFCRELSEQUENCE', '5'),
      `${label} still refuses on #30`,
    );
  }
});

test('stripScheduleEntities scans resynced records (framed and unsplit) raw and refuses when stray apostrophe pairing hits a schedule reference (#13370 code review round 11 finding 1, updated round 12 finding 1)', () => {
  const framedTask = "#5=IFCTASK('t',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";
  const strayPairSeq = "#30=IFCRELSEQUENCE('g',#10,'Note', see',$,#5,#21,$,.USERDEFINED.,',x');";
  const framedSrc = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${strayPairSeq}\n#12=IFCWALL`);

  // Exact example: backward-framed by stepRecordFrame, so stmt.resynced is true and raw scan must refuse #30 instead of dropping or leaving a dangling ref to #5.
  for (const [label, schedule] of [
    ['cleared schedule', null],
    ['edited generated schedule', makeGeneratedSchedule()],
    ['edited parsed schedule', makeParsedTask5Schedule()],
  ] as const) {
    assert.throws(
      () => injectScheduleIntoStep(framedSrc, schedule, STUB_STORE, { scheduleIsEdited: true }),
      scheduleRefRefusal('30', 'IFCRELSEQUENCE', '5'),
      `framed stray apostrophe pairing (${label}): refuses #30 instead of letting stray pairing hide #5`,
    );
  }
  assert.equal(
    injectScheduleIntoStep(framedSrc, null, STUB_STORE, { scheduleIsEdited: false }),
    framedSrc,
    'unedited export leaves framed stray-apostrophe-pairing source untouched',
  );

  // Unsplit variant: enters unsplitSpans, so raw scan must refuse #30 instead of skipping the paired quote range.
  const unsplitStrayPairSeq = `${strayPairSeq}#2=ÄWALL(',',1);`;
  const unsplitSrc = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${unsplitStrayPairSeq}\n#12=IFCWALL`);
  for (const [label, schedule] of [
    ['cleared schedule', null],
    ['edited generated schedule', makeGeneratedSchedule()],
    ['edited parsed schedule', makeParsedTask5Schedule()],
  ] as const) {
    assert.throws(
      () => injectScheduleIntoStep(unsplitSrc, schedule, STUB_STORE, { scheduleIsEdited: true }),
      scheduleRefRefusal('30', 'IFCRELSEQUENCE', '5'),
      `unsplit stray apostrophe pairing hiding #5 (${label}) refuses on #30`,
    );
  }
  assert.equal(
    injectScheduleIntoStep(unsplitSrc, null, STUB_STORE, { scheduleIsEdited: false }),
    unsplitSrc,
    'unedited export leaves unsplit stray-apostrophe-pairing source untouched',
  );
});

test('stripScheduleEntities reports each refusal trigger accurately without cross-contamination (#13370 code review round 11 finding 3, updated round 13 finding 3)', () => {
  const framedTask = "#5=IFCTASK('t',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";

  const commentCases = [
    ['2', 'IFCWALL', "#2=IFCWALL('Owner's wall,',#10,'C:/*tmp');#3=ÄWALL(',',1);", true],
    ['30', 'IFCRELSEQUENCE', "#30=IFCRELSEQUENCE('it's',#10,'a*/b',$,#20,#21,$,.FINISH_START.,$);", true],
  ] as const;
  for (const [idKey, typeUpper, line, needsFramedTask] of commentCases) {
    const prefix = needsFramedTask ? `${framedTask}\n` : '';
    const src = SAMPLE_STEP.replace('#12=IFCWALL', `${prefix}${line}\n#12=IFCWALL`);
    assert.throws(
      () => injectScheduleIntoStep(src, null, STUB_STORE, { scheduleIsEdited: true }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, commentMarkerRefusal(idKey, typeUpper));
        assert.doesNotMatch(err.message, /extent is ambiguous/);
        assert.doesNotMatch(err.message, /mentions schedule record/);
        return true;
      },
      `comment-marked #${idKey} (${typeUpper}) reports comment-marker refusal`,
    );
  }

  const ambiguousCases = [
    ['5', 'IFCTASK', "#5=IFCTASK('it's',#10,'see;#9999=IFCWALL(1)',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);", false],
    ['5', 'IFCTASK', "#5=IFCTASK('it's',#10,/* c */'see;#9999=done',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);", false],
    ['2', 'IFCWALL', "#2=IFCWALL('Owner's wall,',#10,$);#6 /* id */ = /* eq */ ifcTaskTime /* t */ (',',$);#3=ÄWALL(',',1);", false],
  ] as const;
  for (const [idKey, typeUpper, line, needsFramedTask] of ambiguousCases) {
    const prefix = needsFramedTask ? `${framedTask}\n` : '';
    const src = SAMPLE_STEP.replace('#12=IFCWALL', `${prefix}${line}\n#12=IFCWALL`);
    assert.throws(
      () => injectScheduleIntoStep(src, null, STUB_STORE, { scheduleIsEdited: true }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, unsplitRefusal(idKey, typeUpper));
        assert.doesNotMatch(err.message, /\/\* or \*\//);
        assert.doesNotMatch(err.message, /mentions schedule record/);
        return true;
      },
      `always-schedule head #${idKey} (${typeUpper}) reports extent-ambiguous refusal even when /* appears in raw`,
    );
  }

  const scheduleRefCases = [
    ['30', 'IFCRELSEQUENCE', "#30=IFCRELSEQUENCE('it's',#10,'see;#9999=IFCWALL(1)',$,#5,#21,$,.FINISH_START.,$);", '5'],
    ['30', 'IFCRELSEQUENCE', "#30=IFCRELSEQUENCE('g',#10,'Note's #5',$,#20,#21,$,.FINISH_START.,$);", '5'],
  ] as const;
  for (const [idKey, typeUpper, line, scheduleIdKey] of scheduleRefCases) {
    const src = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${line}\n#12=IFCWALL`);
    assert.throws(
      () => injectScheduleIntoStep(src, null, STUB_STORE, { scheduleIsEdited: true }),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, scheduleRefRefusal(idKey, typeUpper, scheduleIdKey));
        assert.doesNotMatch(err.message, /extent is ambiguous/);
        assert.doesNotMatch(err.message, /\/\* or \*\//);
        return true;
      },
      `schedule-ref #${idKey} (${typeUpper}) reports schedule record #${scheduleIdKey}`,
    );
  }
});

test('stripScheduleEntities refuses any resynced non-always-schedule record whose raw scan hits a schedule id (#13370 code review round 12 finding 1)', () => {
  const framedTask = "#5=IFCTASK('t',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";
  const hiddenPairCases = [
    ['30', 'IFCRELSEQUENCE', "#30=IFCRELSEQUENCE('g',#10,'Note', ',$,#5,#21,$,.USERDEFINED.,',x');"],
    ['31', 'IFCRELNESTS', "#31=IFCRELNESTS('g',#10,'Note', ',$,#40,(#5,#41),',x');"],
    ['32', 'IFCRELASSIGNSTOPRODUCT', "#32=IFCRELASSIGNSTOPRODUCT('g',#10,'Note', ',$,(#5,#41),$,#11,',x');"],
  ] as const;

  for (const [idKey, typeUpper, line] of hiddenPairCases) {
    const src = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${line}\n#12=IFCWALL`);
    for (const [label, schedule] of [
      ['cleared schedule', null],
      ['edited generated schedule', makeGeneratedSchedule()],
      ['edited parsed schedule', makeParsedTask5Schedule()],
    ] as const) {
      assert.throws(
        () => injectScheduleIntoStep(src, schedule, STUB_STORE, { scheduleIsEdited: true }),
        scheduleRefRefusal(idKey, typeUpper, '5'),
        `framed resynced #${idKey} (${label}) refuses instead of letting stray pairing hide #5`,
      );
    }
    assert.equal(
      injectScheduleIntoStep(src, null, STUB_STORE, { scheduleIsEdited: false }),
      src,
      `unedited export leaves framed resynced #${idKey} untouched`,
    );
  }

  // Positive controls: clean non-resynced #30 still ignores #5 inside a string literal,
  // and a resynced #30 with no schedule id in its raw scan still stays untouched.
  const cleanQuotedSeq = "#30=IFCRELSEQUENCE('g',#10,'Note #5',$,#20,#21,$,.USERDEFINED.,'x');";
  const cleanQuotedSrc = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${cleanQuotedSeq}\n#12=IFCWALL`);
  const cleanQuotedOut = injectScheduleIntoStep(cleanQuotedSrc, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!cleanQuotedOut.includes('#5=IFCTASK'), 'clean non-resynced control strips #5');
  assert.ok(cleanQuotedOut.includes(cleanQuotedSeq), 'clean non-resynced #30 with #5 only in string survives');

  const resyncedNoScheduleRef = "#30=IFCRELSEQUENCE('g',#10,'Note's x',$,#20,#21,$,$,.FINISH_START.);";
  const resyncedNoRefSrc = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${resyncedNoScheduleRef}\n#12=IFCWALL`);
  const resyncedNoRefOut = injectScheduleIntoStep(resyncedNoRefSrc, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!resyncedNoRefOut.includes('#5=IFCTASK'), 'resynced no-ref control strips #5');
  assert.ok(resyncedNoRefOut.includes(resyncedNoScheduleRef), 'resynced #30 with no schedule ref in raw text survives');
});

test('stripScheduleEntities drops non-resynced relations whose paired stray apostrophes would hide a schedule id (#13370 code review round 13 finding 1)', () => {
  const framedTask = "#5=IFCTASK('t',#10,'T',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";
  const nonResyncedSeq = "#30=IFCRELSEQUENCE('g',#10,'Note', see',$,#5,#21,$,.USERDEFINED.,',x', y');";
  const seqSrc = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${nonResyncedSeq}\n#12=IFCWALL`);

  for (const [label, schedule] of [
    ['cleared schedule', null],
    ['edited generated schedule', makeGeneratedSchedule()],
    ['edited parsed schedule', makeParsedTask5Schedule()],
  ] as const) {
    const out = injectScheduleIntoStep(seqSrc, schedule, STUB_STORE, { scheduleIsEdited: true });
    assert.ok(!out.includes('#5=IFCTASK'), `non-resynced sequence (${label}): strips #5`);
    assert.ok(!out.includes('#30=IFCRELSEQUENCE'), `non-resynced sequence (${label}): drops #30 instead of keeping dangling ref`);
  }
  assert.equal(
    injectScheduleIntoStep(seqSrc, null, STUB_STORE, { scheduleIsEdited: false }),
    seqSrc,
    'unedited export leaves non-resynced sequence #30 untouched',
  );

  // Arity-mismatch fallback in classifyPrunedRelation: 5 top-level attributes != 6.
  const nonResyncedNests = "#31=IFCRELNESTS('g',#10,'Note', see',$,#40,(#5,#41),',x', y');";
  const nestsSrc = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${nonResyncedNests}\n#12=IFCWALL`);
  for (const [label, schedule] of [
    ['cleared schedule', null],
    ['edited generated schedule', makeGeneratedSchedule()],
    ['edited parsed schedule', makeParsedTask5Schedule()],
  ] as const) {
    const out = injectScheduleIntoStep(nestsSrc, schedule, STUB_STORE, { scheduleIsEdited: true });
    assert.ok(!out.includes('#5=IFCTASK'), `arity-mismatch nests (${label}): strips #5`);
    assert.ok(!out.includes('#31=IFCRELNESTS'), `arity-mismatch nests (${label}): drops #31 via raw fallback`);
  }
  assert.equal(
    injectScheduleIntoStep(nestsSrc, null, STUB_STORE, { scheduleIsEdited: false }),
    nestsSrc,
    'unedited export leaves non-resynced nests #31 untouched',
  );

  // Positive controls: clean literals after delimiters + trivia still ignore quoted schedule ids.
  const cleanCommentSeq = "#30=IFCRELSEQUENCE('g',#10,/* c */'Note #5',$,#20,#21,$,.USERDEFINED.,'x');";
  const cleanNests = "#31=IFCRELNESTS('g',#10,'Note #5',$,#40,(#41));";
  const controlSrc = SAMPLE_STEP.replace('#12=IFCWALL', `${framedTask}\n${cleanCommentSeq}\n${cleanNests}\n#12=IFCWALL`);
  const controlOut = injectScheduleIntoStep(controlSrc, null, STUB_STORE, { scheduleIsEdited: true });
  assert.ok(!controlOut.includes('#5=IFCTASK'), 'positive control strips #5');
  assert.ok(controlOut.includes(cleanCommentSeq), 'clean literal after comma + comment trivia keeps #30');
  assert.ok(controlOut.includes(cleanNests), 'clean literal in IfcRelNests keeps #31');
});

test('stripScheduleEntities keeps resynced non-strip records mentioning a schedule id while still refusing resynced schedule relations (#13370 code review round 13 finding 2)', () => {
  const task12 = "#12=IFCTASK('t12',#10,'T12',$,$,$,$,$,$,.F.,$,$,.CONSTRUCTION.);";
  const framedWall = "#40=IFCWALL('g',#10,'Bob's door #12',$,$,$,$,$,$);";
  const splitWalls = "#41=IFCWALL('Bob's door #12,');#42=IFCWALL(',',1);";
  const wallSrc = SAMPLE_STEP.replace(
    "#12=IFCWALL('wall-B-gid',#10,'B',$,$,$,$,$,$);",
    `${task12}\n${framedWall}\n${splitWalls}`,
  );

  for (const [label, schedule] of [
    ['cleared schedule', null],
    ['edited generated schedule', makeGeneratedSchedule()],
  ] as const) {
    const out = injectScheduleIntoStep(wallSrc, schedule, STUB_STORE, { scheduleIsEdited: true });
    assert.ok(!out.includes('#12=IFCTASK'), `resynced walls (${label}): strips #12=IFCTASK`);
    assert.ok(out.includes(framedWall), `resynced walls (${label}): keeps framed resynced #40 untouched`);
    assert.ok(out.includes(splitWalls), `resynced walls (${label}): keeps cleanly split resynced #41/#42 untouched`);
  }

  // Negative control: resynced schedule-strip relation mentioning #12 still refuses.
  const resyncedSeq = "#30=IFCRELSEQUENCE('g',#10,'Bob's ref #12',$,#20,#21,$,$,.FINISH_START.);";
  const seqSrc = SAMPLE_STEP.replace(
    "#12=IFCWALL('wall-B-gid',#10,'B',$,$,$,$,$,$);",
    `${task12}\n${resyncedSeq}`,
  );
  assert.throws(
    () => injectScheduleIntoStep(seqSrc, null, STUB_STORE, { scheduleIsEdited: true }),
    scheduleRefRefusal('30', 'IFCRELSEQUENCE', '12'),
    'resynced IfcRelSequence mentioning #12 still refuses',
  );
});
