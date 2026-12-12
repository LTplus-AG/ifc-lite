/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The tessellation-invariant shape signature `findDuplicates` labels severity
 * with: total surface area + enclosed volume of an element's world-space
 * triangle soup, and the 5% agreement rule over the pair. Split out of
 * `duplicates.ts` (which owns the pass itself) to keep both under the
 * ~400-line module limit; not part of the public package surface.
 */

import { enclosedVolume, type MatchedShell } from './shell-volumes.js';
import type { ClashElement } from './types.js';

/**
 * How far apart (relative) two elements' surface areas / enclosed volumes may be
 * and still count as the same shape. 5% is chosen from the two failure modes it
 * has to separate, both measured on the fixtures in `duplicates.test.ts`:
 * - **Same solid, re-tessellated.** A flat-faced solid — the box that started
 *   this — is *exactly* invariant: a 12- and a 48-triangle 1×1×3 box both give
 *   area 14 and volume 3. A faceted curved solid is not, because each
 *   refinement encloses more: a 12- vs a 36-segment column differs by 4.0% in
 *   volume. 5% keeps that pair together.
 * - **Different solids sharing a bounding box.** A round column and a square
 *   column of the same bounds differ by 22.7% in area and 25.0% in volume —
 *   ~5× the tolerance.
 * Below ~8 segments the two modes genuinely overlap (an 8- vs 36-segment
 * column is 9.5% apart) and no threshold separates them; such a pair reads as
 * `minor`, which is the safe direction: it is still reported, just not labelled
 * exact.
 */
const SHAPE_REL_TOL = 0.05;

/** Total surface area (m²) and enclosed volume (m³) of one element's mesh. */
export interface ShapeSignature {
  area: number;
  volume: number;
}

/**
 * Fingerprint an occurrence using world-space surface integrals. Replacing
 * a planar face with finer triangles preserves both integrals. Multipart
 * joins require matching edges across the seam, even after subdivision.
 *
 * Volume uses the signed integral Σ v0 · (v1 × v2) / 6. Its magnitude
 * measures enclosed volume for a closed, consistently wound surface. For
 * open sheets it can depend on the origin, and inconsistent winding can
 * change the result. Two single meshes keep their whole-surface integrals.
 * If either side has multiple inputs, both sides resolve connected shells.
 *
 * Linear except for containment among matched shells (see `enclosedVolume`).
 * Only measured at the exact-duplicate gate, at most once per occurrence
 * and mode per scan (see `shapesMatch` in `duplicates.ts`).
 */
export function shapeSignature(
  parts: readonly ClashElement[],
  mode: 'whole' | 'shells' = parts.length === 1 ? 'whole' : 'shells',
): ShapeSignature {
  if (mode === 'whole' && parts.length === 1) {
    const { area, signed } = measurePart(parts[0], null);
    return { area, volume: Math.abs(signed) };
  }
  let area = 0;
  const pieces: BoundaryPiece[] = [];
  for (const part of parts) {
    const boundary = new Map<string, number>();
    const measured = measurePart(part, boundary);
    // A nonfinite world vertex (including an overflowed transform) makes
    // the part's area nonfinite. Refuse exact severity for the occurrence.
    if (!Number.isFinite(measured.area)) return { area: 0, volume: 0 };
    area += measured.area;
    // A closed input is a group of one. Keep its winding until containment
    // is known, since it may enclose or form a cavity in another group.
    pieces.push({ part, boundary, signed: measured.signed });
  }
  return { area, volume: joinedVolume(pieces) };
}

interface BoundaryPiece {
  part: ClashElement;
  boundary: Map<string, number>;
  signed: number;
}

// Combine signed contributions only when a connected set of inputs closes
// edge for edge. Unrelated sheets and unmatched subdivisions (T-junctions)
// retain per-input magnitudes. This first walk uses each residual edge once
// to identify candidates for the more precise triangle connectivity check.
function joinedVolume(pieces: BoundaryPiece[]): number {
  const owners = new Map<string, number[]>();
  for (const [i, piece] of pieces.entries()) {
    for (const edge of piece.boundary.keys()) {
      const list = owners.get(edge);
      if (list) list.push(i);
      else owners.set(edge, [i]);
    }
  }

  let volume = 0;
  const shells: MatchedShell[] = [];
  let sheets = 0n;
  const seen = new Uint8Array(pieces.length);
  for (let start = 0; start < pieces.length; start++) {
    if (seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    let closed = true;
    const group: BoundaryPiece[] = [];
    let separate = 0;
    while (stack.length) {
      const i = stack.pop()!;
      const piece = pieces[i];
      group.push(piece);
      separate += Math.abs(piece.signed);
      for (const [edge, direction] of piece.boundary) {
        const adjacent = owners.get(edge)!;
        if (adjacent.length !== 2 || Math.abs(direction) !== 1) {
          closed = false;
          continue;
        }
        const other = adjacent[0] === i ? adjacent[1] : adjacent[0];
        if (pieces[other].boundary.get(edge) !== -direction) {
          closed = false;
          continue;
        }
        if (!seen[other]) {
          seen[other] = 1;
          stack.push(other);
        }
      }
    }
    const joined = closed ? matchedShells(group) : null;
    if (joined === 'invalid') return Number.NaN;
    if (!joined) volume += separate;
    else {
      sheets += joined.sheets;
      for (const shell of joined.shells) shells.push(shell);
    }
  }
  return volume + Number(sheets + enclosedVolume(shells)) / (6 * 2 ** (3 * 149));
}

// An input can supply faces to multiple disjoint shells. Only shared edges
// connect triangles. Pair interior edges within their own input so coincident
// sheets can have the same triangulation without sharing interior edges.
function matchedShells(group: BoundaryPiece[]) {
  const count = group.reduce((n, { part }) => n + Math.floor(part.indices.length / 3), 0);
  const neighbours = new Int32Array(3 * count).fill(-1);
  const inputs = new Uint32Array(count);
  const positions = new Float32Array(9 * count);
  const terms: bigint[] = [];
  const seams = new Map<string, number>();
  const v = new Array<number>(9);
  const vertices = new Array<string>(3);
  const coords = new Array<bigint>(9);
  for (const [input, { part, boundary }] of group.entries()) {
    const interior = new Map<string, number>();
    for (let i = 0; i + 2 < part.indices.length; i += 3) {
      if (!readTriangle(part, i, v)) continue;
      if (!v.every(Number.isFinite)) return 'invalid' as const;
      if (triangleArea(v) === 0) continue;

      const triangle = terms.length;
      inputs[triangle] = input;
      positions.set(v, 9 * triangle);
      for (let k = 0; k < 3; k++) vertices[k] = vertexKey(v, 3 * k);
      for (let side = 0; side < 3; side++) {
        const key = edgeKey(vertices[side], vertices[(side + 1) % 3]);
        const edges = boundary.has(key) ? seams : interior;
        const slot = 3 * triangle + side;
        const other = edges.get(key);
        if (other === undefined) {
          edges.set(key, slot);
        } else {
          if (neighbours[other] !== -1) return null; // ambiguous edge
          neighbours[other] = triangle;
          neighbours[slot] = Math.floor(other / 3);
        }
      }
      // Every finite f32 world coordinate is an integer multiple of 2^-149.
      for (let k = 0; k < 9; k++) coords[k] = BigInt(v[k] * 2 ** 149);
      const [ax, ay, az, bx, by, bz, cx, cy, cz] = coords;
      terms.push(ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx));
    }
  }

  return collectShells(neighbours, inputs, terms, positions);
}

// Keep winding until we know which components enclose other components.
function collectShells(neighbours: Int32Array, inputs: Uint32Array, terms: bigint[], positions: Float32Array) {
  const shells: MatchedShell[] = [];
  let sheets = 0n;
  const seen = new Uint8Array(terms.length);
  for (let start = 0; start < terms.length; start++) {
    if (seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    const triangles: number[] = [];
    let sum = 0n;
    const byInput = new Map<number, bigint>();
    while (stack.length) {
      const t = stack.pop()!;
      triangles.push(t);
      sum += terms[t];
      byInput.set(inputs[t], (byInput.get(inputs[t]) ?? 0n) + terms[t]);
      for (let side = 0; side < 3; side++) {
        const other = neighbours[3 * t + side];
        if (other === -1) return null;
        if (!seen[other]) {
          seen[other] = 1;
          stack.push(other);
        }
      }
    }
    // Doubled sheets cancel exactly. Keep their independent magnitudes
    // without imposing a minimum volume on even the thinnest solid.
    if (sum === 0n) {
      for (const value of byInput.values()) sheets += value < 0n ? -value : value;
    } else {
      shells.push({ signed: sum, positions, triangles });
    }
  }
  return { sheets, shells };
}

function vertexKey(v: number[], offset: number): string {
  return `${v[offset]},${v[offset + 1]},${v[offset + 2]}`;
}

function edgeKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

// A consistently oriented closed surface has no unmatched directed edges.
// Cancel by exact world position so duplicated vertices at face seams join.
// Keep multiplicities: repeated edges in the same direction do not cancel.
function addEdge(boundary: Map<string, number>, a: string, b: string): void {
  const key = edgeKey(a, b);
  const balance = (boundary.get(key) ?? 0) + (a < b ? 1 : -1);
  if (balance === 0) boundary.delete(key);
  else boundary.set(key, balance);
}

// Both passes use the same world-space f32 rounding and index checks.
function readTriangle(el: ClashElement, i: number, v: number[]): boolean {
  const { positions, indices } = el;
  const m = el.transform;
  const vertexCount = Math.floor(positions.length / 3);
  for (let k = 0; k < 3; k += 1) {
    const vi = indices[i + k];
    if (vi >= vertexCount) {
      // An out-of-range index has no position to read; skipping the triangle
      // keeps the signature finite instead of poisoning it with NaN.
      return false;
    }
    const o = vi * 3;
    const x = positions[o];
    const y = positions[o + 1];
    const z = positions[o + 2];
    if (m) {
      // f32-round the transformed coords exactly as `TriMesh.vertex` does, so
      // a signature never disagrees with the narrow phase about where a
      // vertex is.
      v[k * 3] = Math.fround(m[0] * x + m[4] * y + m[8] * z + m[12]);
      v[k * 3 + 1] = Math.fround(m[1] * x + m[5] * y + m[9] * z + m[13]);
      v[k * 3 + 2] = Math.fround(m[2] * x + m[6] * y + m[10] * z + m[14]);
    } else {
      v[k * 3] = x;
      v[k * 3 + 1] = y;
      v[k * 3 + 2] = z;
    }
  }
  return true;
}

function triangleArea(v: number[]): number {
  const e1x = v[3] - v[0];
  const e1y = v[4] - v[1];
  const e1z = v[5] - v[2];
  const e2x = v[6] - v[0];
  const e2y = v[7] - v[1];
  const e2z = v[8] - v[2];
  const nx = e1y * e2z - e1z * e2y;
  const ny = e1z * e2x - e1x * e2z;
  const nz = e1x * e2y - e1y * e2x;
  return Math.sqrt(nx * nx + ny * ny + nz * nz) / 2;
}

function measurePart(el: ClashElement, boundary: Map<string, number> | null) {
  const v = new Array<number>(9);
  let area = 0;
  let volume = 0;
  for (let i = 0; i + 2 < el.indices.length; i += 3) {
    if (!readTriangle(el, i, v)) continue;
    const surface = triangleArea(v);
    area += surface;
    if (boundary && surface > 0) {
      const a = vertexKey(v, 0);
      const b = vertexKey(v, 3);
      const c = vertexKey(v, 6);
      addEdge(boundary, a, b);
      addEdge(boundary, b, c);
      addEdge(boundary, c, a);
    }
    volume += (v[0] * (v[4] * v[8] - v[5] * v[7])
      - v[1] * (v[3] * v[8] - v[5] * v[6])
      + v[2] * (v[3] * v[7] - v[4] * v[6])) / 6;
  }
  return { area, signed: volume };
}

/** Two zero volume terms agree, leaving the decision to surface area. */
function relClose(x: number, y: number): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  const scale = Math.max(Math.abs(x), Math.abs(y));
  return Math.abs(x - y) <= SHAPE_REL_TOL * scale;
}

/** Do the two meshes describe the same solid? An element with no measurable
 *  surface (no triangles, or geometry the caller did not supply) carries no
 *  evidence either way, so it is never promoted to "exact". */
export function sameShape(a: ShapeSignature, b: ShapeSignature): boolean {
  if (a.area <= 0 || b.area <= 0) return false;
  return relClose(a.area, b.area) && relClose(a.volume, b.volume);
}
