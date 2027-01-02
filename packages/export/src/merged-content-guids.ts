/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Content-aware GlobalId reconciliation for merged STEP export (#12648).
 *
 * Kept separate from `merged-guid.ts` so `merged-guid.ts` (which sits outside
 * the viewer's lazy `merged-export` chunk group because `step-export` shares
 * `isRootedType`) never imports `merged-content-key`, `merged-duplicate-sets`
 * or `merged-context` into the eager startup bundle.
 */

import { normalizeIfcTypeName, type IfcSourceBytes } from '@ifc-lite/parser';
import { stepContentKey } from './merged-content-key.js';
import { buildModelOrigins, normalizeRecordForContentKey, type ContentUnitFactors } from './merged-content-normalize.js';
import { adoptShapeSlots, ownedPlacements, shapeSlots, slotsAgree, type ShapeModel, type ShapeSlots } from './merged-content-shape.js';
import { keptApartWarnings } from './merged-duplicate-sets.js';
import { isSharedContainerType, readLeadingGuid } from './merged-guid.js';
import type { InheritedUnits } from './merged-inherited-units.js';
import type { GuidShapeSource } from './merged-shared-shape.js';
import type { IfcSchemaVersion } from './schema-converter.js';
import { codedLine, type ExportWarningDetail } from './export-warning-details.js';

export { buildModelOrigins };

/** Where a record's source bytes are in its model, and its type. */
export interface RecordSpan { byteOffset: number; byteLength: number; type: string }

/** One model's source, as {@link unifiesByContent} reads records from it. */
export interface ModelOrigin {
  /** The model's own source schema and length unit scale, before any conversion or rescale. */
  schema: string;
  /** The merge's target schema; defaults to `schema` when omitted. */
  targetSchema?: IfcSchemaVersion;
  scale: number;
  /** Multiplicative unit factors into the merge's primary units (#12720). */
  factors?: ContentUnitFactors;
  /** Unit ownership as read by emission. Scaled keys require this metadata. */
  units?: InheritedUnits;
  /** The project time unit in seconds, for IFC2X3 work-control durations (#11192). */
  timeScale?: () => number | undefined;
  bytes: IfcSourceBytes;
  /** Every record of the model by local id: a property set's members are read through it, and products' placements from it. */
  index: { get(localId: number): RecordSpan | undefined; [Symbol.iterator](): Iterator<[number, RecordSpan]> };
}

/** A record's source: its model, and its span there. `key` and `shape` cache its content key and shape slots once read (`null` = unverified). */
export interface RecordOrigin {
  origin: ModelOrigin;
  span: RecordSpan;
  key?: string | null;
  sourceKey?: string | null;
  shape?: ShapeSlots | null;
}

/** Local id `localId` of the model `origin` describes, as {@link unifiesByContent} reads it. */
export const recordOrigin = (origin: ModelOrigin, localId: number): RecordOrigin => ({ origin, span: origin.index.get(localId)! });

/** A record's source text. */
export const textOf = (bytes: IfcSourceBytes, span: RecordSpan): string => bytes.decodeUtf8(span.byteOffset, span.byteOffset + span.byteLength);

/** Local id `id`'s source text in `origin`. */
function lineOf(origin: ModelOrigin, id: number): string | undefined {
  const member = origin.index.get(id);
  return member === undefined ? undefined : textOf(origin.bytes, member);
}

function contentKeyOf(origin: ModelOrigin, span: RecordSpan): string | null {
  const normalized = normalizeRecordForContentKey(origin, span);
  if (normalized === null) return null;
  return stepContentKey(normalized, id => {
    const member = origin.index.get(id);
    return member === undefined ? undefined : normalizeRecordForContentKey(origin, member);
  });
}

/** Each model as its shapes are read: its digests, each record read once, and the placements its products own (#13040). */
const shapeModels = new WeakMap<ModelOrigin, ShapeModel>();

/** `r`'s placement and representation digests, read once. */
function cachedShape(r: RecordOrigin): ShapeSlots | null {
  if (r.shape !== undefined) return r.shape;
  const { origin } = r;
  let model = shapeModels.get(origin);
  if (model === undefined) {
    model = {
      line: id => lineOf(origin, id),
      normalize: id => {
        const span = origin.index.get(id);
        return span === undefined ? null : normalizeRecordForContentKey(origin, span);
      },
      owned: ownedPlacements(origin.index, span => textOf(origin.bytes, span)),
      memo: new Map(),
    };
    shapeModels.set(origin, model);
  }
  return (r.shape = shapeSlots(textOf(origin.bytes, r.span), model));
}

/** `r`'s content key, read once: a self-merge, or N models repeating one record, reads the earlier once. */
function cachedKey(r: RecordOrigin): string | null {
  return r.key !== undefined ? r.key : (r.key = contentKeyOf(r.origin, r.span));
}

/** A same-schema downgrade must also agree on the authored content it could discard. */
function downgradeSourceKey(record: RecordOrigin): string | null {
  if (record.sourceKey === undefined) {
    record.sourceKey = contentKeyOf({ ...record.origin, targetSchema: undefined }, record.span);
  }
  return record.sourceKey;
}

/**
 * Record an adopted repeat's representation (and placement, when `adoptPlacement`
 * is true) onto `kept`'s cached shape slots so later copies compare against
 * what the kept product now writes (#13132). Rust twin: `SourceRecord::adopt_shape`.
 */
export function adoptRecordShape(kept: RecordOrigin, later: RecordOrigin, adoptPlacement = true): void {
  const earlierShape = cachedShape(kept), laterShape = cachedShape(later);
  if (earlierShape === null || laterShape === null) return;
  kept.shape = adoptShapeSlots(earlierShape, laterShape, adoptPlacement);
}

/**
 * Whether a later record that repeats the GlobalId `earlier` was written
 * under, and meets every other condition for unifying onto it, is unified
 * (#12648, #12720). Containers always unify ({@link isSharedContainerType}).
 * Other repeats compare their normalized content and the placement and
 * representation graphs they reach (#13040). An unverified or different
 * record stays separate and is re-stamped. The emit pass and drop planner
 * share this verdict. Rust twin: `guid::unifies_by_content`.
 */
function unifiesByContent(typeUpper: string, earlier: RecordOrigin, later: RecordOrigin): boolean {
  if (isSharedContainerType(typeUpper)) return true;
  // `null` means the compound expansion budget was exceeded or normalisation failed, so unverified records stay separate.
  const earlierKey = cachedKey(earlier), laterKey = cachedKey(later);
  if (earlierKey === null || laterKey === null || earlierKey !== laterKey) return false;
  const { schema, targetSchema } = earlier.origin;
  if (targetSchema === 'IFC2X3' && schema !== targetSchema && schema === later.origin.schema && targetSchema === later.origin.targetSchema) {
    const source = downgradeSourceKey(earlier);
    if (source === null || source !== downgradeSourceKey(later)) return false;
  }
  // A product's placement and representation, by what they reach (#13040).
  const earlierShape = cachedShape(earlier), laterShape = cachedShape(later);
  return earlierShape !== null && laterShape !== null && slotsAgree(earlierShape, laterShape);
}

/**
 * Whether two records' own content, normalised like {@link unifiesByContent}'s,
 * is known to differ (#12661). An unverified key (`null`) is no evidence of a
 * difference, so it reports none. The Rust twin is `guid::content_differs`.
 */
function contentDiffers(earlier: RecordOrigin, later: RecordOrigin): boolean {
  const earlierKey = cachedKey(earlier), laterKey = cachedKey(later);
  return earlierKey !== null && laterKey !== null && earlierKey !== laterKey;
}

/**
 * What a later record repeating a GlobalId unifies onto (#12648): the first of
 * `copies` (the record first written under it, then each copy re-stamped from
 * it, in write order) that `mayUnify` allows and whose content matches;
 * `'apart'` when one was allowed but none matched, so the record is re-stamped
 * and reported; `undefined` when none was allowed. The emit pass
 * ({@link MergedGuids.match}) and the drop planner decide through this. The
 * Rust twin is `guid::match_copy`.
 */
export function matchCopy<R extends RecordOrigin>(copies: Iterable<R>, typeUpper: string, later: RecordOrigin, mayUnify: (record: R) => boolean): R | 'apart' | undefined {
  let apart = false;
  for (const copy of copies) {
    if (!mayUnify(copy)) continue;
    if (unifiesByContent(typeUpper, copy, later)) return copy;
    apart = true;
  }
  return apart ? 'apart' : undefined;
}

/** Compare two strings by Unicode scalar value (matching Rust `str::cmp` / `BTreeSet<String>`). */
function compareCodePoints(a: string, b: string): number {
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    const ca = a.codePointAt(i)!, cb = b.codePointAt(j)!;
    if (ca !== cb) return ca - cb;
    i += ca > 0xffff ? 2 : 1;
    j += cb > 0xffff ? 2 : 1;
  }
  return a.length - b.length;
}

/** What an emitted GlobalId resolves to: the record that wrote it, and whether a later repeat may unify onto it. */
export interface GuidRecord extends GuidShapeSource, RecordOrigin {
  finalId: number;
  /** Written into the merged project, in its units, rather than kept in a project of its own. */
  unified: boolean;
  canUnify: boolean;
}

/**
 * Every GlobalId emitted so far, by the record that wrote it, plus the later
 * records written with a new GlobalId because their content differs from that
 * record's (#12648), reported once as a merge warning. The warning names the
 * lowest GlobalIds rather than the first written, as the Rust twin
 * (`duplicate_sets::KeptApart`) does. Each such copy is
 * remembered under the GlobalId it repeats, so a later model carrying the same
 * edit unifies onto it rather than being re-stamped again.
 */
export class MergedGuids extends Map<string, GuidRecord> {
  /** Final id → repeated GlobalId for each kept-apart copy; single source of truth for warnings and releaseOmitted. */
  private readonly keptApartById = new Map<number, string>();
  private readonly copies = new Map<string, Array<{ finalId: number; minted: string }>>();
  /** Per occurrence: two models can share a label, so the named set may be smaller. */
  private containerDiffsCount = 0;
  /** English entry to the same without words. */
  private readonly containerDiffs = new Map<string, string>();

  /** A record repeating `guid` was kept apart by content and re-stamped as `minted`, written as `finalId`. */
  noteKeptApart(guid: string, minted: string, finalId: number): void {
    this.keptApartById.set(finalId, guid);
    const copies = this.copies.get(guid);
    if (copies === undefined) this.copies.set(guid, [{ finalId, minted }]);
    else copies.push({ finalId, minted });
  }

  /** Drop kept-apart state for records omitted by a later pass (e.g. schema-upgrade pruning). */
  releaseOmitted(omitted: ReadonlySet<number>): void {
    for (const id of omitted) this.keptApartById.delete(id);
    for (const [guid, list] of this.copies) {
      const kept = list.filter(entry => !omitted.has(entry.finalId));
      if (kept.length === 0) this.copies.delete(guid);
      else if (kept.length !== list.length) this.copies.set(guid, kept);
    }
  }

  /** Record each included shared container that unified onto an earlier model's record carrying its GlobalId with differing own attributes (#12661). */
  noteUnifiedContainerDiffs(
    localGuids: ReadonlyMap<number, string>,
    completeIndex: { get(localId: number): RecordSpan | undefined },
    sharedRemap: ReadonlyMap<number, number>,
    origin: ModelOrigin,
    modelId: string,
    included?: ReadonlySet<number> | null,
  ): void {
    // Only unified records can lose their attributes; the diffs are sorted when the warning is built.
    for (const [id, finalId] of sharedRemap) {
      if (included && !included.has(id)) continue;
      const guid = localGuids.get(id);
      const prior = guid === undefined ? undefined : this.get(guid);
      if (guid === undefined || prior === undefined || prior.finalId !== finalId) continue;
      const type = (completeIndex.get(id)?.type ?? '').toUpperCase();
      if (!isSharedContainerType(type) || !contentDiffers(prior, recordOrigin(origin, id))) continue;
      this.containerDiffsCount++;
      const container = `${normalizeIfcTypeName(type)} ${guid}`;
      this.containerDiffs.set(`${container} from model ${modelId}`, `${container} (${modelId})`);
    }
  }

  /** {@link matchCopy} over the record written under `guid` and every copy re-stamped from it. */
  match(guid: string, typeUpper: string, later: RecordOrigin, mayUnify: (record: GuidRecord) => boolean): GuidRecord | 'apart' | undefined {
    return matchCopy(this.copiesOf(guid), typeUpper, later, mayUnify);
  }

  /** The record `guid` or a copy re-stamped from it was written as `finalId`: what a repeat unified onto. */
  unifiedOnto(guid: string, finalId: number | undefined): GuidRecord | undefined {
    return finalId === undefined ? undefined : this.copiesOf(guid).find(record => record.finalId === finalId);
  }

  private copiesOf(guid: string): GuidRecord[] {
    return [guid, ...(this.copies.get(guid) ?? []).map(entry => entry.minted)]
      .map(g => this.get(g))
      .filter((r): r is GuidRecord => r !== undefined);
  }

  /**
   * The kept-apart warning, then {@link keptApartWarnings} over the written
   * `lines` (deriving headline count and named GlobalIds from surviving records
   * only). `retyped` holds each occurrence a later typing relation to an edited
   * type took from an earlier one, with that type and the relation (#12741).
   */
  warnings(
    lines: readonly string[],
    modelOffsets: ReadonlyMap<string, number>,
    retyped: readonly (readonly [number, number, number])[],
    details: ExportWarningDetail[] = [],
  ): string[] {
    const out: string[] = [];
    if (this.keptApartById.size > 0) {
      out.push(...keptApartWarnings(lines, this.keptApartById, retyped, modelOffsets, readLeadingGuid, details));
    }
    if (this.containerDiffsCount > 0) {
      const named = [...this.containerDiffs.keys()].sort(compareCodePoints);
      out.push(codedLine(details, 'mergeContainersDiffer', {
        count: this.containerDiffsCount, listEn: named.join('; '), containers: named.map((entry) => this.containerDiffs.get(entry)).join('; '),
      }));
    }
    return out;
  }
}
