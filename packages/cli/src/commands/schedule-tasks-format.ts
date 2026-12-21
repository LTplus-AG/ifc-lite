/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Table and RFC-4180 CSV renderers for `ifc-lite schedule tasks`.
 */

import { tableToCsv, type TableColumn } from '@ifc-lite/export';
import type { SequenceTypeEnum } from '@ifc-lite/parser';
import { firstNonBlank, formatCount, formatTable } from '../output.js';
import type {
  ScheduleTaskDependencyRef,
  ScheduleTasksReport,
  TaskReferenceUnresolvedReason,
} from './schedule-tasks.js';

interface ScheduleTaskCsvRow {
  ExpressId: number;
  GlobalId: string;
  Identification: string | null;
  Name: string;
  IsMilestone: boolean;
  Start: string | null;
  StartSource: string | null;
  Finish: string | null;
  FinishSource: string | null;
  Duration: string | null;
  IsCritical: boolean | null;
  TotalFloat: string | null;
  FreeFloat: string | null;
  ParentGlobalId: string | null;
  WorkSchedules: string;
  Predecessors: string;
  Successors: string;
  ProductExpressIds: string;
}

const CSV_COLUMNS: readonly TableColumn<ScheduleTaskCsvRow>[] = [
  'ExpressId',
  'GlobalId',
  'Identification',
  'Name',
  'IsMilestone',
  'Start',
  'StartSource',
  'Finish',
  'FinishSource',
  'Duration',
  'IsCritical',
  'TotalFloat',
  'FreeFloat',
  'ParentGlobalId',
  'WorkSchedules',
  'Predecessors',
  'Successors',
  'ProductExpressIds',
];

function sanitizeTableCell(value: string): string {
  return value.replace(/[\r\n]+/g, ' ');
}

function sequenceShortCode(type: SequenceTypeEnum, userDefined?: string): string {
  switch (type) {
    case 'FINISH_START': return 'FS';
    case 'START_START': return 'SS';
    case 'FINISH_FINISH': return 'FF';
    case 'START_FINISH': return 'SF';
    case 'USERDEFINED': return firstNonBlank(userDefined) ?? 'USERDEFINED';
    default: return type;
  }
}

function formatDependencyShort(dep: ScheduleTaskDependencyRef): string {
  const baseRef = dep.taskExpressId !== null
    ? `#${dep.taskExpressId}`
    : (firstNonBlank(dep.taskGlobalId, dep.taskName) ?? '?');
  const ref = dep.taskExpressId === null && dep.unresolvedReason
    ? `${baseRef} [${dep.unresolvedReason}]`
    : baseRef;
  const typeCode = sequenceShortCode(dep.sequenceType, dep.userDefinedSequenceType);
  const rawLag = dep.timeLagDuration?.trim();
  const lag = rawLag
    ? (rawLag.startsWith('+') || rawLag.startsWith('-') ? rawLag : `+${rawLag}`)
    : '';
  return sanitizeTableCell(`${ref} (${typeCode}${lag})`);
}

function formatDependencyCsvToken(dep: ScheduleTaskDependencyRef): string {
  const ref = dep.taskExpressId !== null
    ? `#${dep.taskExpressId}`
    : (firstNonBlank(dep.taskGlobalId, dep.taskName) ?? '?');
  const userDefined = firstNonBlank(dep.userDefinedSequenceType);
  const type = dep.sequenceType === 'USERDEFINED' && userDefined
    ? `USERDEFINED(${userDefined})`
    : dep.sequenceType;
  const rawLag = dep.timeLagDuration?.trim();
  return rawLag ? `${ref}:${type}:${rawLag}` : `${ref}:${type}`;
}

function formatTaskLabel(
  expressId: number | null,
  name: string,
  globalId: string,
  unresolvedReason?: TaskReferenceUnresolvedReason,
): string {
  const idPart = expressId !== null ? `#${expressId}` : (firstNonBlank(globalId) ?? '?');
  const cleanName = firstNonBlank(name);
  const label = cleanName ? `${idPart} ${cleanName}` : idPart;
  return sanitizeTableCell(
    expressId === null && unresolvedReason ? `${label} [${unresolvedReason}]` : label,
  );
}

export function formatScheduleTasksCsv(report: ScheduleTasksReport): string {
  const rows: ScheduleTaskCsvRow[] = report.tasks.map((task) => ({
    ExpressId: task.expressId,
    GlobalId: task.globalId,
    Identification: task.identification ?? null,
    Name: task.name,
    IsMilestone: task.isMilestone,
    Start: task.start,
    StartSource: task.startSource,
    Finish: task.finish,
    FinishSource: task.finishSource,
    Duration: task.duration,
    IsCritical: task.taskTime?.isCritical ?? null,
    TotalFloat: task.taskTime?.totalFloat ?? null,
    FreeFloat: task.taskTime?.freeFloat ?? null,
    ParentGlobalId: task.parentGlobalId ?? null,
    WorkSchedules: task.controllingScheduleGlobalIds.join('; '),
    Predecessors: task.predecessors.map(formatDependencyCsvToken).join('; '),
    Successors: task.successors.map(formatDependencyCsvToken).join('; '),
    ProductExpressIds: task.assignedProductExpressIds.map(id => `#${id}`).join('; '),
  }));
  return tableToCsv(CSV_COLUMNS, rows);
}

export function formatScheduleTasksTable(report: ScheduleTasksReport): string {
  const lines: string[] = [
    '',
    `  File:           ${report.file}`,
    `  Schema:         ${report.schema}`,
    `  Work plans:     ${formatCount(report.summary.workPlans)}`,
    `  Work schedules: ${formatCount(report.summary.workSchedules)}`,
    `  Work calendars: ${formatCount(report.summary.workCalendars)}`,
    `  Tasks:          ${formatCount(report.summary.tasks)} (${formatCount(report.summary.tasksWithDates)} with dates, ${formatCount(report.summary.milestones)} milestone${report.summary.milestones === 1 ? '' : 's'})`,
    `  Dependencies:   ${formatCount(report.summary.dependencies)}`,
  ];

  if (!report.hasSchedule) {
    lines.push('', '  No IFC 4D schedule entities found (IfcWorkPlan, IfcWorkSchedule, IfcTask, IfcRelSequence, IfcWorkCalendar).', '');
    return lines.join('\n');
  }

  const indent = (table: string) => table.split('\n').map(row => `    ${row}`).join('\n');

  if (report.workSchedules.length > 0) {
    lines.push('', '  Work schedules:');
    lines.push(indent(formatTable(
      ['ID', 'Kind', 'Name', 'Type', 'Start', 'Finish', 'Tasks'],
      report.workSchedules.map(ws => [
        `#${ws.expressId}`,
        ws.kind,
        sanitizeTableCell(firstNonBlank(ws.name) ?? '(unnamed)'),
        sanitizeTableCell(firstNonBlank(ws.predefinedType) ?? '-'),
        sanitizeTableCell(firstNonBlank(ws.startTime) ?? '-'),
        sanitizeTableCell(firstNonBlank(ws.finishTime) ?? '-'),
        formatCount(ws.taskGlobalIds.length),
      ]),
    )));
  }

  if (report.workCalendars.length > 0) {
    lines.push('', '  Work calendars:');
    lines.push(indent(formatTable(
      ['ID', 'Name', 'Type', 'Working times', 'Exceptions'],
      report.workCalendars.map(cal => [
        `#${cal.expressId}`,
        sanitizeTableCell(firstNonBlank(cal.name) ?? '(unnamed)'),
        sanitizeTableCell(firstNonBlank(cal.predefinedType) ?? '-'),
        formatCount(cal.workingTimes.length),
        formatCount(cal.exceptionTimes.length),
      ]),
    )));
  }

  if (report.tasks.length > 0) {
    lines.push('', '  Tasks:');
    lines.push(indent(formatTable(
      ['ID', 'Ident', 'Name', 'Start', 'Finish', 'Duration', 'Predecessors', 'Products'],
      report.tasks.map(task => [
        `#${task.expressId}`,
        sanitizeTableCell(firstNonBlank(task.identification) ?? '-'),
        sanitizeTableCell(firstNonBlank(task.name) ?? '(unnamed)'),
        sanitizeTableCell(firstNonBlank(task.start) ?? '-'),
        sanitizeTableCell(firstNonBlank(task.finish) ?? '-'),
        sanitizeTableCell(firstNonBlank(task.duration) ?? '-'),
        task.predecessors.length > 0 ? task.predecessors.map(formatDependencyShort).join(', ') : '-',
        formatCount(task.assignedProductExpressIds.length),
      ]),
    )));
  }

  if (report.dependencies.length > 0) {
    lines.push('', '  Dependencies:');
    lines.push(indent(formatTable(
      ['From', 'To', 'Type', 'Lag'],
      report.dependencies.map(dep => {
        const userDefined = firstNonBlank(dep.userDefinedSequenceType);
        return [
          formatTaskLabel(dep.relatingTaskExpressId, dep.relatingTaskName, dep.relatingTaskGlobalId, dep.relatingTaskUnresolvedReason),
          formatTaskLabel(dep.relatedTaskExpressId, dep.relatedTaskName, dep.relatedTaskGlobalId, dep.relatedTaskUnresolvedReason),
          sanitizeTableCell(
            dep.sequenceType === 'USERDEFINED' && userDefined
              ? `USERDEFINED (${userDefined})`
              : dep.sequenceType,
          ),
          sanitizeTableCell(firstNonBlank(dep.timeLagDuration) ?? '-'),
        ];
      }),
    )));
  }

  lines.push('');
  return lines.join('\n');
}
