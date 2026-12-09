/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * WGSL shaders for the `?perf.unbounded=1` streaming tile layer:
 *   1. Flat 20 B/vertex (`f32x3` tile-local pos + `snorm16x2` oct-normal + `u32` localProdIdx)
 *      with per-tile product storage table (`rgba8`, `flags`) for O(1) selection/recolor.
 *   2. Instanced 16 B/vertex prototype + 56 B/instance (`mat4x3` + `rgba8` + full `u32` expressId).
 *   3. Far-field HLOD colored AABB boxes (1 instanced draw for entire 100 GB campus).
 *   4. Dedicated untagged `r32uint` pick shaders (flat + instanced) supporting full 32-bit IDs.
 */

const COMMON_UNIFORMS_AND_OCT = /* wgsl */ `
struct TileFrameUniforms {
  rteViewProj: mat4x4<f32>,
  deltaHigh: vec4<f32>,
  deltaLow: vec4<f32>,
  tileMeta: vec4<u32>, // x = tileSlot, y = selectedExpressId, z = flags, w = unused
};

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
  return normalize(n);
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
  let n = normalize(normal);
  let sun = normalize(vec3<f32>(0.55, 0.80, 0.45));
  let fill = normalize(vec3<f32>(-0.50, 0.35, -0.65));
  let ndl = max(dot(n, sun), 0.0);
  let nfill = max(dot(n, fill), 0.0);
  let hemi = 0.5 + 0.5 * n.y;
  let light = 0.32 + 0.16 * hemi + 0.52 * ndl + 0.18 * nfill;
  let col = baseRgb * light;
  if (selected) {
    return mix(col, vec3<f32>(0.15, 0.65, 1.0), 0.45);
  }
  return col;
}
`;

export const UNBOUNDED_FLAT_WGSL = /* wgsl */ `
${COMMON_UNIFORMS_AND_OCT}

struct ProductEntry {
  expressId: u32,
  rgba8: u32,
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
  @location(2) @interpolate(flat) selected: u32,
};

@vertex
fn vs_main(v: VsIn) -> VsOut {
  let eyePos = (v.pos + u.deltaHigh.xyz) + u.deltaLow.xyz;
  let p = products[v.prodIdx];
  var out: VsOut;
  out.clipPos = u.rteViewProj * vec4<f32>(eyePos, 1.0);
  out.normal = decodeOctNormal(v.octNorm);
  out.color = unpackRgba8(p.rgba8);
  out.selected = select(0u, 1u, u.tileMeta.y != 0u && p.expressId == u.tileMeta.y);
  return out;
}

@fragment
fn fs_main(f: VsOut) -> @location(0) vec4<f32> {
  let rgb = shadeArchitectural(f.color.rgb, f.normal, f.selected != 0u);
  return vec4<f32>(rgb, f.color.a);
}
`;

export const UNBOUNDED_INSTANCED_WGSL = /* wgsl */ `
${COMMON_UNIFORMS_AND_OCT}

@group(0) @binding(0) var<uniform> u: TileFrameUniforms;

struct VsIn {
  @location(0) pos: vec3<f32>,
  @location(1) octNorm: u32,
  @location(2) row0: vec4<f32>,
  @location(3) row1: vec4<f32>,
  @location(4) row2: vec4<f32>,
  @location(5) rgba8: u32,
  @location(6) expressId: u32,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) color: vec4<f32>,
  @location(2) @interpolate(flat) selected: u32,
};

@vertex
fn vs_main(v: VsIn) -> VsOut {
  let localPos = vec3<f32>(
    dot(v.row0.xyz, v.pos) + v.row0.w,
    dot(v.row1.xyz, v.pos) + v.row1.w,
    dot(v.row2.xyz, v.pos) + v.row2.w,
  );
  let eyePos = (localPos + u.deltaHigh.xyz) + u.deltaLow.xyz;
  let n0 = decodeOctNormal(v.octNorm);
  let worldNorm = vec3<f32>(
    dot(v.row0.xyz, n0),
    dot(v.row1.xyz, n0),
    dot(v.row2.xyz, n0),
  );
  var out: VsOut;
  out.clipPos = u.rteViewProj * vec4<f32>(eyePos, 1.0);
  out.normal = worldNorm;
  out.color = unpackRgba8(v.rgba8);
  out.selected = select(0u, 1u, u.tileMeta.y != 0u && v.expressId == u.tileMeta.y);
  return out;
}

@fragment
fn fs_main(f: VsOut) -> @location(0) vec4<f32> {
  let rgb = shadeArchitectural(f.color.rgb, f.normal, f.selected != 0u);
  return vec4<f32>(rgb, f.color.a);
}
`;

export const UNBOUNDED_HLOD_BOX_WGSL = /* wgsl */ `
${COMMON_UNIFORMS_AND_OCT}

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
};

@vertex
fn vs_main(v: VsIn) -> VsOut {
  let worldPos = mix(v.boxMin, v.boxMax, v.unitPos);
  let eyePos = (worldPos + u.deltaHigh.xyz) + u.deltaLow.xyz;
  var out: VsOut;
  out.clipPos = u.rteViewProj * vec4<f32>(eyePos, 1.0);
  out.normal = v.unitNorm;
  out.color = unpackRgba8(v.rgba8);
  return out;
}

@fragment
fn fs_main(f: VsOut) -> @location(0) vec4<f32> {
  let rgb = shadeArchitectural(f.color.rgb, f.normal, false);
  return vec4<f32>(rgb, 1.0);
}
`;

export const UNBOUNDED_PICK_FLAT_WGSL = /* wgsl */ `
struct TileFrameUniforms {
  rteViewProj: mat4x4<f32>,
  deltaHigh: vec4<f32>,
  deltaLow: vec4<f32>,
  tileMeta: vec4<u32>,
};

struct ProductEntry {
  expressId: u32,
  rgba8: u32,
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
};

@vertex
fn vs_main(v: VsIn) -> VsOut {
  let eyePos = (v.pos + u.deltaHigh.xyz) + u.deltaLow.xyz;
  var out: VsOut;
  out.clipPos = u.rteViewProj * vec4<f32>(eyePos, 1.0);
  // Dedicated r32uint pick target: raw untagged 32-bit IFC expressId (1..0xFFFFFFFF).
  out.rawExpressId = products[v.prodIdx].expressId;
  return out;
}

@fragment
fn fs_main(f: VsOut) -> @location(0) u32 {
  return f.rawExpressId;
}
`;

export const UNBOUNDED_PICK_INSTANCED_WGSL = /* wgsl */ `
struct TileFrameUniforms {
  rteViewProj: mat4x4<f32>,
  deltaHigh: vec4<f32>,
  deltaLow: vec4<f32>,
  tileMeta: vec4<u32>,
};

@group(0) @binding(0) var<uniform> u: TileFrameUniforms;

struct VsIn {
  @location(0) pos: vec3<f32>,
  @location(2) row0: vec4<f32>,
  @location(3) row1: vec4<f32>,
  @location(4) row2: vec4<f32>,
  @location(6) expressId: u32,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) @interpolate(flat) rawExpressId: u32,
};

@vertex
fn vs_main(v: VsIn) -> VsOut {
  let localPos = vec3<f32>(
    dot(v.row0.xyz, v.pos) + v.row0.w,
    dot(v.row1.xyz, v.pos) + v.row1.w,
    dot(v.row2.xyz, v.pos) + v.row2.w,
  );
  let eyePos = (localPos + u.deltaHigh.xyz) + u.deltaLow.xyz;
  var out: VsOut;
  out.clipPos = u.rteViewProj * vec4<f32>(eyePos, 1.0);
  // Dedicated instanced pick pass writes raw untagged 32-bit IFC expressId (1..0xFFFFFFFF).
  out.rawExpressId = v.expressId;
  return out;
}

@fragment
fn fs_main(f: VsOut) -> @location(0) u32 {
  return f.rawExpressId;
}
`;

export const UNBOUNDED_PICK_HLOD_WGSL = /* wgsl */ `
struct TileFrameUniforms {
  rteViewProj: mat4x4<f32>,
  deltaHigh: vec4<f32>,
  deltaLow: vec4<f32>,
  tileMeta: vec4<u32>,
};

@group(0) @binding(0) var<uniform> u: TileFrameUniforms;

struct VsIn {
  @location(0) unitPos: vec3<f32>,
  @location(2) boxMin: vec3<f32>,
  @location(3) boxMax: vec3<f32>,
  @location(5) sampleProductId: u32,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) @interpolate(flat) rawExpressId: u32,
};

@vertex
fn vs_main(v: VsIn) -> VsOut {
  let worldPos = mix(v.boxMin, v.boxMax, v.unitPos);
  let eyePos = (worldPos + u.deltaHigh.xyz) + u.deltaLow.xyz;
  var out: VsOut;
  out.clipPos = u.rteViewProj * vec4<f32>(eyePos, 1.0);
  out.rawExpressId = v.sampleProductId;
  return out;
}

@fragment
fn fs_main(f: VsOut) -> @location(0) u32 {
  return f.rawExpressId;
}
`;
