/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bridge schema — bim.schedule namespace methods.
 *
 * Reads IFC 4D / construction-sequence data (IfcTask, IfcRelSequence, IfcTaskTime,
 * IfcWorkSchedule, IfcWorkPlan, IfcWorkCalendar) from the active model. Reuses the `query`
 * permission since it's read-only metadata access — same trust level as
 * `bim.query.*`.
 *
 * Public shape uses IFC EXPRESS PascalCase per AGENTS.md §1 — direct
 * attribute names (`GlobalId`, `Name`, `ScheduleStart`, `PredefinedType`
 * …) map 1:1 to the source IFC. Derived navigation fields (parent /
 * children / assigned products) are also PascalCase for consistency.
 * Internal `ScheduleExtraction` structs stay camelCase; translation
 * happens at this boundary so SDK callers see the IFC-native shape
 * LLM-generated scripts will recognise.
 *
 * Both the emitted TypeScript return types (bim-globals.d.ts) and the
 * runtime key translator are DERIVED from a single schema below —
 * adding a field now requires exactly one edit to the schema table
 * instead of the prior four (type string + translator + internal
 * interface + often a test).
 */

import type { NamespaceSchema } from './bridge-schema.js';

// ─── Schema: one source of truth for field mapping + TS types ─────────

/**
 * One attribute of a schedule struct. `tsType` is the TypeScript type
 * as a string, with `?` on the key handled by `optional`. Enum values
 * come through as literal-union tsType (e.g. `"'WORKTIME' | 'ELAPSEDTIME'"`).
 */
interface FieldSpec {
  pascalKey: string;
  camelKey: string;
  tsType: string;
  optional: boolean;
}

function mk(pascal: string, camel: string, tsType: string, optional = true): FieldSpec {
  return { pascalKey: pascal, camelKey: camel, tsType, optional };
}

const TASK_TIME_FIELDS: FieldSpec[] = [
  mk('ScheduleStart',    'scheduleStart',    'string'),
  mk('ScheduleFinish',   'scheduleFinish',   'string'),
  mk('ScheduleDuration', 'scheduleDuration', 'string'),
  mk('ActualStart',      'actualStart',      'string'),
  mk('ActualFinish',     'actualFinish',     'string'),
  mk('ActualDuration',   'actualDuration',   'string'),
  mk('EarlyStart',       'earlyStart',       'string'),
  mk('EarlyFinish',      'earlyFinish',      'string'),
  mk('LateStart',        'lateStart',        'string'),
  mk('LateFinish',       'lateFinish',       'string'),
  mk('FreeFloat',        'freeFloat',        'string'),
  mk('TotalFloat',       'totalFloat',       'string'),
  mk('RemainingTime',    'remainingTime',    'string'),
  mk('StatusTime',       'statusTime',       'string'),
  mk('IsCritical',       'isCritical',       'boolean'),
  mk('Completion',       'completion',       'number'),
  mk('DurationType',     'durationType',     "'WORKTIME' | 'ELAPSEDTIME' | 'NOTDEFINED'"),
];

const TASK_FIELDS: FieldSpec[] = [
  mk('GlobalId',                    'globalId',                     'string', false),
  mk('ExpressId',                   'expressId',                    'number', false),
  mk('Name',                        'name',                         'string', false),
  mk('Description',                 'description',                  'string'),
  mk('ObjectType',                  'objectType',                   'string'),
  mk('Identification',              'identification',               'string'),
  mk('LongDescription',             'longDescription',              'string'),
  mk('Status',                      'status',                       'string'),
  mk('WorkMethod',                  'workMethod',                   'string'),
  mk('IsMilestone',                 'isMilestone',                  'boolean', false),
  mk('Priority',                    'priority',                     'number'),
  mk('PredefinedType',              'predefinedType',               'string'),
  mk('ParentTaskGlobalId',          'parentGlobalId',               'string'),
  mk('ChildTaskGlobalIds',          'childGlobalIds',               'string[]', false),
  mk('AssignedProductExpressIds',   'productExpressIds',            'number[]', false),
  mk('AssignedProductGlobalIds',    'productGlobalIds',             'string[]', false),
  mk('OutputProductExpressIds',     'outputProductExpressIds',      'number[]'),
  mk('OutputProductGlobalIds',      'outputProductGlobalIds',       'string[]'),
  mk('ControllingScheduleGlobalIds','controllingScheduleGlobalIds', 'string[]', false),
  mk('CalendarGlobalIds',           'calendarGlobalIds',            'string[]'),
  // TaskTime is a nested struct — handled by the schema-to-type helper below.
];

const WORK_SCHEDULE_FIELDS: FieldSpec[] = [
  mk('GlobalId',        'globalId',        'string', false),
  mk('ExpressId',       'expressId',       'number', false),
  mk('Name',            'name',            'string', false),
  mk('Description',     'description',     'string'),
  mk('Identification',  'identification',  'string'),
  mk('CreationDate',    'creationDate',    'string'),
  mk('StartTime',       'startTime',       'string'),
  mk('FinishTime',      'finishTime',      'string'),
  mk('Purpose',         'purpose',         'string'),
  mk('Duration',        'duration',        'string'),
  mk('PredefinedType',  'predefinedType',  'string'),
  mk('Kind',            'kind',            "'WorkSchedule' | 'WorkPlan'", false),
  mk('TaskGlobalIds',   'taskGlobalIds',   'string[]', false),
  mk('CalendarGlobalIds', 'calendarGlobalIds', 'string[]'),
];

const RECURRENCE_PATTERN_FIELDS: FieldSpec[] = [
  mk('RecurrenceType',   'recurrenceType',   'string'),
  mk('DayComponent',     'dayComponent',     'number[]', false),
  mk('WeekdayComponent', 'weekdayComponent', 'number[]', false),
  mk('MonthComponent',   'monthComponent',   'number[]', false),
  mk('Position',         'position',         'number'),
  mk('Interval',         'interval',         'number'),
  mk('Occurrences',      'occurrences',      'number'),
  mk('TimePeriods',      'timePeriods',      '{ Start: string; End: string }[]', false),
];

const WORK_TIME_FIELDS: FieldSpec[] = [
  mk('Name',                  'name',                  'string'),
  mk('DataOrigin',            'dataOrigin',            'string'),
  mk('UserDefinedDataOrigin', 'userDefinedDataOrigin', 'string'),
  mk('Start',                 'start',                 'string'),
  mk('Finish',                'finish',                'string'),
  // RecurrencePattern is a nested struct — handled by the builder below.
];

const WORK_CALENDAR_FIELDS: FieldSpec[] = [
  mk('GlobalId',       'globalId',       'string', false),
  mk('ExpressId',      'expressId',      'number', false),
  mk('Name',           'name',           'string', false),
  mk('Description',    'description',    'string'),
  mk('ObjectType',     'objectType',     'string'),
  mk('Identification', 'identification', 'string'),
  mk('PredefinedType', 'predefinedType', 'string'),
  // WorkingTimes / ExceptionTimes are nested struct arrays — see below.
];

const SEQUENCE_FIELDS: FieldSpec[] = [
  mk('RelatingProcessGlobalId', 'relatingTaskGlobalId', 'string', false),
  mk('RelatedProcessGlobalId',  'relatedTaskGlobalId',  'string', false),
  mk('SequenceType',            'sequenceType',
    "'START_START' | 'START_FINISH' | 'FINISH_START' | 'FINISH_FINISH' | 'USERDEFINED' | 'NOTDEFINED'", false),
  mk('UserDefinedSequenceType', 'userDefinedSequenceType', 'string'),
  mk('TimeLagSeconds',          'timeLagSeconds',           'number'),
  mk('TimeLagDuration',         'timeLagDuration',          'string'),
];

// ─── Schema → TS return-type string ────────────────────────────────────

function buildReturnType(fields: FieldSpec[], extra: string = ''): string {
  const parts = fields.map(f => `${f.pascalKey}${f.optional ? '?' : ''}: ${f.tsType}`);
  if (extra) parts.push(extra);
  return `{ ${parts.join('; ')} }`;
}

const TASK_TIME_RETURN = buildReturnType(TASK_TIME_FIELDS);
const TASK_RETURN      = buildReturnType(TASK_FIELDS, `TaskTime?: ${TASK_TIME_RETURN}`);
const WORK_SCHEDULE_RETURN = buildReturnType(WORK_SCHEDULE_FIELDS);
const SEQUENCE_RETURN  = buildReturnType(SEQUENCE_FIELDS);
const RECURRENCE_PATTERN_RETURN = buildReturnType(RECURRENCE_PATTERN_FIELDS);
const WORK_TIME_RETURN = buildReturnType(
  WORK_TIME_FIELDS,
  `RecurrencePattern?: ${RECURRENCE_PATTERN_RETURN}`,
);
const WORK_CALENDAR_RETURN = buildReturnType(
  WORK_CALENDAR_FIELDS,
  `WorkingTimes: Array<${WORK_TIME_RETURN}>; ExceptionTimes: Array<${WORK_TIME_RETURN}>`,
);

const DATA_RETURN =
  `{ HasSchedule: boolean;`
  + ` WorkSchedules: Array<${WORK_SCHEDULE_RETURN}>;`
  + ` Tasks: Array<${TASK_RETURN}>;`
  + ` Sequences: Array<${SEQUENCE_RETURN}>;`
  + ` WorkCalendars: Array<${WORK_CALENDAR_RETURN}> }`;

// ─── Schema → runtime translator ──────────────────────────────────────

/**
 * Walk `fields` and produce a new object with PascalCase keys reading
 * from the source's camelCase keys. Any field whose source value is
 * `undefined` is kept as `undefined` (not omitted) so shape checks
 * remain stable across optional-field presence.
 */
interface TaskInput { taskTime?: object | null }
interface RecurrenceInput { timePeriods?: ReadonlyArray<{ start?: unknown; end?: unknown }> }
interface WorkTimeInput { recurrencePattern?: RecurrenceInput | null }
interface WorkCalendarInput {
  workingTimes?: readonly WorkTimeInput[];
  exceptionTimes?: readonly WorkTimeInput[];
}
interface ScheduleDataInput {
  hasSchedule?: unknown;
  workSchedules?: readonly object[];
  tasks?: readonly TaskInput[];
  sequences?: readonly object[];
  workCalendars?: readonly WorkCalendarInput[];
}

function translateByFields(source: object, fields: FieldSpec[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of fields) out[f.pascalKey] = Reflect.get(source, f.camelKey);
  return out;
}

function translateTaskTime(tt: object | null | undefined): Record<string, unknown> | undefined {
  if (!tt) return undefined;
  return translateByFields(tt, TASK_TIME_FIELDS);
}

function translateTask(t: TaskInput): Record<string, unknown> {
  return { ...translateByFields(t, TASK_FIELDS), TaskTime: translateTaskTime(t.taskTime) };
}

function translateWorkSchedule(w: object): Record<string, unknown> {
  return translateByFields(w, WORK_SCHEDULE_FIELDS);
}

function translateSequence(s: object): Record<string, unknown> {
  return translateByFields(s, SEQUENCE_FIELDS);
}

function translateRecurrencePattern(p: RecurrenceInput | null | undefined): Record<string, unknown> | undefined {
  if (!p) return undefined;
  return {
    ...translateByFields(p, RECURRENCE_PATTERN_FIELDS),
    // TimePeriods is the one nested field whose ELEMENTS need re-keying too
    // (start/end -> Start/End), so it can't ride on `translateByFields`.
    TimePeriods: (p.timePeriods ?? []).map(tp => ({ Start: tp.start, End: tp.end })),
  };
}

function translateWorkTime(wt: WorkTimeInput): Record<string, unknown> {
  return {
    ...translateByFields(wt, WORK_TIME_FIELDS),
    RecurrencePattern: translateRecurrencePattern(wt.recurrencePattern),
  };
}

function translateWorkCalendar(c: WorkCalendarInput): Record<string, unknown> {
  return {
    ...translateByFields(c, WORK_CALENDAR_FIELDS),
    WorkingTimes: (c.workingTimes ?? []).map(translateWorkTime),
    ExceptionTimes: (c.exceptionTimes ?? []).map(translateWorkTime),
  };
}

function translateData(d: ScheduleDataInput): Record<string, unknown> {
  return {
    HasSchedule: d.hasSchedule,
    WorkSchedules: (d.workSchedules ?? []).map(translateWorkSchedule),
    Tasks: (d.tasks ?? []).map(translateTask),
    Sequences: (d.sequences ?? []).map(translateSequence),
    WorkCalendars: (d.workCalendars ?? []).map(translateWorkCalendar),
  };
}

// Exposed for tests — lets us assert TS return shape stays byte-identical
// when we refactor the schema-to-type builder.
export const __schedule_schema_testing = {
  TASK_TIME_FIELDS,
  TASK_FIELDS,
  WORK_SCHEDULE_FIELDS,
  SEQUENCE_FIELDS,
  WORK_CALENDAR_FIELDS,
  WORK_TIME_FIELDS,
  RECURRENCE_PATTERN_FIELDS,
  TASK_TIME_RETURN,
  TASK_RETURN,
  WORK_SCHEDULE_RETURN,
  SEQUENCE_RETURN,
  WORK_CALENDAR_RETURN,
  WORK_TIME_RETURN,
  RECURRENCE_PATTERN_RETURN,
  DATA_RETURN,
  translateTask,
  translateTaskTime,
  translateWorkSchedule,
  translateSequence,
  translateWorkCalendar,
  translateWorkTime,
  translateRecurrencePattern,
  translateData,
};

export function buildScheduleNamespace(): NamespaceSchema {
  return {
    name: 'schedule',
    doc: '4D / IFC construction schedule reader (IfcTask, IfcWorkSchedule, IfcRelSequence, IfcWorkCalendar)',
    permission: 'query',
    methods: [
      {
        name: 'data',
        doc: 'Full schedule extraction — tasks, dependencies, work schedules, and work calendars.',
        args: ['string'],
        paramNames: ['modelId'],
        tsParamTypes: ['string | undefined'],
        tsReturn: DATA_RETURN,
        call: (sdk, args) => translateData(sdk.schedule.data(args[0] as string | undefined)),
        returns: 'value',
        llmSemantics: {
          taskTags: ['inspect'],
          useWhen: 'Inspect the full 4D schedule graph — tasks with their dates, dependencies, and products they control. Omit modelId to read the active model.',
        },
      },
      {
        name: 'tasks',
        doc: 'All IfcTask entities with their times and assigned products.',
        args: ['string'],
        paramNames: ['modelId'],
        tsParamTypes: ['string | undefined'],
        tsReturn: `Array<${TASK_RETURN}>`,
        call: (sdk, args) => (sdk.schedule.tasks(args[0] as string | undefined) ?? []).map(translateTask),
        returns: 'value',
        llmSemantics: {
          taskTags: ['inspect'],
          useWhen: 'Get a flat list of tasks to inspect names, dates, and the products each task constructs/installs.',
        },
      },
      {
        name: 'workSchedules',
        doc: 'All IfcWorkSchedule and IfcWorkPlan containers.',
        args: ['string'],
        paramNames: ['modelId'],
        tsParamTypes: ['string | undefined'],
        tsReturn: `Array<${WORK_SCHEDULE_RETURN}>`,
        call: (sdk, args) => (sdk.schedule.workSchedules(args[0] as string | undefined) ?? []).map(translateWorkSchedule),
        returns: 'value',
        llmSemantics: {
          taskTags: ['inspect'],
          useWhen: 'List all work schedules / work plans in the model.',
        },
      },
      {
        name: 'sequences',
        doc: 'All IfcRelSequence dependency edges (FS/SS/FF/SF, with optional IfcLagTime).',
        args: ['string'],
        paramNames: ['modelId'],
        tsParamTypes: ['string | undefined'],
        tsReturn: `Array<${SEQUENCE_RETURN}>`,
        call: (sdk, args) => (sdk.schedule.sequences(args[0] as string | undefined) ?? []).map(translateSequence),
        returns: 'value',
        llmSemantics: {
          taskTags: ['inspect'],
          useWhen: 'List task dependency edges to understand sequencing or detect missing links.',
        },
      },
    ],
  };
}
