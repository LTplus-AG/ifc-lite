/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

const daylightWgsl = `
@group(1) @binding(10) var finishTable: texture_2d<u32>;
fn finishAt(i: u32) -> vec2u {
  return textureLoad(finishTable, vec2u(i % 256u, i / 256u), 0).xy;
}
fn finishFor(id: u32) -> u32 {
  var lo = 1u;
  var hi = finishAt(0u).x + 1u;
  while (lo < hi) {
    let mid = (lo + hi) / 2u;
    let entry = finishAt(mid);
    if (entry.x == id) { return entry.y; }
    if (entry.x < id) { lo = mid + 1u; } else { hi = mid; }
  }
  return 0u;
}
fn grain(p: vec2f) -> f32 {
  var v = fract(vec3f(p.xyx) * vec3f(0.1031, 0.1030, 0.0973));
  v += dot(v, v.yzx + 33.33);
  return fract((v.x + v.y) * v.z);
}
fn daylightFinish(pixelSize: f32, id: u32, p: vec3f, n: vec3f, base: vec3f) -> vec3f {
  let kind = finishFor(id);
  if (kind == 0u) { return base; }
  let horizontal = abs(n.y) > 0.98;
  var uv = select(p.zy, p.xy, abs(n.z) > abs(n.x));
  if (horizontal) { uv = p.xz; }
  let grit = grain(floor(uv * 70.0)) - 0.5;
  if (kind == 1u || kind == 4u) {
    let tile = kind == 1u;
    if (tile && n.y < 0.6) { return base; }
    if (tile && !horizontal) {
      let across = normalize(vec3f(n.z, 0.0, -n.x));
      uv = vec2f(dot(p, across), dot(p, cross(n, across)));
    }
    var cell = uv / select(vec2f(0.24, 0.084), vec2f(0.24, 0.34), tile);
    cell.x += select(fract(floor(cell.y) * 0.5), 0.0, tile);
    let f = fract(cell);
    let variation = 0.8 + 0.34 * grain(floor(cell));
    let joint = min(f, 1.0 - f);
    let aa = min(0.45, pixelSize * select(5.0, 1.8, tile));
    let face = smoothstep(0.035-aa, 0.055+aa, min(joint.x, joint.y));
    let relief = select(1.0, 0.86 + 0.14 * cos(6.283185 * f.x) + 0.16 * f.y, tile);
    let tiled = mix(select(vec3f(0.38), base * 0.38, tile), base * variation * relief, face);
    return mix(tiled, base * 0.87, smoothstep(0.03, 0.14, pixelSize));
  }
  if (kind == 2u && base.g > base.r && base.g > base.b) {
    let field = grain(floor(uv * 7.0)) + grain(floor(uv * 24.0)) + grit;
    return base * vec3f(0.67, 0.54, 0.36) * (0.76 + 0.24 * field);
  }
  if (kind == 3u) {
    return base * (0.9 + 0.18 * sin(uv.x * 490.0 + sin(uv.y * 5.0) * 3.0) + grit * 0.12);
  }
  return base * (1.0 + grit * 0.035 * (1.0 - smoothstep(0.01, 0.04, pixelSize)));
}
`;

/** Inject only into the HDR surface variants. SDR never needs these bindings. */
export function shadeHdrSurface(source: string): string {
  return source
      .replace('var baseColor = input.color.rgb;', `
          var baseColor = input.color.rgb;
          let footprint = length(fwidth(input.eyePos));
          if (input.color.a >= 0.99 && textureDimensions(daylightGrid).x > 1u) {
            baseColor = daylightFinish(footprint, input.sectionEntityId, input.eyePos + daylightFrame.xyz, N, baseColor);
          }`)
      .replace('// HDR_DAYLIGHT', `
          if (textureDimensions(daylightGrid).x > 1u) {
            let cell = (input.eyePos + daylightFrame.xyz) / daylightFrame.w;
            let uvw = (cell + N * 1.35) / 96.0;
            if (all(uvw > vec3f(0.0)) && all(uvw < vec3f(1.0))) {
              let light = textureSampleLevel(daylightGrid, specularSampler, uvw, 0.0);
              ambient *= min(vec3f(1.25), vec3f(0.20 + 1.22 * light.a) + light.rgb * 1.6);
            }
          }`)
      .replace('// HDR_SPECULAR_LOOKUP', `
          if (textureNumLevels(specularMap) > 1u) {
            let lon = atan2(R.z, select(R.x, 1.0, R.x == 0.0 && R.z == 0.0));
            let uv = vec2f(0.5 + lon / (2.0 * PI), acos(clamp(R.y, -1.0, 1.0)) / PI);
            sky = textureSampleLevel(specularMap, specularSampler, uv, roughness * 6.0).rgb * env.ambientIntensity;
          }`)
      .replace('fn surfaceSpecular(', `
        ${daylightWgsl}
        @group(1) @binding(8) var daylightGrid: texture_3d<f32>;
        @group(1) @binding(9) var<uniform> daylightFrame: vec4f;
        @group(1) @binding(6) var specularMap: texture_2d<f32>;
        @group(1) @binding(7) var specularSampler: sampler;
        fn surfaceSpecular(`);
}
