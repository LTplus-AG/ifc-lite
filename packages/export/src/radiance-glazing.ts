/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Radiance glazing geometry simplification.
 *
 * Radiance's `glass` primitive models an entire thin glazing unit as a single
 * polygon sheet. IFC models typically represent window panes as closed extruded
 * solids (two opposite faces) or as multi-pane assemblies (double/triple glazing)
 * inside one `IfcWindow` element. Emitting every face of a closed solid with the
 * unit's visual transmittance `T` causes rays to attenuate twice (`T²`, or `T⁴`
 * for a double-glazed solid pair).
 *
 * This module:
 *  1. Splits each glazing element's triangles into welded connected components.
 *  2. Collapses each thin planar solid pane (or double-sided zero-thickness sheet)
 *     onto one single-sided mid-plane sheet carrying the unit's full `T`.
 *  3. Deduplicates stacked parallel panes belonging to the same glazing unit
 *     (same `expressId`, parallel normal, cavity <= 0.30 m, overlapping 2D
 *     footprint) into one mid-plane sheet, while keeping side-by-side casements
 *     and angled corner panes distinct.
 *  4. For non-planar closed glazing solids that cannot be collapsed to a plane,
 *     splits transmittance across the entry/exit faces (`sqrt(T)`).
 */

import type { RadianceMaterialLibrary } from './radiance-materials.js';
import type { RadianceMaterialInfo } from './radiance-types.js';

export type Vec3 = readonly [number, number, number];
export type Tri3D = readonly [Vec3, Vec3, Vec3];

export interface GlazingSubmeshInput {
  readonly material: RadianceMaterialInfo;
  readonly triangles: readonly Tri3D[];
}

export interface GlazingOutputGroup {
  readonly material: RadianceMaterialInfo;
  readonly triangles: readonly Tri3D[];
}

const WELD_SCALE = 1e4; // 0.1 mm vertex weld precision
const PARALLEL_COS = 0.98;
const PLANE_TOL_M = 0.005;
const MAX_PANE_THICKNESS_M = 0.30;
const MIN_MAIN_FACE_AREA_FRAC = 0.55;
const MIN_OPPOSITE_FACE_RATIO = 0.50;
const MIN_STACK_OVERLAP_FRAC = 0.50;

function dot(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function triGeom(t: Tri3D): { normal: Vec3; area: number; centroid: Vec3 } {
  const [p0, p1, p2] = t;
  const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
  const vx = p2[0] - p0[0], vy = p2[1] - p0[1], vz = p2[2] - p0[2];
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const mag = Math.hypot(nx, ny, nz);
  const normal: Vec3 = mag > 1e-12 ? [nx / mag, ny / mag, nz / mag] : [0, 0, 1];
  return {
    normal,
    area: 0.5 * mag,
    centroid: [(p0[0] + p1[0] + p2[0]) / 3, (p0[1] + p1[1] + p2[1]) / 3, (p0[2] + p1[2] + p2[2]) / 3],
  };
}

function canonicalAxis(n: Vec3): Vec3 {
  if (Math.abs(n[0]) > 1e-6) return n[0] < 0 ? [-n[0], -n[1], -n[2]] : n;
  if (Math.abs(n[1]) > 1e-6) return n[1] < 0 ? [-n[0], -n[1], -n[2]] : n;
  return n[2] < 0 ? [-n[0], -n[1], -n[2]] : n;
}

function orthonormalBasis(axis: Vec3): [Vec3, Vec3] {
  const ref: Vec3 = Math.abs(axis[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  const ux = ref[1] * axis[2] - ref[2] * axis[1];
  const uy = ref[2] * axis[0] - ref[0] * axis[2];
  const uz = ref[0] * axis[1] - ref[1] * axis[0];
  const uLen = Math.hypot(ux, uy, uz) || 1;
  const u: Vec3 = [ux / uLen, uy / uLen, uz / uLen];
  const v: Vec3 = [
    axis[1] * u[2] - axis[2] * u[1],
    axis[2] * u[0] - axis[0] * u[2],
    axis[0] * u[1] - axis[1] * u[0],
  ];
  return [u, v];
}

function shiftTrianglesAlongAxis(tris: readonly Tri3D[], axis: Vec3, delta: number): Tri3D[] {
  if (Math.abs(delta) < 1e-7) return [...tris];
  const dx = axis[0] * delta, dy = axis[1] * delta, dz = axis[2] * delta;
  return tris.map(([p0, p1, p2]) => [
    [p0[0] + dx, p0[1] + dy, p0[2] + dz],
    [p1[0] + dx, p1[1] + dy, p1[2] + dz],
    [p2[0] + dx, p2[1] + dy, p2[2] + dz],
  ]);
}

function vertexKey(p: Vec3): string {
  return `${Math.round(p[0] * WELD_SCALE)},${Math.round(p[1] * WELD_SCALE)},${Math.round(p[2] * WELD_SCALE)}`;
}

function splitWeldedComponents(triangles: readonly Tri3D[]): Tri3D[][] {
  const n = triangles.length;
  if (n === 0) return [];
  const parent = new Int32Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const firstTriByVert = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    for (const p of triangles[i]) {
      const k = vertexKey(p);
      const prev = firstTriByVert.get(k);
      if (prev === undefined) firstTriByVert.set(k, i);
      else union(prev, i);
    }
  }

  const groups = new Map<number, Tri3D[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    let list = groups.get(root);
    if (!list) {
      list = [];
      groups.set(root, list);
    }
    list.push(triangles[i]);
  }
  return Array.from(groups.values());
}

function isClosedWeldedMesh(triangles: readonly Tri3D[]): boolean {
  if (triangles.length < 4) return false;
  const edgeCounts = new Map<string, number>();
  for (const [p0, p1, p2] of triangles) {
    const k0 = vertexKey(p0), k1 = vertexKey(p1), k2 = vertexKey(p2);
    const pairs: ReadonlyArray<[string, string]> = [[k0, k1], [k1, k2], [k2, k0]];
    for (const [a, b] of pairs) {
      if (a === b) continue;
      const ek = a < b ? `${a}|${b}` : `${b}|${a}`;
      edgeCounts.set(ek, (edgeCounts.get(ek) ?? 0) + 1);
    }
  }
  if (edgeCounts.size === 0) return false;
  for (const count of edgeCounts.values()) {
    if (count < 2) return false;
  }
  return true;
}

interface PlanarSheet {
  readonly kind: 'planar';
  readonly axis: Vec3;
  readonly d: number;
  readonly area: number;
  readonly triangles: Tri3D[];
  readonly material: RadianceMaterialInfo;
}

interface GeneralGlazing {
  readonly kind: 'general';
  readonly triangles: Tri3D[];
  readonly material: RadianceMaterialInfo;
}

type SimplifiedPart = PlanarSheet | GeneralGlazing;

function projectBounds2D(tris: readonly Tri3D[], u: Vec3, v: Vec3): [number, number, number, number] {
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const tri of tris) {
    for (const p of tri) {
      const pu = dot(p, u), pv = dot(p, v);
      if (pu < minU) minU = pu;
      if (pu > maxU) maxU = pu;
      if (pv < minV) minV = pv;
      if (pv > maxV) maxV = pv;
    }
  }
  return [minU, maxU, minV, maxV];
}

function boundsOverlapRatio(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
): number {
  const ou = Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0]));
  const ov = Math.max(0, Math.min(a[3], b[3]) - Math.max(a[2], b[2]));
  const areaA = Math.max(0, a[1] - a[0]) * Math.max(0, a[3] - a[2]);
  const areaB = Math.max(0, b[1] - b[0]) * Math.max(0, b[3] - b[2]);
  const minArea = Math.min(areaA, areaB);
  if (minArea <= 1e-8) return 0;
  return (ou * ov) / minArea;
}

function simplifyComponent(
  triangles: readonly Tri3D[],
  material: RadianceMaterialInfo,
  materialLib: RadianceMaterialLibrary,
): SimplifiedPart {
  const geoms = triangles.map(triGeom);
  let totalArea = 0;
  for (const g of geoms) totalArea += g.area;

  // Find the dominant normal axis by total parallel triangle area.
  const axisBuckets: Array<{ axis: Vec3; area: number }> = [];
  for (const g of geoms) {
    const ca = canonicalAxis(g.normal);
    let matched = false;
    for (const b of axisBuckets) {
      if (Math.abs(dot(b.axis, ca)) > PARALLEL_COS) {
        b.area += g.area;
        matched = true;
        break;
      }
    }
    if (!matched) axisBuckets.push({ axis: ca, area: g.area });
  }
  axisBuckets.sort((a, b) => b.area - a.area);
  const axis = axisBuckets[0]?.axis;

  if (axis && totalArea > 1e-10) {
    const posTris: Tri3D[] = [];
    const negTris: Tri3D[] = [];
    let posArea = 0, negArea = 0;
    let posDSum = 0, negDSum = 0;

    for (let i = 0; i < triangles.length; i++) {
      const g = geoms[i];
      const align = dot(g.normal, axis);
      if (align > PARALLEL_COS) {
        posTris.push(triangles[i]);
        posArea += g.area;
        posDSum += dot(g.centroid, axis) * g.area;
      } else if (align < -PARALLEL_COS) {
        negTris.push(triangles[i]);
        negArea += g.area;
        negDSum += dot(g.centroid, axis) * g.area;
      }
    }

    const mainFrac = (posArea + negArea) / totalArea;
    const isCoplanar = (tris: readonly Tri3D[], planeD: number): boolean =>
      tris.every((tri) => tri.every((p) => Math.abs(dot(p, axis) - planeD) <= PLANE_TOL_M));

    // Case 1: Thin closed solid pane or zero-thickness double-sided sheet -> collapse to one mid-plane sheet.
    if (posArea > 0 && negArea > 0 && mainFrac >= MIN_MAIN_FACE_AREA_FRAC) {
      const dPos = posDSum / posArea;
      const dNeg = negDSum / negArea;
      const thickness = Math.abs(dPos - dNeg);
      const areaRatio = Math.min(posArea, negArea) / Math.max(posArea, negArea);
      if (
        thickness <= MAX_PANE_THICKNESS_M &&
        areaRatio >= MIN_OPPOSITE_FACE_RATIO &&
        isCoplanar(posTris, dPos) &&
        isCoplanar(negTris, dNeg)
      ) {
        const midD = 0.5 * (dPos + dNeg);
        const keepPos = posArea >= negArea;
        const kept = keepPos ? posTris : negTris;
        const keptD = keepPos ? dPos : dNeg;
        return {
          kind: 'planar',
          axis,
          d: midD,
          area: Math.max(posArea, negArea),
          triangles: shiftTrianglesAlongAxis(kept, axis, midD - keptD),
          material,
        };
      }
    }

    // Case 2: Single open planar sheet (already one surface).
    if (mainFrac >= 0.95 && (posArea === 0 || negArea === 0)) {
      const sheetTris = posArea > 0 ? posTris : negTris;
      const sheetArea = posArea > 0 ? posArea : negArea;
      const sheetD = (posArea > 0 ? posDSum : negDSum) / sheetArea;
      if (isCoplanar(sheetTris, sheetD)) {
        return {
          kind: 'planar',
          axis,
          d: sheetD,
          area: sheetArea,
          triangles: [...triangles],
          material,
        };
      }
    }
  }

  // Case 3: Non-planar glazing — split transmittance across entry/exit faces if closed.
  if (isClosedWeldedMesh(triangles)) {
    const splitMat = materialLib.resolveSplitTransmittance(material, 2);
    return { kind: 'general', triangles: [...triangles], material: splitMat };
  }
  return { kind: 'general', triangles: [...triangles], material };
}

/**
 * Simplify all glazing triangles belonging to one IFC element (`expressId`) so
 * a light ray crossing a closed solid pane or multi-pane glazing unit crosses
 * one Radiance `glass` surface carrying the unit's full transmittance `T`.
 */
export function simplifyGlazingElement(
  submeshes: readonly GlazingSubmeshInput[],
  materialLib: RadianceMaterialLibrary,
): GlazingOutputGroup[] {
  const planarSheets: PlanarSheet[] = [];
  const generalParts: GeneralGlazing[] = [];

  for (const sub of submeshes) {
    for (const comp of splitWeldedComponents(sub.triangles)) {
      const simplified = simplifyComponent(comp, sub.material, materialLib);
      if (simplified.kind === 'planar') planarSheets.push(simplified);
      else generalParts.push(simplified);
    }
  }

  // Deduplicate stacked parallel panes belonging to the same glazing unit (e.g. double/triple glazing).
  const visited = new Uint8Array(planarSheets.length);
  const outputs: GlazingOutputGroup[] = [];

  for (let i = 0; i < planarSheets.length; i++) {
    if (visited[i]) continue;
    visited[i] = 1;
    const base = planarSheets[i];
    const [u, v] = orthonormalBasis(base.axis);
    const cluster: Array<{ sheet: PlanarSheet; signedD: number }> = [{ sheet: base, signedD: base.d }];
    const baseBounds = projectBounds2D(base.triangles, u, v);

    for (let j = i + 1; j < planarSheets.length; j++) {
      if (visited[j]) continue;
      const cand = planarSheets[j];
      const align = dot(base.axis, cand.axis);
      if (Math.abs(align) <= PARALLEL_COS) continue;
      const candD = align >= 0 ? cand.d : -cand.d;
      if (Math.abs(candD - base.d) > MAX_PANE_THICKNESS_M) continue;
      const candBounds = projectBounds2D(cand.triangles, u, v);
      if (boundsOverlapRatio(baseBounds, candBounds) < MIN_STACK_OVERLAP_FRAC) continue;
      visited[j] = 1;
      cluster.push({ sheet: cand, signedD: candD });
    }

    if (cluster.length === 1) {
      outputs.push({ material: base.material, triangles: base.triangles });
      continue;
    }

    // Multiple stacked panes in one window unit: keep the largest-area sheet at the unit's mid-plane.
    let rep = cluster[0];
    let minD = cluster[0].signedD;
    let maxD = cluster[0].signedD;
    for (const entry of cluster) {
      if (entry.signedD < minD) minD = entry.signedD;
      if (entry.signedD > maxD) maxD = entry.signedD;
      if (entry.sheet.area > rep.sheet.area) rep = entry;
    }
    const meanD = 0.5 * (minD + maxD);
    const shifted = shiftTrianglesAlongAxis(rep.sheet.triangles, base.axis, meanD - rep.signedD);
    outputs.push({ material: rep.sheet.material, triangles: shifted });
  }

  for (const part of generalParts) {
    outputs.push({ material: part.material, triangles: part.triangles });
  }
  return outputs;
}
