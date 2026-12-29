/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Lens effects: a wide soft bloom that keeps energy, and depth of field gathered at half resolution. */
import { FINITE, SPACE } from './common.js';

/** 13-tap downsample. The first step weighs by brightness so one hot pixel does not flicker. */
export const SHRINK = /* glsl */ `
precision highp float;
${FINITE}
uniform sampler2D source;
uniform vec2 texel;
uniform bool first;
in vec2 vUv;
out vec4 color;
vec3 at(float x, float y) { return finite(texture(source, vUv + vec2(x, y) * texel).rgb); }
float weigh(vec3 c) { return first ? 1.0 / (1.0 + max(c.r, max(c.g, c.b))) : 1.0; }
void main() {
  vec3 a = at(-2., 2.), b = at(0., 2.), c = at(2., 2.), d = at(-2., 0.), e = at(0., 0.), f = at(2., 0.);
  vec3 g = at(-2., -2.), h = at(0., -2.), i = at(2., -2.);
  vec3 j = at(-1., 1.), k = at(1., 1.), l = at(-1., -1.), m = at(1., -1.);
  vec3 q0 = (j + k + l + m) * 0.25, q1 = (a + b + d + e) * 0.25, q2 = (b + c + e + f) * 0.25;
  vec3 q3 = (d + e + g + h) * 0.25, q4 = (e + f + h + i) * 0.25;
  float w0 = 0.5 * weigh(q0), w1 = 0.125 * weigh(q1), w2 = 0.125 * weigh(q2), w3 = 0.125 * weigh(q3), w4 = 0.125 * weigh(q4);
  color = vec4((q0 * w0 + q1 * w1 + q2 * w2 + q3 * w3 + q4 * w4) / (w0 + w1 + w2 + w3 + w4), 1.0);
}`;

export const GROW = /* glsl */ `
precision highp float;
uniform sampler2D source, finer;
uniform vec2 texel;
uniform float spread;
in vec2 vUv;
out vec4 color;
vec3 at(float x, float y) { return texture(source, vUv + vec2(x, y) * texel).rgb; }
void main() {
  vec3 wide = at(0., 0.) * 4.0 + (at(-1., 0.) + at(1., 0.) + at(0., -1.) + at(0., 1.)) * 2.0
    + at(-1., -1.) + at(1., -1.) + at(-1., 1.) + at(1., 1.);
  color = vec4(mix(texture(finer, vUv).rgb, wide / 16.0, spread), 1.0);
}`;

/** Signed blur radius as a share of the largest: negative in front of the focus. */
const LENS = /* glsl */ `
uniform float focusAt;
float circle(float away) { return clamp((away - focusAt) / max(away, 1e-4) * 1.6, -1.0, 1.0); }
`;

export const LENS_PREPARE = /* glsl */ `
precision highp float;
${FINITE}
${SPACE}
${LENS}
uniform sampler2D source, depth;
uniform vec2 texel;
in vec2 vUv;
out vec4 color;
void main() {
  vec3 sum = vec3(0.0);
  float total = 0.0, near = 1.0, far = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 uv = vUv + (vec2(i & 1, i >> 1) - 0.5) * texel;
    vec3 c = finite(texture(source, uv).rgb);
    float r = circle(distanceAt(texture(depth, uv).r));
    float w = 1.0 / (1.0 + max(c.r, max(c.g, c.b)));
    sum += c * w; total += w;
    near = min(near, r); far = max(far, r);
  }
  color = vec4(sum / total, -near > far ? near : far);
}`;

/** Gathers a disc: a sample counts where its own blur reaches this pixel, so sharp things do not bleed out. */
export const LENS_GATHER = /* glsl */ `
precision highp float;
uniform sampler2D source;
uniform vec2 texel;
uniform float radius;
in vec2 vUv;
out vec4 color;
const int TAPS = 40;
void main() {
  vec4 centre = texture(source, vUv);
  vec3 sum = centre.rgb;
  float total = 1.0, cover = 0.0;
  for (int i = 1; i < TAPS; i++) {
    float r = sqrt(float(i) / float(TAPS));
    float a = float(i) * 2.39996323;
    vec4 s = texture(source, vUv + vec2(cos(a), sin(a)) * r * radius * texel);
    float reach = abs(s.a);
    if (s.a > centre.a) reach = min(reach, abs(centre.a) + 0.02);
    float w = smoothstep(r - 0.12, r + 0.02, reach);
    sum += s.rgb * w; total += w;
    cover += s.a < 0.0 ? w : 0.0;
  }
  color = vec4(sum / total, max(clamp(abs(centre.a), 0.0, 1.0), clamp(cover / float(TAPS) * 2.5, 0.0, 1.0)));
}`;
