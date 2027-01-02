/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Internal helpers for STEP export options normalization, implicit schema
 * resolution, warning callback dispatch, positive-list routine-cleanup
 * classification, and strict 1-to-1 alignment of `stats.warningDetails` with
 * `stats.warnings`.
 */

import { validateStepTargetSchema, type ResolvedStepTargetSchema } from '@ifc-lite/data';
import { asSourceBytes, parseSourceHeader, type IfcDataStore, type IfcSourceBytes } from '@ifc-lite/parser';
import type { CompleteEntityIndex, ExportEntityRef } from './entity-iteration.js';
import type { ExportWarningDetail } from './export-warning-details.js';
import { collectRefsInByteRange } from './reference-collector.js';
import { BARE_REF_RE, type RelationshipLineFilterResult } from './reference-line-filter.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { createSourceRefReader, decodeRange } from './source-ref-bounds.js';
import { readStepSlots, splitStepListBody } from './step-argument-parser.js';
import { unwrapReferenceListSlot } from './step-reference-list-slot.js';
import type { ExportPass, StepExportOptions, StepExportResult } from './step-export-types.js';
import { isDecompositionRelation } from './step-omission-predicates.js';
import { assertStepRecordsAvailable } from './step-tabular-refusal.js';

type WithheldFilter = Extract<RelationshipLineFilterResult, { readonly kind: 'withheld' }>;

/**
 * Return `options` itself when it is an object (preserving inherited properties
 * and getters without spreading), or an empty object when omitted / non-object.
 */
export function normalizeStepExportOptions<T extends object>(options: T | undefined): Partial<T> {
  return options !== null && typeof options === 'object' ? options : {};
}

const PASS_SCHEMA_HINT = "pass the `schema` option explicitly (e.g. 'IFC2X3', 'IFC4', or 'IFC4X3').";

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

/**
 * Positive list of exact concrete `IFCREL*` classes and the ONE 0-based list
 * slot where an empty list loses nothing any kept element had (all listed
 * related members were intentionally omitted). Explicitly excludes connectors
 * with surviving endpoints (`IFCRELCONNECTSWITHREALIZINGELEMENTS`), override
 * lists (`IFCRELOVERRIDESPROPERTIES` slot 6), property-definition sets
 * (`IFCRELDEFINESBYPROPERTIES` slot 5), and abstract supertypes.
 */
const ROUTINE_REL_EMPTY_SLOT: ReadonlyMap<string, number> = new Map([
  ['IFCRELADHERESTOELEMENT', 5], ['IFCRELAGGREGATES', 5], ['IFCRELASSIGNSTASKS', 4],
  ['IFCRELASSIGNSTOACTOR', 4], ['IFCRELASSIGNSTOCONTROL', 4], ['IFCRELASSIGNSTOGROUP', 4],
  ['IFCRELASSIGNSTOGROUPBYFACTOR', 4], ['IFCRELASSIGNSTOPROCESS', 4], ['IFCRELASSIGNSTOPRODUCT', 4],
  ['IFCRELASSIGNSTOPROJECTORDER', 4], ['IFCRELASSIGNSTORESOURCE', 4], ['IFCRELASSOCIATESAPPLIEDVALUE', 4],
  ['IFCRELASSOCIATESAPPROVAL', 4], ['IFCRELASSOCIATESCLASSIFICATION', 4], ['IFCRELASSOCIATESCONSTRAINT', 4],
  ['IFCRELASSOCIATESDOCUMENT', 4], ['IFCRELASSOCIATESLIBRARY', 4], ['IFCRELASSOCIATESMATERIAL', 4],
  ['IFCRELASSOCIATESPROFILEDEF', 4], ['IFCRELCONTAINEDINSPATIALSTRUCTURE', 4], ['IFCRELCOVERSBLDGELEMENTS', 5],
  ['IFCRELCOVERSSPACES', 5], ['IFCRELDECLARES', 5], ['IFCRELDEFINESBYOBJECT', 4],
  ['IFCRELDEFINESBYPROPERTIES', 4], ['IFCRELDEFINESBYTEMPLATE', 4], ['IFCRELDEFINESBYTYPE', 4],
  ['IFCRELFLOWCONTROLELEMENTS', 4], ['IFCRELNESTS', 5], ['IFCRELOCCUPIESSPACES', 4],
  ['IFCRELOVERRIDESPROPERTIES', 4], ['IFCRELPOSITIONS', 5], ['IFCRELREFERENCEDINSPATIALSTRUCTURE', 4],
  ['IFCRELSCHEDULESCOSTITEMS', 4], ['IFCRELSERVICESBUILDINGS', 5],
]);

/** Positive list of exact style/layer classes and their assigned-items list slot. */
const ROUTINE_STYLE_EMPTY_SLOT: ReadonlyMap<string, number> = new Map([
  ['IFCPRESENTATIONLAYERASSIGNMENT', 2],
  ['IFCPRESENTATIONLAYERWITHSTYLE', 2],
  ['IFCSTYLEDREPRESENTATION', 3],
]);

interface ReadableRecordIndex {
  get(id: number): ExportEntityRef | undefined;
  typeOf?(id: number): string | undefined;
  isOverlayCreated?(id: number): boolean;
  refsOf?(id: number): readonly number[] | undefined;
  refGroupsOf?(id: number): ReadonlyArray<number | readonly number[]> | undefined;
  effectiveAttributeRef?(id: number, attrName: string, sourceRef?: number, matchWriterRetype?: boolean): number | undefined;
}

const hiddenOwnedCache = new WeakMap<object, ReadonlySet<number>>();

function flattenRefGroups(groups: ReadonlyArray<number | readonly number[]>): number[] {
  const out: number[] = [];
  for (const group of groups) {
    if (typeof group === 'number') out.push(group);
    else for (let i = 0; i < group.length; i++) out.push(group[i]);
  }
  return out;
}

/**
 * Lazily compute the set of readable entities omitted solely because they are
 * owned by explicitly hidden/excluded products (walking forward only through
 * readable records and never crossing into the kept closure).
 */
function getHiddenOwnedIds(
  cacheKey: object,
  source: Uint8Array | IfcSourceBytes | undefined,
  index: ReadableRecordIndex,
  hiddenProductIds: ReadonlySet<number>,
  includedIds: ReadonlySet<number>,
  isReadable: (ref: ExportEntityRef | undefined) => boolean,
): ReadonlySet<number> {
  const cached = hiddenOwnedCache.get(cacheKey);
  if (cached) return cached;
  const owned = new Set<number>();
  const queue: number[] = [];
  const canRead = (id: number, ref: ExportEntityRef | undefined): ref is ExportEntityRef =>
    ref !== undefined && (index.isOverlayCreated?.(id) === true || isReadable(ref));
  for (const id of hiddenProductIds) {
    if (includedIds.has(id) || owned.has(id)) continue;
    if (!canRead(id, index.get(id))) continue;
    owned.add(id);
    queue.push(id);
  }
  const src = source && source.byteLength > 0 ? asSourceBytes(source) : undefined;
  while (queue.length > 0) {
    const id = queue.pop()!;
    const ref = index.get(id);
    if (!ref) continue;
    let refs: readonly number[];
    if (index.isOverlayCreated?.(id) === true) {
      const groups = index.refGroupsOf?.(id);
      refs = groups ? flattenRefGroups(groups) : (index.refsOf?.(id) ?? []);
    } else if (src && isReadable(ref)) {
      refs = collectRefsInByteRange(src, ref.byteOffset, ref.byteLength);
    } else {
      continue;
    }
    for (let i = 0; i < refs.length; i++) {
      const next = refs[i];
      if (includedIds.has(next) || owned.has(next)) continue;
      if (!canRead(next, index.get(next))) continue;
      owned.add(next);
      queue.push(next);
    }
  }
  hiddenOwnedCache.set(cacheKey, owned);
  return owned;
}

/** True when `id` is a readable entity proven omitted because of `hiddenProductIds`. */
function isProvenHiddenExclusion(
  id: number,
  cacheKey: object,
  source: Uint8Array | IfcSourceBytes | undefined,
  index: ReadableRecordIndex,
  hiddenProductIds: ReadonlySet<number> | null,
  includedIds: ReadonlySet<number> | null,
  isReadable: (ref: ExportEntityRef | undefined) => boolean,
): boolean {
  if (!hiddenProductIds || hiddenProductIds.size === 0 || !includedIds || includedIds.has(id)) return false;
  const ref = index.get(id);
  const isOverlay = index.isOverlayCreated?.(id) === true;
  if (!ref || (!isOverlay && !isReadable(ref))) return false;
  if (hiddenProductIds.has(id)) return true;
  const owned = getHiddenOwnedIds(cacheKey, source, index, hiddenProductIds, includedIds, isReadable);
  if (owned.has(id)) return true;
  // A readable IfcStyledItem points AT the hidden product's geometry item (slot 0).
  const type = (index.typeOf?.(id) ?? ref.type).toUpperCase();
  if (type !== 'IFCSTYLEDITEM') return false;
  let sourceItemRef: number | undefined;
  if (!isOverlay && source && source.byteLength > 0) {
    const slots = readStepSlots(decodeRange(source, ref.byteOffset, ref.byteOffset + ref.byteLength))?.slots;
    const itemMatch = slots?.[0]?.trim().match(BARE_REF_RE);
    if (itemMatch) sourceItemRef = Number(itemMatch[1]);
  }
  const target = index.effectiveAttributeRef ? index.effectiveAttributeRef(id, 'Item', sourceItemRef) : sourceItemRef;
  return target !== undefined && owned.has(target);
}

/** Whether `id` is positively proven to have been omitted on purpose in `StepExporter`. */
function isIntentionallyOmitted(
  pass: ExportPass,
  source: Uint8Array | IfcSourceBytes | undefined,
  id: number,
): boolean {
  if (pass.enums.boundaries.leftOut(id)) return false;
  if (pass.effective.isDeleted(id)) return true;
  if (pass.skipRelationshipIds.has(id) && isDecompositionRelation(pass, id)) return true;
  const ref = pass.effective.get(id);
  if (!ref) return false;
  const isOverlay = pass.effective.isOverlayCreated(id);
  if (!isOverlay && !pass.isReadableSourceRef(ref)) return false;
  if (pass.isGeometryExcluded(id, ref.type) && (isOverlay || !pass.deltaOnly)) return true;
  return isProvenHiddenExclusion(id, pass, source, pass.effective, pass.hiddenProductIds, pass.allowedEntityIds, pass.isReadableSourceRef);
}

/**
 * True if any slot other than `skipSlotIndex` in `line` also independently
 * withholds the record (an excluded bare ref or another emptied reference list).
 */
function hasOtherWithholdCause(
  line: string,
  skipSlotIndex: number,
  isExcluded: (id: number) => boolean,
): boolean {
  const record = readStepSlots(line);
  if (record === null) return true;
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
 * 1. The record was withheld solely because a single positive-listed related/assigned
 *    list slot became empty (no unreadable record, no bare ref, no second withhold slot).
 * 2. Every excluded id in that slot is positively proven intentionally omitted.
 */
export function isRoutineWithheld(
  pass: ExportPass,
  source: Uint8Array | IfcSourceBytes | undefined,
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
  if (hasOtherWithholdCause(line, expectedSlot, isExcluded)) return false;
  return filtered.excludedIds.every((id) => isIntentionallyOmitted(pass, source, id));
}

/** Positive-list routine-cleanup predicate for visibility-filtered `MergedExporter` styles. */
export function isRoutineMergedStyleWithheld(
  entityType: string,
  line: string,
  filtered: WithheldFilter,
  isExcluded: (id: number) => boolean,
  source: IfcSourceBytes,
  completeIndex: CompleteEntityIndex,
  hiddenProductIds: ReadonlySet<number>,
  includedIds: ReadonlySet<number> | null,
  cacheKey: object,
): boolean {
  if (filtered.reason !== 'empty-list' || filtered.excludedIds.length === 0) return false;
  if (filtered.entityType !== entityType) return false;
  const expectedSlot = ROUTINE_STYLE_EMPTY_SLOT.get(entityType);
  if (expectedSlot === undefined || filtered.slotIndex !== expectedSlot) return false;
  if (hasOtherWithholdCause(line, expectedSlot, isExcluded)) return false;
  const isReadable = createSourceRefReader(source);
  return filtered.excludedIds.every((id) =>
    isProvenHiddenExclusion(id, cacheKey, source, completeIndex, hiddenProductIds, includedIds, isReadable),
  );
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
