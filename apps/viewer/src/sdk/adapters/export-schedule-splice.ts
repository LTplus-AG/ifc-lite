/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Shared helper for splicing an in-memory schedule into a STEP export.
 *
 * Three export surfaces (ExportChangesButton, ExportDialog, SDK
 * adapter) previously re-implemented the same decode-inject-re-encode
 * dance. Two of the three shipped a bug at different times:
 *   • gate on `typeof result.content === 'string'` silently dropped
 *     the splice when `StepExporter.export()` returned `Uint8Array`
 *   • gate on `scheduleSourceModelId === selectedModelId` missed
 *     single-model sessions where `sourceModelId` was `null`
 *
 * Centralising into one function kills both bug classes — the three
 * surfaces become one-liners over the same contract.
 */

import type { IfcDataStore, ScheduleExtraction } from '@ifc-lite/parser';
import { toast } from '@/components/ui/toast-store';
import { resolve as translate } from '@/i18n/registry';
import { hasScheduleChanges, injectScheduleIntoStep } from './export-schedule-inject.js';
import { scheduleRefusal, stepFileSchema, type ScheduleRefusal } from './schedule-refusal.js';

export interface ExportScheduleState {
  /** In-memory schedule — generated tasks, edits, or parsed+untouched. */
  scheduleData: ScheduleExtraction | null;
  /** True when the user has edited the schedule since load / generation. */
  scheduleIsEdited: boolean;
  /**
   * Model the schedule is attributed to. Null for purely-parsed schedules
   * that haven't been touched (or for single-model sessions where the
   * generate dialog didn't explicitly attribute one).
   */
  scheduleSourceModelId: string | null;
  /** Loaded model count when known; unattributed schedules apply only when <= 1. */
  loadedModelCount?: number;
}

export interface ExportResultLike {
  content: string | Uint8Array;
  /** Set when the file is complete except for the changes of the schedule. */
  scheduleRefused?: ScheduleRefusal;
}

export function hasScheduleChangesForModel(modelId: string, state: ExportScheduleState): boolean {
  if (state.scheduleSourceModelId !== modelId) {
    if (state.scheduleSourceModelId !== null) return false;
    if (state.loadedModelCount !== undefined ? state.loadedModelCount > 1 : !(state.scheduleData?.tasks.length)) return false;
  }
  return hasScheduleChanges(state.scheduleData, state.scheduleIsEdited);
}

/** Why an export of this model will leave its pending schedule changes out, or null when there are none or they are written. */
export function pendingScheduleRefusal(
  modelId: string,
  targetSchema: string,
  source: IfcDataStore | null | undefined,
  state: ExportScheduleState,
): ScheduleRefusal | null {
  if (!source || !hasScheduleChangesForModel(modelId, state)) return null;
  return scheduleRefusal(targetSchema, source, state.scheduleIsEdited);
}

/**
 * Splice the pending schedule into the exporter's output.
 *
 * Input: the raw `result.content` from `StepExporter.export()` (which
 * may be text or bytes) + the model + the current schedule state.
 *
 * Output: the same `content` shape (string → string, Uint8Array →
 * Uint8Array) with the schedule either (a) left alone — no pending
 * schedule, or source-model doesn't match the export target, (b)
 * appended for a generated schedule, or (c) strip-and-rewritten for an
 * edited schedule. A schedule that cannot be written (`schedule-refusal.ts`)
 * is left out with a message, and the rest of the file stays as it is.
 *
 * Gate logic:
 *   • match if `scheduleSourceModelId === modelId` (federated session)
 *   • match if `scheduleSourceModelId === null` AND single-model (`loadedModelCount <= 1`),
 *     or omitted `loadedModelCount` with pending tasks (legacy fallback)
 */
export function spliceScheduleIntoExport(
  result: ExportResultLike,
  modelId: string,
  dataStore: IfcDataStore,
  state: ExportScheduleState,
): ExportResultLike {
  if (!hasScheduleChangesForModel(modelId, state)) return result;

  // STEP is textual by spec but the underlying exporter sometimes
  // returns Uint8Array (pre-encoded bytes). Decode on the way in,
  // splice, re-encode on the way out so the caller's content-type
  // contract is preserved.
  const raw = result.content;
  const stepText = typeof raw === 'string'
    ? raw
    : new TextDecoder('utf-8', { fatal: false }).decode(raw);
  const refusal = scheduleRefusal(stepFileSchema(stepText), dataStore, state.scheduleIsEdited === true);
  if (refusal) {
    toast.error(translate(refusal));
    return { ...result, scheduleRefused: refusal };
  }
  const injected = injectScheduleIntoStep(
    stepText,
    state.scheduleData ?? null,
    dataStore,
    { scheduleIsEdited: state.scheduleIsEdited === true },
  );
  return {
    ...result,
    content: typeof raw === 'string' ? injected : new TextEncoder().encode(injected),
  };
}
