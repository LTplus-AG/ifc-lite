/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The last pass: lens, tone, the drawing modes with their wipe, and the stills. */
import { FINITE, NOISE, SPACE, TONE } from './common.js';
import { ALIVE } from '../life/overlay.js';
import { DRAWING } from './drawing.js';

export const FINISH = /* glsl */ `
precision highp float;
${SPACE}
${TONE}
${NOISE}
${FINITE}
uniform sampler2D source, depth, glow, lens;
uniform vec2 texel;
uniform float exposure, bloom, blur;
uniform int modeFrom, modeTo;
uniform float wipe;          // 0..1, how much of modeTo is on screen
uniform sampler2D plateA, plateB;
uniform vec4 frameA, frameB; // plate uv = 0.5 + (ndc * xy + zw) * 0.5
uniform vec2 plateAlpha;
uniform vec2 plateFeather;   // width of the soft border while a plate stands in at another scale; below 0 it lies on nothing
in vec2 vUv;
out vec4 color;
${DRAWING}
${ALIVE}

vec3 photograph() {
  vec3 light = texture(source, vUv).rgb;
  // A broken pixel looks like the one beside it, not like a hole.
  if (broken(light)) light = texture(source, vUv + vec2(2.0 * texel.x, 0.0)).rgb;
  light = finite(light);
  if (blur > 0.0) {
    vec4 soft = texture(lens, vUv);
    light = mix(light, soft.rgb, smoothstep(0.06, 0.4, soft.a));
  }
  light = mix(light, texture(glow, vUv).rgb, bloom);
  return agx(light * exposure);
}

uniform sampler2D painted;   // a level that draws a mode by itself
uniform float paintedShare;
vec3 pictureIn(int mode) {
  if (mode == 0) return photograph();
  vec3 own = paintedShare > 0.0 ? encode(finite(texture(painted, vUv).rgb)) : vec3(0.0);
  if (paintedShare >= 1.0) return own;
  return mix(mode == 1 ? drawing() : triangles(), own, paintedShare);
}

vec3 plateOver(vec3 under, sampler2D plate, vec4 frame, float alpha, float feather) {
  if (alpha <= 0.0) return under;
  vec2 uv = 0.5 + ((vUv * 2.0 - 1.0) * frame.xy + frame.zw) * 0.5;
  // With no picture under it, it goes on past its edges as its own mirror image, or they would be black.
  bool alone = feather < 0.0;
  if (alone) uv = 1.0 - abs(1.0 - mod(uv, 2.0));
  vec2 inset = min(uv, 1.0 - uv);
  float inside = alone ? 1.0 / alpha : feather > 0.0 ? smoothstep(0.0, feather, inset.x) * smoothstep(0.0, feather, inset.y) : step(-0.002, min(inset.x, inset.y));
  return mix(under, texture(plate, vec2(uv.x, 1.0 - uv.y)).rgb, alpha * inside);
}

void main() {
  float front = wipe * 1.0;
  int mode = vUv.x < front ? modeTo : modeFrom;
  vec3 c = pictureIn(mode);
  if (mode == 0) {
    c = plateOver(c, plateA, frameA, plateAlpha.x, plateFeather.x);
    c = plateOver(c, plateB, frameB, plateAlpha.y, plateFeather.y);
    c = alive(c);
  }
  if (wipe > 0.0 && wipe < 1.0) {
    float rule = 1.0 - smoothstep(stroke * 0.75, stroke * 0.75 + 1.0, abs(vUv.x - front) / texel.x);
    c = mix(c, vec3(0.890, 0.024, 0.075), rule);
  }
  color = vec4(c + (ign(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
}`;

/** Copies as is. */
export const COPY = /* glsl */ `
precision highp float;
uniform sampler2D source;
in vec2 vUv;
out vec4 color;
void main() { color = vec4(texture(source, vUv).rgb, 1.0); }`;
