/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Internal helpers for STEP export options normalization, implicit schema
 * resolution, warning callback dispatch, routine-cleanup classification, and
 * 1-to-1 alignment of `stats.warningDetails` with `stats.warnings`.
 */

import { validateStepTargetSchema, type ResolvedStepTargetSchema } from '@ifc-lite/data';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { ExportWarningDetail } from './export-warning-details.js';
import type { WithholdReason } from './reference-line-filter.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import type { ExportPass, StepExportOptions, StepExportResult } from './step-export-types.js';
import { isDecompositionRelation } from './step-omission-predicates.js';
import { assertStepRecordsAvailable } from './step-tabular-refusal.js';

/** Ignore non-object arguments (such as an index from `.map(fn)`) when reading options. */
export function normalizeStepExportOptions<T extends object>(options: T | undefined): Partial<T> {
  return options !== null && typeof options === 'object' ? options : {};
}

/**
 * Resolve the target schema for `StepExporter.export` / `exportAsync`.
 * Explicit `schema` is validated via `validateStepTargetSchema`; when omitted,
 * uses the model's own `schemaVersion` and throws naming `schema` if unknown or
 * unwritable rather than guessing `'IFC4'`.
 */
export function resolveStepExportSchema(
  dataStore: IfcDataStore,
  explicitSchema: unknown,
): { readonly explicitTarget: ResolvedStepTargetSchema | undefined; readonly schema: IfcSchemaVersion } {
  const explicitTarget = validateStepTargetSchema(explicitSchema);
  if (explicitTarget) return { explicitTarget, schema: explicitTarget.family };
  assertStepRecordsAvailable(dataStore);
  const raw = (dataStore as { schemaVersion?: unknown }).schemaVersion;
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    throw new Error(
      "StepExporter: the model's IFC schema version is unknown; pass the `schema` option explicitly (e.g. 'IFC2X3', 'IFC4', or 'IFC4X3').",
    );
  }
  const unwritableMessage =
    `StepExporter: the model's schema version ${JSON.stringify(raw)} cannot be written to STEP; pass the \`schema\` option explicitly (e.g. 'IFC2X3', 'IFC4', or 'IFC4X3').`;
  try {
    const resolved = validateStepTargetSchema(raw);
    if (resolved) return { explicitTarget: undefined, schema: resolved.family };
  } catch (cause) {
    throw new Error(unwritableMessage, { cause });
  }
  throw new Error(unwritableMessage);
}

/** Invoke `onWarnings` once when `result.stats.warnings` is non-empty; callback errors propagate. */
export function notifyStepWarnings(
  result: StepExportResult,
  onWarnings?: StepExportOptions['onWarnings'],
): StepExportResult {
  if (result.stats.warnings.length > 0 && typeof onWarnings === 'function') {
    onWarnings(result.stats.warnings, result.stats.warningDetails ?? []);
  }
  return result;
}

/** Presentation container/layer classes whose list slot holds the assigned items (not styles). */
const ROUTINE_EMPTY_STYLE_TYPES: ReadonlySet<string> = new Set([
  'IFCPRESENTATIONLAYERASSIGNMENT',
  'IFCPRESENTATIONLAYERWITHSTYLE',
  'IFCSTYLEDREPRESENTATION',
]);

/** Whether `id` was omitted intentionally (not because of an unreadable record or schema drop). */
function isIntentionallyOmitted(pass: ExportPass, id: number): boolean {
  if (pass.effective.isDeleted(id)) return true;
  if (pass.skipRelationshipIds.has(id) && isDecompositionRelation(pass, id)) return true;
  if (pass.allowedEntityIds !== null && !pass.allowedEntityIds.has(id)) return true;
  const ref = pass.effective.get(id);
  return ref !== undefined && pass.isGeometryExcluded(id, ref.type);
}

/**
 * True only when withholding a relationship or presentation layer is proven
 * harmless clean-up: a related/assigned list became empty because every listed
 * member was omitted on purpose (never an unreadable line, bare ref, or
 * unreadable source reference).
 */
export function isRoutineWithheld(
  pass: ExportPass,
  entityType: string,
  kind: 'rel' | 'style',
  reason: WithholdReason,
  slotIndex: number | undefined,
  excludedIds: readonly number[],
): boolean {
  if (reason !== 'empty-list' || excludedIds.length === 0) return false;
  if (kind === 'rel') {
    if (entityType === 'IFCRELDEFINESBYPROPERTIES' && slotIndex === 5) return false;
  } else if (!ROUTINE_EMPTY_STYLE_TYPES.has(entityType)) {
    return false;
  }
  return excludedIds.every((id) => isIntentionallyOmitted(pass, id));
}

/** Same routine-cleanup check for visibility-filtered `MergedExporter` style records. */
export function isRoutineMergedStyleWithheld(
  entityType: string,
  reason: WithholdReason,
  excludedIds: readonly number[],
  hasRecord: (id: number) => boolean,
): boolean {
  return reason === 'empty-list'
    && excludedIds.length > 0
    && ROUTINE_EMPTY_STYLE_TYPES.has(entityType)
    && excludedIds.every(hasRecord);
}

/**
 * Align `details` 1-to-1 with `warnings` in O(n), preserving distinct `params`
 * when two warnings share identical English text.
 */
export function alignWarningDetails(
  warnings: readonly string[],
  details: readonly ExportWarningDetail[],
): ExportWarningDetail[] {
  if (warnings.length === 0) return [];
  const byMessage = new Map<string, { list: ExportWarningDetail[]; next: number }>();
  for (const detail of details) {
    const group = byMessage.get(detail.message);
    if (group) group.list.push(detail);
    else byMessage.set(detail.message, { list: [detail], next: 0 });
  }
  const aligned: ExportWarningDetail[] = [];
  for (const message of warnings) {
    const group = byMessage.get(message);
    if (!group) continue;
    aligned.push(group.list[Math.min(group.next++, group.list.length - 1)]);
  }
  return aligned;
}
