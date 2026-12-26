/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** GLSL shared by the full-screen passes. */

/** Three supplies the quad; every pass shades one texel per fragment. */
export const VERTEX = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

/**
 * Depth to position. Lengths are in units of the camera distance, so they mean the same at 100 km and at 10 um:
 * the camera sits at distance 1 from its focus in every level.
 */
export const SPACE = /* glsl */ `
uniform mat4 unprojection;
uniform bool reversed;
bool isSky(float depth) { return reversed ? depth <= 0.0 : depth >= 1.0; }
vec3 viewAt(vec2 uv, float depth) {
  vec4 p = unprojection * vec4(uv * 2.0 - 1.0, reversed ? depth : depth * 2.0 - 1.0, 1.0);
  return p.xyz / p.w;
}
float distanceAt(float depth) { return isSky(depth) ? 1e6 : -viewAt(vec2(0.5), depth).z; }
`;

/**
 * AgX with the "Medium High Contrast" look, scene-linear Rec.709 in, sRGB-encoded out. An analytic fit to what
 * Blender 4.5 shows for the same light (mean error 0.8 of 255), so a path-traced plate and the live frame agree.
 */
export const TONE = /* glsl */ `
const mat3 AGX_IN = mat3(0.49118, 0.10471, 0.07966, 0.27925, 0.65311, 0.17490, 0.10625, 0.11957, 0.62231);
const mat3 AGX_MIX = mat3(1.10739, -0.01227, -0.03348, 0.06471, 1.17638, 0.00478, 0.04327, 0.00207, 1.26184);
const mat3 AGX_OUT = mat3(1.57159, -0.18131, -0.11443, -0.64637, 1.11901, -0.26316, -0.20483, -0.05631, 1.08860);
vec3 agxCurve(vec3 stops) {
  vec3 x = (stops + 2.08861) * 0.152746;
  vec3 shoulder = step(0.0, x);
  vec3 room = mix(vec3(0.53387), vec3(1.17745 - 0.53387), shoulder);
  vec3 bend = mix(vec3(2.35369), vec3(1.18233), shoulder);
  vec3 u = x / room;
  return 0.53387 + room * u / pow(1.0 + pow(abs(u), bend), 1.0 / bend);
}
vec3 encode(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
vec3 agx(vec3 light) {
  vec3 formed = AGX_MIX * agxCurve(log2(max(AGX_IN * light, 1e-10)));
  return encode(AGX_OUT * pow(max(formed, 0.0), vec3(2.4)));
}
`;

/**
 * Every pass that reads a level's own light reads it through this. A sum without an answer in one pixel (the direction
 * of nothing, a root below zero) is NaN, and a blur hands that on to all it touches: half the picture goes black.
 *
 * Graphics drivers may assume that NaN never happens and strike out \`isnan(x)\`, so the test looks at the bits, as whole
 * numbers: all exponent bits set is what NaN and infinity have in common. \`max\` with 0 in front returns the 0 for NaN
 * both as GLSL words it (x < y ? y : x) and in hardware that returns the operand that is a number.
 */
export const FINITE = /* glsl */ `
bool broken(vec3 light) { return any(equal(floatBitsToUint(light) & 0x7f800000u, uvec3(0x7f800000u))); }
vec3 finite(vec3 light) { return broken(light) ? vec3(0.0) : max(vec3(0.0), light); }
/** Light where the picture is shown and not blurred: a broken pixel looks like the one two further on, not like a hole. */
vec3 mended(sampler2D picture, vec2 uv) {
  vec3 light = texture(picture, uv).rgb;
  return finite(broken(light) ? texture(picture, uv + vec2(2.0 / float(textureSize(picture, 0).x), 0.0)).rgb : light);
}
`;

/**
 * Directions that may have no length, for fragment shaders: \`normalize\` of nothing is NaN. A triangle seen edge on, or
 * smaller than a pixel, has no slope to take a normal from. The floor is a pixel a thousandth of a millimetre wide where
 * a unit is a metre, far under what any camera of the journey sees.
 */
export const DIRECTIONS = /* glsl */ `
vec3 headed(vec3 way, vec3 otherwise) {
  float squared = dot(way, way);
  return squared > 1e-24 ? way * inversesqrt(squared) : otherwise;
}
/** The way a flat surface faces, up to its sign, from how its place changes between pixels. */
vec3 facet(vec3 place, vec3 otherwise) { return headed(cross(dFdx(place), dFdy(place)), otherwise); }
`;

/** Interleaved gradient noise: breaks up 8-bit banding in skies and dark rooms. */
export const NOISE = /* glsl */ `
float ign(vec2 pixel) { return fract(52.9829189 * fract(dot(pixel, vec2(0.06711056, 0.00583715)))); }
`;
