// SPDX-License-Identifier: MPL-2.0
/**
 * Tiny KHR_gaussian_splatting GLB fixtures, built in-test. `splatRows` makes
 * deterministic splats; `gltfSplatGlb` packs them (float or quantized, optionally
 * interleaved) and `mutate` edits the JSON for the refusal cases. `plyOf` writes
 * the same splats as a Gaussian PLY for parity checks.
 */

export interface SplatRows {
  positions: number[][];
  /** glTF order (x, y, z, w), unit length. */
  rotations: number[][];
  /** Linear, positive. */
  scales: number[][];
  /** Linear, [0, 1]. */
  opacities: number[];
  /** Per SH basis (0 = DC, standard order), per row, RGB. */
  sh: number[][][];
}

export function splatRows(count: number, shDegree: number): SplatRows {
  const rows = Array.from({ length: count }, (_, i) => i);
  return {
    positions: rows.map(i => [i * 0.25 - 0.5, 0.125 * i, -0.375 + i * 0.0625]),
    rotations: rows.map(i => { const q = [0.1 * i, -0.2, 0.3 + 0.05 * i, 0.9]; const n = Math.hypot(...q); return q.map(v => v / n); }),
    scales: rows.map(i => [0.02 + 0.01 * i, 0.05, 0.1 + 0.02 * i]),
    opacities: rows.map(i => 0.15 + 0.7 * (i % 5) / 4),
    // Non-periodic, so every SH basis (and channel) carries a distinct payload: a decoder that swaps two
    // bases fails the parity tests.
    sh: Array.from({ length: (shDegree + 1) ** 2 }, (_, b) => rows.map(i => [0, 1, 2].map(c => 0.3 * Math.sin(1.3 * b + 0.7 * i + 0.37 * c + 0.1)))),
  };
}

export interface FixtureOptions {
  /** ROTATION snorm16, SCALE unorm16, OPACITY unorm8, POSITION snorm16 (positions must lie in [-1, 1]). */
  quantized?: boolean;
  /** One interleaved bufferView with a byteStride for every attribute. */
  interleaved?: boolean;
  /** Extra bytes at the end of buffer 0 (glb() then pads the BIN chunk to 4): a padding gap of 0-3. */
  binTail?: number;
  /** Extra bytes in the BIN chunk outside buffer 0 (its byteLength is unchanged). A multiple of 4 gives a gap of
   * exactly this many; glb() rounds any other value up to the next multiple of 4. */
  binPadding?: number;
  node?: Record<string, unknown>;
  /** Edit the JSON after it is built (refusal cases). */
  mutate?: (json: Record<string, any>) => void;
}

const SH_NAMES = (degree: number) => Array.from({ length: degree + 1 }, (_, l) => Array.from({ length: 2 * l + 1 }, (_, n) => `KHR_gaussian_splatting:SH_DEGREE_${l}_COEF_${n}`)).flat();

interface Attribute { semantic: string; type: 'SCALAR' | 'VEC3' | 'VEC4'; componentType: number; normalized?: boolean; values: number[][] }

const BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5126: 4 };

function write(view: DataView, at: number, componentType: number, normalized: boolean | undefined, value: number) {
  switch (componentType) {
    case 5126: view.setFloat32(at, value, true); break;
    case 5122: view.setInt16(at, normalized ? Math.round(value * 32767) : value, true); break;
    case 5123: view.setUint16(at, normalized ? Math.round(value * 65535) : value, true); break;
    case 5120: view.setInt8(at, normalized ? Math.round(value * 127) : value); break;
    default: view.setUint8(at, normalized ? Math.round(value * 255) : value);
  }
}

export function gltfSplatGlb(rows: SplatRows, options: FixtureOptions = {}): Uint8Array {
  const count = rows.opacities.length;
  const q = options.quantized === true;
  const attributes: Attribute[] = [
    { semantic: 'POSITION', type: 'VEC3', componentType: q ? 5122 : 5126, normalized: q || undefined, values: rows.positions },
    { semantic: 'KHR_gaussian_splatting:ROTATION', type: 'VEC4', componentType: q ? 5122 : 5126, normalized: q || undefined, values: rows.rotations },
    { semantic: 'KHR_gaussian_splatting:SCALE', type: 'VEC3', componentType: q ? 5123 : 5126, normalized: q || undefined, values: rows.scales },
    { semantic: 'KHR_gaussian_splatting:OPACITY', type: 'SCALAR', componentType: q ? 5121 : 5126, normalized: q || undefined, values: rows.opacities.map(v => [v]) },
    ...SH_NAMES(Math.round(Math.sqrt(rows.sh.length)) - 1).map((semantic, b) => ({ semantic, type: 'VEC3' as const, componentType: 5126, values: rows.sh[b] })),
  ];
  // glTF aligns each vertex attribute element to 4 bytes.
  const elementBytes = attributes.map(a => Math.ceil((a.values[0].length * BYTES[a.componentType]) / 4) * 4);
  const accessors: Record<string, unknown>[] = [];
  const bufferViews: Record<string, unknown>[] = [];
  let bin: Uint8Array;
  if (options.interleaved) {
    const stride = elementBytes.reduce((a, b) => a + b, 0);
    bin = new Uint8Array(stride * count);
    const view = new DataView(bin.buffer);
    let offset = 0;
    attributes.forEach((a, k) => {
      a.values.forEach((value, row) => value.forEach((v, c) => write(view, row * stride + offset + c * BYTES[a.componentType], a.componentType, a.normalized, v)));
      accessors.push({ bufferView: 0, byteOffset: offset, componentType: a.componentType, ...(a.normalized ? { normalized: true } : {}), count, type: a.type });
      offset += elementBytes[k];
    });
    bufferViews.push({ buffer: 0, byteOffset: 0, byteLength: bin.byteLength, byteStride: stride });
  } else {
    bin = new Uint8Array(elementBytes.reduce((sum, e) => sum + e * count, 0));
    const view = new DataView(bin.buffer);
    let offset = 0;
    attributes.forEach((a, k) => {
      a.values.forEach((value, row) => value.forEach((v, c) => write(view, offset + row * elementBytes[k] + c * BYTES[a.componentType], a.componentType, a.normalized, v)));
      const byteStride = elementBytes[k] === a.values[0].length * BYTES[a.componentType] ? undefined : elementBytes[k];
      bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: elementBytes[k] * count, ...(byteStride ? { byteStride } : {}) });
      accessors.push({ bufferView: k, componentType: a.componentType, ...(a.normalized ? { normalized: true } : {}), count, type: a.type });
      offset += elementBytes[k] * count;
    });
  }
  const json: Record<string, any> = {
    asset: { version: '2.0' },
    extensionsUsed: ['KHR_gaussian_splatting', ...(q ? ['KHR_mesh_quantization'] : [])],
    ...(q ? { extensionsRequired: ['KHR_mesh_quantization'] } : {}),
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, ...options.node }],
    meshes: [{
      primitives: [{
        mode: 0,
        attributes: Object.fromEntries(attributes.map((a, i) => [a.semantic, i])),
        extensions: { KHR_gaussian_splatting: { kernel: 'ellipse', colorSpace: 'srgb_rec709_display' } },
      }],
    }],
    accessors, bufferViews, buffers: [{ byteLength: bin.byteLength + (options.binTail ?? 0) }],
  };
  options.mutate?.(json);
  const extra = (options.binTail ?? 0) + (options.binPadding ?? 0);
  if (extra) { const tail = new Uint8Array(bin.byteLength + extra); tail.set(bin); bin = tail; }
  return glb(json, bin);
}

export function glb(json: unknown, bin?: Uint8Array): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = Math.ceil(text.length / 4) * 4;
  const binLength = bin ? Math.ceil(bin.length / 4) * 4 : 0;
  const total = 12 + 8 + jsonLength + (bin ? 8 + binLength : 0);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.fill(0x20, 20, 20 + jsonLength);
  out.set(text, 20);
  if (bin) {
    view.setUint32(20 + jsonLength, binLength, true);
    view.setUint32(24 + jsonLength, 0x004e4942, true);
    out.set(bin, 28 + jsonLength);
  }
  return out;
}

/** The same splats as a binary Gaussian PLY (log scale, logit opacity, WXYZ, channel-major f_rest). */
export function plyOf(rows: SplatRows): Uint8Array {
  const count = rows.opacities.length;
  const basis = rows.sh.length - 1;
  const names = ['x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', ...Array.from({ length: 3 * basis }, (_, i) => `f_rest_${i}`),
    'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'];
  const header = new TextEncoder().encode(`ply\nformat binary_little_endian 1.0\nelement vertex ${count}\n${names.map(n => `property float ${n}\n`).join('')}end_header\n`);
  const body = new DataView(new ArrayBuffer(count * names.length * 4));
  for (let i = 0; i < count; i++) {
    const [x, y, z, w] = rows.rotations[i];
    const values = [...rows.positions[i], ...rows.sh[0][i],
      ...[0, 1, 2].flatMap(c => Array.from({ length: basis }, (_, b) => rows.sh[b + 1][i][c])),
      Math.log(rows.opacities[i] / (1 - rows.opacities[i])), ...rows.scales[i].map(Math.log), w, x, y, z];
    values.forEach((v, k) => body.setFloat32((i * names.length + k) * 4, v, true));
  }
  const out = new Uint8Array(header.length + body.byteLength);
  out.set(header);
  out.set(new Uint8Array(body.buffer), header.length);
  return out;
}
