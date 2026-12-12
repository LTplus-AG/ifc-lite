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
 * change the result. A single mesh keeps its whole-surface integral.
 *
 * O(triangles), and computed at most once per occurrence (see `signatureOf` in
 * `duplicates.ts`), only for elements that already reached the exact-duplicate
 * gate — so a model with no coincident pairs pays nothing for it.
 */
export function shapeSignature(parts: readonly ClashElement[]): ShapeSignature {
  if (parts.length === 1) {
    const { area, signed } = measurePart(parts[0], null);
    return { area, volume: Math.abs(signed) };
  }
  let area = 0;
  let volume = 0;
  const pieces: BoundaryPiece[] = [];
  for (const part of parts) {
    const boundary = new Map<string, number>();
    const measured = measurePart(part, boundary);
    // A nonfinite world vertex (including an overflowed transform) makes
    // the part's area nonfinite. Refuse exact severity for the occurrence.
    if (!Number.isFinite(measured.area)) return { area: 0, volume: 0 };
    area += measured.area;
    if (boundary.size) pieces.push({ part, boundary, signed: measured.signed });
    else volume += Math.abs(measured.signed);
  }
  return { area, volume: volume + joinedVolume(pieces) };
}

interface BoundaryPiece {
  part: ClashElement;
  boundary: Map<string, number>;
  signed: number;
}

// Combine signed contributions only when a connected set of inputs closes
// edge for edge. Unrelated sheets and unmatched subdivisions (T-junctions)
// retain per-input magnitudes. No welding tolerance or shell inference inside
// one input. The index and iterative walk each visit every residual edge once.
function joinedVolume(pieces: BoundaryPiece[]): number {
  if (pieces.length < 2) return Math.abs(pieces[0]?.signed ?? 0);

  const owners = new Map<string, number[]>();
  for (const [i, piece] of pieces.entries()) {
    for (const edge of piece.boundary.keys()) {
      const list = owners.get(edge);
      if (list) list.push(i);
      else owners.set(edge, [i]);
    }
  }

  let volume = 0;
  const seen = new Uint8Array(pieces.length);
  for (let start = 0; start < pieces.length; start++) {
    if (seen[start]) continue;
    const stack = [start];
    seen[start] = 1;
    let closed = true;
    const group: ClashElement[] = [];
    let separate = 0;
    while (stack.length) {
      const i = stack.pop()!;
      const piece = pieces[i];
      group.push(piece.part);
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
    // Paired edges alone also describe two coincident sheets. Only share
    // a volume when the group encloses a nonzero signed volume.
    const signed = closed ? joinedIntegral(group) : 0;
    volume += signed === 0 ? separate : Math.abs(signed);
  }
  return volume;
}

// Every finite f32 world coordinate is an integer multiple of 2^-149.
// Sum determinants in those units before dividing by 6. Opposite sheets
// cancel exactly regardless of triangle order, without an epsilon that
// would discard thin shells. Only fully paired groups pay for a second pass.
function joinedIntegral(group: ClashElement[]): number {
  const v = new Array<number>(9);
  let sum = 0n;
  for (const part of group) {
    for (let i = 0; i + 2 < part.indices.length; i += 3) {
      if (!readTriangle(part, i, v)) continue;
      if (!v.every(Number.isFinite)) return Number.NaN;
      const [ax, ay, az, bx, by, bz, cx, cy, cz] = v.map(x => BigInt(x * 2 ** 149));
      sum += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    }
  }
  return Number(sum) / (6 * 2 ** (3 * 149));
}

// A consistently oriented closed surface has no unmatched directed edges.
// Cancel by exact world position so duplicated vertices at face seams join.
// Keep multiplicities: repeated edges in the same direction do not cancel.
function addEdge(boundary: Map<string, number>, a: string, b: string): void {
  const forward = a < b;
  const key = forward ? `${a}|${b}` : `${b}|${a}`;
  const balance = (boundary.get(key) ?? 0) + (forward ? 1 : -1);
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

function measurePart(el: ClashElement, boundary: Map<string, number> | null) {
  const v = new Array<number>(9);
  let area = 0;
  let volume = 0;
  for (let i = 0; i + 2 < el.indices.length; i += 3) {
    if (!readTriangle(el, i, v)) continue;
    const e1x = v[3] - v[0];
    const e1y = v[4] - v[1];
    const e1z = v[5] - v[2];
    const e2x = v[6] - v[0];
    const e2y = v[7] - v[1];
    const e2z = v[8] - v[2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const triangleArea = Math.sqrt(nx * nx + ny * ny + nz * nz) / 2;
    area += triangleArea;
    if (boundary && triangleArea > 0) {
      const a = `${v[0]},${v[1]},${v[2]}`;
      const b = `${v[3]},${v[4]},${v[5]}`;
      const c = `${v[6]},${v[7]},${v[8]}`;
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
