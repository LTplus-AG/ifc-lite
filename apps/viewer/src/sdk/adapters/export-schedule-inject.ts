/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { serializeScheduleToStep, type IfcDataStore, type ScheduleExtraction } from '@ifc-lite/parser';
import { toast } from '@/components/ui/toast-store';
import { resolve as translate } from '@/i18n/registry';
import { MAX_EXPRESS_ID } from './export-schedule-step-resync.js';
import { hasRecordOf, type ExportView } from './schedule-refusal.js';
import { scheduleSourceIds, stripScheduleEntities } from './export-schedule-strip.js';

/**
 * Splice an in-memory `ScheduleExtraction` into a STEP file's DATA section.
 *
 * Three cases:
 *   1. Schedule is purely parsed and untouched — leave the STEP alone.
 *   2. Schedule has generated-only tail (pre-existing behaviour) — append
 *      the generated tasks + sequences + schedules just before ENDSEC.
 *   3. Schedule has been *edited* (rename / reschedule / reassign / delete
 *      on ANY task, generated or parsed) — strip EVERY schedule entity
 *      from the STEP body and re-emit the whole `scheduleData` fresh.
 *      Dependent entities (`IfcTaskTime`, `IfcLagTime`, `IfcRel*`) cascade
 *      cleanly on deletion because we serialize the whole block at once.
 *
 * We also use the source model's existing IfcOwnerHistory (when present)
 * for the inserted entities so they share ownership metadata.
 */
export interface InjectScheduleOptions {
  /**
   * When true, the caller has edited the in-memory schedule — enter
   * rewrite mode (case 3 above). The flag is the scheduleSlice's
   * `scheduleIsEdited` value; threading it here keeps injection logic
   * free of store knowledge.
   */
  scheduleIsEdited?: boolean;
}

/** `source` and `view` are the model the schedule belongs to; without them an edit always counts. */
export function hasScheduleChanges(schedule: ScheduleExtraction | null, edited: boolean, source?: Pick<IfcDataStore, 'entityIndex'> | null, view?: ExportView): boolean {
  // Without tasks an edit can only have deleted some: those of the model, or new ones that it never had.
  if (edited && source && !schedule?.tasks.length) return hasRecordOf(['IFCTASK'], source, view);
  return edited || schedule?.tasks.some((task) => !task.expressId || task.expressId <= 0) === true;
}

export function injectScheduleIntoStep(
  stepContent: string,
  scheduleData: ScheduleExtraction | null,
  ifcDataStore: IfcDataStore,
  options?: InjectScheduleOptions,
): string {
  if (!scheduleData || scheduleData.tasks.length === 0) {
    // No schedule in memory. If the caller flagged "edited", the user
    // deleted every task in what used to be a parsed schedule — we
    // still want to strip the stale entities from the STEP.
    if (options?.scheduleIsEdited) {
      return stripScheduleEntities(stepContent);
    }
    return stepContent;
  }

  const edited = options?.scheduleIsEdited === true;
  if (!hasScheduleChanges(scheduleData, edited)) return stepContent;

  // Shared resolution helpers for both injection paths.
  const resolveProduct = (gid: string): number | undefined => {
    if (!gid) return undefined;
    return ifcDataStore.entities?.getExpressIdByGlobalId?.(gid) ?? undefined;
  };

  // ── Rewrite path: strip + re-emit the full schedule ─────────────
  if (edited) {
    const stripped = stripScheduleEntities(stepContent);
    return serializeAndSpliceSchedule(stripped, scheduleData, resolveProduct);
  }

  // ── Append-only path: only generated tasks (legacy behaviour) ───
  const generatedTasks = scheduleData.tasks.filter(t => !t.expressId || t.expressId <= 0);
  const generatedTaskGids = new Set(generatedTasks.map(t => t.globalId));
  const generatedSequences = scheduleData.sequences.filter(
    s => generatedTaskGids.has(s.relatingTaskGlobalId) && generatedTaskGids.has(s.relatedTaskGlobalId),
  );
  const generatedWorkSchedules = scheduleData.workSchedules.filter(ws => !ws.expressId || ws.expressId <= 0);
  // Same rule as the schedules above: a calendar already in the file carries
  // a real expressId and must not be appended twice. Empty in practice today
  // (nothing authors a calendar into the in-memory extraction), but the
  // filter keeps this path correct if something ever does.
  const generatedWorkCalendars = (scheduleData.workCalendars ?? [])
    .filter(cal => !cal.expressId || cal.expressId <= 0);

  const partitioned: ScheduleExtraction = {
    hasSchedule: true,
    workSchedules: generatedWorkSchedules,
    tasks: generatedTasks,
    sequences: generatedSequences,
    workCalendars: generatedWorkCalendars,
  };

  return serializeAndSpliceSchedule(stepContent, partitioned, resolveProduct);
}

function serializeAndSpliceSchedule(
  stepContent: string,
  scheduleData: ScheduleExtraction,
  resolveProduct: (gid: string) => number | undefined,
): string {
  const { maxId, ownerHistoryId } = scheduleSourceIds(stepContent);
  const result = serializeScheduleToStep(scheduleData, {
    nextId: maxId + 1,
    ownerHistoryId,
    resolveProductExpressId: resolveProduct,
  });
  if (result.lines.length === 0) return stepContent;
  if (result.nextId - 1 > MAX_EXPRESS_ID) {
    throw new Error(
      `Cannot export the schedule: emitting ${result.nextId - 1 - maxId} record(s) after #${maxId} would exceed the maximum u32 express ID (${MAX_EXPRESS_ID}).`,
    );
  }
  const spliced = spliceBeforeEndSec(stepContent, result.lines);
  // Only an export that wrote the dependencies can have lost their lags.
  if (spliced !== stepContent && result.stats.lagsNotWritten > 0) {
    // An error stays until it is dismissed; the file may still need time before its download.
    toast.error(translate('notices.export.lostLags', { count: result.stats.lagsNotWritten }));
  }
  return spliced;
}

/**
 * Splice fresh STEP lines just before the DATA-section's closing
 * `ENDSEC;`. Anchored on the LAST `ENDSEC;` because the header section
 * also ends with one — we want the data end.
 */
function spliceBeforeEndSec(stepContent: string, lines: string[]): string {
  const endSecIdx = stepContent.lastIndexOf('ENDSEC;');
  if (endSecIdx < 0) {
    // Malformed STEP — surface the original file unchanged rather than
    // corrupting it.
    console.warn('[export] schedule injection: ENDSEC not found in STEP output');
    return stepContent;
  }
  const head = stepContent.slice(0, endSecIdx);
  const tail = stepContent.slice(endSecIdx);
  return `${head}${lines.join('\n')}\n${tail}`;
}

/** Trigger a browser file download. Unlike the shared helper this throws
 *  outside the browser, since the SDK's `export.download()` contract promises a
 *  hard failure rather than a silent no-op when there is no DOM. */
