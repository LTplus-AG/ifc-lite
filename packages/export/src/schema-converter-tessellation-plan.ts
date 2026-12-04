/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The faces of one tessellated set, checked and resolved to point numbers
 * before anything is written (#12565). Twin of the planning half of
 * `rust/export/src/schema_tessellation_plan.rs`.
 *
 * Every index a face names is resolved first, whether or not its loop is later
 * left out, so a set either converts whole or is refused whole. A loop then
 * keeps one entry per point (an IfcPolyLoop's points are UNIQUE and need three,
 * IFC2X3 WR21): a point repeated back to back, as a ring closed by naming its
 * first point again, is collapsed; any other repeat, or fewer than three
 * distinct points, leaves the loop out.
 */
import { listItems } from './schema-converter-structural-axes.js';
import { slotUnset } from './schema-converter-structural-source.js';
import { parseStepNumber } from './step-slot-grammar.js';
import { withoutComments } from './step-comment-skip.js';

/** One face: its outer loop and any inner loops, as 1-based numbers into the point list. */
export interface Face { outer: number[]; inner: number[][] }
export interface Plan {
  faces: Face[];
  /** Faces left out for want of a valid outer loop. */
  left: number;
  /** Whether a loop left out, outer or inner (a dropped face's holes included), named three or more distinct points: it may have had area, so the shell is open. */
  opened: boolean;
  /** Inner loops of the faces kept that were left out for fewer than three distinct points, or a repeat: the hole is filled. */
  innerLeft: number;
}

// A STEP integer may carry a sign; a leading `+` is still an index, and `0` or a negative one fails the bounds check later.
const isIndex = (s: string): boolean => /^\+?\d+$/.test(s);
export const indexList = (token: string | undefined): number[] | null => {
  // A comment reads as a space: `1/* corner */` is the index 1, `1/* c */2` is not one index.
  const items = listItems(token)?.map(withoutComments);
  return items?.every(isIndex) ? items.map(Number) : null;
};

/** The points of an `IfcCartesianPointList3D` `CoordList`, each as its trimmed tuple, or why it is not one. */
export function readPoints(coordList: string | undefined): readonly string[] | string {
  const members = listItems(coordList);
  if (!members || members.length === 0 || members.some((m) => listItems(m)?.length !== 3 || !listItems(m)!.every((n) => Number.isFinite(parseStepNumber(n))))) {
    return 'its point list CoordList is not a list of 3D points';
  }
  return members.map((m) => m.trim());
}

/** `at` without a point repeated back to back (the ring's end meeting its start included), or null when fewer than three distinct points, or any repeat, remain. */
function simple(at: readonly number[]): number[] | null {
  const out = at.filter((p, i) => p !== at[(i + at.length - 1) % at.length]);
  return out.length >= 3 && new Set(out).size === out.length ? out : null;
}

/** The faces of a set over `points`, indexed through `pnIndex` when it is set; a reason when the set cannot be written. */
export function planFaces(points: readonly string[], pnIndex: string | undefined, faces: readonly Face[]): Plan | string {
  const pn = indexList(pnIndex);
  if (!slotUnset(pnIndex) && pn === null) return 'its PnIndex is not a list of indices';
  const reach = pn ? pn.length : points.length;
  const resolve = (indices: readonly number[]): number[] | string => {
    const at: number[] = [];
    for (const index of indices) {
      if (index < 1 || index > reach) return `a face names index ${index} of ${reach}`;
      const point = pn ? pn[index - 1] : index;
      if (point < 1 || point > points.length) return `PnIndex names point ${point} of ${points.length}`;
      at.push(point);
    }
    return at;
  };
  const resolved: Face[] = [];
  for (const face of faces) {
    const outer = resolve(face.outer);
    if (typeof outer === 'string') return outer;
    const inner: number[][] = [];
    for (const loop of face.inner) {
      const at = resolve(loop);
      if (typeof at === 'string') return at;
      inner.push(at);
    }
    resolved.push({ outer, inner });
  }
  const kept: Face[] = [];
  let innerLeft = 0, opened = false;
  // A loop left out over three or more distinct points may have had area: a dropped face leaves a gap, a filled hole
  // leaves the faces that met it with an edge of their own.
  const spans = (at: readonly number[]): boolean => new Set(at).size >= 3;
  for (const { outer, inner } of resolved) {
    const loop = simple(outer);
    // The face goes with its holes, whose edges the faces of each hole's walls met too.
    if (!loop) { opened ||= spans(outer) || inner.some(spans); continue; }
    const holes: number[][] = [];
    for (const at of inner) {
      const hole = simple(at);
      if (hole) holes.push(hole); else { innerLeft++; opened ||= spans(at); }
    }
    kept.push({ outer: loop, inner: holes });
  }
  return kept.length === 0 ? 'it has no face with a loop of three distinct points' : { faces: kept, left: resolved.length - kept.length, opened, innerLeft };
}
