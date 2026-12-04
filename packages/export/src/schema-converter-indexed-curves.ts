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
 * is refused, naming the segment (and so is its point list, which the export would otherwise refuse first without saying why). A curve whose lists the pre-pass cannot read
 * is left alone (the export then refuses it as before); one whose indices fall
 * outside its list throws. Armed only for an unedited full export, like the
 * other pre-passes.
 */
import { listItems } from './schema-converter-structural-axes.js';
import { slotRef, slotUnset, type SourceRecords } from './schema-converter-structural-source.js';
import { parseStepNumber } from './step-slot-grammar.js';

const CURVE = 'IFCINDEXEDPOLYCURVE';
const POINT_LISTS: Readonly<Record<string, number>> = { IFCCARTESIANPOINTLIST2D: 2, IFCCARTESIANPOINTLIST3D: 3 };
const SEGMENT = /^\s*(IFCLINEINDEX|IFCARCINDEX)\s*\(\s*(\(.*\))\s*\)\s*$/is;

const isIndex = (s: string): boolean => /^\s*\d+\s*$/.test(s);
const indexList = (token: string): number[] | null => {
  const items = listItems(token);
  return items && items.every(isIndex) ? items.map(Number) : null;
};

interface Curve {
  list: number;
  /** The 1-based point indices the polyline runs through, in order; null when the curve has no `Segments`. */
  through: readonly number[] | null;
}

export class IndexedCurveConversion {
  private readonly curves = new Map<number, Curve>();
  private readonly refused = new Map<number, string>();
  private readonly omitted = new Set<number>();
  private source: SourceRecords | undefined;
  private readonly pointIds = new Map<number, Map<number, number>>();
  private readonly lists = new Map<number, readonly string[]>();
  private readonly pending: string[] = [];
  private written = 0;
  /** The exporter's express-id allocator, for the records written. */
  ids: () => number = () => { throw new Error('indexed curve conversion has no id allocator'); };

  get armed(): boolean { return this.curves.size > 0 || this.refused.size > 0; }

  /** Reads the source; arms nothing unless it is an IFC4 or IFC4X3 source going to IFC2X3. */
  fromSource(source: SourceRecords, from: string, to: string): void {
    if (to !== 'IFC2X3' || (from !== 'IFC4' && from !== 'IFC4X3')) return;
    this.source = source;
    const naming = new Map<number, number>();
    for (const id of source.ids(CURVE)) {
      const slots = source.slots(id);
      const list = slotRef(slots?.[0]);
      if (slots?.length !== 3 || list === null) continue;
      const dim = POINT_LISTS[source.type(list) ?? ''];
      const points = dim === undefined ? null : this.readList(list, dim);
      if (!points) continue;
      const segments = this.readSegments(id, slots[1]);
      if (segments === undefined) continue;
      if ('refusal' in segments) { this.refused.set(id, segments.refusal); this.refused.set(list, segments.refusal); continue; } // the list is refused too, with the arc's reason, not the generic one
      this.curves.set(id, { list, through: segments.through });
      naming.set(list, (naming.get(list) ?? 0) + 1);
    }
    if (naming.size === 0) return;
    const uses = source.referrers(new Set(naming.keys()));
    for (const [list, n] of naming) if (uses.get(list) === n) this.omitted.add(list);
  }

  /** The points of a 2D or 3D list as `(x,y[,z])` tokens, or null when the list is not that. */
  private readList(list: number, dim: number): readonly string[] | null {
    const known = this.lists.get(list);
    if (known) return known;
    const members = listItems(this.source!.slots(list)?.[0]);
    if (!members || members.length === 0) return null;
    for (const m of members) {
      const coords = listItems(m);
      if (coords?.length !== dim || !coords.every((n) => Number.isFinite(parseStepNumber(n)))) return null;
    }
    const points = members.map((m) => m.trim());
    this.lists.set(list, points);
    return points;
  }

  /**
   * The indices a `Segments` slot runs through (`through` null for `$`), a
   * refusal for an arc, or undefined for a slot this pre-pass cannot read. The
   * indices are checked against the list when the curve is written.
   */
  private readSegments(id: number, token: string): { through: readonly number[] | null } | { refusal: string } | undefined {
    if (slotUnset(token)) return { through: null };
    const segments = listItems(token);
    if (!segments || segments.length === 0) return undefined;
    const through: number[] = [];
    for (const segment of segments) {
      const match = SEGMENT.exec(segment);
      if (!match) return undefined;
      if (match[1].toUpperCase() === 'IFCARCINDEX') {
        return { refusal: `Cannot convert #${id} (IfcIndexedPolyCurve) to IFC2X3: it has an IfcArcIndex segment, and IFC2X3 has no polyline that is exactly an arc.` };
      }
      const run = indexList(match[2]);
      if (!run || run.length < 2) return undefined;
      if (through.length > 0) {
        if (through[through.length - 1] !== run[0]) return undefined;
        run.shift();
      }
      through.push(...run);
    }
    return { through };
  }

  /** Whether `id` is a record this conversion writes, omits or refuses. */
  touches(id: number): boolean { return this.curves.has(id) || this.omitted.has(id) || this.refused.has(id); }

  /** The converted line for a curve at its own id, null for an omitted point list, undefined for any other record. */
  apply(id: number): string | null | undefined {
    if (this.omitted.has(id)) return null;
    const refusal = this.refused.get(id);
    if (refusal !== undefined) throw new Error(refusal);
    const curve = this.curves.get(id);
    return curve ? this.write(id, curve) : undefined;
  }

  private write(id: number, curve: Curve): string {
    const points = this.lists.get(curve.list)!;
    const through = curve.through ?? points.map((_, i) => i + 1);
    for (const index of through) {
      if (index < 1 || index > points.length) {
        throw new Error(`Cannot convert #${id} (IfcIndexedPolyCurve) to IFC2X3: a segment names index ${index} of ${points.length}.`);
      }
    }
    if (through.length < 2) throw new Error(`Cannot convert #${id} (IfcIndexedPolyCurve) to IFC2X3: it has fewer than two points.`);
    const used = this.pointIds.get(curve.list) ?? new Map<number, number>();
    this.pointIds.set(curve.list, used);
    const refs = through.map((index) => {
      let pid = used.get(index);
      if (pid === undefined) {
        pid = this.ids();
        used.set(index, pid);
        this.pending.push(`#${pid}=IFCCARTESIANPOINT(${points[index - 1]});`);
      }
      return `#${pid}`;
    });
    this.written++;
    return `#${id}=IFCPOLYLINE((${refs.join(',')}));`;
  }

  /** Records written so far, to append after the source records. */
  added(): string[] { return this.pending.splice(0); }

  warnings(): string[] {
    return this.written === 0 ? [] : [`${this.written} IfcIndexedPolyCurve(s) were written as IfcPolyline through the same points, which IFC2X3 lacks the indexed form of (#12611).`];
  }
}

/** `line` through the conversion: the final record text, null for an omitted record, undefined for any other. */
export function indexedCurveRecord(curves: IndexedCurveConversion, line: string): string | null | undefined {
  const id = Number(/^\s*#(\d+)/.exec(line)?.[1]);
  return curves.touches(id) ? curves.apply(id) : undefined;
}
