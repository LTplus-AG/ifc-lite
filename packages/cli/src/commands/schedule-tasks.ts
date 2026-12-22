/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ifc-lite schedule tasks <file.ifc> [--json] [--format table|json|csv]`
 *
 * Read-only IFC 4D construction schedule report built directly from the
 * canonical `@ifc-lite/parser` schedule extraction (`extractScheduleOnDemand`).
 */

import {
  extractScheduleOnDemand,
  taskProductExpressIds,
  taskProductGlobalIds,
  type ScheduleExtraction,
  type ScheduleSequenceInfo,
  type ScheduleTaskInfo,
  type ScheduleTaskTimeInfo,
  type SequenceTypeEnum,
  type WorkCalendarInfo,
  type WorkScheduleInfo,
} from '@ifc-lite/parser';
import { loadIfcFile, scanCompletenessWarnings } from '../loader.js';
import { logger } from '../logger.js';
import { fatal, isBlank, printJson, splitInlineValues } from '../output.js';
import { formatScheduleTasksCsv, formatScheduleTasksTable } from './schedule-tasks-format.js';

const USAGE = 'Usage: ifc-lite schedule tasks <file.ifc> [--json] [--format table|json|csv]';

type ScheduleTasksFormat = 'table' | 'json' | 'csv';
const FORMATS = new Set<ScheduleTasksFormat>(['table', 'json', 'csv']);

export type TaskStartSource = 'ScheduleStart' | 'ActualStart' | 'EarlyStart' | 'LateStart';
export type TaskFinishSource = 'ScheduleFinish' | 'ActualFinish' | 'EarlyFinish' | 'LateFinish';
export type TaskReferenceUnresolvedReason = 'missing' | 'ambiguous';

export interface ScheduleTaskDependencyRef {
  sequenceGlobalId: string;
  taskExpressId: number | null;
  taskGlobalId: string;
  taskName: string;
  unresolvedReason?: TaskReferenceUnresolvedReason;
  sequenceType: SequenceTypeEnum;
  userDefinedSequenceType?: string;
  timeLagDuration?: string;
  timeLagSeconds?: number;
}

export interface ScheduleTaskReportRow
  extends Omit<ScheduleTaskInfo, 'calendarGlobalIds' | 'outputProductExpressIds' | 'outputProductGlobalIds'> {
  start: string | null;
  startSource: TaskStartSource | null;
  finish: string | null;
  finishSource: TaskFinishSource | null;
  duration: string | null;
  calendarGlobalIds: string[];
  outputProductExpressIds: number[];
  outputProductGlobalIds: string[];
  assignedProductExpressIds: number[];
  assignedProductGlobalIds: string[];
  predecessors: ScheduleTaskDependencyRef[];
  successors: ScheduleTaskDependencyRef[];
}

export interface ScheduleDependencyReportRow {
  globalId: string;
  relatingTaskExpressId: number | null;
  relatingTaskGlobalId: string;
  relatingTaskName: string;
  relatingTaskUnresolvedReason?: TaskReferenceUnresolvedReason;
  relatedTaskExpressId: number | null;
  relatedTaskGlobalId: string;
  relatedTaskName: string;
  relatedTaskUnresolvedReason?: TaskReferenceUnresolvedReason;
  sequenceType: SequenceTypeEnum;
  userDefinedSequenceType?: string;
  timeLagDuration?: string;
  timeLagSeconds?: number;
}

export interface ScheduleReportDiagnostic {
  severity: 'warning' | 'info';
  code: 'incomplete-scan' | 'ifc2x3-partial-schedule' | 'tasks-missing-dates' | 'unresolved-task-reference';
  message: string;
}

export interface ScheduleTasksSummary {
  workPlans: number;
  workSchedules: number;
  workCalendars: number;
  tasks: number;
  milestones: number;
  tasksWithDates: number;
  tasksWithoutDates: number;
  dependencies: number;
}

export interface ScheduleTasksReport {
  file: string;
  schema: string;
  hasSchedule: boolean;
  summary: ScheduleTasksSummary;
  workSchedules: WorkScheduleInfo[];
  workCalendars: WorkCalendarInfo[];
  tasks: ScheduleTaskReportRow[];
  dependencies: ScheduleDependencyReportRow[];
  diagnostics: ScheduleReportDiagnostic[];
}

interface ResolvedEndpoint {
  task?: ScheduleTaskInfo;
  unresolvedReason?: TaskReferenceUnresolvedReason;
}

function setFormat(current: ScheduleTasksFormat | undefined, next: ScheduleTasksFormat): ScheduleTasksFormat {
  if (current !== undefined && current !== next) {
    fatal(`Conflicting output format flags (${current} vs ${next}). Use either --json or --format.`);
  }
  return next;
}

function parseScheduleTasksArgs(rawArgs: readonly string[]): { filePath: string; format: ScheduleTasksFormat } {
  const args = splitInlineValues(rawArgs, ['--format']);
  let explicitFormat: ScheduleTasksFormat | undefined;
  const files: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      files.push(...args.slice(i + 1));
      break;
    }
    if (arg === '--json') {
      explicitFormat = setFormat(explicitFormat, 'json');
      continue;
    }
    if (arg === '--format') {
      const value = args[i + 1];
      if (value === undefined) fatal(`--format requires a value.\n${USAGE}`);
      i++;
      const normalized = value.toLowerCase() as ScheduleTasksFormat;
      if (!FORMATS.has(normalized)) fatal(`Invalid --format "${value}". Expected: table, json, csv`);
      explicitFormat = setFormat(explicitFormat, normalized);
      continue;
    }
    if (arg.startsWith('-')) fatal(`Unknown option for schedule tasks: ${arg}\n${USAGE}`);
    files.push(arg);
  }

  if (files.length !== 1 || !files[0].trim()) fatal(USAGE);
  return { filePath: files[0], format: explicitFormat ?? 'table' };
}

function nonBlank(value: string | undefined): string | null {
  return value !== undefined && !isBlank(value) ? value : null;
}

/**
 * Resolve effective start/finish/duration within one coherent `IfcTaskTime`
 * family (`Schedule` -> `Actual` -> `Early` -> `Late`) so planned/actual dates
 * never mix with CPM early/late endpoints and durations never fabricate dates.
 */
function resolveTaskTiming(taskTime: ScheduleTaskTimeInfo | undefined): {
  start: string | null;
  startSource: TaskStartSource | null;
  finish: string | null;
  finishSource: TaskFinishSource | null;
  duration: string | null;
} {
  if (!taskTime) {
    return { start: null, startSource: null, finish: null, finishSource: null, duration: null };
  }
  const scheduleDuration = nonBlank(taskTime.scheduleDuration);
  const actualDuration = nonBlank(taskTime.actualDuration);
  const families: ReadonlyArray<[string | null, TaskStartSource, string | null, TaskFinishSource, boolean]> = [
    [nonBlank(taskTime.scheduleStart), 'ScheduleStart', nonBlank(taskTime.scheduleFinish), 'ScheduleFinish', false],
    [nonBlank(taskTime.actualStart), 'ActualStart', nonBlank(taskTime.actualFinish), 'ActualFinish', true],
    [nonBlank(taskTime.earlyStart), 'EarlyStart', nonBlank(taskTime.earlyFinish), 'EarlyFinish', false],
    [nonBlank(taskTime.lateStart), 'LateStart', nonBlank(taskTime.lateFinish), 'LateFinish', false],
  ];

  for (const [start, startSource, finish, finishSource, preferActual] of families) {
    if (start !== null || finish !== null) {
      return {
        start,
        startSource: start !== null ? startSource : null,
        finish,
        finishSource: finish !== null ? finishSource : null,
        duration: preferActual ? (actualDuration ?? scheduleDuration) : (scheduleDuration ?? actualDuration),
      };
    }
  }
  return { start: null, startSource: null, finish: null, finishSource: null, duration: scheduleDuration ?? actualDuration };
}

function buildDependencyRef(
  seq: ScheduleSequenceInfo,
  target: ResolvedEndpoint,
  targetGlobalId: string,
  optionalFields: Pick<ScheduleTaskDependencyRef, 'userDefinedSequenceType' | 'timeLagDuration' | 'timeLagSeconds'>,
): ScheduleTaskDependencyRef {
  return {
    sequenceGlobalId: seq.globalId,
    taskExpressId: target.task?.expressId ?? null,
    taskGlobalId: targetGlobalId,
    taskName: target.task?.name ?? '',
    ...(target.unresolvedReason ? { unresolvedReason: target.unresolvedReason } : {}),
    sequenceType: seq.sequenceType,
    ...optionalFields,
  };
}

function buildScheduleTasksReport(
  filePath: string,
  schema: string,
  extraction: ScheduleExtraction,
  scanWarnings: readonly string[],
): ScheduleTasksReport {
  // Sequence endpoints use GlobalId; missing or duplicate IDs stay unresolved.
  const taskByGlobalId = new Map<string, ScheduleTaskInfo>();
  const ambiguousGlobalIds = new Set<string>();
  for (const task of extraction.tasks) {
    if (isBlank(task.globalId) || ambiguousGlobalIds.has(task.globalId)) continue;
    if (taskByGlobalId.has(task.globalId)) {
      taskByGlobalId.delete(task.globalId);
      ambiguousGlobalIds.add(task.globalId);
    } else {
      taskByGlobalId.set(task.globalId, task);
    }
  }
  const resolveEndpoint = (globalId: string): ResolvedEndpoint => {
    if (isBlank(globalId)) return { unresolvedReason: 'missing' };
    if (ambiguousGlobalIds.has(globalId)) return { unresolvedReason: 'ambiguous' };
    const task = taskByGlobalId.get(globalId);
    return task ? { task } : { unresolvedReason: 'missing' };
  };

  let unresolvedDeps = 0;
  let missingDeps = 0;
  let ambiguousDeps = 0;
  const predecessorsByExpressId = new Map<number, ScheduleTaskDependencyRef[]>();
  const successorsByExpressId = new Map<number, ScheduleTaskDependencyRef[]>();
  const dependencies: ScheduleDependencyReportRow[] = [];

  const pushRef = (map: Map<number, ScheduleTaskDependencyRef[]>, ownerId: number, ref: ScheduleTaskDependencyRef) => {
    const list = map.get(ownerId);
    if (list) list.push(ref);
    else map.set(ownerId, [ref]);
  };

  for (const seq of extraction.sequences) {
    const relating = resolveEndpoint(seq.relatingTaskGlobalId);
    const related = resolveEndpoint(seq.relatedTaskGlobalId);
    if (!relating.task || !related.task) {
      unresolvedDeps++;
      if (relating.unresolvedReason === 'ambiguous' || related.unresolvedReason === 'ambiguous') ambiguousDeps++;
      if (relating.unresolvedReason === 'missing' || related.unresolvedReason === 'missing') missingDeps++;
    }
    const optionalFields = {
      ...(seq.userDefinedSequenceType !== undefined ? { userDefinedSequenceType: seq.userDefinedSequenceType } : {}),
      ...(seq.timeLagDuration !== undefined ? { timeLagDuration: seq.timeLagDuration } : {}),
      ...(seq.timeLagSeconds !== undefined ? { timeLagSeconds: seq.timeLagSeconds } : {}),
    };

    dependencies.push({
      globalId: seq.globalId,
      relatingTaskExpressId: relating.task?.expressId ?? null,
      relatingTaskGlobalId: seq.relatingTaskGlobalId,
      relatingTaskName: relating.task?.name ?? '',
      ...(relating.unresolvedReason ? { relatingTaskUnresolvedReason: relating.unresolvedReason } : {}),
      relatedTaskExpressId: related.task?.expressId ?? null,
      relatedTaskGlobalId: seq.relatedTaskGlobalId,
      relatedTaskName: related.task?.name ?? '',
      ...(related.unresolvedReason ? { relatedTaskUnresolvedReason: related.unresolvedReason } : {}),
      sequenceType: seq.sequenceType,
      ...optionalFields,
    });

    if (related.task) {
      pushRef(predecessorsByExpressId, related.task.expressId, buildDependencyRef(seq, relating, seq.relatingTaskGlobalId, optionalFields));
    }
    if (relating.task) {
      pushRef(successorsByExpressId, relating.task.expressId, buildDependencyRef(seq, related, seq.relatedTaskGlobalId, optionalFields));
    }
  }

  let milestones = 0;
  let tasksWithDates = 0;
  const tasks: ScheduleTaskReportRow[] = extraction.tasks.map((task) => {
    const timing = resolveTaskTiming(task.taskTime);
    if (task.isMilestone) milestones++;
    if (timing.start !== null || timing.finish !== null) tasksWithDates++;

    return {
      ...task,
      ...timing,
      childGlobalIds: [...task.childGlobalIds],
      controllingScheduleGlobalIds: [...task.controllingScheduleGlobalIds],
      calendarGlobalIds: [...(task.calendarGlobalIds ?? [])],
      productExpressIds: [...task.productExpressIds],
      productGlobalIds: [...task.productGlobalIds],
      outputProductExpressIds: [...(task.outputProductExpressIds ?? [])],
      outputProductGlobalIds: [...(task.outputProductGlobalIds ?? [])],
      assignedProductExpressIds: [...taskProductExpressIds(task)],
      assignedProductGlobalIds: [...taskProductGlobalIds(task)],
      predecessors: predecessorsByExpressId.get(task.expressId) ?? [],
      successors: successorsByExpressId.get(task.expressId) ?? [],
    };
  });

  const tasksWithoutDates = tasks.length - tasksWithDates;
  const workCalendars = extraction.workCalendars ?? [];
  const workPlans = extraction.workSchedules.filter(ws => ws.kind === 'WorkPlan').length;
  const workSchedulesCount = extraction.workSchedules.filter(ws => ws.kind === 'WorkSchedule').length;

  const diagnostics: ScheduleReportDiagnostic[] = [];
  if (unresolvedDeps > 0) {
    const noun = unresolvedDeps === 1 ? 'dependency has' : 'dependencies have';
    const cause = ambiguousDeps > 0 && missingDeps > 0
      ? 'missing or ambiguous task GlobalIds'
      : ambiguousDeps > 0 ? 'ambiguous task GlobalIds' : 'missing task GlobalIds';
    diagnostics.push({
      severity: 'warning',
      code: 'unresolved-task-reference',
      message: `${unresolvedDeps} ${noun} ${cause}. Affected task references are unresolved.`,
    });
  }
  for (const warning of scanWarnings) {
    diagnostics.push({ severity: 'warning', code: 'incomplete-scan', message: warning });
  }
  if (schema === 'IFC2X3' && extraction.hasSchedule) {
    diagnostics.push({
      severity: 'warning',
      code: 'ifc2x3-partial-schedule',
      message: 'IFC2X3 schedule extraction omits IfcScheduleTimeControl dates, IfcWorkControl date/duration fields, and IfcWorkCalendar entities; task metadata, work schedule names, product links, and sequence edges are still reported.',
    });
  }
  if (tasks.length > 0 && tasksWithoutDates > 0) {
    diagnostics.push({
      severity: 'info',
      code: 'tasks-missing-dates',
      message: `${tasksWithoutDates} of ${tasks.length} task(s) have no start or finish timestamp.`,
    });
  }

  return {
    file: filePath,
    schema,
    hasSchedule: extraction.hasSchedule,
    summary: {
      workPlans,
      workSchedules: workSchedulesCount,
      workCalendars: workCalendars.length,
      tasks: tasks.length,
      milestones,
      tasksWithDates,
      tasksWithoutDates,
      dependencies: dependencies.length,
    },
    workSchedules: extraction.workSchedules,
    workCalendars,
    tasks,
    dependencies,
    diagnostics,
  };
}

export async function scheduleTasksCommand(args: string[]): Promise<void> {
  const { filePath, format } = parseScheduleTasksArgs(args);
  const store = await loadIfcFile(filePath);
  const extraction = extractScheduleOnDemand(store);
  const scanWarnings = scanCompletenessWarnings(store);
  const report = buildScheduleTasksReport(filePath, store.schemaVersion, extraction, scanWarnings);

  // `incomplete-scan` warnings were already logged by `loadIfcFile`; emit any
  // schedule-specific warnings on stderr while keeping stdout pure for payloads.
  for (const diag of report.diagnostics) {
    if (diag.severity === 'warning' && diag.code !== 'incomplete-scan') {
      logger.warn(`Warning: ${filePath}: ${diag.message}`);
    }
  }

  if (format === 'json') {
    printJson(report);
    return;
  }
  if (format === 'csv') {
    process.stdout.write(formatScheduleTasksCsv(report));
    return;
  }
  process.stdout.write(formatScheduleTasksTable(report) + '\n');
}
