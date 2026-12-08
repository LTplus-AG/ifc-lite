/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WGSL compute shaders and compact packing helpers for GPU-side geometry
 * expansion (u16 topology dictionary, flat vertex dictionary / entity-lane
 * stamping, and instanced template / record expansion).
 */

export const CODEC_WORKGROUP_SIZE = 64;
export const CODEC_MAX_WORKGROUPS_X = 65535;

/** Compute 2D dispatch dimensions `(wx, wy)` and linear X stride for `count` invocations. */
export function computeDispatch2D(count: number): { wx: number; wy: number; strideX: number } {
  const workgroups = Math.ceil(count / CODEC_WORKGROUP_SIZE);
  const wx = Math.min(CODEC_MAX_WORKGROUPS_X, workgroups);
  const wy = Math.ceil(workgroups / CODEC_MAX_WORKGROUPS_X);
  return { wx, wy, strideX: wx * CODEC_WORKGROUP_SIZE };
}

/** Pack a unit normal into 2×u16 octahedral coordinates (~0.004° max error); zero normal → 0xffffffff sentinel. */
export function packOct16x2(nx: number, ny: number, nz: number): number {
  const l1 = Math.abs(nx) + Math.abs(ny) + Math.abs(nz);
  if (l1 < 1e-12) return 0xffffffff;
  let ox = nx / l1;
  let oy = ny / l1;
  if (nz < 0) {
    const tx = (1 - Math.abs(oy)) * (ox >= 0 ? 1 : -1);
    const ty = (1 - Math.abs(ox)) * (oy >= 0 ? 1 : -1);
    ox = tx;
    oy = ty;
  }
  const fx = ox * 0.5 + 0.5;
  const fy = oy * 0.5 + 0.5;
  // Clamp each u16 within its canonical u8 oct bucket so oct16ToOct8 is bit-identical to octEncode.
  const bx = Math.max(0, Math.min(255, Math.round(fx * 255)));
  const by = Math.max(0, Math.min(255, Math.round(fy * 255)));
  let ux = Math.max(Math.max(0, bx * 257 - 128), Math.min(Math.min(65535, bx * 257 + 128), Math.round(fx * 65535)));
  const uy = Math.max(Math.max(0, by * 257 - 128), Math.min(Math.min(65535, by * 257 + 128), Math.round(fy * 65535)));
  if (ux === 65535 && uy === 65535) ux = 65534; // reserve 0xffffffff for zero normals; still maps to [255,255]
  return ((ux << 16) | uy) >>> 0;
}

export const TOPO_EXPAND_WGSL = /* wgsl */ `
struct Params {
  totalIndices: u32,
  descCount: u32,
  strideX: u32,
  _pad: u32,
}
// Descriptor: x = srcWordOff, y = dstEnd, z = dstOff, w = baseVertex
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> descs: array<vec4<u32>>;
@group(0) @binding(2) var<storage, read> u16Pool: array<u32>;
@group(0) @binding(3) var<storage, read_write> dst: array<u32>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.y * params.strideX + gid.x;
  if (i >= params.totalIndices) { return; }
  var lo: u32 = 0u;
  var hi: u32 = params.descCount - 1u;
  while (lo < hi) {
    let mid = (lo + hi) >> 1u;
    if (i < descs[mid].y) { hi = mid; } else { lo = mid + 1u; }
  }
  let d = descs[lo];
  let local = i - d.z;
  let word = u16Pool[d.x + (local >> 1u)];
  let idx16 = select(word & 0xffffu, word >> 16u, (local & 1u) != 0u);
  dst[i] = idx16 + d.w;
}
`;

export const VERTEX_EXPAND_WGSL = /* wgsl */ `
struct Params {
  totalVerts: u32,
  descCount: u32,
  strideX: u32,
  patchWordOff: u32,
}
struct Desc {
  srcVertOff: u32,
  dstEnd: u32,
  dstOff: u32,
  entityLane: u32,
  offX: f32,
  offY: f32,
  offZ: f32,
  modeAndDelta: u32, // low 2 bits = mode (0 dict, 1 raw, 2 i5x3 ULP, 3 i10x3 ULP); high 30 bits = deltaWordOff
}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> descs: array<Desc>;
@group(0) @binding(2) var<storage, read> dictVerts: array<u32>;
@group(0) @binding(3) var<storage, read> rawVerts: array<u32>;
@group(0) @binding(4) var<storage, read_write> dst: array<u32>;

fn findDesc(i: u32) -> Desc {
  var lo: u32 = 0u;
  var hi: u32 = params.descCount - 1u;
  while (lo < hi) {
    let mid = (lo + hi) >> 1u;
    if (i < descs[mid].dstEnd) { hi = mid; } else { lo = mid + 1u; }
  }
  return descs[lo];
}

fn unpackOct16ToVec3(packed: u32) -> vec3<f32> {
  if (packed == 0xffffffffu) { return vec3<f32>(0.0, 0.0, 0.0); }
  let ox = (f32(packed >> 16u) / 65535.0) * 2.0 - 1.0;
  let oy = (f32(packed & 65535u) / 65535.0) * 2.0 - 1.0;
  var n = vec3<f32>(ox, oy, 1.0 - abs(ox) - abs(oy));
  if (n.z < 0.0) {
    let tx = (1.0 - abs(oy)) * select(-1.0, 1.0, ox >= 0.0);
    let ty = (1.0 - abs(ox)) * select(-1.0, 1.0, oy >= 0.0);
    n = vec3<f32>(tx, ty, n.z);
  }
  return normalize(n);
}

fn oct16ToOct8(packed: u32) -> u32 {
  if (packed == 0xffffffffu) { return (128u << 8u) | 128u; }
  let ux = f32(packed >> 16u) / 65535.0;
  let uy = f32(packed & 65535u) / 65535.0;
  let bx = u32(clamp(floor(ux * 255.0 + 0.5), 0.0, 255.0));
  let by = u32(clamp(floor(uy * 255.0 + 0.5), 0.0, 255.0));
  return (bx << 8u) | by;
}

fn floatToOrd(f: f32) -> u32 {
  let u = bitcast<u32>(f);
  return select(u | 0x80000000u, ~u, (u & 0x80000000u) != 0u);
}

fn ordToFloatBits(o: u32) -> u32 {
  return select(~o, o & 0x7fffffffu, (o & 0x80000000u) != 0u);
}

fn applyUlp(f: f32, delta: i32) -> u32 {
  return ordToFloatBits(floatToOrd(f) + bitcast<u32>(delta));
}

@compute @workgroup_size(64)
fn expand_quantized(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.y * params.strideX + gid.x;
  if (i >= params.totalVerts) { return; }
  let d = findDesc(i);
  let local = i - d.dstOff;
  let outBase = i * 3u;
  if ((d.modeAndDelta & 3u) == 1u) {
    let r = (d.srcVertOff + local) * 2u;
    dst[outBase] = rawVerts[r];
    dst[outBase + 1u] = rawVerts[r + 1u];
    dst[outBase + 2u] = d.entityLane;
    return;
  }
  let s = (d.srcVertOff + local) * 4u;
  let px = bitcast<f32>(dictVerts[s]) + d.offX;
  let py = bitcast<f32>(dictVerts[s + 1u]) + d.offY;
  let pz = bitcast<f32>(dictVerts[s + 2u]) + d.offZ;
  let qx = u32(clamp(floor(px * 1024.0 + 0.5), 0.0, 65535.0));
  let qy = u32(clamp(floor(py * 1024.0 + 0.5), 0.0, 65535.0));
  let qz = u32(clamp(floor(pz * 1024.0 + 0.5), 0.0, 65535.0));
  let oct8 = oct16ToOct8(dictVerts[s + 3u]);
  dst[outBase] = (qy << 16u) | qx;
  dst[outBase + 1u] = (oct8 << 16u) | qz;
  dst[outBase + 2u] = d.entityLane;
}

@compute @workgroup_size(64)
fn expand_f32(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.y * params.strideX + gid.x;
  if (i >= params.totalVerts) { return; }
  let d = findDesc(i);
  let local = i - d.dstOff;
  let outBase = i * 7u;
  let mode = d.modeAndDelta & 3u;
  if (mode == 1u) {
    let r = (d.srcVertOff + local) * 4u;
    let n = unpackOct16ToVec3(rawVerts[r + 3u]);
    dst[outBase] = rawVerts[r];
    dst[outBase + 1u] = rawVerts[r + 1u];
    dst[outBase + 2u] = rawVerts[r + 2u];
    dst[outBase + 3u] = bitcast<u32>(n.x);
    dst[outBase + 4u] = bitcast<u32>(n.y);
    dst[outBase + 5u] = bitcast<u32>(n.z);
    dst[outBase + 6u] = d.entityLane;
    return;
  }
  let s = (d.srcVertOff + local) * 4u;
  let px = bitcast<f32>(dictVerts[s]) + d.offX;
  let py = bitcast<f32>(dictVerts[s + 1u]) + d.offY;
  let pz = bitcast<f32>(dictVerts[s + 2u]) + d.offZ;
  let n = unpackOct16ToVec3(dictVerts[s + 3u]);
  if (mode == 2u) {
    let dw = rawVerts[(d.modeAndDelta >> 2u) + (local >> 1u)];
    let p = select(dw & 0xffffu, dw >> 16u, (local & 1u) != 0u);
    dst[outBase] = applyUlp(px, i32(p & 31u) - 15);
    dst[outBase + 1u] = applyUlp(py, i32((p >> 5u) & 31u) - 15);
    dst[outBase + 2u] = applyUlp(pz, i32((p >> 10u) & 31u) - 15);
  } else if (mode == 3u) {
    let p = rawVerts[(d.modeAndDelta >> 2u) + local];
    dst[outBase] = applyUlp(px, i32(p & 1023u) - 511);
    dst[outBase + 1u] = applyUlp(py, i32((p >> 10u) & 1023u) - 511);
    dst[outBase + 2u] = applyUlp(pz, i32((p >> 20u) & 1023u) - 511);
  } else {
    dst[outBase] = bitcast<u32>(px);
    dst[outBase + 1u] = bitcast<u32>(py);
    dst[outBase + 2u] = bitcast<u32>(pz);
  }
  dst[outBase + 3u] = bitcast<u32>(n.x);
  dst[outBase + 4u] = bitcast<u32>(n.y);
  dst[outBase + 5u] = bitcast<u32>(n.z);
  dst[outBase + 6u] = d.entityLane;
}

@compute @workgroup_size(64)
fn patch_words(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.y * params.strideX + gid.x;
  if (i >= params.totalVerts) { return; }
  let base = params.patchWordOff + i * 2u;
  dst[rawVerts[base]] = rawVerts[base + 1u];
}
`;

export const INSTANCED_EXPAND_WGSL = /* wgsl */ `
struct Params {
  count: u32,
  dstOffset: u32,
  strideX: u32,
  _pad: u32,
}
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> src: array<u32>;
@group(0) @binding(2) var<storage, read_write> dst: array<u32>;

fn unpackOct16ToVec3(packed: u32) -> vec3<f32> {
  if (packed == 0xffffffffu) { return vec3<f32>(0.0, 0.0, 0.0); }
  let ox = (f32(packed >> 16u) / 65535.0) * 2.0 - 1.0;
  let oy = (f32(packed & 65535u) / 65535.0) * 2.0 - 1.0;
  var n = vec3<f32>(ox, oy, 1.0 - abs(ox) - abs(oy));
  if (n.z < 0.0) {
    let tx = (1.0 - abs(oy)) * select(-1.0, 1.0, ox >= 0.0);
    let ty = (1.0 - abs(ox)) * select(-1.0, 1.0, oy >= 0.0);
    n = vec3<f32>(tx, ty, n.z);
  }
  return normalize(n);
}

@compute @workgroup_size(64)
fn expand_tpl_verts(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.y * params.strideX + gid.x;
  if (i >= params.count) { return; }
  let s = i * 4u;
  let o = i * 7u;
  let n = unpackOct16ToVec3(src[s + 3u]);
  dst[o] = src[s]; dst[o + 1u] = src[s + 1u]; dst[o + 2u] = src[s + 2u];
  dst[o + 3u] = bitcast<u32>(n.x); dst[o + 4u] = bitcast<u32>(n.y); dst[o + 5u] = bitcast<u32>(n.z);
  dst[o + 6u] = 0u;
}

fn writeRgba16(o: u32, rg: u32, ba: u32) {
  dst[o] = bitcast<u32>(f32(rg & 65535u) / 65535.0);
  dst[o + 1u] = bitcast<u32>(f32(rg >> 16u) / 65535.0);
  dst[o + 2u] = bitcast<u32>(f32(ba & 65535u) / 65535.0);
  dst[o + 3u] = bitcast<u32>(f32(ba >> 16u) / 65535.0);
}

fn writeAxisCol(o: u32, code: u32) {
  let row = code & 3u;
  let val = select(0x3f800000u, 0xbf800000u, (code & 4u) != 0u);
  dst[o] = select(0u, val, row == 0u);
  dst[o + 1u] = select(0u, val, row == 1u);
  dst[o + 2u] = select(0u, val, row == 2u);
  dst[o + 3u] = 0u;
}

@compute @workgroup_size(64)
fn expand_inst_perm(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.y * params.strideX + gid.x;
  if (i >= params.count) { return; }
  let s = i * 8u;
  let o = (params.dstOffset + i) * 22u;
  let perm = src[s];
  writeAxisCol(o, perm & 7u);
  writeAxisCol(o + 4u, (perm >> 3u) & 7u);
  writeAxisCol(o + 8u, (perm >> 6u) & 7u);
  dst[o + 12u] = src[s + 1u]; dst[o + 13u] = src[s + 2u]; dst[o + 14u] = src[s + 3u]; dst[o + 15u] = 0x3f800000u;
  dst[o + 16u] = src[s + 4u];
  writeRgba16(o + 17u, src[s + 5u], src[s + 6u]);
  dst[o + 21u] = src[s + 7u];
}

@compute @workgroup_size(64)
fn expand_inst_affine(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.y * params.strideX + gid.x;
  if (i >= params.count) { return; }
  let s = i * 16u;
  let o = (params.dstOffset + i) * 22u;
  dst[o] = src[s]; dst[o + 1u] = src[s + 1u]; dst[o + 2u] = src[s + 2u]; dst[o + 3u] = 0u;
  dst[o + 4u] = src[s + 3u]; dst[o + 5u] = src[s + 4u]; dst[o + 6u] = src[s + 5u]; dst[o + 7u] = 0u;
  dst[o + 8u] = src[s + 6u]; dst[o + 9u] = src[s + 7u]; dst[o + 10u] = src[s + 8u]; dst[o + 11u] = 0u;
  dst[o + 12u] = src[s + 9u]; dst[o + 13u] = src[s + 10u]; dst[o + 14u] = src[s + 11u]; dst[o + 15u] = 0x3f800000u;
  dst[o + 16u] = src[s + 12u];
  writeRgba16(o + 17u, src[s + 13u], src[s + 14u]);
  dst[o + 21u] = src[s + 15u];
}
`;

let computeCheck: ((d: GPUDevice) => boolean) | null = null;
/** Inject the canonical `canUseGpuCompute` predicate from `gpu-codec-loader.ts` so the lazy chunk keeps zero eager imports. */
export function setGpuComputeCheck(fn: (d: GPUDevice) => boolean): void { computeCheck = fn; }
/** Delegate to the canonical compute capability predicate bound by `gpu-codec-loader.ts`. */
export const hasGpuCompute = (d: GPUDevice): boolean => computeCheck?.(d) === true;
