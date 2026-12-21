/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Behavioral CLI tests for `ifc-lite schedule tasks <file.ifc> [--json] [--format table|json|csv]`.
 *
 * Exercises both the real CLI subprocess (`index.ts`) and in-process `scheduleCommand`
 * against IFC4, IFC2X3, incomplete-scan, empty, real-fixture, and `oci://` inputs,
 * verifying parity with `@ifc-lite/parser`'s canonical `extractScheduleOnDemand` API.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extractScheduleOnDemand,
  taskProductExpressIds,
  taskProductGlobalIds,
} from '@ifc-lite/parser';
import { scheduleCommand } from './schedule.js';
import { buildCommandHelp, buildHelp } from '../help.js';
import { loadIfcFile } from '../loader.js';
import { logger } from '../logger.js';
import { startTestRegistry } from '../oci-test-helpers.js';

const CLI_ENTRY = fileURLToPath(new URL('../index.ts', import.meta.url));
const TSX_PRELOAD = createRequire(import.meta.url).resolve('tsx');
const SAMPLE_WALL = fileURLToPath(new URL('../../../../apps/viewer/public/samples/hello-wall.ifc', import.meta.url));
const REAL_4D_FIXTURE = fileURLToPath(new URL('../../../../tests/models/issues/856_wall_decode_failed.ifc', import.meta.url));

interface ScheduleTasksJson {
  file: string;
  schema: string;
  hasSchedule: boolean;
  summary: {
    workPlans: number;
    workSchedules: number;
    workCalendars: number;
    tasks: number;
    milestones: number;
    tasksWithDates: number;
    tasksWithoutDates: number;
    dependencies: number;
  };
  workSchedules: Array<{
    expressId: number;
    globalId: string;
    kind: 'WorkSchedule' | 'WorkPlan';
    name: string;
    predefinedType?: string;
    taskGlobalIds: string[];
    parentPlanGlobalId?: string;
    childScheduleGlobalIds?: string[];
  }>;
  workCalendars: Array<{
    expressId: number;
    globalId: string;
    name: string;
    workingTimes: unknown[];
    exceptionTimes: unknown[];
  }>;
  tasks: Array<{
    expressId: number;
    globalId: string;
    name: string;
    identification?: string;
    isMilestone: boolean;
    start: string | null;
    startSource: string | null;
    finish: string | null;
    finishSource: string | null;
    duration: string | null;
    taskTime?: {
      scheduleStart?: string;
      scheduleFinish?: string;
      actualStart?: string;
      actualFinish?: string;
      earlyStart?: string;
      earlyFinish?: string;
      totalFloat?: string;
      freeFloat?: string;
      isCritical?: boolean;
    };
    parentGlobalId?: string;
    childGlobalIds: string[];
    controllingScheduleGlobalIds: string[];
    calendarGlobalIds: string[];
    productExpressIds: number[];
    outputProductExpressIds: number[];
    assignedProductExpressIds: number[];
    assignedProductGlobalIds: string[];
    predecessors: Array<{
      sequenceGlobalId: string;
      taskExpressId: number | null;
      taskGlobalId: string;
      taskName: string;
      unresolvedReason?: 'missing' | 'ambiguous';
      sequenceType: string;
      timeLagDuration?: string;
      timeLagSeconds?: number;
    }>;
    successors: Array<{
      sequenceGlobalId: string;
      taskExpressId: number | null;
      taskGlobalId: string;
      taskName: string;
      unresolvedReason?: 'missing' | 'ambiguous';
      sequenceType: string;
      timeLagDuration?: string;
      timeLagSeconds?: number;
    }>;
  }>;
  dependencies: Array<{
    globalId: string;
    relatingTaskExpressId: number | null;
    relatingTaskGlobalId: string;
    relatingTaskName: string;
    relatingTaskUnresolvedReason?: 'missing' | 'ambiguous';
    relatedTaskExpressId: number | null;
    relatedTaskGlobalId: string;
    relatedTaskName: string;
    relatedTaskUnresolvedReason?: 'missing' | 'ambiguous';
    sequenceType: string;
    timeLagDuration?: string;
    timeLagSeconds?: number;
  }>;
  diagnostics: Array<{
    severity: 'warning' | 'info';
    code: string;
    message: string;
  }>;
}

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeTempIfc(name: string, content: string): string {
  const filePath = join(makeTempDir('ifc-lite-sched-tasks-'), name);
  writeFileSync(filePath, content, 'utf8');
  return filePath;
}

function runCli(...args: string[]) {
  const dir = makeTempDir('ifc-lite-sched-cli-');
  const config = join(dir, 'tsconfig.json');
  writeFileSync(config, JSON.stringify({
    compilerOptions: { module: 'NodeNext', moduleResolution: 'NodeNext', target: 'ES2022', paths: {} },
  }));
  return spawnSync(process.execPath, ['--import', TSX_PRELOAD, CLI_ENTRY, ...args], {
    cwd: dir,
    encoding: 'utf8',
    timeout: 60_000,
    env: { ...process.env, TSX_TSCONFIG_PATH: config },
  });
}

async function runInProcess(args: string[]): Promise<{ stdout: string; stderr: string }> {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdoutChunks.push(String(chunk));
    return true;
  });
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stderrChunks.push(String(chunk));
    return true;
  });
  try {
    await scheduleCommand(['tasks', ...args]);
    return { stdout: stdoutChunks.join(''), stderr: stderrChunks.join('') };
  } finally {
    outSpy.mockRestore();
    errSpy.mockRestore();
  }
}

async function expectFatalInProcess(args: string[]): Promise<{ stdout: string; stderr: string }> {
  const stdoutChunks: string[] = [];
  const stderrChunks: string[] = [];
  const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdoutChunks.push(String(chunk));
    return true;
  });
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stderrChunks.push(String(chunk));
    return true;
  });
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new Error(`process.exit(${code})`);
  }) as never);
  try {
    await scheduleCommand(['tasks', ...args]);
    throw new Error(`expected fatal() for args: ${args.join(' ')}`);
  } catch (err) {
    if (!(err instanceof Error) || !err.message.startsWith('process.exit(')) throw err;
    return { stdout: stdoutChunks.join(''), stderr: stderrChunks.join('') };
  } finally {
    outSpy.mockRestore();
    errSpy.mockRestore();
    exitSpy.mockRestore();
  }
}

function buildStep(dataLines: string[], schema = 'IFC4'): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');",
    "FILE_NAME('schedule.ifc','2026-01-01T00:00:00',(''),(''),'ifc-lite','ifc-lite','');",
    `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;',
    'DATA;',
    ...dataLines,
    'ENDSEC;',
    'END-ISO-10303-21;',
    '',
  ].join('\n');
}

// Covers: WorkPlan -> WorkSchedule nesting, WorkCalendar, summary task with
// ScheduleStart-only planned window (keeping EarlyFinish in taskTime without
// mixing families), scheduled leaf task, early-only leaf task, milestone,
// undated task, CSV-escaping edge case (=SUM, comma, quote), both
// IfcRelAssignsToProcess (input) and IfcRelAssignsToProduct (output), and
// FINISH_START + positive lag + START_START with negative lead edges.
const IFC4_SCHEDULE = buildStep([
  "#1=IFCPROJECT('0Proj00000000000000001',$,'Project',$,$,$,$,$,$);",
  "#10=IFCSLAB('0Slab00000000000000001',$,'Slab 1',$,$,$,$,$,.BASESLAB.);",
  "#11=IFCWALL('0Wall00000000000000001',$,'Wall 1',$,$,$,$,$,.STANDARD.);",
  "#20=IFCTASKTIME($,.PREDICTED.,$,.WORKTIME.,'P10D','2027-02-01T08:00:00',$,'2027-02-01T08:00:00','2027-02-12T17:00:00',$,$,$,$,.T.,$,$,$,$,$,$);",
  "#21=IFCTASK('0TaskRoot0000000000001',$,'Structure',$,$,'WBS-1',$,$,$,.F.,$,#20,$);",
  "#22=IFCTASKTIME($,.PREDICTED.,$,.WORKTIME.,'P4D','2027-02-01T08:00:00','2027-02-04T17:00:00','2027-02-01T08:00:00','2027-02-04T17:00:00','2027-02-01T08:00:00','2027-02-04T17:00:00','P0D','P0D',.T.,$,$,$,$,$,$);",
  "#23=IFCTASK('0TaskSlab0000000000002',$,'Pour Slab',$,$,'T-10',$,$,$,.F.,$,#22,.CONSTRUCTION.);",
  "#24=IFCTASKTIME($,.PREDICTED.,$,.WORKTIME.,'P3D',$,$,'2027-02-08T08:00:00','2027-02-10T17:00:00','2027-02-10T08:00:00','2027-02-12T17:00:00','P2D','P2D',.F.,$,$,$,$,$,$);",
  "#25=IFCTASK('0TaskWall0000000000003',$,'=Build, \"Wall\" 1',$,$,'T-20',$,$,$,.F.,$,#24,.CONSTRUCTION.);",
  "#26=IFCTASKTIME($,.PREDICTED.,$,.WORKTIME.,'P0D','2027-02-12T17:00:00','2027-02-12T17:00:00',$,$,$,$,$,$,.T.,$,$,$,$,$,$);",
  "#27=IFCTASK('0TaskMile0000000000004',$,'Handover',$,$,'M-1',$,$,$,.T.,$,#26,.ATTENDANCE.);",
  "#28=IFCTASK('0TaskUndt0000000000005',$,'Unscheduled Punchlist',$,$,'T-99',$,$,$,.F.,$,$,$);",
  "#30=IFCRELNESTS('0RelNestTask0000000001',$,$,$,#21,(#23,#25,#27,#28));",
  "#31=IFCRELASSIGNSTOPRODUCT('0RelProd00000000000001',$,$,$,(#23),$,#10);",
  "#32=IFCRELASSIGNSTOPROCESS('0RelProc00000000000001',$,$,$,(#11),$,#25,$);",
  "#40=IFCLAGTIME($,$,$,IFCDURATION('P2D'),.WORKTIME.);",
  "#41=IFCRELSEQUENCE('0RelSeq000000000000001',$,$,$,#23,#25,#40,.FINISH_START.,$);",
  "#43=IFCLAGTIME($,$,$,IFCDURATION('-P1D'),.WORKTIME.);",
  "#42=IFCRELSEQUENCE('0RelSeq000000000000002',$,$,$,#25,#27,#43,.START_START.,$);",
  "#50=IFCTIMEPERIOD('08:00:00','16:00:00');",
  "#51=IFCRECURRENCEPATTERN(.WEEKLY.,$,(1,2,3,4,5),$,$,$,$,(#50));",
  "#52=IFCWORKTIME('Standard',$,$,#51,$,$);",
  "#53=IFCWORKCALENDAR('0WorkCal00000000000001',$,'Mon-Fri',$,$,$,(#52),$,.FIRSTSHIFT.);",
  "#60=IFCWORKPLAN('0WorkPln00000000000001',$,'Master Plan',$,$,'WP-1','2027-01-15T00:00:00',$,$,$,$,'2027-02-01T08:00:00','2027-02-12T17:00:00',.PLANNED.);",
  "#61=IFCWORKSCHEDULE('0WorkSch00000000000001',$,'Baseline Schedule',$,$,'WS-1','2027-01-15T00:00:00',$,$,$,$,'2027-02-01T08:00:00','2027-02-12T17:00:00',.PLANNED.);",
  "#62=IFCRELNESTS('0RelNestPlan0000000001',$,$,$,#60,(#61));",
  "#63=IFCRELASSIGNSTOCONTROL('0RelCtrlSch00000000001',$,$,$,(#21),$,#61);",
  "#64=IFCRELASSIGNSTOCONTROL('0RelCtrlCal00000000001',$,$,$,(#21),$,#53);",
]);

const IFC2X3_SCHEDULE = buildStep([
  "#1=IFCPROJECT('0Proj2x300000000000001',$,'Legacy Project',$,$,$,$,$,$);",
  "#10=IFCTASK('0Task2x3A0000000000001',$,'Excavate',$,$,'T-1',$,$,.F.,1);",
  "#11=IFCTASK('0Task2x3B0000000000002',$,'Pour Footings',$,$,'T-2',$,$,.F.,2);",
  "#12=IFCRELSEQUENCE('0RelSeq2x3000000000001',$,$,$,#10,#11,$,.FINISH_START.);",
], 'IFC2X3');

const INCOMPLETE_SCAN_SCHEDULE = buildStep([
  "#1=IFCPROJECT('0ProjScan0000000000001',$,'Scan Test',$,$,$,$,$,$);",
  "#20=IFCTASK('0TaskDrop0000000000001',$,'Dropped Task',$,$,'T-0',$,$,$,.F.,$,$,$)",
  "#21=IFCTASKTIME($,.PREDICTED.,$,.WORKTIME.,'P2D','2027-03-01T08:00:00','2027-03-02T17:00:00',$,$,$,$,$,$,$,$,$,$,$,$,$);",
  "#22=IFCTASK('0TaskKeep0000000000002',$,'Surviving Task',$,$,'T-1',$,$,$,.F.,$,#21,$);",
]);

afterEach(() => {
  vi.restoreAllMocks();
  logger.configure({ level: 'info' });
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('ifc-lite schedule tasks — CLI discovery, flag guards, and failure contracts', () => {
  it('documents schedule tasks in global and command help after tabular flags', () => {
    expect(buildHelp('test')).toContain('tasks <file.ifc> [--json] [--format table|json|csv]');
    const schedHelp = buildCommandHelp('test', 'schedule') ?? '';
    expect(schedHelp).toContain('tasks <file.ifc>');
    expect(schedHelp).toContain('dependencies');
    expect(schedHelp.indexOf('[--save spec.json]')).toBeLessThan(schedHelp.indexOf('tasks <file.ifc>'));

    const res = runCli('schedule', 'tasks', '--help');
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('tasks <file.ifc>');
  }, 60_000);

  it('refuses --out before opening input and writes nothing', () => {
    const file = writeTempIfc('model.ifc', IFC4_SCHEDULE);
    const outPath = join(makeTempDir('ifc-lite-sched-out-'), 'report.json');
    const res = runCli('schedule', 'tasks', file, '--json', '--out', outPath);
    expect(res.status).toBe(1);
    expect(res.stdout).toBe('');
    expect(res.stderr).toContain('has no --out');
    expect(existsSync(outPath)).toBe(false);
  }, 60_000);

  it('rejects missing file, blank file, extra files, unknown flags, and bad or conflicting format flags without stdout', async () => {
    const file = writeTempIfc('model.ifc', IFC4_SCHEDULE);
    const cases: Array<{ args: string[]; expectedError: RegExp }> = [
      { args: ['--json'], expectedError: /Usage: ifc-lite schedule tasks/ },
      { args: ['   '], expectedError: /Usage: ifc-lite schedule tasks/ },
      { args: [file, file], expectedError: /Usage: ifc-lite schedule tasks/ },
      { args: [file, '--type', 'IfcTask'], expectedError: /Unknown option for schedule tasks: --type/ },
      { args: [file, '--json', '--format', 'csv'], expectedError: /Conflicting output format flags/ },
      { args: [file, '--format'], expectedError: /--format requires a value/ },
      { args: [file, '--format', 'xml'], expectedError: /Invalid --format "xml"/ },
    ];
    for (const tc of cases) {
      const res = await expectFatalInProcess(tc.args);
      expect(res.stdout, tc.args.join(' ')).toBe('');
      expect(res.stderr, tc.args.join(' ')).toMatch(tc.expectedError);
    }

    // Also verify real subprocess exit-1 + empty-stdout contract on bad flags.
    const sub = runCli('schedule', 'tasks', file, '--json', '--format', 'csv');
    expect(sub.status).toBe(1);
    expect(sub.stdout).toBe('');
    expect(sub.stderr).toMatch(/Conflicting output format flags/);
  }, 60_000);

  it('rejects unreadable and non-STEP inputs with exit 1 and empty stdout', () => {
    const missing = runCli('schedule', 'tasks', '/does-not-exist/schedule.ifc', '--json');
    expect(missing.status).toBe(1);
    expect(missing.stdout).toBe('');
    expect(missing.stderr).toContain('Error');

    const bad = writeTempIfc('broken.ifc', 'not a step file');
    const invalid = runCli('schedule', 'tasks', bad, '--json');
    expect(invalid.status).toBe(1);
    expect(invalid.stdout).toBe('');
    expect(invalid.stderr).toContain('Error');
  }, 90_000);

  it('keeps existing tabular schedule behavior working and hints at schedule tasks when --type is omitted', () => {
    const ok = runCli('schedule', SAMPLE_WALL, '--type', 'IfcWall', '--columns', 'Name=Name', '--format', 'csv');
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('Wall');

    const missingType = runCli('schedule', SAMPLE_WALL);
    expect(missingType.status).toBe(1);
    expect(missingType.stdout).toBe('');
    expect(missingType.stderr).toContain('schedule tasks');
  }, 90_000);
});

describe('ifc-lite schedule tasks — IFC4 report, formats, and real-IFC diagnostics', () => {
  it('emits structured JSON matching canonical extractScheduleOnDemand with dates, dependencies, products, and calendars', async () => {
    const file = writeTempIfc('ifc4-4d.ifc', IFC4_SCHEDULE);
    const store = await loadIfcFile(file);
    const canonical = extractScheduleOnDemand(store);

    const res = runCli('schedule', 'tasks', '--json', file);
    expect(res.status, res.stderr).toBe(0);
    const got = JSON.parse(res.stdout) as ScheduleTasksJson;

    expect(got.file).toBe(file);
    expect(got.schema).toBe('IFC4');
    expect(got.hasSchedule).toBe(true);
    expect(got.summary).toEqual({
      workPlans: 1,
      workSchedules: 1,
      workCalendars: 1,
      tasks: 5,
      milestones: 1,
      tasksWithDates: 4,
      tasksWithoutDates: 1,
      dependencies: 2,
    });
    expect(got.workSchedules).toEqual(JSON.parse(JSON.stringify(canonical.workSchedules)));
    expect(got.workCalendars).toEqual(JSON.parse(JSON.stringify(canonical.workCalendars ?? [])));

    const root = got.tasks.find(t => t.expressId === 21)!;
    expect(root.start).toBe('2027-02-01T08:00:00');
    expect(root.startSource).toBe('ScheduleStart');
    expect(root.finish).toBeNull();
    expect(root.finishSource).toBeNull();
    expect(root.taskTime?.earlyFinish).toBe('2027-02-12T17:00:00');
    expect(root.controllingScheduleGlobalIds).toEqual(['0WorkSch00000000000001']);
    expect(root.calendarGlobalIds).toEqual(['0WorkCal00000000000001']);

    const slab = got.tasks.find(t => t.expressId === 23)!;
    expect(slab.start).toBe('2027-02-01T08:00:00');
    expect(slab.startSource).toBe('ScheduleStart');
    expect(slab.finish).toBe('2027-02-04T17:00:00');
    expect(slab.finishSource).toBe('ScheduleFinish');
    expect(slab.taskTime?.isCritical).toBe(true);
    expect(slab.outputProductExpressIds).toEqual([10]);
    expect(slab.assignedProductExpressIds).toEqual([10]);
    expect(slab.successors).toEqual([
      expect.objectContaining({
        taskExpressId: 25,
        sequenceType: 'FINISH_START',
        timeLagDuration: 'P2D',
        timeLagSeconds: 172800,
      }),
    ]);

    const wall = got.tasks.find(t => t.expressId === 25)!;
    expect(wall.start).toBe('2027-02-08T08:00:00');
    expect(wall.startSource).toBe('EarlyStart');
    expect(wall.finish).toBe('2027-02-10T17:00:00');
    expect(wall.finishSource).toBe('EarlyFinish');
    expect(wall.taskTime?.totalFloat).toBe('P2D');
    expect(wall.taskTime?.isCritical).toBe(false);
    expect(wall.productExpressIds).toEqual([11]);
    expect(wall.assignedProductExpressIds).toEqual([11]);
    expect(wall.predecessors).toEqual([
      expect.objectContaining({ taskExpressId: 23, sequenceType: 'FINISH_START', timeLagDuration: 'P2D' }),
    ]);
    expect(wall.successors).toEqual([
      expect.objectContaining({
        taskExpressId: 27,
        sequenceType: 'START_START',
        timeLagDuration: '-P1D',
        timeLagSeconds: -86400,
      }),
    ]);

    const undated = got.tasks.find(t => t.expressId === 28)!;
    expect(undated.start).toBeNull();
    expect(undated.finish).toBeNull();
    expect(got.diagnostics).toEqual([
      expect.objectContaining({ severity: 'info', code: 'tasks-missing-dates' }),
    ]);

    expect(got.dependencies).toEqual([
      expect.objectContaining({
        relatingTaskExpressId: 23,
        relatedTaskExpressId: 25,
        sequenceType: 'FINISH_START',
        timeLagDuration: 'P2D',
        timeLagSeconds: 172800,
      }),
      expect.objectContaining({
        relatingTaskExpressId: 25,
        relatedTaskExpressId: 27,
        sequenceType: 'START_START',
        timeLagDuration: '-P1D',
        timeLagSeconds: -86400,
      }),
    ]);
  }, 60_000);

  it('never mixes date families across planned, actual, and CPM timestamps and ignores blank dates', async () => {
    const file = writeTempIfc('date-families.ifc', buildStep([
      "#1=IFCPROJECT('0ProjDate0000000000001',$,'Dates',$,$,$,$,$,$);",
      // Stale CPM EarlyFinish (2010) must not pair with ScheduleStart (2024).
      "#10=IFCTASKTIME($,.PREDICTED.,$,.WORKTIME.,'P1D','2024-05-01T08:00:00',$,'2010-01-01T08:00:00','2010-01-02T17:00:00',$,$,$,$,$,$,$,$,$,$,$);",
      "#11=IFCTASK('0TaskDateA000000000001',$,'Planned Only Start',$,$,'D-1',$,$,$,.F.,$,#10,$);",
      // In-progress actual task must not pair ActualStart with EarlyFinish, and prefers ActualDuration.
      "#12=IFCTASKTIME($,.PREDICTED.,$,.WORKTIME.,'P5D',$,$,'2027-02-01T08:00:00','2027-02-04T17:00:00',$,$,$,$,$,$,'P3D','2027-02-10T08:00:00',$,$,$);",
      "#13=IFCTASK('0TaskDateB000000000002',$,'In Progress',$,$,'D-2',$,$,$,.F.,$,#12,$);",
      // Whitespace-only ScheduleStart falls through cleanly to EarlyStart/EarlyFinish.
      "#14=IFCTASKTIME($,.PREDICTED.,$,.WORKTIME.,'P2D','   ',$,'2027-03-01T08:00:00','2027-03-02T17:00:00',$,$,$,$,$,$,$,$,$,$,$);",
      "#15=IFCTASK('0TaskDateC000000000003',$,'Blank Planned',$,$,'D-3',$,$,$,.F.,$,#14,$);",
    ]));

    const res = await runInProcess([file, '--json']);
    const got = JSON.parse(res.stdout) as ScheduleTasksJson;

    const planned = got.tasks.find(t => t.expressId === 11)!;
    expect(planned.start).toBe('2024-05-01T08:00:00');
    expect(planned.startSource).toBe('ScheduleStart');
    expect(planned.finish).toBeNull();
    expect(planned.finishSource).toBeNull();

    const actual = got.tasks.find(t => t.expressId === 13)!;
    expect(actual.start).toBe('2027-02-10T08:00:00');
    expect(actual.startSource).toBe('ActualStart');
    expect(actual.finish).toBeNull();
    expect(actual.finishSource).toBeNull();
    expect(actual.duration).toBe('P3D');

    const blankPlanned = got.tasks.find(t => t.expressId === 15)!;
    expect(blankPlanned.start).toBe('2027-03-01T08:00:00');
    expect(blankPlanned.startSource).toBe('EarlyStart');
    expect(blankPlanned.finish).toBe('2027-03-02T17:00:00');
    expect(blankPlanned.finishSource).toBe('EarlyFinish');
  }, 30_000);

  it('does not attach a dependency to the first of two tasks sharing a GlobalId and handles missing GlobalIds cleanly', async () => {
    const duplicate = '0TaskSlab0000000000002';
    const file = writeTempIfc('duplicate.ifc', IFC4_SCHEDULE.replace('0TaskWall0000000000003', duplicate));
    const result = await runInProcess([file, '--json']);
    const report = JSON.parse(result.stdout) as ScheduleTasksJson;
    expect(report.dependencies).toContainEqual(expect.objectContaining({
      relatingTaskGlobalId: duplicate,
      relatedTaskGlobalId: duplicate,
      relatingTaskExpressId: null,
      relatedTaskExpressId: null,
      relatingTaskUnresolvedReason: 'ambiguous',
      relatedTaskUnresolvedReason: 'ambiguous',
    }));
    const slab = report.tasks.find(t => t.expressId === 23)!;
    const wall = report.tasks.find(t => t.expressId === 25)!;
    const handover = report.tasks.find(t => t.expressId === 27)!;
    expect(slab.predecessors).toEqual([]);
    expect(slab.successors).toEqual([]);
    expect(wall.predecessors).toEqual([]);
    expect(wall.successors).toEqual([]);
    expect(handover.predecessors).toEqual([
      expect.objectContaining({
        taskExpressId: null,
        taskGlobalId: duplicate,
        unresolvedReason: 'ambiguous',
      }),
    ]);
    expect(report.diagnostics).toContainEqual(expect.objectContaining({ code: 'unresolved-task-reference' }));
    expect(result.stderr).toContain('ambiguous task GlobalIds');

    const dupTable = await runInProcess([file]);
    expect(dupTable.stdout).toContain(`${duplicate} [ambiguous]`);

    // Missing/empty task GlobalId must not produce a broken `:FINISH_START` CSV token.
    const missingGidFile = writeTempIfc('missing-gid.ifc', buildStep([
      "#1=IFCPROJECT('0ProjMiss0000000000001',$,'Missing GID',$,$,$,$,$,$);",
      "#10=IFCTASK($,$,'Nameless GID',$,$,'T-1',$,$,$,.F.,$,$,$);",
      "#11=IFCTASK('0TaskGood0000000000002',$,'Valid Task',$,$,'T-2',$,$,$,.F.,$,$,$);",
      "#12=IFCRELSEQUENCE('0RelSeqMiss00000000001',$,$,$,#10,#11,$,.FINISH_START.,$);",
    ]));
    const missingJson = await runInProcess([missingGidFile, '--json']);
    const missingReport = JSON.parse(missingJson.stdout) as ScheduleTasksJson;
    expect(missingReport.diagnostics).toContainEqual(expect.objectContaining({
      code: 'unresolved-task-reference',
      message: expect.stringContaining('1 dependency has missing task GlobalIds'),
    }));
    const missingCsv = await runInProcess([missingGidFile, '--format', 'csv']);
    expect(missingCsv.stdout).toContain('?:FINISH_START');
    expect(missingCsv.stdout).not.toContain(',:FINISH_START');
  }, 30_000);

  it('renders readable table output (including calendars) and RFC-4180 formula-safe CSV output (including --format=json inline form)', async () => {
    const file = writeTempIfc('ifc4-formats.ifc', IFC4_SCHEDULE);

    const table = await runInProcess([file]);
    expect(table.stdout).toContain('Work schedules:');
    expect(table.stdout).toContain('Baseline Schedule');
    expect(table.stdout).toContain('Work calendars:');
    expect(table.stdout).toContain('Mon-Fri');
    expect(table.stdout).toContain('Tasks:');
    expect(table.stdout).toContain('Pour Slab');
    expect(table.stdout).toContain('2027-02-01T08:00:00');
    expect(table.stdout).toContain('#23 (FS+P2D)');
    expect(table.stdout).toContain('#25 (SS-P1D)');
    expect(table.stdout).toContain('Dependencies:');
    expect(table.stdout).toContain('FINISH_START');
    expect(table.stdout).toContain('START_START');

    const csv = await runInProcess([file, '--format', 'csv']);
    expect(csv.stdout.endsWith('\n')).toBe(true);
    expect(csv.stdout.endsWith('\n\n')).toBe(false);
    const lines = csv.stdout.trimEnd().split('\n');
    expect(lines[0]).toBe(
      'ExpressId,GlobalId,Identification,Name,IsMilestone,Start,StartSource,Finish,FinishSource,Duration,IsCritical,TotalFloat,FreeFloat,ParentGlobalId,WorkSchedules,Predecessors,Successors,ProductExpressIds',
    );
    expect(lines).toHaveLength(6);
    // Task #25 name `=Build, "Wall" 1` must be formula-guarded and RFC-4180 quoted.
    const wallLine = lines.find(l => l.startsWith('25,'))!;
    expect(wallLine).toContain('"\'=Build, ""Wall"" 1"');
    expect(wallLine).toContain('#23:FINISH_START:P2D');
    expect(wallLine).toContain('#27:START_START:-P1D');
    expect(wallLine).toContain('#11');

    const inlineJson = await runInProcess([file, '--format=json']);
    expect((JSON.parse(inlineJson.stdout) as ScheduleTasksJson).summary.tasks).toBe(5);

    // Calendar-only file still prints its calendar table; whitespace-padded names are CSV-quoted.
    const calOnlyFile = writeTempIfc('cal-and-pad.ifc', buildStep([
      "#1=IFCPROJECT('0ProjCal00000000000001',$,'Cal Only',$,$,$,$,$,$);",
      "#50=IFCTIMEPERIOD('08:00:00','16:00:00');",
      "#51=IFCRECURRENCEPATTERN(.WEEKLY.,$,(1,2,3,4,5),$,$,$,$,(#50));",
      "#52=IFCWORKTIME('Standard',$,$,#51,$,$);",
      "#53=IFCWORKCALENDAR('0WorkCalOnly0000000001',$,'  Site Shift  ',$,$,$,(#52),$,.FIRSTSHIFT.);",
    ]));
    const calTable = await runInProcess([calOnlyFile]);
    expect(calTable.stdout).toContain('Work calendars:');
    expect(calTable.stdout).toContain('Site Shift');

    const paddedFile = writeTempIfc('padded-name.ifc', buildStep([
      "#1=IFCPROJECT('0ProjPad00000000000001',$,'Pad',$,$,$,$,$,$);",
      "#10=IFCTASK('0TaskPad00000000000001',$,'  Pour Slab  ',$,$,'T-1',$,$,$,.F.,$,$,$);",
    ]));
    const paddedCsv = await runInProcess([paddedFile, '--format', 'csv']);
    expect(paddedCsv.stdout).toContain('"  Pour Slab  "');
  }, 30_000);

  it('reports an empty schedule cleanly on a physical-only model', async () => {
    const jsonOut = await runInProcess([SAMPLE_WALL, '--json']);
    const parsed = JSON.parse(jsonOut.stdout) as ScheduleTasksJson;
    expect(parsed.hasSchedule).toBe(false);
    expect(parsed.summary).toEqual({
      workPlans: 0,
      workSchedules: 0,
      workCalendars: 0,
      tasks: 0,
      milestones: 0,
      tasksWithDates: 0,
      tasksWithoutDates: 0,
      dependencies: 0,
    });
    expect(parsed.tasks).toEqual([]);
    expect(parsed.dependencies).toEqual([]);
    expect(parsed.diagnostics).toEqual([]);

    const tableOut = await runInProcess([SAMPLE_WALL]);
    expect(tableOut.stdout).toContain('No IFC 4D schedule entities found');
  }, 30_000);

  it('preserves IFC2X3 partial-schedule diagnostics on stderr and in JSON while keeping stdout pure', async () => {
    const file = writeTempIfc('legacy-2x3.ifc', IFC2X3_SCHEDULE);

    const res = await runInProcess([file, '--json']);
    const got = JSON.parse(res.stdout) as ScheduleTasksJson;
    expect(got.schema).toBe('IFC2X3');
    expect(got.hasSchedule).toBe(true);
    expect(got.tasks).toHaveLength(2);
    expect(got.tasks[0].start).toBeNull();
    expect(got.tasks[0].finish).toBeNull();
    expect(got.dependencies).toHaveLength(1);
    expect(got.diagnostics).toContainEqual(
      expect.objectContaining({ severity: 'warning', code: 'ifc2x3-partial-schedule' }),
    );
    expect(res.stderr).toContain('IfcScheduleTimeControl');

    logger.configure({ level: 'error' });
    const quietRes = await runInProcess([file, '--json']);
    expect(quietRes.stderr).toBe('');
    expect((JSON.parse(quietRes.stdout) as ScheduleTasksJson).diagnostics).toContainEqual(
      expect.objectContaining({ code: 'ifc2x3-partial-schedule' }),
    );
  }, 30_000);

  it('surfaces incomplete-scan diagnostics without corrupting JSON stdout', async () => {
    const file = writeTempIfc('short-scan.ifc', INCOMPLETE_SCAN_SCHEDULE);
    const res = await runInProcess([file, '--json']);
    const got = JSON.parse(res.stdout) as ScheduleTasksJson;
    expect(got.hasSchedule).toBe(true);
    expect(got.tasks.map(t => t.expressId)).toEqual([22]);
    expect(got.diagnostics).toContainEqual(
      expect.objectContaining({ severity: 'warning', code: 'incomplete-scan' }),
    );
    expect(res.stderr).toContain('scan: dropped a record');
  }, 30_000);

  it('reads 4D schedules from oci:// references through the canonical loader', async () => {
    const registry = await startTestRegistry({ token: 'sched-test-token' });
    const prevToken = process.env.IFC_LITE_OCI_TOKEN;
    const prevUser = process.env.IFC_LITE_OCI_USERNAME;
    const prevPass = process.env.IFC_LITE_OCI_PASSWORD;
    process.env.IFC_LITE_OCI_TOKEN = 'sched-test-token';
    delete process.env.IFC_LITE_OCI_USERNAME;
    delete process.env.IFC_LITE_OCI_PASSWORD;
    try {
      registry.push('project/schedule', 'v1', [
        {
          bytes: Buffer.from(IFC4_SCHEDULE, 'utf8'),
          mediaType: 'application/x-step',
          title: 'schedule.ifc',
        },
      ]);
      const ref = `oci://${registry.host}/project/schedule:v1`;
      const res = await runInProcess([ref, '--json']);
      const got = JSON.parse(res.stdout) as ScheduleTasksJson;
      expect(got.file).toBe(ref);
      expect(got.hasSchedule).toBe(true);
      expect(got.summary.tasks).toBe(5);
      expect(got.summary.dependencies).toBe(2);
    } finally {
      if (prevToken === undefined) delete process.env.IFC_LITE_OCI_TOKEN;
      else process.env.IFC_LITE_OCI_TOKEN = prevToken;
      if (prevUser === undefined) delete process.env.IFC_LITE_OCI_USERNAME;
      else process.env.IFC_LITE_OCI_USERNAME = prevUser;
      if (prevPass === undefined) delete process.env.IFC_LITE_OCI_PASSWORD;
      else process.env.IFC_LITE_OCI_PASSWORD = prevPass;
      await registry.close();
    }
  }, 30_000);

  it.skipIf(!existsSync(REAL_4D_FIXTURE))('matches canonical extraction on real IFC4 4D fixture (pnpm fixtures if absent)', async () => {
    const store = await loadIfcFile(REAL_4D_FIXTURE);
    const canonical = extractScheduleOnDemand(store);

    const res = runCli('schedule', 'tasks', REAL_4D_FIXTURE, '--json');
    expect(res.status, res.stderr).toBe(0);
    const got = JSON.parse(res.stdout) as ScheduleTasksJson;

    expect(got.hasSchedule).toBe(true);
    expect(got.summary.workPlans).toBe(1);
    expect(got.summary.workSchedules).toBe(1);
    expect(got.summary.workCalendars).toBe(1);
    expect(got.summary.tasks).toBe(canonical.tasks.length);
    expect(got.summary.dependencies).toBe(canonical.sequences.length);
    expect(got.summary.tasksWithoutDates).toBe(0);

    const groundLevel = got.tasks.find(t => t.expressId === 598)!;
    expect(groundLevel.start).toBe('2010-09-20T08:00:00');
    expect(groundLevel.startSource).toBe('ScheduleStart');
    expect(groundLevel.finish).toBeNull();
    expect(groundLevel.finishSource).toBeNull();
    expect(groundLevel.taskTime?.earlyFinish).toBe('2010-09-24T16:00:00');

    const slabTask = got.tasks.find(t => t.expressId === 621)!;
    const canonicalSlab = canonical.tasks.find(t => t.expressId === 621)!;
    expect(slabTask.start).toBe('2010-09-20T08:00:00');
    expect(slabTask.startSource).toBe('EarlyStart');
    expect(slabTask.finish).toBe('2010-09-20T16:00:00');
    expect(slabTask.finishSource).toBe('EarlyFinish');
    expect(slabTask.assignedProductExpressIds).toEqual([...taskProductExpressIds(canonicalSlab)]);
    expect(slabTask.assignedProductGlobalIds).toEqual([...taskProductGlobalIds(canonicalSlab)]);

    const wall2 = got.tasks.find(t => t.expressId === 662)!;
    expect(wall2.predecessors.map(p => p.taskExpressId).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([621, 644]);
  }, 120_000);
});
