/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Context-aware 2D architectural site section generator.
 *
 * Cuts existing terrain, optional graded earthworks terrain, neighboring
 * building meshes (both cut lines and depth-band elevation silhouettes), and
 * parcel boundary edges against a vertical section plane.
 */

import type { Bounds2D, Point2D } from './types.js';
import { escapeXml, svgNum } from './xml-escape.js';

export type SiteSectionLayer =
  | 'SITE-TERRAIN-EXISTING'
  | 'SITE-TERRAIN-GRADED'
  | 'SITE-NEIGHBORS-CUT'
  | 'SITE-NEIGHBORS-SILHOUETTE'
  | 'SITE-PARCEL';

export interface SiteSectionPlane {
  /** Horizontal anchor point [x, y] on the vertical section line. */
  origin: readonly [number, number];
  /** Horizontal direction vector [dx, dy] along the section line (+u). */
  direction: readonly [number, number];
  /** Projection depth band behind the section plane for neighbor silhouettes (metres, default 40). */
  depthMetres?: number;
  /** Up axis of input 3D meshes ('z' for IFC/site-context Z-up, 'y' for viewer Y-up). Default 'z'. */
  verticalAxis?: 'y' | 'z';
}

export interface SiteSectionMeshInput {
  positions: Float32Array | Float64Array | readonly number[];
  indices: Uint32Array | readonly number[];
  origin?: readonly [number, number, number];
}

export interface SiteSectionBuildingInput {
  id: string;
  label?: string;
  mesh: SiteSectionMeshInput;
}

export interface SiteSectionParcelInput {
  id?: string;
  label?: string;
  /** Horizontal 2D ring [x, y][]; closed automatically if open. */
  ring: readonly (readonly [number, number])[];
}

export interface SiteSectionInput {
  plane: SiteSectionPlane;
  existingTerrain?: SiteSectionMeshInput;
  gradedTerrain?: SiteSectionMeshInput;
  neighborBuildings?: readonly SiteSectionBuildingInput[];
  parcels?: readonly SiteSectionParcelInput[];
}

export interface SiteSectionSegment {
  start: Point2D;
  end: Point2D;
  layer: SiteSectionLayer;
  entityId?: string;
  depthMetres?: number;
}

export interface SiteSectionParcelMarker {
  x: number;
  groundElevation?: number;
  parcelId?: string;
  label?: string;
}

export interface SiteSectionResult {
  segments: SiteSectionSegment[];
  existingGroundProfile: Point2D[][];
  gradedGroundProfile: Point2D[][];
  parcelMarkers: SiteSectionParcelMarker[];
  bounds: Bounds2D | null;
  stats: {
    existingTerrainSegments: number;
    gradedTerrainSegments: number;
    neighborCutSegments: number;
    neighborSilhouetteSegments: number;
    parcelCrossings: number;
  };
}

interface PlaneBasis {
  ox: number; oy: number; ux: number; uy: number; nx: number; ny: number; depth: number; verticalAxis: 'y' | 'z';
}

function buildPlaneBasis(plane: SiteSectionPlane): PlaneBasis {
  const [[ox, oy], [dx, dy]] = [plane.origin, plane.direction];
  const len = Math.hypot(dx, dy);
  if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(len) || len < 1e-9) {
    throw new RangeError('SiteSectionPlane requires finite origin and non-zero direction');
  }
  const [ux, uy] = [dx / len, dy / len];
  const depth = plane.depthMetres ?? 40;
  if (!Number.isFinite(depth) || depth < 0) {
    throw new RangeError('SiteSectionPlane depthMetres must be finite and non-negative');
  }
  // Normal (-uy, ux) points into the viewing half-space (90 deg CCW from section direction).
  return { ox, oy, ux, uy, nx: -uy, ny: ux, depth, verticalAxis: plane.verticalAxis ?? 'z' };
}

function readProjectedVertex(
  mesh: SiteSectionMeshInput,
  vertexIndex: number,
  basis: PlaneBasis,
): [number, number, number] {
  const o = mesh.origin;
  const i = vertexIndex * 3;
  const px = (mesh.positions[i] ?? 0) + (o ? o[0] : 0);
  const py = (mesh.positions[i + 1] ?? 0) + (o ? o[1] : 0);
  const pz = (mesh.positions[i + 2] ?? 0) + (o ? o[2] : 0);
  // Map 3D vertex into (u = along section, v = elevation, w = signed depth from plane).
  const hx = px;
  const hy = basis.verticalAxis === 'y' ? -pz : py;
  const elev = basis.verticalAxis === 'y' ? py : pz;
  const rx = hx - basis.ox;
  const ry = hy - basis.oy;
  return [rx * basis.ux + ry * basis.uy, elev, rx * basis.nx + ry * basis.ny];
}

function cutTriangleAgainstPlane(
  a: [number, number, number],
  b: [number, number, number],
  c: [number, number, number],
): [Point2D, Point2D] | null {
  const pts: Point2D[] = [];
  const edges: readonly [[number, number, number], [number, number, number]][] = [[a, b], [b, c], [c, a]];
  for (const [p, q] of edges) {
    const [wp, wq] = [p[2], q[2]];
    if (Math.abs(wp) <= 1e-9 && Math.abs(wq) <= 1e-9) {
      pts.push({ x: p[0], y: p[1] }, { x: q[0], y: q[1] });
    } else if (Math.abs(wp) <= 1e-9) {
      pts.push({ x: p[0], y: p[1] });
    } else if ((wp > 0 && wq < 0) || (wp < 0 && wq > 0)) {
      const t = wp / (wp - wq);
      pts.push({ x: p[0] + (q[0] - p[0]) * t, y: p[1] + (q[1] - p[1]) * t });
    }
  }
  const unique: Point2D[] = [];
  for (const pt of pts) {
    if (!unique.some((u) => Math.hypot(u.x - pt.x, u.y - pt.y) < 1e-6)) unique.push(pt);
  }
  if (unique.length < 2) return null;
  let minPt = unique[0]!;
  let maxPt = unique[0]!;
  for (let i = 1; i < unique.length; i += 1) {
    const pt = unique[i]!;
    if (pt.x < minPt.x || (pt.x === minPt.x && pt.y < minPt.y)) minPt = pt;
    if (pt.x > maxPt.x || (pt.x === maxPt.x && pt.y > maxPt.y)) maxPt = pt;
  }
  return Math.hypot(maxPt.x - minPt.x, maxPt.y - minPt.y) < 1e-6 ? null : [minPt, maxPt];
}

function quantizedEdgeKey(p: Point2D, q: Point2D): [Point2D, Point2D, string] | null {
  if (Math.hypot(q.x - p.x, q.y - p.y) < 1e-6) return null;
  const [pk, qk] = [`${Math.round(p.x * 1e6)},${Math.round(p.y * 1e6)}`, `${Math.round(q.x * 1e6)},${Math.round(q.y * 1e6)}`];
  if (pk === qk) return null;
  return pk <= qk ? [p, q, `${pk}|${qk}`] : [q, p, `${qk}|${pk}`];
}

function addCoplanarEdges(edgesByKey: Map<string, { start: Point2D; end: Point2D; count: number }>, a: [number, number, number], b: [number, number, number], c: [number, number, number]): void {
  const pts: readonly Point2D[] = [{ x: a[0], y: a[1] }, { x: b[0], y: b[1] }, { x: c[0], y: c[1] }];
  for (const [p, q] of [[pts[0]!, pts[1]!], [pts[1]!, pts[2]!], [pts[2]!, pts[0]!]] as const) {
    const keyed = quantizedEdgeKey(p, q);
    if (!keyed) continue;
    const entry = edgesByKey.get(keyed[2]);
    if (entry) entry.count += 1;
    else edgesByKey.set(keyed[2], { start: keyed[0], end: keyed[1], count: 1 });
  }
}

function cutMesh(mesh: SiteSectionMeshInput, basis: PlaneBasis, layer: SiteSectionLayer, entityId?: string): SiteSectionSegment[] {
  const out: SiteSectionSegment[] = [];
  const coplanarEdges = new Map<string, { start: Point2D; end: Point2D; count: number }>();
  const seenEdges = new Set<string>();
  const emit = (start: Point2D, end: Point2D) => {
    const keyed = quantizedEdgeKey(start, end);
    if (!keyed || seenEdges.has(keyed[2])) return;
    seenEdges.add(keyed[2]);
    out.push({ start, end, layer, entityId, depthMetres: 0 });
  };
  const vCount = Math.floor(mesh.positions.length / 3);
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const [i0, i1, i2] = [mesh.indices[i]!, mesh.indices[i + 1]!, mesh.indices[i + 2]!];
    if (i0 >= vCount || i1 >= vCount || i2 >= vCount) continue;
    const [a, b, c] = [readProjectedVertex(mesh, i0, basis), readProjectedVertex(mesh, i1, basis), readProjectedVertex(mesh, i2, basis)];
    if ((a[2] > 1e-9 && b[2] > 1e-9 && c[2] > 1e-9) || (a[2] < -1e-9 && b[2] < -1e-9 && c[2] < -1e-9)) continue;
    if (Math.abs(a[2]) <= 1e-9 && Math.abs(b[2]) <= 1e-9 && Math.abs(c[2]) <= 1e-9) {
      addCoplanarEdges(coplanarEdges, a, b, c);
      continue;
    }
    const seg = cutTriangleAgainstPlane(a, b, c);
    if (seg) emit(seg[0], seg[1]);
  }
  for (const edge of coplanarEdges.values()) {
    if (edge.count % 2 === 1) emit(edge.start, edge.end);
  }
  return out;
}

function buildNeighborSilhouette(building: SiteSectionBuildingInput, basis: PlaneBasis): SiteSectionSegment[] {
  const vCount = Math.floor(building.mesh.positions.length / 3);
  if (vCount === 0) return [];
  let [minU, maxU, minV, maxV, minW, maxW] = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i < vCount; i += 1) {
    const [u, v, w] = readProjectedVertex(building.mesh, i, basis);
    minU = Math.min(minU, u); maxU = Math.max(maxU, u);
    minV = Math.min(minV, v); maxV = Math.max(maxV, v);
    minW = Math.min(minW, w); maxW = Math.max(maxW, w);
  }
  // Only project neighbors lying behind the section cut within the configured depth band.
  if (maxW <= 1e-6 || minW > basis.depth || maxU - minU < 1e-4 || maxV - minV < 1e-4) return [];
  const depthMetres = Math.max(0, minW);
  const [bl, br, tr, tl]: Point2D[] = [{ x: minU, y: minV }, { x: maxU, y: minV }, { x: maxU, y: maxV }, { x: minU, y: maxV }];
  return [
    { start: bl, end: tl, layer: 'SITE-NEIGHBORS-SILHOUETTE', entityId: building.id, depthMetres },
    { start: tl, end: tr, layer: 'SITE-NEIGHBORS-SILHOUETTE', entityId: building.id, depthMetres },
    { start: tr, end: br, layer: 'SITE-NEIGHBORS-SILHOUETTE', entityId: building.id, depthMetres },
    { start: br, end: bl, layer: 'SITE-NEIGHBORS-SILHOUETTE', entityId: building.id, depthMetres },
  ];
}

function chainTerrainSegments(segments: readonly SiteSectionSegment[]): Point2D[][] {
  const tol = 0.05;
  const active = segments
    .filter((s) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) >= 1e-6)
    .sort((a, b) => a.start.x - b.start.x || a.start.y - b.start.y || a.end.x - b.end.x);
  const used = new Uint8Array(active.length);
  const chains: Point2D[][] = [];
  const takeClosest = (anchor: Point2D): Point2D | null => {
    let [bestIdx, bestDist] = [-1, tol];
    let bestNext: Point2D | null = null;
    for (let j = 0; j < active.length; j += 1) {
      if (used[j]) continue;
      const s = active[j]!;
      const dStart = Math.hypot(anchor.x - s.start.x, anchor.y - s.start.y);
      if (dStart <= bestDist) { bestDist = dStart; bestIdx = j; bestNext = s.end; }
      const dEnd = Math.hypot(anchor.x - s.end.x, anchor.y - s.end.y);
      if (dEnd <= bestDist) { bestDist = dEnd; bestIdx = j; bestNext = s.start; }
    }
    if (bestIdx < 0) return null;
    used[bestIdx] = 1;
    return bestNext;
  };
  for (let i = 0; i < active.length; i += 1) {
    if (used[i]) continue;
    used[i] = 1;
    const chain: Point2D[] = [active[i]!.start, active[i]!.end];
    for (let next = takeClosest(chain[chain.length - 1]!); next; next = takeClosest(chain[chain.length - 1]!)) chain.push(next);
    for (let prev = takeClosest(chain[0]!); prev; prev = takeClosest(chain[0]!)) chain.unshift(prev);
    if (chain[0]!.x > chain[chain.length - 1]!.x) chain.reverse();
    chains.push(chain);
  }
  return chains.sort((a, b) => a[0]!.x - b[0]!.x || a[0]!.y - b[0]!.y);
}

function sampleElevationAt(chains: readonly Point2D[][], x: number): number | undefined {
  for (const chain of chains) {
    for (let i = 0; i + 1 < chain.length; i += 1) {
      const a = chain[i]!;
      const b = chain[i + 1]!;
      const lo = Math.min(a.x, b.x) - 1e-6;
      const hi = Math.max(a.x, b.x) + 1e-6;
      if (x >= lo && x <= hi && Math.abs(b.x - a.x) > 1e-9) {
        const t = Math.max(0, Math.min(1, (x - a.x) / (b.x - a.x)));
        return a.y + (b.y - a.y) * t;
      }
    }
  }
  return undefined;
}

/** Generate a 2D context-aware site section from terrain, graded pads, neighbor buildings, and parcels. */
export function generateSiteContextSection(input: SiteSectionInput): SiteSectionResult {
  const basis = buildPlaneBasis(input.plane);
  const existingSegs = input.existingTerrain
    ? cutMesh(input.existingTerrain, basis, 'SITE-TERRAIN-EXISTING')
    : [];
  const gradedSegs = input.gradedTerrain
    ? cutMesh(input.gradedTerrain, basis, 'SITE-TERRAIN-GRADED')
    : [];
  const existingGroundProfile = chainTerrainSegments(existingSegs);
  const gradedGroundProfile = chainTerrainSegments(gradedSegs);

  const neighborCutSegs: SiteSectionSegment[] = [];
  const neighborSilSegs: SiteSectionSegment[] = [];
  for (const b of input.neighborBuildings ?? []) {
    const cuts = cutMesh(b.mesh, basis, 'SITE-NEIGHBORS-CUT', b.id);
    if (cuts.length > 0) {
      neighborCutSegs.push(...cuts);
    } else {
      neighborSilSegs.push(...buildNeighborSilhouette(b, basis));
    }
  }

  const geometrySegs = [...existingSegs, ...gradedSegs, ...neighborCutSegs, ...neighborSilSegs];
  let [minGeomY, maxGeomY] = [Infinity, -Infinity];
  for (const seg of geometrySegs) {
    minGeomY = Math.min(minGeomY, seg.start.y, seg.end.y);
    maxGeomY = Math.max(maxGeomY, seg.start.y, seg.end.y);
  }
  const verticalSpan = Number.isFinite(minGeomY) && Number.isFinite(maxGeomY) ? maxGeomY - minGeomY : 0;
  const tickSpan = verticalSpan > 1e-3 ? Math.max(0.5, verticalSpan * 0.35) : 6;
  const [tickBelow, tickAbove] = [tickSpan / 3, (tickSpan * 2) / 3];

  const parcelMarkers: SiteSectionParcelMarker[] = [];
  const parcelSegs: SiteSectionSegment[] = [];
  for (const parcel of input.parcels ?? []) {
    const ring = parcel.ring;
    if (ring.length < 2) continue;
    // A vertex on the plane is hit by both of its edges. Per parcel, because
    // parcels without an id may cross at the same station.
    const crossings: number[] = [];
    for (let i = 0; i < ring.length; i += 1) {
      const p = ring[i]!;
      const q = ring[(i + 1) % ring.length]!;
      const wp = (p[0] - basis.ox) * basis.nx + (p[1] - basis.oy) * basis.ny;
      const wq = (q[0] - basis.ox) * basis.nx + (q[1] - basis.oy) * basis.ny;
      if ((wp > 0 && wq > 0) || (wp < 0 && wq < 0) || Math.abs(wp - wq) < 1e-12) continue;
      const t = wp / (wp - wq);
      const u = (p[0] + (q[0] - p[0]) * t - basis.ox) * basis.ux + (p[1] + (q[1] - p[1]) * t - basis.oy) * basis.uy;
      if (crossings.some((x) => Math.abs(x - u) < 1e-4)) continue;
      crossings.push(u);
      const groundElevation = sampleElevationAt(gradedGroundProfile, u) ?? sampleElevationAt(existingGroundProfile, u);
      parcelMarkers.push({ x: u, groundElevation, parcelId: parcel.id, label: parcel.label });
      const baseY = groundElevation ?? (Number.isFinite(minGeomY) ? minGeomY : 0);
      parcelSegs.push({
        start: { x: u, y: baseY - tickBelow },
        end: { x: u, y: baseY + tickAbove },
        layer: 'SITE-PARCEL',
        entityId: parcel.id,
      });
    }
  }
  parcelMarkers.sort((a, b) => a.x - b.x);

  const segments = [...geometrySegs, ...parcelSegs];
  let bounds: Bounds2D | null = null;
  for (const seg of segments) {
    for (const pt of [seg.start, seg.end]) {
      bounds = !bounds
        ? { min: { x: pt.x, y: pt.y }, max: { x: pt.x, y: pt.y } }
        : {
            min: { x: Math.min(bounds.min.x, pt.x), y: Math.min(bounds.min.y, pt.y) },
            max: { x: Math.max(bounds.max.x, pt.x), y: Math.max(bounds.max.y, pt.y) },
          };
    }
  }

  return {
    segments,
    existingGroundProfile,
    gradedGroundProfile,
    parcelMarkers,
    bounds,
    stats: {
      existingTerrainSegments: existingSegs.length,
      gradedTerrainSegments: gradedSegs.length,
      neighborCutSegments: neighborCutSegs.length,
      neighborSilhouetteSegments: neighborSilSegs.length,
      parcelCrossings: parcelMarkers.length,
    },
  };
}

/** Render a `SiteSectionResult` into an architectural SVG `<g>` overlay element. */
export function siteSectionToSvgGroup(
  section: SiteSectionResult,
  options: { flipY?: boolean; className?: string } = {},
): string {
  const signY = options.flipY === false ? 1 : -1;
  const cls = escapeXml(options.className ?? 'site-context-section');
  const styles: Record<SiteSectionLayer, string> = {
    'SITE-TERRAIN-EXISTING': 'stroke="#6b7280" stroke-width="0.25" stroke-dasharray="1.5,1"',
    'SITE-TERRAIN-GRADED': 'stroke="#111827" stroke-width="0.45"',
    'SITE-NEIGHBORS-CUT': 'stroke="#374151" stroke-width="0.35"',
    'SITE-NEIGHBORS-SILHOUETTE': 'stroke="#9ca3af" stroke-width="0.18"',
    'SITE-PARCEL': 'stroke="#dc2626" stroke-width="0.22" stroke-dasharray="2,0.8,0.4,0.8"',
  };
  const parts: string[] = [`<g class="${cls}">`];
  for (const seg of section.segments) {
    const idAttr = seg.entityId ? ` data-entity-id="${escapeXml(seg.entityId)}"` : '';
    parts.push(
      `  <line data-layer="${seg.layer}"${idAttr} x1="${svgNum(seg.start.x)}" y1="${svgNum(seg.start.y * signY)}" x2="${svgNum(seg.end.x)}" y2="${svgNum(seg.end.y * signY)}" ${styles[seg.layer]} />`,
    );
  }
  parts.push('</g>');
  return parts.join('\n');
}
