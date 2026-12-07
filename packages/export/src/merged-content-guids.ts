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

import type { IfcSourceBytes } from '@ifc-lite/parser';
import { stepContentKey } from './merged-content-key.js';
import { buildModelOrigins, normalizeRecordForContentKey, type ContentUnitFactors } from './merged-content-normalize.js';
import { keptApartWarnings } from './merged-duplicate-sets.js';
import { isSharedContainerType, readLeadingGuid } from './merged-guid.js';
import type { InheritedUnits } from './merged-inherited-units.js';
import type { GuidShapeSource } from './merged-shared-shape.js';
import type { IfcSchemaVersion } from './schema-converter.js';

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
  /** Which records keep an explicit unit, as emission reads them; set with non-identity `factors`. */
  units?: InheritedUnits;
  /** The project time unit in seconds, for IFC2X3 work-control durations (#11192). */
  timeScale?: () => number | undefined;
  bytes: IfcSourceBytes;
  /** Every record of the model by local id: a property set's members are read through it. */
  index: { get(localId: number): RecordSpan | undefined };
}

/** A record's source: its model, and its span there. `key` caches its content key once read (`null` = unverified). */
export interface RecordOrigin {
  origin: ModelOrigin;
  span: RecordSpan;
  key?: string | null;
}

/** Local id `localId` of the model `origin` describes, as {@link unifiesByContent} reads it. */
export const recordOrigin = (origin: ModelOrigin, localId: number): RecordOrigin => ({ origin, span: origin.index.get(localId)! });

/** A record's source text. */
export const textOf = (bytes: IfcSourceBytes, span: RecordSpan): string => bytes.decodeUtf8(span.byteOffset, span.byteOffset + span.byteLength);

function contentKeyOf({ origin, span }: RecordOrigin): string | null {
  const normalized = normalizeRecordForContentKey(origin, span);
  if (normalized === null) return null;
  return stepContentKey(normalized, id => {
    const member = origin.index.get(id);
    return member === undefined ? undefined : normalizeRecordForContentKey(origin, member);
  });
}

/**
 * Whether a later record that repeats the GlobalId `earlier` was written
 * under, and meets every other condition for unifying onto it, is unified
 * (#12648, #12720). A container always is ({@link isSharedContainerType}).
 * Anything else is compared by its content key after unit scaling and schema
 * conversion into the merge's target schema and primary units; otherwise the
 * caller keeps it, re-stamped, and reports it. The emit pass (`planModel`) and
 * the drop planner (`PlannerGuids`) both decide through this, so their verdicts
 * agree. The Rust twin is `guid::unifies_by_content`.
 */
export function unifiesByContent(typeUpper: string, earlier: RecordOrigin, later: RecordOrigin): boolean {
  if (isSharedContainerType(typeUpper)) return true;
  // Both keys are kept: a self-merge, or N models repeating one record, reads the earlier once, and a
  // later record compared with several copies (`matchCopy`) is read once too. `null` means the compound
  // expansion budget was exceeded or normalisation failed, so unverified records stay separate.
  const earlierKey = earlier.key !== undefined ? earlier.key : (earlier.key = contentKeyOf(earlier));
  const laterKey = later.key !== undefined ? later.key : (later.key = contentKeyOf(later));
  return earlierKey !== null && laterKey !== null && earlierKey === laterKey;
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

/** What an emitted GlobalId resolves to: the record that wrote it, its unit scale, and whether a later repeat may unify onto it. */
export interface GuidRecord extends GuidShapeSource, RecordOrigin {
  finalId: number;
  scale: number;
  canUnify: boolean;
}

/**
 * Every GlobalId emitted so far, by the record that wrote it, plus the later
 * records written with a new GlobalId because their content differs from that
 * record's (#12648), reported once as a merge warning. The warning names the
 * lowest GlobalIds rather than the first written, as the Rust twin
 * (`guid::KeptApart`) writes records in another order. Each such copy is
 * remembered under the GlobalId it repeats, so a later model carrying the same
 * edit unifies onto it rather than being re-stamped again.
 */
export class MergedGuids extends Map<string, GuidRecord> {
  /** Final id → repeated GlobalId for each kept-apart copy; single source of truth for warnings and releaseOmitted. */
  private readonly keptApartById = new Map<number, string>();
  private readonly copies = new Map<string, Array<{ finalId: number; minted: string }>>();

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
   * only). `untyped` holds each occurrence a later typing relation lost to an
   * earlier one, with that relation's type and the relation itself.
   */
  warnings(
    lines: readonly string[],
    modelOffsets: ReadonlyMap<string, number>,
    untyped: readonly (readonly [number, number, number])[],
  ): string[] {
    if (this.keptApartById.size === 0) return [];
    return keptApartWarnings(lines, this.keptApartById, untyped, modelOffsets, readLeadingGuid);
  }
}
