/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Internal helpers for STEP export options normalization, implicit schema
 * resolution, warning callback dispatch, positive-list routine-cleanup
 * classification, and non-throwing alignment of `stats.warningDetails` with
 * `stats.warnings`.
 */

import { validateStepTargetSchema, type ResolvedStepTargetSchema } from '@ifc-lite/data';
import { parseSourceHeader, type IfcDataStore, type IfcSourceBytes } from '@ifc-lite/parser';
import type { CompleteEntityIndex } from './entity-iteration.js';
import type { ExportWarningDetail } from './export-warning-details.js';
import { BARE_REF_RE, type RelationshipLineFilterResult } from './reference-line-filter.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { createSourceRefReader } from './source-ref-bounds.js';
import { readStepSlots, splitStepListBody } from './step-argument-parser.js';
import { unwrapReferenceListSlot } from './step-reference-list-slot.js';
import type { ExportPass, StepExportOptions, StepExportResult } from './step-export-types.js';
import { isDecompositionRelation } from './step-omission-predicates.js';
import { assertStepRecordsAvailable } from './step-tabular-refusal.js';

type WithheldFilter = Extract<RelationshipLineFilterResult, { readonly kind: 'withheld' }>;

const PASS_SCHEMA_HINT = "pass the `schema` option explicitly (e.g. 'IFC2X3', 'IFC4', or 'IFC4X3').";

/**
 * Return `options` itself when it is an object (preserving inherited properties
 * and getters without spreading), or an empty object when omitted / non-object.
 */
export function normalizeStepExportOptions<T extends object>(options: T | undefined): Partial<T> {
  return options !== null && typeof options === 'object' ? options : {};
}

function validateInferredSchema(raw: unknown, description: string): IfcSchemaVersion {
  const message = `StepExporter: ${description} ${JSON.stringify(raw)} cannot be written to STEP; ${PASS_SCHEMA_HINT}`;
  try {
    const resolved = validateStepTargetSchema(raw);
    if (resolved) return resolved.family;
  } catch (cause) {
    throw new Error(message, { cause });
  }
  throw new Error(message);
}

/**
 * Resolve the target schema for `StepExporter.export` / `exportAsync` / `exportSnapshotAsync`.
 * Explicit `schema` is validated directly; when omitted, validates the file's real
 * `FILE_SCHEMA` declaration (including cached stores without `sourceHeader`) or the
 * model's own `schemaVersion` for source-free models, throwing naming `schema` otherwise.
 */
export function resolveStepExportSchema(
  dataStore: IfcDataStore,
  explicitSchema: unknown,
): { readonly explicitTarget: ResolvedStepTargetSchema | undefined; readonly schema: IfcSchemaVersion } {
  const explicitTarget = validateStepTargetSchema(explicitSchema);
  if (explicitTarget) return { explicitTarget, schema: explicitTarget.family };
  assertStepRecordsAvailable(dataStore);

  const hasSource = dataStore.source !== undefined && dataStore.source !== null && dataStore.source.byteLength > 0;
  if (hasSource || dataStore.sourceHeader !== undefined || dataStore.sourceKind === 'step') {
    if (!hasSource && dataStore.sourceHeader === undefined) {
      throw new Error(`StepExporter: this file-backed model carries neither sourceHeader nor source bytes to read its declared FILE_SCHEMA; ${PASS_SCHEMA_HINT}`);
    }
    const header = dataStore.sourceHeader ?? parseSourceHeader(dataStore.source);
    const declared = header?.schemaIdentifiers?.[0];
    if (declared === undefined || declared.trim() === '') {
      throw new Error(`StepExporter: the source file does not declare a FILE_SCHEMA; ${PASS_SCHEMA_HINT}`);
    }
    return { explicitTarget: undefined, schema: validateInferredSchema(declared, "the file's declared FILE_SCHEMA") };
  }

  const raw = (dataStore as { schemaVersion?: unknown }).schemaVersion;
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    throw new Error(`StepExporter: the model's IFC schema version is unknown; ${PASS_SCHEMA_HINT}`);
  }
  return { explicitTarget: undefined, schema: validateInferredSchema(raw, "the model's schema version") };
}

const MAX_PRINTED_WARNINGS = 20;

function formatStepExportWarnings(warnings: readonly string[], details: readonly ExportWarningDetail[]): string {
  const routineByMessage = new Map<string, boolean[]>();
  for (const detail of details) {
    const flags = routineByMessage.get(detail.message);
    if (flags) flags.push(detail.routine === true);
    else routineByMessage.set(detail.message, [detail.routine === true]);
  }
  const seen = new Map<string, number>(), total = warnings.length, shown = Math.min(total, MAX_PRINTED_WARNINGS);
  const lines = [`[StepExporter] Saved with ${total} warning${total === 1 ? '' : 's'} (pass \`onWarnings\` to handle them in code):`];
  for (let i = 0; i < shown; i++) {
    const message = warnings[i], idx = seen.get(message) ?? 0;
    seen.set(message, idx + 1);
    lines.push(routineByMessage.get(message)?.[idx] === true ? `  - [routine clean-up, harmless] ${message}` : `  - ${message}`);
  }
  if (total > MAX_PRINTED_WARNINGS) {
    lines.push(`  ... and ${total - MAX_PRINTED_WARNINGS} more (see result.stats.warnings / result.stats.warningDetails for the full list).`);
  }
  return lines.join('\n');
}

/**
 * Deliver export warnings once when `result.stats.warnings` is non-empty:
 * calls `onWarnings` if given (errors propagate, nothing printed), otherwise
 * prints one `console.warn` summary (first 20 in full, routine clean-up marked).
 */
export function notifyStepWarnings(
  result: StepExportResult,
  onWarnings?: StepExportOptions['onWarnings'],
): StepExportResult {
  const { warnings } = result.stats;
  if (warnings.length === 0) return result;
  const details = result.stats.warningDetails ?? [];
  if (typeof onWarnings === 'function') onWarnings(warnings, details);
  else console.warn(formatStepExportWarnings(warnings, details));
  return result;
}

/**
 * Positive list of exact concrete `IFCREL*` classes and the ONE 0-based list
 * slot where an empty list violates no surviving-side mandatory inverse in
 * IFC2X3, IFC4, or IFC4X3 (`IfcRelAssociatesMaterial`, `IfcRelAssignsToGroup`,
 * `IfcRelAssignsTasks`, connectors, and override lists are excluded).
 */
const ROUTINE_REL_EMPTY_SLOT: ReadonlyMap<string, number> = new Map([
  ['IFCRELDEFINESBYPROPERTIES', 4],
  ['IFCRELDEFINESBYTYPE', 4],
  ['IFCRELCONTAINEDINSPATIALSTRUCTURE', 4],
  ['IFCRELREFERENCEDINSPATIALSTRUCTURE', 4],
  ['IFCRELAGGREGATES', 5],
  ['IFCRELNESTS', 5],
  ['IFCRELASSOCIATESCLASSIFICATION', 4],
  ['IFCRELASSOCIATESDOCUMENT', 4],
]);

/** IFC4 `IfcObjectDefinition` subtypes with `WHERE HasDecomposition : HIINDEX(IsDecomposedBy) > 0`. */
const MANDATORY_AGGREGATION_PARENTS: ReadonlySet<string> = new Set([
  'IFCSLABELEMENTEDCASE',
  'IFCWALLELEMENTEDCASE',
]);

/** Positive list of exact style/layer classes and their assigned-items list slot. */
const ROUTINE_STYLE_EMPTY_SLOT: ReadonlyMap<string, number> = new Map([
  ['IFCPRESENTATIONLAYERASSIGNMENT', 2],
  ['IFCPRESENTATIONLAYERWITHSTYLE', 2],
  ['IFCSTYLEDREPRESENTATION', 3],
]);

/**
 * True when `id` is proven intentionally omitted using only state this save
 * already holds (no extra record reads or graph walks): deleted, unlinked
 * decomposition, readable geometry-excluded, or readable hidden/excluded root.
 */
function isIntentionallyOmitted(pass: ExportPass, id: number): boolean {
  if (pass.enums.boundaries.leftOut(id)) return false;
  if (pass.effective.isDeleted(id)) return true;
  if (pass.skipRelationshipIds.has(id) && isDecompositionRelation(pass, id)) return true;
  const ref = pass.effective.get(id);
  if (!ref) return false;
  const isOverlay = pass.effective.isOverlayCreated(id);
  if (!isOverlay && !pass.isReadableSourceRef(ref)) return false;
  if (pass.isGeometryExcluded(id, ref.type) && (isOverlay || !pass.deltaOnly)) return true;
  return pass.hiddenProductIds?.has(id) === true;
}

/**
 * True if any slot other than `skipSlotIndex` in `record` also independently
 * withholds the record (an excluded bare ref or another emptied reference list).
 */
function hasOtherWithholdCause(
  record: NonNullable<ReturnType<typeof readStepSlots>>,
  skipSlotIndex: number,
  isExcluded: (id: number) => boolean,
): boolean {
  const { slots, type } = record;
  for (let index = 0; index < slots.length; index++) {
    if (index === skipSlotIndex) continue;
    const rawAttr = slots[index];
    const list = unwrapReferenceListSlot(rawAttr);
    if (list !== null) {
      const items = splitStepListBody(list.body);
      let excludedCount = 0;
      for (const item of items) {
        const refMatch = item.match(BARE_REF_RE);
        if (refMatch && isExcluded(Number(refMatch[1]))) excludedCount++;
      }
      const emptyLayerStyles = type === 'IFCPRESENTATIONLAYERWITHSTYLE' && slots.length === 8 && index === 7;
      if (excludedCount > 0 && excludedCount === items.length && !emptyLayerStyles) return true;
      continue;
    }
    const refMatch = rawAttr.trim().match(BARE_REF_RE);
    if (refMatch && isExcluded(Number(refMatch[1]))) return true;
  }
  return false;
}

/**
 * Positive-list routine-cleanup predicate for `StepExporter`. True ONLY when:
 * 1. The record was withheld solely because a single positive-listed list slot
 *    became empty (no unreadable record, bare ref, or second withhold slot).
 * 2. For `IFCRELAGGREGATES`, the surviving `RelatingObject` (slot 4) has a known
 *    effective type that does not require `HasDecomposition`.
 * 3. Every excluded id in that slot is positively proven intentionally omitted
 *    from state the save already holds (no hidden-geometry walk).
 */
export function isRoutineWithheld(
  pass: ExportPass,
  entityType: string,
  kind: 'rel' | 'style',
  line: string,
  filtered: WithheldFilter,
  isExcluded: (id: number) => boolean,
): boolean {
  if (filtered.reason !== 'empty-list' || filtered.excludedIds.length === 0) return false;
  if (filtered.entityType !== entityType) return false;
  const expectedSlot = (kind === 'rel' ? ROUTINE_REL_EMPTY_SLOT : ROUTINE_STYLE_EMPTY_SLOT).get(entityType);
  if (expectedSlot === undefined || filtered.slotIndex !== expectedSlot) return false;
  const record = readStepSlots(line);
  if (record === null || hasOtherWithholdCause(record, expectedSlot, isExcluded)) return false;
  if (entityType === 'IFCRELAGGREGATES') {
    const parentMatch = record.slots[4]?.trim().match(BARE_REF_RE);
    const parentType = parentMatch ? pass.effective.typeOf(Number(parentMatch[1])) : undefined;
    if (parentType === undefined || MANDATORY_AGGREGATION_PARENTS.has(parentType)) return false;
  }
  return filtered.excludedIds.every((id) => isIntentionallyOmitted(pass, id));
}

/** Positive-list routine-cleanup predicate for visibility-filtered `MergedExporter` styles (O(1), no walk). */
export function isRoutineMergedStyleWithheld(
  entityType: string,
  line: string,
  filtered: WithheldFilter,
  isExcluded: (id: number) => boolean,
  source: IfcSourceBytes,
  completeIndex: CompleteEntityIndex,
  hiddenProductIds: ReadonlySet<number>,
): boolean {
  if (filtered.reason !== 'empty-list' || filtered.excludedIds.length === 0) return false;
  if (filtered.entityType !== entityType) return false;
  const expectedSlot = ROUTINE_STYLE_EMPTY_SLOT.get(entityType);
  if (expectedSlot === undefined || filtered.slotIndex !== expectedSlot) return false;
  const record = readStepSlots(line);
  if (record === null || hasOtherWithholdCause(record, expectedSlot, isExcluded)) return false;
  const isReadable = createSourceRefReader(source);
  return filtered.excludedIds.every((id) => hiddenProductIds.has(id) && isReadable(completeIndex.get(id)));
}

/**
 * Align `details` with `warnings` in O(n) without ever failing a save.
 * - Preserves distinct details 1-to-1 for repeated identical texts when counts match.
 * - Never repeats another occurrence's detail: if a warning line has no detail
 *   (or fewer details than occurrences), the missing detail is simply omitted
 *   from `warningDetails` while the text stays in `stats.warnings`.
 * - When multiple causes were coalesced into fewer warning lines (e.g. Set<string>
 *   deduplication in `MergedExporter`), any real loss wins over `routine: true`.
 */
export function alignWarningDetails(
  warnings: readonly string[],
  details: readonly ExportWarningDetail[],
): ExportWarningDetail[] {
  if (warnings.length === 0 || details.length === 0) return [];
  const needed = new Map<string, number>();
  for (const message of warnings) needed.set(message, (needed.get(message) ?? 0) + 1);
  const byMessage = new Map<string, ExportWarningDetail[]>();
  for (const detail of details) {
    const group = byMessage.get(detail.message);
    if (group) group.push(detail);
    else byMessage.set(detail.message, [detail]);
  }
  const queues = new Map<string, { list: ExportWarningDetail[]; next: number }>();
  for (const [message, count] of needed) {
    const group = byMessage.get(message);
    if (!group || group.length === 0) continue;
    if (group.length <= count) {
      queues.set(message, { list: group, next: 0 });
    } else {
      const realLosses = group.filter((detail) => !detail.routine);
      const selected = realLosses.length === 0
        ? group.slice(0, count)
        : [...realLosses, ...group.filter((detail) => detail.routine === true)].slice(0, count);
      queues.set(message, { list: selected, next: 0 });
    }
  }
  const aligned: ExportWarningDetail[] = [];
  for (const message of warnings) {
    const queue = queues.get(message);
    if (!queue || queue.next >= queue.list.length) continue;
    aligned.push(queue.list[queue.next++]);
  }
  return aligned;
}
