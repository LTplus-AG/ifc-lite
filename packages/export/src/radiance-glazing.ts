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
 *  2. Collapses a thin planar solid pane (all vertices within its slab, no
 *     significant projected non-rim faces, opposite face fully covered in 2D)
 *     onto one single-sided mid-plane sheet carrying the unit's full `T`.
 *  3. Deduplicates stacked or coplanar panes (and nested planar/non-planar
 *     glazing pairs) of the same glazing unit ONLY when exact 2D triangle
 *     clipping (0.1 mm edge tolerance) confirms the kept part completely covers
 *     the removed part — preserving cutouts, rotated skylights, diagonal panes,
 *     bent bay-window legs, and frame/pane regions.
 *  4. Splits transmittance (`sqrt(T)`) on non-planar closed solids that cannot
 *     be collapsed to a plane, and flags residual overlapping glazing layers
 *     detected by sampled normal rays so the exporter warns explicitly.
 */

import type { RadianceMaterialLibrary } from './radiance-materials.js';
import type { RadianceMaterialInfo } from './radiance-types.js';
import {
  allVerticesInSlab,
  axisExtent,
  canonicalAxis,
  dot,
  hasOverlappingGlazingLayers,
  isSheetCovered2D,
  orthonormalBasis,
  shiftTrianglesAlongAxis,
  triGeom,
  type Tri3D,
  type Vec3,
} from './radiance-glazing-geom.js';

export type { Tri3D, Vec3 };

export interface GlazingSubmeshInput {
  readonly material: RadianceMaterialInfo;
  readonly triangles: readonly Tri3D[];
}

export interface GlazingOutputGroup {
  readonly material: RadianceMaterialInfo;
  readonly triangles: readonly Tri3D[];
}

export interface GlazingSimplificationResult {
  readonly groups: GlazingOutputGroup[];
  /** True when surviving glazing parts in this element still overlap along rays. */
  readonly hasOverlappingLayers: boolean;
}

const WELD_SCALE = 1e4; // 0.1 mm vertex weld precision
const PARALLEL_COS = 0.98;
const PLANE_TOL_M = 0.005;
const MAX_PANE_THICKNESS_M = 0.30;
const MAX_NON_MAIN_PROJ_FRAC = 0.01;
const MAX_ABSORB_BRIGHTER_TOL = 0.01;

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
  readonly unitTransmittance: number;
}

interface GeneralGlazing {
  readonly kind: 'general';
  readonly isClosed: boolean;
  readonly triangles: Tri3D[];
  readonly material: RadianceMaterialInfo;
  readonly unitTransmittance: number;
}

type SimplifiedPart = PlanarSheet | GeneralGlazing;

function simplifyComponent(
  triangles: readonly Tri3D[],
  material: RadianceMaterialInfo,
  materialLib: RadianceMaterialLibrary,
): SimplifiedPart {
  const geoms = triangles.map(triGeom);
  let totalArea = 0;
  for (const g of geoms) totalArea += g.area;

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
    let nonMainProjectedArea = 0;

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
      } else {
        nonMainProjectedArea += g.area * Math.abs(align);
      }
    }

    const isCoplanar = (tris: readonly Tri3D[], planeD: number): boolean =>
      tris.every((tri) => tri.every((p) => Math.abs(dot(p, axis) - planeD) <= PLANE_TOL_M));

    // Case 1: Thin closed planar pane or zero-thickness double-sided sheet -> collapse to one mid-plane sheet
    // ONLY if every vertex lies in the slab, non-main faces are rim edges (not angled legs), and the kept face
    // completely covers the dropped opposite face in 2D.
    if (posArea > 0 && negArea > 0) {
      const dPos = posDSum / posArea;
      const dNeg = negDSum / negArea;
      const minD = Math.min(dPos, dNeg);
      const maxD = Math.max(dPos, dNeg);
      const keepPos = posArea >= negArea;
      const kept = keepPos ? posTris : negTris;
      const dropped = keepPos ? negTris : posTris;
      const keptArea = Math.max(posArea, negArea);
      const keptD = keepPos ? dPos : dNeg;
      if (
        maxD - minD <= MAX_PANE_THICKNESS_M &&
        nonMainProjectedArea <= MAX_NON_MAIN_PROJ_FRAC * keptArea &&
        isCoplanar(posTris, dPos) &&
        isCoplanar(negTris, dNeg) &&
        allVerticesInSlab(triangles, axis, minD, maxD, PLANE_TOL_M)
      ) {
        const [u, v] = orthonormalBasis(axis);
        if (isSheetCovered2D(dropped, kept, u, v)) {
          const midD = 0.5 * (dPos + dNeg);
          return {
            kind: 'planar',
            axis,
            d: midD,
            area: keptArea,
            triangles: shiftTrianglesAlongAxis(kept, axis, midD - keptD),
            material,
            unitTransmittance: material.transmittance,
          };
        }
      }
    }

    // Case 2: Single open planar sheet (already one surface, all triangles coplanar).
    if ((posArea === 0 || negArea === 0) && nonMainProjectedArea <= 1e-6) {
      const sheetTris = posArea > 0 ? posTris : negTris;
      const sheetArea = posArea > 0 ? posArea : negArea;
      if (sheetArea > 0 && sheetTris.length === triangles.length) {
        const sheetD = (posArea > 0 ? posDSum : negDSum) / sheetArea;
        if (isCoplanar(sheetTris, sheetD)) {
          return {
            kind: 'planar',
            axis,
            d: sheetD,
            area: sheetArea,
            triangles: [...triangles],
            material,
            unitTransmittance: material.transmittance,
          };
        }
      }
    }
  }

  // Case 3: Non-planar or multi-angled glazing — split transmittance across entry/exit faces if closed.
  if (isClosedWeldedMesh(triangles)) {
    const splitMat = materialLib.resolveSplitTransmittance(material, 2);
    return { kind: 'general', isClosed: true, triangles: [...triangles], material: splitMat, unitTransmittance: material.transmittance };
  }
  return { kind: 'general', isClosed: false, triangles: [...triangles], material, unitTransmittance: material.transmittance };
}

interface KeptPlanarCluster {
  readonly sheet: PlanarSheet;
  readonly u: Vec3;
  readonly v: Vec3;
  minD: number;
  maxD: number;
}

/**
 * Simplify all glazing triangles belonging to one IFC element (`expressId`) so
 * thin planar panes and stacked parallel multi-pane units reduce to one
 * Radiance `glass` surface without deleting any uncovered glass.
 */
export function simplifyGlazingElement(
  submeshes: readonly GlazingSubmeshInput[],
  materialLib: RadianceMaterialLibrary,
): GlazingSimplificationResult {
  const planarSheets: PlanarSheet[] = [];
  const generalParts: GeneralGlazing[] = [];

  for (const sub of submeshes) {
    for (const comp of splitWeldedComponents(sub.triangles)) {
      const simplified = simplifyComponent(comp, sub.material, materialLib);
      if (simplified.kind === 'planar') planarSheets.push(simplified);
      else generalParts.push(simplified);
    }
  }

  // Larger panes can cover smaller ones. On equal areas, prefer the darker pane regardless of mesh order.
  planarSheets.sort((a, b) => b.area - a.area || a.unitTransmittance - b.unitTransmittance);
  const keptPlanar: KeptPlanarCluster[] = [];

  for (const cand of planarSheets) {
    let absorbed = false;
    for (const rep of keptPlanar) {
      const align = dot(rep.sheet.axis, cand.axis);
      if (Math.abs(align) <= PARALLEL_COS) continue;
      const [candMinD, candMaxD] = axisExtent(cand.triangles, rep.sheet.axis);
      if (Math.max(Math.abs(candMinD - rep.sheet.d), Math.abs(candMaxD - rep.sheet.d)) > MAX_PANE_THICKNESS_M + PLANE_TOL_M) continue;
      const nextMin = Math.min(rep.minD, candMinD);
      const nextMax = Math.max(rep.maxD, candMaxD);
      if (nextMax - nextMin > MAX_PANE_THICKNESS_M + PLANE_TOL_M) continue;
      if (rep.sheet.unitTransmittance > cand.unitTransmittance + MAX_ABSORB_BRIGHTER_TOL) continue;
      if (!isSheetCovered2D(cand.triangles, rep.sheet.triangles, rep.u, rep.v)) continue;
      rep.minD = nextMin;
      rep.maxD = nextMax;
      absorbed = true;
      break;
    }
    if (!absorbed) {
      const [u, v] = orthonormalBasis(cand.axis);
      keptPlanar.push({ sheet: cand, u, v, minD: cand.d, maxD: cand.d });
    }
  }

  const shiftedPlanar: Array<{
    readonly cluster: KeptPlanarCluster;
    readonly midD: number;
    readonly triangles: Tri3D[];
    readonly material: RadianceMaterialInfo;
  }> = keptPlanar.map((cluster) => {
    const midD = 0.5 * (cluster.minD + cluster.maxD);
    return {
      cluster,
      midD,
      triangles: shiftTrianglesAlongAxis(cluster.sheet.triangles, cluster.sheet.axis, midD - cluster.sheet.d),
      material: cluster.sheet.material,
    };
  });

  // Drop non-planar glazing parts that sit within a kept planar unit's thickness and are 100% covered by it.
  const survivingGeneral: GeneralGlazing[] = [];
  for (const part of generalParts) {
    let coveredByPlanar = false;
    for (const rep of shiftedPlanar) {
      if (rep.cluster.sheet.unitTransmittance > part.unitTransmittance + MAX_ABSORB_BRIGHTER_TOL) continue;
      if (
        allVerticesInSlab(
          part.triangles,
          rep.cluster.sheet.axis,
          rep.midD - MAX_PANE_THICKNESS_M,
          rep.midD + MAX_PANE_THICKNESS_M,
          PLANE_TOL_M,
        ) &&
        isSheetCovered2D(part.triangles, rep.triangles, rep.cluster.u, rep.cluster.v)
      ) {
        coveredByPlanar = true;
        break;
      }
    }
    if (!coveredByPlanar) survivingGeneral.push(part);
  }

  // Also drop a planar sheet that is 100% covered in 2D by a surviving closed
  // non-planar glazing body within the same assembly thickness (e.g., an inner
  // pane nested inside a full-area closed glazing solid), avoiding double dimming.
  const survivingPlanar = shiftedPlanar.filter((sp) => {
    for (const gp of survivingGeneral) {
      if (!gp.isClosed) continue;
      if (gp.unitTransmittance > sp.cluster.sheet.unitTransmittance + MAX_ABSORB_BRIGHTER_TOL) continue;
      if (
        allVerticesInSlab(
          gp.triangles,
          sp.cluster.sheet.axis,
          sp.midD - MAX_PANE_THICKNESS_M,
          sp.midD + MAX_PANE_THICKNESS_M,
          PLANE_TOL_M,
        ) &&
        isSheetCovered2D(sp.triangles, gp.triangles, sp.cluster.u, sp.cluster.v)
      ) {
        return false;
      }
    }
    return true;
  });

  const groups: GlazingOutputGroup[] = [
    ...survivingPlanar.map((p) => ({ material: p.material, triangles: p.triangles })),
    ...survivingGeneral.map((p) => ({ material: p.material, triangles: p.triangles })),
  ];

  const hasOverlappingLayers = hasOverlappingGlazingLayers([
    ...survivingPlanar.map((p) => ({ triangles: p.triangles, checkSelfOverlap: false })),
    ...survivingGeneral.map((p) => ({ triangles: p.triangles, checkSelfOverlap: !p.isClosed })),
  ]);
  return { groups, hasOverlappingLayers };
}
