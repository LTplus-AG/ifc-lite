/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The records `placeEachObjectOnce` (`schema-ifc2x3-placements.ts`) reads, and
 * where a grid placement resolves to, by the geometry reader's rules
 * (`rust/geometry/src/placement/grid.rs`): the intersection of the two axes'
 * chords, each shifted along its left normal by its offset, lifted by the
 * third offset, its +X turned towards a second intersection. Twin of
 * `rust/export/src/schema_ifc2x3_records.rs`.
 */

import { withoutComments } from './step-comment-skip.js';
import { formatStepReal } from '@ifc-lite/data';
import { readStepSlots, splitStepListBody, unwrapStepListSlot } from './step-argument-parser.js';
import { stepRecordHead } from './step-record-frame.js';
import { skipStepTrivia } from './step-slot-grammar.js';

export const LOCAL = 'IFCLOCALPLACEMENT';
export const GRID_PLACEMENT = 'IFCGRIDPLACEMENT';
export const INTERSECTION = 'IFCVIRTUALGRIDINTERSECTION';
/** `IfcProduct.ObjectPlacement`, the same slot on every IFC2X3 product. */
export const OBJECT_PLACEMENT = 5;
/** IfcGrid's `UAxes`, `VAxes`, `WAxes`. */
const GRID_AXIS_SLOTS = [7, 8, 9];
/** The reader's tolerance for a degenerate axis, direction or crossing. */
export const EPS = 1e-9;

export type Vec2 = [number, number];
export type Vec3 = [number, number, number];

export interface Rec { readonly id: number; readonly type: string; readonly text: string; readonly open: number }

/** A grid placement's frame in its grid's: where it is, and the +X turn, if any. */
export interface GridFrame { readonly at: Vec3; readonly turn: Vec2 | null }

/**
 * A reference slot's id, STEP whitespace and comments around it allowed, as
 * Rust `ref_id` (`slot_ref`) reads it: a comment inside `#/*c*\/5` parts the
 * token, as core's `parse_ref` reads it, so that is no reference (#14048).
 */
export function refId(token: string | undefined): number | null {
  const text = token ?? '';
  const start = skipStepTrivia(text, 0);
  const m = start < 0 ? null : /^#\s*(\d+)/.exec(text.slice(start));
  return m && skipStepTrivia(text, start + m[0].length) === text.length ? Number(m[1]) : null;
}

export function num(token: string): number | null {
  const t = withoutComments(token);
  if (t === '' || !/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(t)) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

export function list(token: string | undefined): string[] | null {
  const unwrapped = token === undefined ? null : unwrapStepListSlot(token);
  return unwrapped ? splitStepListBody(unwrapped.body) : null;
}

export function numbers(token: string | undefined, min: number, max: number): number[] | null {
  const items = list(token);
  if (!items || items.length < min || items.length > max) return null;
  const values = items.map(num);
  return values.every((v): v is number => v !== null) ? values : null;
}

export function triple(v: readonly number[]): string {
  return `(${v.map(formatStepReal).join(',')})`;
}

export class Records {
  readonly list: (Rec | null)[] = [];
  // Store one-based row positions for nearby IDs. The allocation depends
  // only on record count, never on the largest ID in an untrusted file.
  // Sparse IDs keep Map semantics, including last record wins.
  private readonly positions: Uint32Array;
  private readonly sparse = new Map<number, Rec>();

  private constructor(count: number) {
    this.positions = new Uint32Array(count * 2);
  }

  private readonly split = new Map<number, string[] | null>();
  private owners: Map<number, number | null> | null = null;
  maxId = 0;

  static *read(lines: readonly string[]): Generator<void, Records> {
    const records = new Records(lines.length);
    for (const text of lines) {
      if ((records.list.length & 1023) === 0) yield;
      const head = stepRecordHead(text);
      if (!head) {
        records.list.push(null);
        continue;
      }
      const id = Number(/#\s*(\d+)/.exec(text)![1]);
      const rec = { id, type: text.slice(head.typeStart, head.typeEnd).toUpperCase(), text, open: head.open };
      if (id < records.positions.length) records.positions[id] = records.list.length + 1;
      else records.sparse.set(id, rec);
      if (id > records.maxId) records.maxId = id;
      records.list.push(rec);
    }
    return records;
  }

  get(id: number | null, type?: string): Rec | undefined {
    if (id === null) return undefined;
    const rec = id < this.positions.length ? this.list[this.positions[id] - 1] : this.sparse.get(id);
    return rec && (type === undefined || rec.type === type) ? rec : undefined;
  }

  slots(rec: Rec | undefined): string[] | null {
    if (!rec) return null;
    if (!this.split.has(rec.id)) this.split.set(rec.id, readStepSlots(rec.text)?.slots.slice() ?? null);
    return this.split.get(rec.id)!;
  }

  /** The coordinates of a point or the ratios of a direction, by id. */
  vector(token: string | undefined, type: string): number[] | null {
    return numbers(this.slots(this.get(refId(token), type))?.[0], 2, 3);
  }

  /**
   * An axis's chord, with its sense, as origin and direction; null when it
   * does not read, or when `straight` and the polyline bends.
   */
  private axisLine(id: number, straight: boolean): { o: Vec2; d: Vec2 } | null {
    const axis = this.slots(this.get(id, 'IFCGRIDAXIS'));
    const points = list(this.slots(this.get(refId(axis?.[1]), 'IFCPOLYLINE'))?.[0]);
    if (!axis || !points || points.length < 2 || (straight && points.length !== 2)) return null;
    const a = this.vector(points[0], 'IFCCARTESIANPOINT');
    const b = this.vector(points[points.length - 1], 'IFCCARTESIANPOINT');
    if (!a || !b) return null;
    let d: Vec2 = [b[0] - a[0], b[1] - a[1]];
    if (Math.sqrt(d[0] * d[0] + d[1] * d[1]) < EPS) return null;
    if (withoutComments(axis[2] ?? '').toUpperCase() === '.F.') d = [-d[0], -d[1]];
    return { o: [a[0], a[1]], d };
  }

  /**
   * An intersection's point in its grid's frame, as the geometry reader takes
   * it (each axis by its chord); null when it does not read. With `straight`,
   * also null when an axis bends, where another reader may follow the bend.
   */
  crossing(id: number | null, straight = false): Vec3 | null {
    const s = this.slots(this.get(id, INTERSECTION));
    const axes = list(s?.[0])?.map(refId);
    if (!s || !axes || axes.length !== 2 || axes.includes(null)) return null;
    const offsets = withoutComments(s[1] ?? '') === '$' ? [0, 0] : numbers(s[1], 2, 3);
    const a = this.axisLine(axes[0]!, straight);
    const b = this.axisLine(axes[1]!, straight);
    if (!offsets || !a || !b) return null;
    const shifted = ({ o, d }: { o: Vec2; d: Vec2 }, by: number): Vec2 => {
      const len = Math.sqrt(d[0] * d[0] + d[1] * d[1]);
      return [o[0] + (-d[1] / len) * by, o[1] + (d[0] / len) * by];
    };
    const pa = shifted(a, offsets[0]);
    const pb = shifted(b, offsets[1]);
    const denom = a.d[0] * b.d[1] - a.d[1] * b.d[0];
    if (Math.abs(denom) < EPS) return null;
    const t = ((pb[0] - pa[0]) * b.d[1] - (pb[1] - pa[1]) * b.d[0]) / denom;
    return [pa[0] + t * a.d[0], pa[1] + t * a.d[1], offsets[2] ?? 0];
  }

  /**
   * Where a grid placement (IFC2X3 layout) sits in its grid's frame, to write
   * as a plain position: null over a bent axis, which is left as it was.
   */
  gridFrame(g: readonly string[]): GridFrame | null {
    const at = this.crossing(refId(g[0]), true);
    if (!at) return null;
    if (withoutComments(g[1]) === '$') return { at, turn: null };
    const toward = this.crossing(refId(g[1]), true);
    const ratios = toward ? null : this.vector(g[1], 'IFCDIRECTION');
    const v = toward ? [toward[0] - at[0], toward[1] - at[1]] : ratios;
    if (!v) return null;
    const norm = Math.sqrt(v[0] * v[0] + v[1] * v[1]);
    if (!Number.isFinite(norm)) return null;
    return { at, turn: norm < EPS ? null : [v[0] / norm, v[1] / norm] };
  }

  /** The `ObjectPlacement` of the first grid listing an axis of the intersection, as a slot value. */
  gridPlacementOf(intersection: number | null): string {
    const axis = refId(list(this.slots(this.get(intersection, INTERSECTION))?.[0])?.[0]);
    const placement = axis === null ? undefined : this.axisOwners().get(axis);
    return placement === undefined || placement === null ? '$' : `#${placement}`;
  }

  /** Each grid axis's first listing grid's `ObjectPlacement`, read once: a pass may free many grid placements. */
  private axisOwners(): Map<number, number | null> {
    if (this.owners) return this.owners;
    this.owners = new Map();
    for (const rec of this.list) {
      if (rec?.type !== 'IFCGRID') continue;
      const s = this.slots(rec);
      if (!s) continue;
      const placement = refId(s[OBJECT_PLACEMENT]);
      for (const i of GRID_AXIS_SLOTS) {
        for (const m of list(s[i]) ?? []) {
          const axis = refId(m);
          if (axis !== null && !this.owners.has(axis)) this.owners.set(axis, placement);
        }
      }
    }
    return this.owners;
  }
}
