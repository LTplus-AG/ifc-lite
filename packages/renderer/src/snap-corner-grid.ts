/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The screen-space grid of projected snap candidates (#11504). It is filled
 * one piece at a time (`addPiece`) so an idle slice can stop between pieces,
 * and it answers queries while it is still filling: a query only reads the
 * 3 x 3 cells around the cursor.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { Vec3, Ray } from './raycaster.js';
import type { PickClipState } from './pick-types.js';
import { entityClip } from './section-exclusions.js';
import { pointClipped } from './scene-raycaster.js';
import { planesFor } from './snap-clip.js';
import { clipSegmentInterval } from './clip-half-spaces.js';
import type { PieceCandidates } from './snap-corner-candidates.js';
import type { CornerOccluded } from './snap-corner-occlusion.js';
import type { ScreenCornerCandidate } from './snap-screen-corners.js';
import { lerp, edgeProjector } from './snap-project-edge.js';
import type { Camera } from './camera.js';

/** The camera pieces a query needs; `Camera` satisfies it. */
export type ScreenSnapCamera = Pick<Camera, 'projectToScreen'> & Partial<Pick<Camera, 'getRelativeToEyeFrame'>>;

export interface ScreenCornerHit {
  kind: 'corner' | 'edge';
  position: Vec3;
  expressId: number;
  /** Screen distance from the cursor to the candidate, in CSS px. */
  distancePx: number;
  /** The edge's endpoints, for an edge hit. */
  edge?: { v0: Vec3; v1: Vec3 };
}

const CLIP_TOL = 1e-4;

/** Corners plus edges one `addPieceStep` projects: the most a slice can overshoot its budget by. */
const GRID_CHUNK = 256;

/** An edge registers in many cells, so it spends this many items of a step's budget. */
const EDGE_COST = 8;

/** Where a half-projected piece resumes. */
interface PieceCursor { piece: MeshData; cand: PieceCandidates; pi: number; corner: number; edge: number }

export class CornerGrid {
  /** The pieces `cornerPiece` / `edgePiece` index into, in the order they were added. */
  readonly pieces: MeshData[] = [];
  private readonly projectEdge: ReturnType<typeof edgeProjector>;
  /** Pieces fully projected. A piece being projected (`cursor`) is not in it. */
  private readonly added = new WeakSet<MeshData>();
  private cursor: PieceCursor | null = null;
  private readonly cols: number;
  private readonly rows: number;
  /** Per cell: indices into the corner arrays. */
  private readonly cornerCells = new Map<number, number[]>();
  private readonly cx: number[] = []; private readonly cy: number[] = [];
  /** Corner i: its piece's index and its ordinal in that piece's candidates (its world position is read from there). */
  private readonly cornerPiece: number[] = []; private readonly cornerOrd: number[] = [];
  /** The candidates of `pieces[i]`, whose arrays hold every world position the grid reports. */
  private readonly cands: PieceCandidates[] = [];
  /** Per cell: indices into the edge arrays. */
  private readonly edgeCells = new Map<number, number[]>();
  private readonly ex0: number[] = []; private readonly ey0: number[] = [];
  private readonly ex1: number[] = []; private readonly ey1: number[] = [];
  private readonly weightRatio: number[] = [];
  private readonly edgePiece: number[] = []; private readonly edgeOrd: number[] = [];
  /** World endpoints of the edges a section plane shortened; every other edge reads its candidates. */
  private readonly clippedEnds = new Map<number, Float64Array>();

  constructor(
    /** What the view was when the grid was started (see `gridKey`). */
    readonly key: string,
    private readonly camera: ScreenSnapCamera,
    private readonly viewport: { width: number; height: number },
    private readonly cell: number,
    private readonly clip: PickClipState | null | undefined,
  ) {
    this.projectEdge = edgeProjector(camera, viewport.width, viewport.height);
    this.cols = Math.ceil(viewport.width / cell) + 3;
    this.rows = Math.ceil(viewport.height / cell) + 3;
  }

  has(piece: MeshData): boolean { return this.added.has(piece); }

  private cellOf(px: number, py: number): number | null {
    const c = Math.floor(px / this.cell) + 1, r = Math.floor(py / this.cell) + 1;
    return c < 0 || r < 0 || c >= this.cols || r >= this.rows ? null : r * this.cols + c;
  }

  private static push(m: Map<number, number[]>, k: number, v: number): void {
    const list = m.get(k);
    if (list) list.push(v); else m.set(k, [v]);
  }

  /** Visit only visible grid strips along the dominant axis. Inside one strip the
   * minor coordinate spans at most one cell width, so even an offscreen-to-offscreen
   * edge costs at most two registrations per strip, independent of its length. */
  private registerEdge(x0: number, y0: number, x1: number, y1: number, idx: number): void {
    const vertical = Math.abs(y1 - y0) > Math.abs(x1 - x0);
    let u0 = vertical ? y0 : x0, v0 = vertical ? x0 : y0;
    let u1 = vertical ? y1 : x1, v1 = vertical ? x1 : y1;
    if (u1 < u0) { [u0, u1] = [u1, u0]; [v0, v1] = [v1, v0]; }
    const slope = u1 === u0 ? 0 : (v1 - v0) / (u1 - u0);
    const first = Math.max(-1, Math.floor(u0 / this.cell));
    const last = Math.min((vertical ? this.rows : this.cols) - 2, Math.floor(u1 / this.cell));
    const maxMinor = (vertical ? this.cols : this.rows) - 2;
    for (let u = first; u <= last; u++) {
      const start = Math.max(u0, u * this.cell), end = Math.min(u1, (u + 1) * this.cell);
      const v = v0 + (start - u0) * slope;
      const w = v + (end - start) * slope;
      const low = Math.max(-1, Math.floor(Math.min(v, w) / this.cell));
      const high = Math.min(maxMinor, Math.floor(Math.max(v, w) / this.cell));
      for (let minor = low; minor <= high; minor++) {
        const key = vertical ? (u + 1) * this.cols + minor + 1 : (minor + 1) * this.cols + u + 1;
        CornerGrid.push(this.edgeCells, key, idx);
      }
    }
  }

  /** Project one whole piece's candidates into the grid. */
  addPiece(piece: MeshData, cand: PieceCandidates): void {
    while (!this.addPieceStep(piece, cand, Infinity)) { /* one step finishes it */ }
  }

  /**
   * Project up to `maxItems` more corners and edges of `piece`; true once the
   * piece is done. Every corner and edge is registered whole before the step
   * returns, so a query between steps reads a valid, partly covered piece.
   */
  addPieceStep(piece: MeshData, cand: PieceCandidates, maxItems: number = GRID_CHUNK): boolean {
    if (this.added.has(piece)) return true;
    let cur = this.cursor;
    if (!cur || cur.piece !== piece) {
      // Piece inventory changes discard the grid; a single run projects its pieces in order.
      if (cur) throw new Error('A partially indexed piece must finish before starting another');
      cur = this.cursor = { piece, cand, pi: this.pieces.push(piece) - 1, corner: 0, edge: 0 };
      this.cands.push(cand);
    }
    const g = this, { camera, viewport, clip } = this;
    const pi = cur.pi;
    let budget = maxItems;
    const ec = entityClip(clip, piece.expressId);
    const planes = planesFor(piece.expressId, clip);
    for (let i = cur.corner; i < cand.corners.length && budget > 0; i += 3, cur.corner = i, budget--) {
      const wx = cand.corners[i], wy = cand.corners[i + 1], wz = cand.corners[i + 2];
      if (pointClipped(ec, wx, wy, wz)) continue;
      const s = camera.projectToScreen({ x: wx, y: wy, z: wz }, viewport.width, viewport.height);
      if (!s) continue;
      const c = this.cellOf(s.x, s.y);
      if (c === null) continue;
      const idx = g.cx.length;
      g.cx.push(s.x); g.cy.push(s.y); g.cornerPiece.push(pi); g.cornerOrd.push(i / 3);
      CornerGrid.push(g.cornerCells, c, idx);
    }
    for (let i = cur.edge; i < cand.edges.length && budget > 0; i += 6, cur.edge = i, budget -= EDGE_COST) {
      const a0: Vec3 = { x: cand.edges[i], y: cand.edges[i + 1], z: cand.edges[i + 2] };
      const b0: Vec3 = { x: cand.edges[i + 3], y: cand.edges[i + 4], z: cand.edges[i + 5] };
      let a = a0, b = b0;
      if (planes.length > 0) {
        const iv = clipSegmentInterval(a0, b0, planes, CLIP_TOL);
        if (!iv) continue;
        const [lo, hi] = iv;
        a = lo > 0 ? lerp(a0, b0, lo) : a0;
        b = hi < 1 ? lerp(a0, b0, hi) : b0;
      }
      const projection = this.projectEdge(a, b);
      if (!projection) continue;
      const { sa, sb, wa, wb } = projection;
      a = projection.a; b = projection.b;
      const idx = g.ex0.length;
      g.weightRatio.push(wb / wa);
      g.ex0.push(sa.x); g.ey0.push(sa.y); g.ex1.push(sb.x); g.ey1.push(sb.y);
      g.edgePiece.push(pi); g.edgeOrd.push(i / 6);
      if (a !== a0 || b !== b0) g.clippedEnds.set(idx, Float64Array.of(a.x, a.y, a.z, b.x, b.y, b.z));
      this.registerEdge(sa.x, sa.y, sb.x, sb.y, idx);
    }
    if (cur.corner < cand.corners.length || cur.edge < cand.edges.length) return false;
    this.cursor = null;
    this.added.add(piece);
    return true;
  }

  /** Rough heap held by the grid's own arrays, in bytes (8 per stored number; cell lists excluded; candidates are counted by their owner). */
  approxBytes(): number {
    return 8 * (this.cx.length * 3 + this.ex0.length * 6 + this.clippedEnds.size * 6);
  }

  private cornerAt(i: number): Vec3 {
    const c = this.cands[this.cornerPiece[i]].corners, o = this.cornerOrd[i] * 3;
    return { x: c[o], y: c[o + 1], z: c[o + 2] };
  }

  private edgeEnds(i: number): [Vec3, Vec3] {
    const w = this.clippedEnds.get(i) ?? this.cands[this.edgePiece[i]].edges.subarray(this.edgeOrd[i] * 6, this.edgeOrd[i] * 6 + 6);
    return [{ x: w[0], y: w[1], z: w[2] }, { x: w[3], y: w[4], z: w[5] }];
  }

  candidatesNear(
    x: number,
    y: number,
    radiusPx: number,
    limit: number,
    ray: Ray,
    occluded: CornerOccluded,
    accept?: (piece: MeshData, position: Vec3, screen: { x: number; y: number }, cornerOrd: number) => boolean,
  ): ScreenCornerCandidate[] {
    if (!Number.isFinite(radiusPx) || !(radiusPx > 0) || !(limit > 0)) return [];
    const g = this;
    const span = Math.ceil(radiusPx / g.cell);
    const c0 = Math.floor(x / g.cell) + 1, r0 = Math.floor(y / g.cell) + 1;
    const found: { i: number; d: number }[] = [];
    for (let r = Math.max(0, r0 - span); r <= Math.min(g.rows - 1, r0 + span); r++) {
      for (let c = Math.max(0, c0 - span); c <= Math.min(g.cols - 1, c0 + span); c++) {
        for (const i of g.cornerCells.get(r * g.cols + c) ?? []) {
          const d = Math.hypot(g.cx[i] - x, g.cy[i] - y);
          if (d > radiusPx) continue;
          found.push({ i, d });
        }
      }
    }
    found.sort((a, b) => Math.abs(a.d - b.d) > 1e-9 ? a.d - b.d : this.cornerBefore(a.i, b.i, ray) ? -1 : 1);
    // Nearest first, so the occlusion rule's few visibility rays go to the markers that are shown.
    const shown: typeof found = [];
    for (const f of found) {
      if (shown.length >= limit) break;
      if (accept && !accept(g.pieces[g.cornerPiece[f.i]], g.cornerAt(f.i), { x: g.cx[f.i], y: g.cy[f.i] }, g.cornerOrd[f.i])) continue;
      if (!this.cornerOccluded(f.i, occluded)) shown.push(f);
    }
    return shown.map(({ i, d }) => ({
      screen: { x: g.cx[i], y: g.cy[i] },
      position: g.cornerAt(i),
      expressId: g.pieces[g.cornerPiece[i]].expressId,
      distancePx: d,
    }));
  }

  search(
    x: number, y: number, ray: Ray, cornerR: number, edgeR: number, occluded: CornerOccluded,
    /** Candidate kinds the caller can use; a disabled kind is never selected, so it cannot shadow an enabled one. Default: both. */
    kinds: { corners?: boolean; edges?: boolean } = {},
  ): ScreenCornerHit | null {
    const wantCorners = kinds.corners !== false, wantEdges = kinds.edges !== false;
    const g = this;
    const c0 = Math.floor(x / g.cell) + 1, r0 = Math.floor(y / g.cell) + 1;
    const corners: { i: number; d: number }[] = [];
    const edges: { i: number; d: number; point: Vec3 }[] = [];
    const cornerR2 = cornerR * cornerR, edgeR2 = edgeR * edgeR;
    for (let r = r0 - 1; r <= r0 + 1; r++) {
      for (let c = c0 - 1; c <= c0 + 1; c++) {
        if (c < 0 || r < 0 || c >= g.cols || r >= g.rows) continue;
        const k = r * g.cols + c;
        for (const i of wantCorners ? g.cornerCells.get(k) ?? [] : []) {
          const d = (g.cx[i] - x) ** 2 + (g.cy[i] - y) ** 2;
          if (d <= cornerR2 + 1e-9) corners.push({ i, d });
        }
        for (const i of wantEdges ? g.edgeCells.get(k) ?? [] : []) {
          const dx = g.ex1[i] - g.ex0[i], dy = g.ey1[i] - g.ey0[i];
          const len2 = dx * dx + dy * dy;
          const t = len2 ? Math.max(0, Math.min(1, ((x - g.ex0[i]) * dx + (y - g.ey0[i]) * dy) / len2)) : 0;
          const d = (x - g.ex0[i] - dx * t) ** 2 + (y - g.ey0[i] - dy * t) ** 2;
          if (d >= edgeR2) continue;
          const [e0, e1] = g.edgeEnds(i);
          edges.push({ i, d, point: lerp(e0, e1, t / (t + (1 - t) * g.weightRatio[i])) });
        }
      }
    }
    // Nearest first (the occlusion rule may cast a few rays); an edge counts only when no corner does.
    corners.sort((a, b) => Math.abs(a.d - b.d) > 1e-9 ? a.d - b.d : g.cornerBefore(a.i, b.i, ray) ? -1 : 1);
    const corner = corners.find(({ i }) => !g.cornerOccluded(i, occluded));
    const bestCorner = corner?.i ?? -1, bestCornerD = corner?.d ?? 0;
    edges.sort((a, b) => a.d - b.d);
    const edge = bestCorner >= 0 ? undefined
      : edges.find(({ i, point }) => !occluded?.(point.x, point.y, point.z, g.pieces[g.edgePiece[i]].expressId));
    const bestEdge = edge?.i ?? -1, bestEdgeD = edge?.d ?? 0, bestPoint = edge?.point ?? null;
    if (bestCorner >= 0) {
      return {
        kind: 'corner',
        position: g.cornerAt(bestCorner),
        expressId: g.pieces[g.cornerPiece[bestCorner]].expressId,
        distancePx: Math.sqrt(bestCornerD),
      };
    }
    if (bestEdge >= 0) {
      const [v0, v1] = g.edgeEnds(bestEdge);
      return {
        kind: 'edge',
        position: bestPoint!,
        expressId: g.pieces[g.edgePiece[bestEdge]].expressId,
        distancePx: Math.sqrt(bestEdgeD),
        edge: { v0, v1 },
      };
    }
    return null;
  }

  private cornerOccluded(i: number, occluded: CornerOccluded): boolean {
    if (!occluded) return false;
    const p = this.cornerAt(i);
    return occluded(p.x, p.y, p.z, this.pieces[this.cornerPiece[i]].expressId);
  }

  /**
   * Tiebreak between corners at the same screen position: the one nearer the
   * viewer (a box's top corner over its bottom one), then lower expressId,
   * then position, so the answer never depends on piece order.
   */
  private cornerBefore(i: number, j: number, ray: Ray): boolean {
    const g = this;
    const depth = (k: number) => {
      const p = g.cornerAt(k);
      return (p.x - ray.origin.x) * ray.direction.x + (p.y - ray.origin.y) * ray.direction.y + (p.z - ray.origin.z) * ray.direction.z;
    };
    const di = depth(i), dj = depth(j);
    if (Math.abs(di - dj) > 1e-6) return di < dj;
    const ei = g.pieces[g.cornerPiece[i]].expressId, ej = g.pieces[g.cornerPiece[j]].expressId;
    if (ei !== ej) return ei < ej;
    const pi = g.cornerAt(i), pj = g.cornerAt(j);
    for (const a of ['x', 'y', 'z'] as const) {
      if (pi[a] !== pj[a]) return pi[a] < pj[a];
    }
    return false;
  }
}

/** The point of segment a-b nearest the ray's line (clamped to the segment). */
export function closestPointOnSegmentToRay(a: Vec3, b: Vec3, ray: Ray): Vec3 {
  const o = ray.origin, d = ray.direction;
  const ux = b.x - a.x, uy = b.y - a.y, uz = b.z - a.z;
  const wx = a.x - o.x, wy = a.y - o.y, wz = a.z - o.z;
  const uu = ux * ux + uy * uy + uz * uz;
  const dd = d.x * d.x + d.y * d.y + d.z * d.z;
  const ud = ux * d.x + uy * d.y + uz * d.z;
  const uw = ux * wx + uy * wy + uz * wz;
  const dw = d.x * wx + d.y * wy + d.z * wz;
  const denom = uu * dd - ud * ud;
  // Parallel to the ray: any point is as near, take the midpoint.
  const t = denom > 1e-12 * uu * dd ? Math.max(0, Math.min(1, (ud * dw - dd * uw) / denom)) : 0.5;
  return lerp(a, b, t);
}
