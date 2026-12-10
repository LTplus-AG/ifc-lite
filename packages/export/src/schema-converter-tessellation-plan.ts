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
 * first point or its coordinates again, is collapsed; any other repeat, or fewer than three
 * distinct points, leaves the loop out.
 */
import { listItems } from './schema-converter-structural-axes.js';
import { slotUnset } from './schema-converter-structural-source.js';
import { parseStepNumber } from './step-slot-grammar.js';
import { withoutComments } from './step-comment-skip.js';

/** One face: its outer loop and any inner loops, as 1-based numbers into the point list. */
export interface Face { outer: number[]; inner: number[][] }
export interface Point {
  token: string;
  coords: readonly number[];
}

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

/** The points of an `IfcCartesianPointList3D` `CoordList`, each with its trimmed STEP tuple and numeric coordinates, or why it is not one. */
export function readPoints(coordList: string | undefined): readonly Point[] | string {
  const members = listItems(coordList);
  const invalid = 'its point list CoordList is not a list of 3D points';
  if (!members?.length) return invalid;
  const points: Point[] = [];
  for (const member of members) {
    const coords = listItems(member)?.map(parseStepNumber);
    if (coords?.length !== 3 || !coords.every(Number.isFinite)) return invalid;
    points.push({ token: member.trim(), coords });
  }
  return points;
}

/** A translated triangle fan gives the signed area vector of a planar loop. */
export function loopArea(loop: readonly number[], points: readonly Point[]): number[] {
  const origin = points[loop[0] - 1].coords;
  const area = [0, 0, 0];
  for (let i = 1; i + 1 < loop.length; i++) {
    const a = points[loop[i] - 1].coords;
    const b = points[loop[i + 1] - 1].coords;
    for (let axis = 0; axis < 3; axis++) {
      const u = (axis + 1) % 3, v = (axis + 2) % 3;
      area[axis] += (a[u] - origin[u]) * (b[v] - origin[v]) - (a[v] - origin[v]) * (b[u] - origin[u]);
    }
  }
  return area;
}

/** Whether `hole` winds with `outerArea` (the signed area vector of its outer loop): its bound is then written `.F.`, since a hole's effective winding opposes its outer loop. */
export function sameWinding(outerArea: readonly number[], hole: readonly number[], points: readonly Point[]): boolean {
  const area = loopArea(hole, points);
  return outerArea[0] * area[0] + outerArea[1] * area[1] + outerArea[2] * area[2] > 0;
}

/**
 * How the faces of a closed set close, each loop in the direction it is written (a hole winding with its outer loop is
 * reversed): `open` unless every edge is met once each way, as the faces of an IfcClosedShell meet; `touching` when a
 * point is reached by fans of faces that share no edge there, as closed parts touching at a point are, which no
 * 2-manifold IfcClosedShell allows.
 */
export function shell(faces: readonly Face[], points: readonly Point[]): 'sealed' | 'open' | 'touching' {
  // Exact while there are under about 9.4e7 points: n^2 fits a double's integers.
  const n = points.length + 1;
  // Each directed edge, and the corner it ends at; each corner's point and the point its edge runs to.
  const ends = new Map<number, number>();
  const at: number[] = [], to: number[] = [];
  for (const { outer, inner } of faces) {
    const outerArea = inner.length > 0 ? loopArea(outer, points) : null;
    for (const loop of outerArea ? [outer, ...inner.map((hole) => sameWinding(outerArea, hole, points) ? [...hole].reverse() : hole)] : [outer]) {
      const first = at.length;
      for (let i = 0; i < loop.length; i++) {
        const p = loop[i], q = loop[(i + 1) % loop.length];
        if (ends.has(p * n + q)) return 'open';
        ends.set(p * n + q, first + (i + 1) % loop.length);
        at.push(p);
        to.push(q);
      }
    }
  }
  // A corner and the corner across its edge, at the same point, are one fan.
  const parent = at.map((_, corner) => corner);
  const find = (c: number): number => { while (parent[c] !== c) c = parent[c] = parent[parent[c]]; return c; };
  for (let corner = 0; corner < at.length; corner++) {
    const twin = ends.get(to[corner] * n + at[corner]);
    if (twin === undefined) return 'open';
    parent[find(corner)] = find(twin);
  }
  // Keyed by the points the set uses: many small sets may share one large point list.
  const fan = new Map<number, number>();
  for (let corner = 0; corner < at.length; corner++) {
    const root = find(corner), seen = fan.get(at[corner]);
    if (seen === undefined) fan.set(at[corner], root); else if (seen !== root) return 'touching';
  }
  return 'sealed';
}

/** `at` without a point repeated back to back (the ring's end meeting its start included), or null when fewer than three distinct points, or any repeat, remain. */
function simple(at: readonly number[]): number[] | null {
  const out = at.filter((p, i) => p !== at[(i + at.length - 1) % at.length]);
  return out.length >= 3 && new Set(out).size === out.length ? out : null;
}

/** The faces of a set over `points`, indexed through `pnIndex` when it is set; a reason when the set cannot be written. */
export function planFaces(points: readonly Point[], pnIndex: string | undefined, faces: readonly Face[]): Plan | string {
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
    // Remove a closing vertex at the same position, keeping the first index for edge matching.
    if (at.length > 1) {
      const first = points[at[0] - 1].coords;
      while (at.length > 1 && points[at[at.length - 1] - 1].coords.every((v, i) => v === first[i])) at.pop();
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

/**
 * The faces of an open set grouped into patches that share a point, as the face
 * numbers of each, in order of first face: an IfcConnectedFaceSet's faces are
 * arcwise connected, so each patch becomes its own set.
 */
export function patches(faces: readonly Face[]): number[][] {
  const parent = new Map<number, number>();
  const find = (p: number): number => {
    let r = p;
    for (let next = parent.get(r); next !== undefined && next !== r; next = parent.get(r)) r = next;
    // Path compression keeps a large mesh's chain of shared points short.
    for (let q = p; q !== r;) { const next = parent.get(q)!; parent.set(q, r); q = next; }
    return r;
  };
  for (const { outer, inner } of faces) for (const p of [...outer, ...inner.flat()]) parent.set(find(p), find(outer[0]));
  const groups = new Map<number, number[]>();
  faces.forEach(({ outer }, i) => {
    const key = find(outer[0]);
    const group = groups.get(key);
    if (group) group.push(i); else groups.set(key, [i]);
  });
  return [...groups.values()];
}
