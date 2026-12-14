/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * DCEL half-edge graph construction, leftmost-turn face walking, signed-area
 * classification, and `minArea` filtering for `auto-space-detect`.
 */

import type { Vec2 } from './auto-space-geometry.js';

export interface DetectedSpace {
  /** CCW outline (no implicit closing edge — first vertex isn't repeated). */
  outline: Vec2[];
  /** Absolute polygon area, m². */
  area: number;
}

export interface DetectStats {
  inputSegments: number;
  vertices: number;
  segmentsAfterSplit: number;
  edges: number;
  faces: number;
  outerFacesDropped: number;
  belowMinAreaDropped: number;
  /** Largest detected interior face area (m²). 0 when no face passed. */
  largestArea: number;
}

export interface Vertex {
  id: number;
  pt: Vec2;
}

interface HalfEdge {
  id: number;
  /** Origin vertex id. */
  origin: number;
  /** Destination vertex id. */
  dest: number;
  /** Twin half-edge id (the same undirected edge in the opposite direction). */
  twin: number;
  /** Polar angle (atan2) of the direction vector at `origin`. */
  angle: number;
  /** Cycle id assigned during face-walking. -1 before. */
  face: number;
  /** Next half-edge around the same face. -1 before. */
  next: number;
  /** Pre-computed direction (unit-ish). */
  dx: number;
  dy: number;
}

/**
 * Build a DCEL over `vertices` and `finalSegs`, extract all minimum interior CCW
 * faces above `minArea`, update `stats`, and sort largest-area-first.
 */
export function extractEnclosedFaces(
  vertices: readonly Vertex[],
  finalSegs: ReadonlyArray<[number, number]>,
  minArea: number,
  stats: DetectStats,
  log: (...args: unknown[]) => void,
): DetectedSpace[] {
  // ── 3. Build half-edge graph ──
  const edges: HalfEdge[] = [];
  const vertexEdges: number[][] = vertices.map(() => []);
  for (const [a, b] of finalSegs) {
    const dxA = vertices[b].pt[0] - vertices[a].pt[0];
    const dyA = vertices[b].pt[1] - vertices[a].pt[1];
    const fwd = edges.length;
    const bwd = edges.length + 1;
    edges.push({
      id: fwd,
      origin: a,
      dest: b,
      twin: bwd,
      angle: Math.atan2(dyA, dxA),
      face: -1,
      next: -1,
      dx: dxA,
      dy: dyA,
    });
    edges.push({
      id: bwd,
      origin: b,
      dest: a,
      twin: fwd,
      angle: Math.atan2(-dyA, -dxA),
      face: -1,
      next: -1,
      dx: -dxA,
      dy: -dyA,
    });
    vertexEdges[a].push(fwd);
    vertexEdges[b].push(bwd);
  }

  // Sort each vertex's outgoing edges by angle so we can compute
  // "next around face" via the leftmost-turn rule in O(1).
  for (const list of vertexEdges) {
    list.sort((p, q) => edges[p].angle - edges[q].angle);
  }

  // ── 4. Walk faces ──
  // Around a face (CCW interior), the next half-edge after entering
  // a vertex along edge `e` is the half-edge whose origin is the
  // entered vertex AND whose direction is the *clockwise* neighbour
  // of e.twin's direction in the cyclic angle ordering.
  //
  //     prev = e
  //     v = e.dest
  //     fanIdx = position of e.twin in vertexEdges[v]
  //     next = vertexEdges[v][(fanIdx - 1 + len) % len]
  for (const e of edges) {
    if (e.next !== -1) continue;
    const v = e.dest;
    const fan = vertexEdges[v];
    const idx = fan.indexOf(e.twin);
    if (idx < 0) continue; // structurally impossible, but defensive
    const nextIdx = (idx - 1 + fan.length) % fan.length;
    e.next = fan[nextIdx];
  }

  let faceCount = 0;
  const faceCycles: number[][] = [];
  for (const e of edges) {
    if (e.face !== -1) continue;
    const cycle: number[] = [];
    let cur = e.id;
    let safety = 0;
    while (cur !== -1 && edges[cur].face === -1 && safety++ < edges.length + 4) {
      edges[cur].face = faceCount;
      cycle.push(cur);
      cur = edges[cur].next;
      if (cur === e.id) break;
    }
    faceCycles.push(cycle);
    faceCount++;
  }

  // ── 5. Compute signed area for each cycle, drop outer ──
  type FaceArea = { idx: number; area: number; signed: number };
  const faceAreas: FaceArea[] = faceCycles.map((cycle, idx) => {
    let signed = 0;
    for (const eid of cycle) {
      const eg = edges[eid];
      const p = vertices[eg.origin].pt;
      const q = vertices[eg.dest].pt;
      signed += p[0] * q[1] - q[0] * p[1];
    }
    signed *= 0.5;
    return { idx, signed, area: Math.abs(signed) };
  });

  stats.edges = edges.length;
  stats.faces = faceCycles.length;
  log(`half-edge graph: ${edges.length} half-edges, ${faceCycles.length} faces total`);

  // ── 6. Drop outer faces + filter by min area + emit CCW outlines ──
  // With the leftmost-turn walk every interior (enclosed) face winds
  // CCW (signed area > 0); the unbounded face surrounding each
  // connected component winds CW (signed area < 0). Drop the
  // negatives — that handles the multi-component case naturally,
  // since each component contributes its own outer face.
  const out: DetectedSpace[] = [];
  for (const f of faceAreas) {
    if (f.signed <= 0) {
      stats.outerFacesDropped++;
      continue;
    }
    if (f.area < minArea) {
      stats.belowMinAreaDropped++;
      log(`face #${f.idx}: dropped (area=${f.area.toFixed(3)} < minArea=${minArea})`);
      continue;
    }
    const cycle = faceCycles[f.idx];
    const outline: Vec2[] = cycle.map((eid) => {
      const v = vertices[edges[eid].origin].pt;
      return [v[0], v[1]];
    });
    out.push({ outline, area: f.area });
    if (f.area > stats.largestArea) stats.largestArea = f.area;
  }

  // Stable sort: largest area first so the UI shows "main rooms" up top.
  out.sort((a, b) => b.area - a.area);
  log(`detected ${out.length} interior region(s); dropped ${stats.outerFacesDropped} outer + ${stats.belowMinAreaDropped} below min-area`);
  return out;
}
