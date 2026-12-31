/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One neighbouring building's triangles, made renderable single-sided:
 * consistent outward winding, flat normals, and the triangles grouped into a
 * `roof` part and a `wall` part.
 *
 * swissBUILDINGS3D tiles are double-sided with mixed triangle winding, so
 * neither the winding nor the stored normals say which side is outside.
 * The tiles (release 20260520) also store every face twice, identical, and
 * the faces where a wall solid meets its roof solid once in each part with
 * opposite winding. Copies are kept once and those interface faces, which
 * are inside the building, are left out; both are counted. Then winding is
 * made consistent across every edge two triangles share (vertices welded at
 * 1 mm), one connected piece at a time; each piece is then turned
 * so that its area-weighted normals point away from the building's centre
 * (`Σ (c_t − C) · n_t A_t > 0`, which for a closed piece is three times its
 * volume, whatever `C` is). A flat piece seen edge-on from `C` faces up.
 * Normals are then recomputed per triangle from the final winding, so
 * vertices are not shared between triangles.
 */

import type { SiteContextMesh, SiteContextMeshPart } from './types.js';

type BuildingPart = 'roof' | 'wall';
const PART_ORDER: readonly BuildingPart[] = ['roof', 'wall'];

/** Welding grid for adjacency, metres. */
const WELD = 1e-3;
/** Triangles with less area than this (m²) carry no direction and are dropped (counted). */
const MIN_AREA = 1e-8;

export interface BuildingMeshInput {
  /** Vertex positions in the feature's local frame (x east, y north, z up), f64. */
  positions: Float64Array;
  indices: Uint32Array;
  /** Part of each triangle. */
  partOf: Uint8Array;
}

export interface BuildingMeshResult {
  mesh: SiteContextMesh;
  /** Zero-area triangles left out. */
  degenerate: number;
  /** Repeated copies of a face in the same part, left out. */
  duplicates: number;
  /** Faces present in both parts (where a wall solid meets the roof solid, inside the building), left out. */
  interior: number;
  /** Connected pieces whose orientation was decided (closed shells, roof planes, …). */
  pieces: number;
  /** Pieces that were turned over to face outwards. */
  flippedPieces: number;
}

function nextPow2(n: number): number {
  let p = 16;
  while (p < n) p *= 2;
  return p;
}

function sameCoord(a: number, b: number): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

function weld(positions: Float64Array): Uint32Array {
  const numVerts = positions.length / 3;
  const out = new Uint32Array(numVerts);
  if (numVerts === 0) return out;
  const cap = nextPow2(numVerts * 2);
  const mask = cap - 1;
  const slots = new Int32Array(cap).fill(-1);
  const ux = new Float64Array(numVerts);
  const uy = new Float64Array(numVerts);
  const uz = new Float64Array(numVerts);
  let unique = 0;
  for (let v = 0; v < numVerts; v++) {
    const o = v * 3;
    const qx = Math.round(positions[o] / WELD) + 0;
    const qy = Math.round(positions[o + 1] / WELD) + 0;
    const qz = Math.round(positions[o + 2] / WELD) + 0;
    let slot = ((Math.imul(qx | 0, 73856093) ^ Math.imul(qy | 0, 19349663) ^ Math.imul(qz | 0, 83492791)) >>> 0) & mask;
    for (;;) {
      const id = slots[slot];
      if (id < 0) {
        slots[slot] = unique;
        ux[unique] = qx;
        uy[unique] = qy;
        uz[unique] = qz;
        out[v] = unique++;
        break;
      }
      if (sameCoord(ux[id], qx) && sameCoord(uy[id], qy) && sameCoord(uz[id], qz)) {
        out[v] = id;
        break;
      }
      slot = (slot + 1) & mask;
    }
  }
  return out;
}

/**
 * Per kept triangle, whether to reverse its winding. Iterative flood over
 * manifold edges (exactly two triangles): a visited set bounds the work.
 */
function orient(
  input: BuildingMeshInput,
  keep: Uint32Array,
  n: number,
  welded: Uint32Array,
): { flip: Uint8Array; pieces: number; flippedPieces: number } {
  const { positions: p, indices } = input;
  const flip = new Uint8Array(n);
  if (n === 0) return { flip, pieces: 0, flippedPieces: 0 };

  const maxEdges = n * 3;
  const cap = nextPow2(maxEdges * 2);
  const mask = cap - 1;
  const slots = new Int32Array(cap).fill(-1);
  const edgeU = new Uint32Array(maxEdges);
  const edgeV = new Uint32Array(maxEdges);
  const edgeFirst = new Int32Array(maxEdges);
  const edgeSecond = new Int32Array(maxEdges);
  const edgeCount = new Uint8Array(maxEdges);
  const triEdge = new Int32Array(maxEdges);
  const triDir = new Uint8Array(maxEdges);
  let edgeTotal = 0;

  for (let k = 0; k < n; k++) {
    const t3 = keep[k] * 3;
    const w0 = welded[indices[t3]];
    const w1 = welded[indices[t3 + 1]];
    const w2 = welded[indices[t3 + 2]];
    const base = k * 3;
    for (let e = 0; e < 3; e++) {
      const a = e === 0 ? w0 : e === 1 ? w1 : w2;
      const b = e === 0 ? w1 : e === 1 ? w2 : w0;
      const forward = a < b;
      const u = forward ? a : b;
      const v = forward ? b : a;
      const signedK = forward ? k : ~k;
      let slot = ((Math.imul(u, 73856093) ^ Math.imul(v, 19349663)) >>> 0) & mask;
      let edgeIdx = 0;
      for (;;) {
        const id = slots[slot];
        if (id < 0) {
          edgeIdx = edgeTotal++;
          slots[slot] = edgeIdx;
          edgeU[edgeIdx] = u;
          edgeV[edgeIdx] = v;
          edgeFirst[edgeIdx] = signedK;
          edgeCount[edgeIdx] = 1;
          break;
        }
        if (edgeU[id] === u && edgeV[id] === v) {
          edgeIdx = id;
          const cnt = edgeCount[id];
          if (cnt === 1) {
            edgeSecond[id] = signedK;
            edgeCount[id] = 2;
          } else if (cnt === 2) {
            edgeCount[id] = 3;
          }
          break;
        }
        slot = (slot + 1) & mask;
      }
      triEdge[base + e] = edgeIdx;
      triDir[base + e] = forward ? 1 : 0;
    }
  }

  // Building centre: the middle of the bounding box.
  let lo0 = Infinity, lo1 = Infinity, lo2 = Infinity;
  let hi0 = -Infinity, hi1 = -Infinity, hi2 = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    lo0 = Math.min(lo0, x); hi0 = Math.max(hi0, x);
    lo1 = Math.min(lo1, y); hi1 = Math.max(hi1, y);
    lo2 = Math.min(lo2, z); hi2 = Math.max(hi2, z);
  }
  const cx = (lo0 + hi0) / 2;
  const cy = (lo1 + hi1) / 2;
  const cz = (lo2 + hi2) / 2;

  const seen = new Uint8Array(n);
  const members = new Int32Array(n);
  const stack = new Int32Array(n);
  let pieces = 0;
  let flippedPieces = 0;
  for (let start = 0; start < n; start++) {
    if (seen[start]) continue;
    pieces++;
    let memberCount = 0;
    let stackTop = 0;
    stack[stackTop++] = start;
    seen[start] = 1;
    while (stackTop > 0) {
      const k = stack[--stackTop];
      members[memberCount++] = k;
      const base = k * 3;
      for (let e = 0; e < 3; e++) {
        const edgeIdx = triEdge[base + e];
        if (edgeCount[edgeIdx] !== 2) continue;
        const forward = triDir[base + e] === 1;
        const selfSigned = forward ? k : ~k;
        const other = edgeFirst[edgeIdx] === selfSigned ? edgeSecond[edgeIdx] : edgeFirst[edgeIdx];
        const j = other < 0 ? ~other : other;
        if (j === k || seen[j]) continue;
        seen[j] = 1;
        // Same direction on the shared edge means opposite windings: the neighbour must flip relative to k.
        const sameDirection = (other < 0) === !forward;
        flip[j] = sameDirection ? flip[k] ^ 1 : flip[k];
        stack[stackTop++] = j;
      }
    }
    let outward = 0;
    let up = 0;
    for (let m = 0; m < memberCount; m++) {
      const k = members[m];
      const t3 = keep[k] * 3;
      const a3 = indices[t3] * 3;
      const b3 = indices[t3 + 1] * 3;
      const c3 = indices[t3 + 2] * 3;
      const s = flip[k] ? -1 : 1;
      const ux = p[b3] - p[a3], uy = p[b3 + 1] - p[a3 + 1], uz = p[b3 + 2] - p[a3 + 2];
      const vx = p[c3] - p[a3], vy = p[c3 + 1] - p[a3 + 1], vz = p[c3 + 2] - p[a3 + 2];
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      outward += s * ((p[a3] + p[b3] + p[c3]) / 3 - cx) * nx;
      outward += s * ((p[a3 + 1] + p[b3 + 1] + p[c3 + 1]) / 3 - cy) * ny;
      outward += s * ((p[a3 + 2] + p[b3 + 2] + p[c3 + 2]) / 3 - cz) * nz;
      up += s * nz;
    }
    const scale = Math.max(1e-12, Math.abs(up));
    if (outward < -1e-9 * scale || (Math.abs(outward) <= 1e-9 * scale && up < 0)) {
      flippedPieces++;
      for (let m = 0; m < memberCount; m++) flip[members[m]] ^= 1;
    }
  }
  return { flip, pieces, flippedPieces };
}

/** Unwelded flat-shaded mesh, roof triangles first, then walls; `parts` names the two ranges. */
export function buildBuildingMesh(input: BuildingMeshInput): BuildingMeshResult {
  const { positions: p, indices, partOf } = input;
  const welded = weld(p);
  const triCount = Math.ceil(indices.length / 3);
  const fCap = nextPow2(Math.max(8, triCount * 2));
  const fMask = fCap - 1;
  const fSlots = new Int32Array(fCap).fill(-1);
  const fW0 = new Uint32Array(triCount);
  const fW1 = new Uint32Array(triCount);
  const fW2 = new Uint32Array(triCount);
  const fFirst = new Uint32Array(triCount);
  const fPart = new Uint8Array(triCount);
  const fMixed = new Uint8Array(triCount);
  const fCount = new Uint32Array(triCount);
  let faceTotal = 0;
  let degenerate = 0;
  for (let t = 0; t < triCount; t++) {
    const t3 = t * 3;
    const i0 = indices[t3], i1 = indices[t3 + 1], i2 = indices[t3 + 2];
    const a3 = i0 * 3, b3 = i1 * 3, c3 = i2 * 3;
    const ux = p[b3] - p[a3], uy = p[b3 + 1] - p[a3 + 1], uz = p[b3 + 2] - p[a3 + 2];
    const vx = p[c3] - p[a3], vy = p[c3 + 1] - p[a3 + 1], vz = p[c3 + 2] - p[a3 + 2];
    const x = uy * vz - uz * vy;
    const y = uz * vx - ux * vz;
    const z = ux * vy - uy * vx;
    if (Math.hypot(x, y, z) / 2 < MIN_AREA) {
      degenerate++;
      continue;
    }
    let w0 = welded[i0], w1 = welded[i1], w2 = welded[i2];
    if (w0 > w1) { const tmp = w0; w0 = w1; w1 = tmp; }
    if (w1 > w2) { const tmp = w1; w1 = w2; w2 = tmp; }
    if (w0 > w1) { const tmp = w0; w0 = w1; w1 = tmp; }
    let slot = ((Math.imul(w0, 73856093) ^ Math.imul(w1, 19349663) ^ Math.imul(w2, 83492791)) >>> 0) & fMask;
    const part = partOf[t];
    for (;;) {
      const id = fSlots[slot];
      if (id < 0) {
        fSlots[slot] = faceTotal;
        fW0[faceTotal] = w0;
        fW1[faceTotal] = w1;
        fW2[faceTotal] = w2;
        fFirst[faceTotal] = t;
        fPart[faceTotal] = part;
        fCount[faceTotal] = 1;
        faceTotal++;
        break;
      }
      if (fW0[id] === w0 && fW1[id] === w1 && fW2[id] === w2) {
        fCount[id]++;
        if (part !== fPart[id]) fMixed[id] = 1;
        break;
      }
      slot = (slot + 1) & fMask;
    }
  }
  // `fFirst` is already strictly ascending in insertion order.
  const keep = new Uint32Array(faceTotal);
  let count = 0;
  let duplicates = 0;
  let interior = 0;
  for (let f = 0; f < faceTotal; f++) {
    if (fMixed[f]) interior += fCount[f];
    else {
      keep[count++] = fFirst[f];
      duplicates += fCount[f] - 1;
    }
  }
  const { flip, pieces, flippedPieces } = orient(input, keep, count, welded);
  const positions = new Float32Array(count * 9);
  const normals = new Float32Array(count * 9);
  const parts: SiteContextMeshPart[] = [];
  let tri = 0;
  for (let part = 0; part < PART_ORDER.length; part++) {
    const first = tri;
    for (let k = 0; k < count; k++) {
      const t = keep[k];
      if (partOf[t] !== part) continue;
      const t3 = t * 3;
      const a = indices[t3];
      const b = flip[k] ? indices[t3 + 2] : indices[t3 + 1];
      const c = flip[k] ? indices[t3 + 1] : indices[t3 + 2];
      const a3 = a * 3, b3 = b * 3, c3 = c * 3;
      const ux = p[b3] - p[a3], uy = p[b3 + 1] - p[a3 + 1], uz = p[b3 + 2] - p[a3 + 2];
      const vx = p[c3] - p[a3], vy = p[c3 + 1] - p[a3 + 1], vz = p[c3 + 2] - p[a3 + 2];
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      const n0 = nx / len, n1 = ny / len, n2 = nz / len;
      const o = tri * 9;
      positions[o] = p[a3];
      positions[o + 1] = p[a3 + 1];
      positions[o + 2] = p[a3 + 2];
      normals[o] = n0;
      normals[o + 1] = n1;
      normals[o + 2] = n2;
      positions[o + 3] = p[b3];
      positions[o + 4] = p[b3 + 1];
      positions[o + 5] = p[b3 + 2];
      normals[o + 3] = n0;
      normals[o + 4] = n1;
      normals[o + 5] = n2;
      positions[o + 6] = p[c3];
      positions[o + 7] = p[c3 + 1];
      positions[o + 8] = p[c3 + 2];
      normals[o + 6] = n0;
      normals[o + 7] = n1;
      normals[o + 8] = n2;
      tri++;
    }
    if (tri > first) parts.push({ name: PART_ORDER[part], firstIndex: first * 3, indexCount: (tri - first) * 3 });
  }
  const meshIndices = new Uint32Array(count * 3);
  for (let i = 0; i < meshIndices.length; i++) meshIndices[i] = i;
  return { mesh: { positions, normals, indices: meshIndices, parts }, degenerate, duplicates, interior, pieces, flippedPieces };
}
