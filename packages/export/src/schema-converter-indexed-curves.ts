/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC4 / IFC4X3 -> IFC2X3: an indexed poly curve made of straight segments
 * becomes an `IfcPolyline` (#12611). Twin of `rust/export/src/schema_indexed_curves.rs`.
 *
 * IFC2X3 has no `IfcIndexedPolyCurve`, `IfcCartesianPointList2D` or
 * `IfcLineIndex`, and each is a non-rooted resource that cannot be proxied, so
 * the export used to refuse the file. A curve whose `Segments` is `$` or holds
 * only `IfcLineIndex` values is exactly a polyline through the listed points,
 * so this pre-pass reads the source once and rewrites:
 *
 * - the curve stays at its own id (every `IfcShapeRepresentation.Items`,
 *   `IfcStyledItem.Item` or profile naming it stays valid) as
 *   `IfcPolyline((#points))`, with one `IfcCartesianPoint` per point used (2D or
 *   3D as its list is), shared by every curve over the same list; a closed
 *   curve names its first point again, as it did through the same index;
 * - with no `Segments` the polyline runs through the whole list in order;
 *   with `IfcLineIndex` runs it follows them, a run starting at the point the
 *   previous one ended at, and a run that starts anywhere else leaves the curve
 *   as it was;
 * - the point list is omitted, but only when no other record names it.
 *
 * An `IfcArcIndex` segment has no exact IFC2X3 polyline equivalent: the curve
 * is refused, naming the segment (and so is its point list, which the export
 * would otherwise refuse first without saying why). A curve whose lists the
 * pre-pass cannot read, or whose indices fall outside its list, is left alone,
 * so the export refuses it as before. Armed only for an unedited full export,
 * like the other pre-passes.
 */
import type { ConversionLossEntry } from './schema-conversion-loss-report.js';
import { listItems } from './schema-converter-structural-axes.js';
import { slotRef, slotUnset, type SourceRecords } from './schema-converter-structural-source.js';
import { parseStepNumber } from './step-slot-grammar.js';
import { withoutComments } from './step-comment-skip.js';

const CURVE = 'IFCINDEXEDPOLYCURVE';
const POINT_LISTS: Readonly<Record<string, number>> = { IFCCARTESIANPOINTLIST2D: 2, IFCCARTESIANPOINTLIST3D: 3 };
const SEGMENT = /^\s*(IFCLINEINDEX|IFCARCINDEX)\s*\(\s*(\(.*\))\s*\)\s*$/is;

const isIndex = (s: string): boolean => /^\s*\+?\d+\s*$/.test(s); // STEP allows the sign on a positive integer
const indexList = (token: string): number[] | null => {
  const items = listItems(token);
  return items && items.every(isIndex) ? items.map(Number) : null;
};

/** The point tokens of a 2D or 3D list as `(x,y[,z])`, or null when the list is not that. */
function readList(source: SourceRecords, list: number, dim: number): readonly string[] | null {
  const members = listItems(source.slots(list)?.[0]);
  if (!members || members.length === 0) return null;
  for (const m of members) {
    const coords = listItems(m);
    if (coords?.length !== dim || !coords.every((n) => Number.isFinite(parseStepNumber(n)))) return null;
  }
  return members.map((m) => m.trim());
}

/**
 * The indices a `Segments` slot runs through (null for `$`), a refusal for an
 * arc, or undefined for a slot this pre-pass cannot read.
 */
function readSegments(id: number, token: string): { through: readonly number[] | null } | { refusal: string } | undefined {
  if (slotUnset(token)) return { through: null };
  const segments = listItems(token);
  if (!segments || segments.length === 0) return undefined;
  const through: number[] = [];
  for (const segment of segments) {
    const match = SEGMENT.exec(withoutComments(segment)); // STEP comments may part its tokens
    if (!match) return undefined;
    if (match[1].toUpperCase() === 'IFCARCINDEX') {
      return { refusal: `Cannot convert #${id} (IfcIndexedPolyCurve) to IFC2X3: it has an IfcArcIndex segment, and IFC2X3 has no polyline that is exactly an arc.` };
    }
    const run = indexList(match[2]);
    if (!run || run.length < 2) return undefined;
    if (through.length > 0 && through[through.length - 1] !== run[0]) return undefined;
    // A loop, not a spread: a run is LIST [2:?], so it can outgrow the argument limit.
    for (let i = through.length > 0 ? 1 : 0; i < run.length; i++) through.push(run[i]);
  }
  return { through };
}

interface Curve {
  list: number;
  /** The 1-based point indices the polyline runs through, in order. */
  through: readonly number[];
  /** Whether it set `SelfIntersect`, which IfcPolyline has no slot for. */
  flagged: boolean;
}

/** Whether slot `slot` of a record holds a value, `$` and a missing slot being none. */
const populated = (source: SourceRecords, id: number, slot: number): boolean => {
  const value = source.slots(id)?.[slot];
  return value !== undefined && !slotUnset(value);
};

export class IndexedCurveConversion {
  private readonly curves = new Map<number, Curve>();
  private readonly refused = new Map<number, string>();
  private readonly omitted = new Set<number>();
  private readonly claims = new Map<number, number>();
  /** Omitted point lists that carried a `TagList`, which IfcCartesianPoint has no slot for. */
  private readonly tagged = new Set<number>();
  /** Point lists read, null for one this pre-pass cannot read, so it is read once. */
  private readonly lists = new Map<number, readonly string[] | null>();
  private readonly pointIds = new Map<number, Map<number, number>>();
  private readonly pending: string[] = [];
  private written = 0;
  private droppedFlags = 0;
  private droppedTags = 0;
  /** The exporter's express-id allocator, for the records written. */
  ids: () => number = () => { throw new Error('indexed curve conversion has no id allocator'); };

  get armed(): boolean { return this.curves.size > 0 || this.refused.size > 0; }

  /** Per point list, how many converted curves reference it (for shared-list omission with tessellation). */
  listClaims(): ReadonlyMap<number, number> { return this.claims; }

  /** Reads the source; arms nothing unless it is an IFC4 or IFC4X3 source going to IFC2X3. */
  fromSource(source: SourceRecords, from: string, to: string): void {
    if (to !== 'IFC2X3' || (from !== 'IFC4' && from !== 'IFC4X3')) return;
    for (const id of source.ids(CURVE)) {
      const slots = source.slots(id);
      const list = slotRef(slots?.[0]);
      if (slots?.length !== 3 || list === null) continue;
      const dim = POINT_LISTS[source.type(list) ?? ''];
      if (dim === undefined) continue;
      let points = this.lists.get(list);
      if (points === undefined) this.lists.set(list, points = readList(source, list, dim));
      if (!points) continue;
      const segments = readSegments(id, slots[1]);
      if (segments === undefined) continue;
      if ('refusal' in segments) {
        this.refused.set(id, segments.refusal);
        // The list is refused too, with its first arc curve's reason, not the generic one.
        if (!this.refused.has(list)) this.refused.set(list, segments.refusal);
        continue;
      }
      const through = segments.through ?? points.map((_, i) => i + 1);
      if (through.length < 2 || through.some((i) => i < 1 || i > points.length)) continue;
      this.curves.set(id, { list, through, flagged: !slotUnset(slots[2]) });
      this.claims.set(list, (this.claims.get(list) ?? 0) + 1);
    }
    if (this.claims.size === 0) return;
    const uses = source.referrers(new Set(this.claims.keys()));
    for (const [list, n] of this.claims) {
      if (uses.get(list) !== n) continue;
      this.omitted.add(list);
      if (populated(source, list, 1)) this.tagged.add(list);
    }
  }

  /** The converted line for a curve at its own id, null for an omitted point list, undefined for any other record. */
  apply(id: number): string | null | undefined {
    if (this.omitted.has(id)) {
      if (this.tagged.has(id)) this.droppedTags++;
      return null;
    }
    const refusal = this.refused.get(id);
    if (refusal !== undefined) throw new Error(refusal);
    const curve = this.curves.get(id);
    return curve ? this.write(id, curve) : undefined;
  }

  private write(id: number, curve: Curve): string {
    const points = this.lists.get(curve.list)!;
    let used = this.pointIds.get(curve.list);
    if (!used) this.pointIds.set(curve.list, used = new Map());
    const refs = curve.through.map((index) => {
      let pid = used.get(index);
      if (pid === undefined) {
        pid = this.ids();
        used.set(index, pid);
        this.pending.push(`#${pid}=IFCCARTESIANPOINT(${points[index - 1]});`);
      }
      return `#${pid}`;
    });
    this.written++;
    if (curve.flagged) this.droppedFlags++;
    return `#${id}=IFCPOLYLINE((${refs.join(',')}));`;
  }

  /** Records written so far, to append after the source records. */
  added(): string[] { return this.pending.splice(0); }

  warnings(): string[] {
    return indexedCurveWarnings(this.written, this.droppedFlags, this.droppedTags);
  }

  /**
   * The loss preview's view of the same reading: every curve written as a
   * polyline and every point list omitted is handled, and reported only for an
   * attribute it held that the polyline has no slot for, and every other
   * curve written is in `converted`. Refused curves are left to the preview's own
   * `blocked` entry.
   */
  preview(source: SourceRecords): { entries: ConversionLossEntry[]; converted: ConversionLossEntry[]; handled: ReadonlySet<number>; listClaims: ReadonlyMap<number, number> } {
    const handled = new Set<number>();
    const entries: ConversionLossEntry[] = [];
    const lost = (sourceType: string, targetType: string, ids: Iterable<number>, slot: number, attribute: string): number[] => {
      const expressIds: number[] = [];
      for (const id of ids) {
        handled.add(id);
        if (populated(source, id, slot)) expressIds.push(id);
      }
      if (expressIds.length) entries.push({ sourceType, targetType, kind: 'lossy', droppedAttributes: [attribute], count: expressIds.length, expressIds });
      return expressIds;
    };
    const flagged = new Set(lost(CURVE, 'IFCPOLYLINE', this.curves.keys(), 2, 'SelfIntersect'));
    for (const type of Object.keys(POINT_LISTS)) lost(type, 'IFCCARTESIANPOINT', [...this.omitted].filter((id) => source.type(id) === type), 1, 'TagList');
    const curves = [...this.curves.keys()].filter((id) => !flagged.has(id));
    const converted: ConversionLossEntry[] = curves.length ? [{ sourceType: CURVE, targetType: 'IFCPOLYLINE', kind: 'renamed', droppedAttributes: [], count: curves.length, expressIds: curves }] : [];
    return { entries, converted, handled, listClaims: this.claims };
  }
}

/** The export's report of the conversion; the Rust twin writes the same lines. */
export function indexedCurveWarnings(written: number, flags: number, tags: number): string[] {
  if (written === 0) return [];
  const out = [`${written} IfcIndexedPolyCurve(s) were written as IfcPolyline through the same points, which IFC2X3 lacks the indexed form of (#12611).`];
  if (flags + tags > 0) out.push(`${flags} SelfIntersect flag(s) and ${tags} point-list TagList(s) were dropped: IfcPolyline and IfcCartesianPoint have no slot for them (#12611).`);
  return out;
}

/** `line` through the conversion: the final record text, null for an omitted record, undefined for any other. */
export function indexedCurveRecord(curves: IndexedCurveConversion, line: string): string | null | undefined {
  return curves.apply(Number(/^\s*#(\d+)/.exec(line)?.[1]));
}

/** The loss preview of the conversion above, or undefined when it does not apply (#12611). */
export function previewIndexedCurves(source: SourceRecords, from: string, to: string): ReturnType<IndexedCurveConversion['preview']> | undefined {
  try {
    const conversion = new IndexedCurveConversion();
    conversion.fromSource(source, from, to);
    return conversion.armed ? conversion.preview(source) : undefined;
  } catch (error) {
    // The preview never throws (#4206): the type-level classification stands, as for the other pre-passes.
    console.warn('[analyzeConversionLoss] Could not evaluate indexed poly curves', error);
    return undefined;
  }
}
