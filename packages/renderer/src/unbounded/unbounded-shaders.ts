/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { colorTransferWgsl } from '../shaders/color-transfer.wgsl.js';

/**
 * WGSL shaders for the unbounded streaming tile layer:
 *   1. Flat 20 B/vertex (`f32x3` tile-local pos + `snorm16x2` oct-normal + `u32` localProdIdx)
 *      with per-tile 16 B product storage table (`expressId`, `rgba8`, `flags`, `_pad`).
 *   2. Instanced 16 B/vertex prototype + 56 B/instance (`mat4x3` + `rgba8` + `u32` expressId)
 *      + companion 4 B/instance visibility/selection bitmask (`@location(7) instFlags: u32`).
 *   3. Far-field HLOD colored AABB boxes (1 instanced draw for entire 100 GiB campus).
 *   4. Dedicated untagged `r32uint` pick shaders (flat + instanced + HLOD) supporting full
 *      unsigned 32-bit expressIds (`1..0xFFFFFFFF`) with identical RTE section-plane &
 *      clip-box discard and visibility hiding.
 */

const COMMON_CLIP_UNIFORMS = /* wgsl */ `
struct TileFrameUniforms {
  rteViewProj: mat4x4<f32>,
  deltaHigh: vec4<f32>,
  deltaLow: vec4<f32>,
  tileMeta: vec4<u32>, // x = clipPlaneCount (0..5), y = selectedExpressId, z = clipBoxEnabled, w = modelIndex (0xFFFFFFFF => per-box HLOD)
  clipPlanes: array<vec4<f32>, 5>,
  clipBoxMin: vec4<f32>,
  clipBoxMax: vec4<f32>,
};

fn isClipped(eyePos: vec3<f32>, sectionExempt: bool) -> bool {
  if (!sectionExempt) {
    let count = min(u.tileMeta.x, 5u);
    for (var i = 0u; i < count; i = i + 1u) {
      let pl = u.clipPlanes[i];
      if (dot(eyePos, pl.xyz) + pl.w > 0.0) {
        return true;
      }
    }
  }
  if (u.tileMeta.z != 0u) {
    if (any(eyePos < u.clipBoxMin.xyz) || any(eyePos > u.clipBoxMax.xyz)) {
      return true;
    }
  }
  return false;
}
`;

const COMMON_COLOR_HELPERS = /* wgsl */ `
${colorTransferWgsl}
fn decodeOctNormal(packed: u32) -> vec3<f32> {
  let sx = f32(i32(packed << 16u) >> 16u) / 32767.0;
  let sy = f32(i32(packed) >> 16u) / 32767.0;
  var n = vec3<f32>(sx, sy, 1.0 - abs(sx) - abs(sy));
  if (n.z < 0.0) {
    let ox = (1.0 - abs(n.y)) * select(-1.0, 1.0, n.x >= 0.0);
    let oy = (1.0 - abs(n.x)) * select(-1.0, 1.0, n.y >= 0.0);
    n.x = ox;
    n.y = oy;
  }
  let len = length(n);
  return select(vec3<f32>(0.0, 1.0, 0.0), n / len, len > 1e-6);
}

fn unpackRgba8(c: u32) -> vec4<f32> {
  return vec4<f32>(
    f32(c & 255u) / 255.0,
    f32((c >> 8u) & 255u) / 255.0,
    f32((c >> 16u) & 255u) / 255.0,
    f32((c >> 24u) & 255u) / 255.0,
  );
}

fn shadeArchitectural(baseRgb: vec3<f32>, normal: vec3<f32>, selected: bool) -> vec3<f32> {
  let len = length(normal);
  let n = select(vec3<f32>(0.0, 1.0, 0.0), normal / len, len > 1e-6);
  let sun = normalize(vec3<f32>(0.55, 0.80, 0.45));
  let fill = normalize(vec3<f32>(-0.50, 0.35, -0.65));
  let ndl = max(dot(n, sun), 0.0);
  let nfill = max(dot(n, fill), 0.0);
  let hemi = 0.5 + 0.5 * n.y;
  let light = 0.32 + 0.16 * hemi + 0.52 * ndl + 0.18 * nfill;
  let col = rasterDisplayColor(baseRgb) * light;
  if (selected) {
    return mix(col, rasterDisplayColor(vec3<f32>(0.15, 0.65, 1.0)), 0.45);
  }
  return col;
}
`;

export const UNBOUNDED_FLAT_WGSL = /* wgsl */ `
${COMMON_CLIP_UNIFORMS}
${COMMON_COLOR_HELPERS}

struct ProductEntry {
  expressId: u32,
  rgba8: u32,
  flags: u32,
  _pad: u32,
};

@group(0) @binding(0) var<uniform> u: TileFrameUniforms;
@group(0) @binding(1) var<storage, read> products: array<ProductEntry>;

struct VsIn {
  @location(0) pos: vec3<f32>,
  @location(1) octNorm: u32,
  @location(2) prodIdx: u32,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) color: vec4<f32>,
  @location(2) @interpolate(flat) flags: u32,
  @location(3) eyePos: vec3<f32>,
};

@vertex
fn vs_main(v: VsIn) -> VsOut {
  let p = products[v.prodIdx];
  var out: VsOut;
  if ((p.flags & 1u) != 0u) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }
  let eyePos = (v.pos + u.deltaHigh.xyz) + u.deltaLow.xyz;
  let isSel = ((p.flags & 2u) != 0u) || (u.tileMeta.y != 0u && p.expressId == u.tileMeta.y);
  let exempt = (p.flags & 4u) != 0u;
  out.clipPos = u.rteViewProj * vec4<f32>(eyePos, 1.0);
  out.normal = decodeOctNormal(v.octNorm);
  out.color = unpackRgba8(p.rgba8);
  out.flags = select(0u, 1u, isSel) | select(0u, 2u, exempt);
  out.eyePos = eyePos;
  return out;
}

@fragment
fn fs_main(f: VsOut) -> @location(0) vec4<f32> {
  if (isClipped(f.eyePos, (f.flags & 2u) != 0u)) { discard; }
  let rgb = shadeArchitectural(f.color.rgb, f.normal, (f.flags & 1u) != 0u);
  return vec4<f32>(rgb, f.color.a);
}
`;

export const UNBOUNDED_INSTANCED_WGSL = /* wgsl */ `
${COMMON_CLIP_UNIFORMS}
${COMMON_COLOR_HELPERS}

@group(0) @binding(0) var<uniform> u: TileFrameUniforms;

struct VsIn {
  @location(0) pos: vec3<f32>,
  @location(1) octNorm: u32,
  @location(2) row0: vec4<f32>,
  @location(3) row1: vec4<f32>,
  @location(4) row2: vec4<f32>,
  @location(5) rgba8: u32,
  @location(6) expressId: u32,
  @location(7) instFlags: u32,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) color: vec4<f32>,
  @location(2) @interpolate(flat) flags: u32,
  @location(3) eyePos: vec3<f32>,
};

@vertex
fn vs_main(v: VsIn) -> VsOut {
  var out: VsOut;
  if ((v.instFlags & 1u) != 0u) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }
  let localPos = vec3<f32>(
    dot(v.row0.xyz, v.pos) + v.row0.w,
    dot(v.row1.xyz, v.pos) + v.row1.w,
    dot(v.row2.xyz, v.pos) + v.row2.w,
  );
  let eyePos = (localPos + u.deltaHigh.xyz) + u.deltaLow.xyz;
  let n0 = decodeOctNormal(v.octNorm);
  // The inverse transpose, up to a positive factor (instance-normal-matrix.ts, #14909).
  let cof0 = cross(v.row1.xyz, v.row2.xyz);
  let side = select(1.0, -1.0, dot(v.row0.xyz, cof0) < 0.0);
  let worldNorm = normalize(side * vec3<f32>(
    dot(cof0, n0),
    dot(cross(v.row2.xyz, v.row0.xyz), n0),
    dot(cross(v.row0.xyz, v.row1.xyz), n0),
  ));
  let isSel = ((v.instFlags & 2u) != 0u) || (u.tileMeta.y != 0u && v.expressId == u.tileMeta.y);
  let exempt = (v.instFlags & 4u) != 0u;
  out.clipPos = u.rteViewProj * vec4<f32>(eyePos, 1.0);
  out.normal = worldNorm;
  out.color = unpackRgba8(v.rgba8);
  out.flags = select(0u, 1u, isSel) | select(0u, 2u, exempt);
  out.eyePos = eyePos;
  return out;
}

@fragment
fn fs_main(f: VsOut) -> @location(0) vec4<f32> {
  if (isClipped(f.eyePos, (f.flags & 2u) != 0u)) { discard; }
  let rgb = shadeArchitectural(f.color.rgb, f.normal, (f.flags & 1u) != 0u);
  return vec4<f32>(rgb, f.color.a);
}
`;

export const UNBOUNDED_HLOD_BOX_WGSL = /* wgsl */ `
${COMMON_CLIP_UNIFORMS}
${COMMON_COLOR_HELPERS}

@group(0) @binding(0) var<uniform> u: TileFrameUniforms;

struct VsIn {
  @location(0) unitPos: vec3<f32>,
  @location(1) unitNorm: vec3<f32>,
  @location(2) boxMin: vec3<f32>,
  @location(3) boxMax: vec3<f32>,
  @location(4) rgba8: u32,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) color: vec4<f32>,
  @location(2) eyePos: vec3<f32>,
};

@vertex
fn vs_main(v: VsIn) -> VsOut {
  let worldPos = mix(v.boxMin, v.boxMax, v.unitPos);
  let eyePos = (worldPos + u.deltaHigh.xyz) + u.deltaLow.xyz;
  var out: VsOut;
  out.clipPos = u.rteViewProj * vec4<f32>(eyePos, 1.0);
  out.normal = v.unitNorm;
  out.color = unpackRgba8(v.rgba8);
  out.eyePos = eyePos;
  return out;
}

@fragment
fn fs_main(f: VsOut) -> @location(0) vec4<f32> {
  if (isClipped(f.eyePos, false)) { discard; }
  let rgb = shadeArchitectural(f.color.rgb, f.normal, false);
  return vec4<f32>(rgb, 1.0);
}
`;

const PICK_FS_OUT = /* wgsl */ `
struct PickFsOut {
  @location(0) id: u32,
  @location(1) depth: f32,
  @location(2) modelIndex: u32,
};
`;

export const UNBOUNDED_PICK_FLAT_WGSL = /* wgsl */ `
${COMMON_CLIP_UNIFORMS}
${PICK_FS_OUT}

struct ProductEntry {
  expressId: u32,
  rgba8: u32,
  flags: u32,
  _pad: u32,
};

@group(0) @binding(0) var<uniform> u: TileFrameUniforms;
@group(0) @binding(1) var<storage, read> products: array<ProductEntry>;

struct VsIn {
  @location(0) pos: vec3<f32>,
  @location(2) prodIdx: u32,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) @interpolate(flat) rawExpressId: u32,
  @location(1) eyePos: vec3<f32>,
  @location(2) @interpolate(flat) sectionExempt: u32,
};

@vertex
fn vs_main(v: VsIn) -> VsOut {
  let p = products[v.prodIdx];
  var out: VsOut;
  if ((p.flags & 1u) != 0u) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }
  let eyePos = (v.pos + u.deltaHigh.xyz) + u.deltaLow.xyz;
  out.clipPos = u.rteViewProj * vec4<f32>(eyePos, 1.0);
  // Dedicated r32uint pick target: raw untagged 32-bit IFC expressId (1..0xFFFFFFFF).
  out.rawExpressId = p.expressId;
  out.eyePos = eyePos;
  out.sectionExempt = select(0u, 1u, (p.flags & 4u) != 0u);
  return out;
}

@fragment
fn fs_main(f: VsOut) -> PickFsOut {
  if (isClipped(f.eyePos, f.sectionExempt != 0u)) { discard; }
  return PickFsOut(f.rawExpressId, f.clipPos.z, u.tileMeta.w);
}
`;

export const UNBOUNDED_PICK_INSTANCED_WGSL = /* wgsl */ `
${COMMON_CLIP_UNIFORMS}
${PICK_FS_OUT}

@group(0) @binding(0) var<uniform> u: TileFrameUniforms;

struct VsIn {
  @location(0) pos: vec3<f32>,
  @location(2) row0: vec4<f32>,
  @location(3) row1: vec4<f32>,
  @location(4) row2: vec4<f32>,
  @location(6) expressId: u32,
  @location(7) instFlags: u32,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) @interpolate(flat) rawExpressId: u32,
  @location(1) eyePos: vec3<f32>,
  @location(2) @interpolate(flat) sectionExempt: u32,
};

@vertex
fn vs_main(v: VsIn) -> VsOut {
  var out: VsOut;
  if ((v.instFlags & 1u) != 0u) {
    out.clipPos = vec4<f32>(2.0, 2.0, 2.0, 1.0);
    return out;
  }
  let localPos = vec3<f32>(
    dot(v.row0.xyz, v.pos) + v.row0.w,
    dot(v.row1.xyz, v.pos) + v.row1.w,
    dot(v.row2.xyz, v.pos) + v.row2.w,
  );
  let eyePos = (localPos + u.deltaHigh.xyz) + u.deltaLow.xyz;
  out.clipPos = u.rteViewProj * vec4<f32>(eyePos, 1.0);
  // Dedicated instanced pick pass writes raw untagged 32-bit IFC expressId (1..0xFFFFFFFF).
  out.rawExpressId = v.expressId;
  out.eyePos = eyePos;
  out.sectionExempt = select(0u, 1u, (v.instFlags & 4u) != 0u);
  return out;
}

@fragment
fn fs_main(f: VsOut) -> PickFsOut {
  if (isClipped(f.eyePos, f.sectionExempt != 0u)) { discard; }
  return PickFsOut(f.rawExpressId, f.clipPos.z, u.tileMeta.w);
}
`;

export const UNBOUNDED_PICK_HLOD_WGSL = /* wgsl */ `
${COMMON_CLIP_UNIFORMS}
${PICK_FS_OUT}

@group(0) @binding(0) var<uniform> u: TileFrameUniforms;

struct VsIn {
  @location(0) unitPos: vec3<f32>,
  @location(2) boxMin: vec3<f32>,
  @location(3) boxMax: vec3<f32>,
  @location(4) boxModelIndex: u32,
  @location(5) sampleProductId: u32,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) @interpolate(flat) rawExpressId: u32,
  @location(1) eyePos: vec3<f32>,
  @location(2) @interpolate(flat) modelIndex: u32,
};

@vertex
fn vs_main(v: VsIn) -> VsOut {
  let worldPos = mix(v.boxMin, v.boxMax, v.unitPos);
  let eyePos = (worldPos + u.deltaHigh.xyz) + u.deltaLow.xyz;
  var out: VsOut;
  out.clipPos = u.rteViewProj * vec4<f32>(eyePos, 1.0);
  out.rawExpressId = v.sampleProductId;
  out.eyePos = eyePos;
  out.modelIndex = select(u.tileMeta.w, v.boxModelIndex, u.tileMeta.w == 0xFFFFFFFFu);
  return out;
}

@fragment
fn fs_main(f: VsOut) -> PickFsOut {
  if (isClipped(f.eyePos, false)) { discard; }
  return PickFsOut(f.rawExpressId, f.clipPos.z, f.modelIndex);
}
`;
