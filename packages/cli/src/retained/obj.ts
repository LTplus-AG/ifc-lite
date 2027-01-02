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
  if (!edgesPaired(points, part.indices)) return null;
  return Math.abs(signedVolume(points, part.indices, points[0]));
}

/** Open material parts close only as an assembly, with one shared origin. */
export function productVolume(parts: RetainedShapePart[]): number | null {
  if (!parts.length) return 0;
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

/**
 * True iff every triangle has three distinct placed coordinates and every
 * undirected edge is used once in each direction (counted on the placed corner
 * coordinates, matching native compare metrics.rs:79-90 `closed`).
 */
function edgesPaired(points: number[][], indices: Uint32Array): boolean {
  const canonical = new Uint32Array(points.length);
  const byCoord = new Map<string, number>();
  let unique = 0;
  for (let i = 0; i < points.length; i++) {
    const pt = points[i];
    const key = `${pt[0] + 0},${pt[1] + 0},${pt[2] + 0}`;
    let id = byCoord.get(key);
    if (id === undefined) { id = unique++; byCoord.set(key, id); }
    canonical[i] = id;
  }
  const safeStride = unique <= 94_906_265;
  const edgeKeyOf = (lo: number, hi: number): number | string => safeStride ? lo * unique + hi : `${lo}:${hi}`;
  const forward = new Set<number | string>();
  const reverse = new Set<number | string>();
  for (let i = 0; i < indices.length; i += 3) {
    const u = canonical[indices[i]], v = canonical[indices[i + 1]], w = canonical[indices[i + 2]];
    if (u === v || v === w || w === u) return false;
    for (const [a, b] of [[u, v], [v, w], [w, u]] as const) {
      const isForward = a < b;
      const edgeKey = isForward ? edgeKeyOf(a, b) : edgeKeyOf(b, a);
      const dir = isForward ? forward : reverse;
      if (dir.has(edgeKey)) return false;
      dir.add(edgeKey);
    }
  }
  if (forward.size !== reverse.size) return false;
  for (const edgeKey of forward) if (!reverse.has(edgeKey)) return false;
  return true;
}

export function signedVolume(points: number[][], indices: Uint32Array, origin: number[]): number {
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
