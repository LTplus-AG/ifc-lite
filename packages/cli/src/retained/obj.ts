// SPDX-License-Identifier: MPL-2.0
import type { RetainedShapePart, RetainedShapeProduct } from '../../../wasm/pkg-retained/ifc-lite.js';

/** Absolute IFC Z-up metres, preserving the producer's f64 coordinates. */
export function worldPoints(part: RetainedShapePart): number[][] {
  const { positions: p, indices, worldFromObject: m } = part;
  if (p.length === 0 || p.length % 3 || indices.length === 0 || indices.length % 3 || m.length !== 16 ||
      !p.every(Number.isFinite) || !m.every(Number.isFinite) ||
      indices.some(i => i >= p.length / 3) || m[3] !== 0 || m[7] !== 0 || m[11] !== 0 || m[15] !== 1) {
    throw new Error('Invalid retained shape part; refusing partial product');
  }
  const points: number[][] = [];
  for (let i = 0; i < p.length; i += 3) {
    const point = [0, 1, 2].map(j => m[j] * p[i] + m[j + 4] * p[i + 1] + m[j + 8] * p[i + 2] + m[j + 12]);
    if (!point.every(Number.isFinite)) throw new Error('Nonfinite retained world coordinate');
    points.push(point);
  }
  return points;
}

export function partVolume(part: RetainedShapePart): number | null {
  const points = worldPoints(part);
  if (part.layer) {
    const volume = part.cappedVolumeM3;
    if (volume === undefined || !Number.isFinite(volume) || volume <= 0) throw new Error('Missing closed band volume');
    return volume;
  }
  if (closedOutwardVolume(part.positions, part.indices, part.worldFromObject) === null) return null;
  return Math.abs(signedVolume(points, part.indices, points[0]));
}

/** Open material parts close only as an assembly, with one shared origin. */
export function productVolume(parts: RetainedShapePart[]): number | null {
  if (!parts.length) return null;
  let plainTotal = 0;
  let hasLayer = false;
  let invalid = false;
  for (const part of parts) {
    const volume = partVolume(part);
    if (part.layer) {
      hasLayer = true;
    } else if (volume === null) {
      invalid = true;
    } else {
      plainTotal += volume;
    }
  }
  if (invalid) return null;
  if (!hasLayer) {
    if (!Number.isFinite(plainTotal)) throw new Error('Nonfinite retained volume');
    return plainTotal;
  }
  const origin = worldPoints(parts[0])[0];
  const assembled = parts.reduce((sum, part) => sum + signedVolume(worldPoints(part), part.indices, origin), 0);
  if (!Number.isFinite(assembled)) throw new Error('Nonfinite retained volume');
  return Math.abs(assembled);
}

/** Normal finite range in file units (metres); coordinates, affine entries, or det(M) outside this return null. */
const NORMAL_RANGE = { min: 1e-10, max: 1e10 } as const;

/**
 * Signed world volume of a non-layer mesh in plain f64, or null unless every
 * edge-connected shell is a combinatorially closed, consistently oriented
 * 2-manifold without repeated-corner triangles (exact coordinate keys, no
 * distance welding, matching native compare metrics.rs:79-90). Outward shells
 * add and enclosed inward hollows subtract (solid-angle winding number 1 within
 * 1e-6 over the other shells); geometric self-intersection is not checked.
 */
function closedOutwardVolume(p: Float64Array, indices: Uint32Array, m: Float64Array): number | null {
  const [m00, m10, m20, , m01, m11, m21, , m02, m12, m22, , tx, ty, tz] = m;
  for (const v of [m00, m10, m20, m01, m11, m21, m02, m12, m22, tx, ty, tz]) {
    if (!Number.isFinite(v) || Math.abs(v) > NORMAL_RANGE.max) return null;
  }
  const c0 = m11 * m22 - m21 * m12, c1 = m10 * m22 - m20 * m12, c2 = m10 * m21 - m20 * m11;
  const det = m00 * c0 - m01 * c1 + m02 * c2;
  const detErr = Math.abs(m00) * (Math.abs(m11 * m22) + Math.abs(m21 * m12))
    + Math.abs(m01) * (Math.abs(m10 * m22) + Math.abs(m20 * m12))
    + Math.abs(m02) * (Math.abs(m10 * m21) + Math.abs(m20 * m11));
  if (!Number.isFinite(det) || !Number.isFinite(detErr) ||
      Math.abs(det) < NORMAL_RANGE.min || Math.abs(det) > NORMAL_RANGE.max ||
      Math.abs(det) <= 64 * Number.EPSILON * detErr) return null;
  const vertexCount = p.length / 3;
  const canonical = new Uint32Array(vertexCount);
  const byCoord = new Map<string, number>();
  let unique = 0;
  let maxCoord = Math.max(Math.abs(tx), Math.abs(ty), Math.abs(tz));
  for (let i = 0; i < vertexCount; i++) {
    const b = i * 3;
    const x = p[b], y = p[b + 1], z = p[b + 2];
    const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) ||
        ax > NORMAL_RANGE.max || ay > NORMAL_RANGE.max || az > NORMAL_RANGE.max) return null;
    if (ax > maxCoord) maxCoord = ax;
    if (ay > maxCoord) maxCoord = ay;
    if (az > maxCoord) maxCoord = az;
    const key = `${x + 0},${y + 0},${z + 0}`;
    let id = byCoord.get(key);
    if (id === undefined) { id = unique++; byCoord.set(key, id); }
    canonical[i] = id;
  }
  const triangles = indices.length / 3;
  const parent = new Uint32Array(triangles);
  for (let t = 0; t < triangles; t++) parent[t] = t;
  const find = (x: number): number => {
    let root = x;
    while (parent[root] !== root) root = parent[root];
    while (parent[x] !== root) { const next = parent[x]; parent[x] = root; x = next; }
    return root;
  };
  const safeStride = unique <= 94_906_265;
  const edgeKeyOf = (lo: number, hi: number): number | string => safeStride ? lo * unique + hi : `${lo}:${hi}`;
  const forward = new Map<number | string, number>();
  const reverse = new Map<number | string, number>();
  for (let t = 0; t < triangles; t++) {
    const base = t * 3;
    const i0 = indices[base], i1 = indices[base + 1], i2 = indices[base + 2];
    const u = canonical[i0], v = canonical[i1], w = canonical[i2];
    if (u === v || v === w || w === u) return null;
    for (const [a, b] of [[u, v], [v, w], [w, u]] as const) {
      const isForward = a < b;
      const edgeKey = isForward ? edgeKeyOf(a, b) : edgeKeyOf(b, a);
      const dir = isForward ? forward : reverse;
      const opp = isForward ? reverse : forward;
      if (dir.has(edgeKey)) return null;
      dir.set(edgeKey, t);
      const other = opp.get(edgeKey);
      if (other !== undefined) {
        const rx = find(t), ry = find(other);
        if (rx !== ry) parent[rx] = ry;
      }
    }
  }
  if (forward.size !== reverse.size) return null;
  for (const edgeKey of forward.keys()) if (!reverse.has(edgeKey)) return null;
  // Verify each vertex has a single triangle fan per edge-connected component
  // (rejects pinch vertices inside one shell while keeping separate shells touching at a point).
  const visitedCorner = new Uint8Array(indices.length);
  const vertexComponents = new Map<number, Set<number>>();
  for (let start = 0; start < indices.length; start++) {
    if (visitedCorner[start]) continue;
    const v = canonical[indices[start]];
    const root = find(Math.floor(start / 3));
    let seen = vertexComponents.get(v);
    if (!seen) { seen = new Set<number>(); vertexComponents.set(v, seen); }
    if (seen.has(root)) return null;
    seen.add(root);
    let corner = start;
    while (!visitedCorner[corner]) {
      visitedCorner[corner] = 1;
      const tri = Math.floor(corner / 3);
      const local = corner - tri * 3;
      const nextVert = canonical[indices[tri * 3 + ((local + 1) % 3)]];
      const oppMap = nextVert < v ? forward : reverse;
      const edgeKey = nextVert < v ? edgeKeyOf(nextVert, v) : edgeKeyOf(v, nextVert);
      const nextTri = oppMap.get(edgeKey);
      if (nextTri === undefined) return null;
      const nBase = nextTri * 3;
      let nextCorner = -1;
      for (let j = 0; j < 3; j++) {
        if (canonical[indices[nBase + j]] === v) { nextCorner = nBase + j; break; }
      }
      if (nextCorner < 0) return null;
      corner = nextCorner;
    }
    if (corner !== start) return null;
  }
  const componentTris = new Map<number, number[]>();
  for (let t = 0; t < triangles; t++) {
    const root = find(t);
    let list = componentTris.get(root);
    if (!list) { list = []; componentTris.set(root, list); }
    list.push(t);
  }
  const minVol = NORMAL_RANGE.min ** 3, maxVol = NORMAL_RANGE.max ** 3;
  const components: Array<{ tris: number[]; worldVol: number }> = [];
  let hasInward = false;
  for (const tris of componentTris.values()) {
    const oBase = indices[tris[0] * 3] * 3;
    const ox = p[oBase], oy = p[oBase + 1], oz = p[oBase + 2];
    let minX = ox, maxX = ox, minY = oy, maxY = oy, minZ = oz, maxZ = oz;
    let objVol = 0, errSum = 0, areaSum = 0, totalArea = 0;
    for (const t of tris) {
      const base = t * 3;
      const a = indices[base] * 3, b = indices[base + 1] * 3, c = indices[base + 2] * 3;
      for (const k of [a, b, c]) {
        const vx = p[k], vy = p[k + 1], vz = p[k + 2];
        if (vx < minX) minX = vx; else if (vx > maxX) maxX = vx;
        if (vy < minY) minY = vy; else if (vy > maxY) maxY = vy;
        if (vz < minZ) minZ = vz; else if (vz > maxZ) maxZ = vz;
      }
      const ax = p[a] - ox, ay = p[a + 1] - oy, az = p[a + 2] - oz;
      const e1x = p[b] - p[a], e1y = p[b + 1] - p[a + 1], e1z = p[b + 2] - p[a + 2];
      const e2x = p[c] - p[a], e2y = p[c + 1] - p[a + 1], e2z = p[c + 2] - p[a + 2];
      const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
      objVol += (ax * nx + ay * ny + az * nz) / 6;
      const anx = Math.abs(e1y * e2z) + Math.abs(e1z * e2y);
      const any = Math.abs(e1z * e2x) + Math.abs(e1x * e2z);
      const anz = Math.abs(e1x * e2y) + Math.abs(e1y * e2x);
      errSum += (Math.abs(ax) * anx + Math.abs(ay) * any + Math.abs(az) * anz) / 6;
      areaSum += (anx + any + anz) / 6;
      totalArea += Math.hypot(nx, ny, nz) / 2;
    }
    const scaleVol = Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * totalArea / 3;
    const bound = Math.max((tris.length + 64) * 64 * Number.EPSILON, 1e-9) * (errSum + scaleVol)
      + 64 * Number.EPSILON * maxCoord * areaSum;
    if (!Number.isFinite(objVol) || !Number.isFinite(errSum) || !Number.isFinite(bound) ||
        Math.abs(objVol) < minVol || Math.abs(objVol) <= bound) return null;
    const worldVol = det * objVol;
    const absWorld = Math.abs(worldVol);
    if (!Number.isFinite(worldVol) || absWorld < minVol || absWorld > maxVol) return null;
    if (worldVol < 0) hasInward = true;
    components.push({ tris, worldVol });
  }
  if (hasInward) {
    if (components.length < 2) return null;
    const detSign = det > 0 ? 1 : -1;
    for (let i = 0; i < components.length; i++) {
      if (components[i].worldVol < 0 && !isEnclosedHollow(p, indices, canonical, components, i, detSign)) return null;
    }
  }
  let total = 0, absTotal = 0;
  for (const c of components) {
    total += c.worldVol;
    absTotal += Math.abs(c.worldVol);
  }
  if (!Number.isFinite(total) || total < minVol || total > maxVol || total <= 1e-9 * absTotal) return null;
  return total;
}

/** True when inward component idx lies strictly inside the other shells (winding number 1 ± 1e-6). */
function isEnclosedHollow(
  p: Float64Array,
  indices: Uint32Array,
  canonical: Uint32Array,
  components: ReadonlyArray<{ tris: number[]; worldVol: number }>,
  idx: number,
  detSign: number,
): boolean {
  const tried = new Set<number>();
  const fourPi = 4 * Math.PI;
  for (const t of components[idx].tris) {
    for (let j = 0; j < 3; j++) {
      const vi = indices[t * 3 + j];
      const cid = canonical[vi];
      if (tried.has(cid)) continue;
      tried.add(cid);
      const qx = p[vi * 3], qy = p[vi * 3 + 1], qz = p[vi * 3 + 2];
      let omega = 0;
      let onSurface = false;
      for (let k = 0; k < components.length && !onSurface; k++) {
        if (k === idx) continue;
        for (const ot of components[k].tris) {
          const base = ot * 3;
          const ia = indices[base] * 3, ib = indices[base + 1] * 3, ic = indices[base + 2] * 3;
          const ax = p[ia] - qx, ay = p[ia + 1] - qy, az = p[ia + 2] - qz;
          const bx = p[ib] - qx, by = p[ib + 1] - qy, bz = p[ib + 2] - qz;
          const cx = p[ic] - qx, cy = p[ic + 1] - qy, cz = p[ic + 2] - qz;
          const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz), lc = Math.hypot(cx, cy, cz);
          if (la === 0 || lb === 0 || lc === 0) { onSurface = true; break; }
          const num = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
          const den = la * lb * lc
            + (ax * bx + ay * by + az * bz) * lc
            + (bx * cx + by * cy + bz * cz) * la
            + (cx * ax + cy * ay + cz * az) * lb;
          const scale = la * lb * lc;
          if (Math.abs(num) <= 1e-12 * scale && den <= 1e-12 * scale) { onSurface = true; break; }
          omega += 2 * Math.atan2(num, den);
        }
      }
      if (!onSurface) return Math.abs((detSign * omega) / fourPi - 1) <= 1e-6;
      if (tried.size >= 8) return false;
    }
  }
  return false;
}

function signedVolume(points: number[][], indices: Uint32Array, origin: number[]): number {
  let volume = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = Array.from(indices.subarray(i, i + 3), index => points[index].map((v, j) => v - origin[j]));
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  if (!Number.isFinite(volume)) throw new Error('Nonfinite retained volume');
  return volume;
}

function fixed(value: number): string {
  if (Object.is(value, -0)) return '-0.000000';
  // Number.toFixed switches to exponent notation at 1e21; OBJ's contract is %.6f.
  if (Math.abs(value) >= 1e21) return `${BigInt(value)}.000000`;
  const text = value.toFixed(6);
  // Rust's %.6f uses ties-to-even; JS toFixed chooses away from zero. An
  // exactly representable half-micro-unit is an odd multiple of 1/128
  // (1e6 = 2^6 * 5^6). Power-of-two scaling tests that tie without rounding.
  const scaled = Math.abs(value) * 128, last = Number(text.at(-1));
  return Number.isInteger(scaled) && scaled % 2 === 1 && last % 2 === 1
    ? text.slice(0, -1) + String(last - 1) : text;
}

/** Flush size for artifact chunks. A whole-model artifact can exceed V8's maximum string length (Holter: >1 GB). */
export const ARTIFACT_CHUNK_CHARS = 16 << 20;

/** The whole OBJ, prepared before any write so an invalid product leaves no partial file. */
export function retainedObj(products: RetainedShapeProduct[]): Buffer[] {
  const obligations = [...new Set(products.flatMap(p => p.obligationsUnmet))].sort();
  const chunks: Buffer[] = [];
  let lines = ['# ifc-lite OBJ export', '# units: metres (renderer Y-up frame, origin-folded world coords)',
    '# kernel: retained', ...(obligations.length
      ? [`# retained shape-only: presentation obligations unmet: ${obligations.join(', ')}`, '# PresentationObligationsUnmet']
      : ['# retained final', '# final'])];
  let chars = 0;
  const line = (text: string) => {
    lines.push(text);
    chars += text.length + 1;
    if (chars < ARTIFACT_CHUNK_CHARS) return;
    chunks.push(Buffer.from(`${lines.join('\n')}\n`));
    lines = [];
    chars = 0;
  };
  let base = 1, normalBase = 1;
  for (const product of products) {
    if (product.marker !== (product.obligationsUnmet.length ? 'PresentationObligationsUnmet' : 'final') || !product.parts.length ||
        !/^Ifc[A-Za-z0-9]+$/.test(product.ifcType) || !Number.isSafeInteger(product.expressId)) {
      throw new Error('Invalid retained publication');
    }
    line(`o ${product.ifcType}_${product.expressId}`);
    line(`g ${product.ifcType}_${product.expressId}`);
    for (const part of product.parts) {
      const points = worldPoints(part);
      for (const [x, y, z] of points) line(`v ${fixed(x)} ${fixed(z)} ${fixed(-y)}`);
      if (part.layer) line(`# layer ${part.layer.index} material #${part.layer.materialId}`);
      if (part.normals) {
        if (part.normals.length !== part.indices.length * 3 || !part.normals.every(Number.isFinite)) {
          throw new Error('Invalid retained corner normals; refusing partial product');
        }
        for (let i = 0; i < part.normals.length; i += 3) {
          line(`vn ${fixed(part.normals[i])} ${fixed(part.normals[i + 2])} ${fixed(-part.normals[i + 1])}`);
        }
      }
      for (let i = 0; i < part.indices.length; i += 3) {
        const corners = [0, 1, 2].map(j => `${part.indices[i + j] + base}${part.normals ? `//${normalBase + i + j}` : ''}`);
        line(`f ${corners.join(' ')}`);
      }
      if (part.normals) normalBase += part.indices.length;
      base += points.length;
    }
  }
  if (lines.length) chunks.push(Buffer.from(`${lines.join('\n')}\n`));
  return chunks;
}
