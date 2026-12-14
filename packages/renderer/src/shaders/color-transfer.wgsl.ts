/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { daylightWgsl } from './daylight.wgsl.js';

/**
 * Colour transfer shared by every shader that lights or tone-maps: the
 * geometry fragment stage (`main.wgsl.ts`, and the textured variant derived
 * from it) and the procedural sky (`sky.wgsl.ts`). One home, so the model and
 * the sky cannot drift onto different "film stocks".
 *
 * The contract:
 *
 *  - Authored colours (IfcColourRgb, IFC5 / glTF base colours, overlay tints,
 *    texture texels) are display-referred sRGB. `srgbToLinear` decodes them
 *    before they are multiplied by light, because light adds and multiplies
 *    linearly and sRGB values do not.
 *  - `neutralCompress` rolls off highlights only. Anything whose brightest
 *    channel is below 0.76 (about 227/255 once encoded) passes through
 *    untouched, so a colour up to that brightness, lit at unit neutral
 *    irradiance, renders as authored; brighter colours roll off with their
 *    hue preserved (pure white lands at 0.88, about 241/255, leaving
 *    headroom for sunlit highlights). It is the Khronos PBR Neutral operator
 *    without its toe: the toe subtracts up to 0.04 to cancel the specular F0
 *    offset a dielectric picks up under a unit-radiance environment. This
 *    renderer's sky is far dimmer, so its specular term (specular.wgsl.ts)
 *    lifts a dark matte surface by only about 0.01-0.02, and keeping the toe
 *    would crush dark materials below their authored value.
 *  - `linearToSrgb` is the exact piecewise encode. The canvas is configured
 *    with a non-sRGB format, so the shader must encode.
 */
export const colorTransferWgsl = `
        fn srgbToLinear(c: vec3<f32>) -> vec3<f32> {
          let lo = c / 12.92;
          let hi = pow((max(c, vec3<f32>(0.0)) + 0.055) / 1.055, vec3<f32>(2.4));
          return select(hi, lo, c <= vec3<f32>(0.04045));
        }

        fn linearToSrgb(c: vec3<f32>) -> vec3<f32> {
          let lo = c * 12.92;
          let hi = 1.055 * pow(max(c, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.4)) - 0.055;
          return select(hi, lo, c <= vec3<f32>(0.0031308));
        }

        fn neutralCompress(cIn: vec3<f32>) -> vec3<f32> {
          let startCompression = 0.76;
          let desaturation = 0.15;
          let c = max(cIn, vec3<f32>(0.0));
          let peak = max(c.r, max(c.g, c.b));
          if (peak < startCompression) { return c; }
          let d = 1.0 - startCompression;
          let newPeak = 1.0 - d * d / (peak + d - startCompression);
          let g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
          return mix(c * (newPeak / peak), vec3<f32>(newPeak), g);
        }
        const rasterSceneLinear = false;

        fn rasterDisplayColor(color: vec3<f32>) -> vec3<f32> {
          if (rasterSceneLinear) { return srgbToLinear(color); }
          return color;
        }

        fn rasterSceneColor(color: vec3<f32>) -> vec3<f32> {
          if (rasterSceneLinear) { return color; }
          return linearToSrgb(clamp(neutralCompress(color), vec3<f32>(0.0), vec3<f32>(1.0)));
        }
`;

/** Specialize scene shading for the HDR attachment without changing SDR pipelines. */
export function rasterSceneShader(source: string, format: GPUTextureFormat | undefined): string {
  return format === 'rgba16float'
    ? source.replace('const rasterSceneLinear = false;', 'const rasterSceneLinear = true;')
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
        fn surfaceSpecular(`)
    : source;
}
