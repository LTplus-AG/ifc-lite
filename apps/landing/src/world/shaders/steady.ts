/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Mixes a frame with the one before it, moved to where the camera is now. A line thinner than a pixel is on one pixel in
 * this frame and on its neighbour in the next; the mean of both lies still.
 *
 * What the frame before shows is held to the range of the nine pixels around it now, so nothing that has gone drags a trail.
 */
import { FINITE, SPACE } from './common.js';

export const STEADY = /* glsl */ `
precision highp float;
${SPACE}
${FINITE}
uniform sampler2D source, before, depth;
uniform mat4 toBefore;  // view space (camera distance 1) to the clip space of the frame before
uniform mat4 toLevel;   // view space to the units the lake is given in
uniform float lake;     // height of the water in those units
uniform bool lakeOn;
uniform float exposure, exposureBefore, held;
uniform vec2 texel;
in vec2 vUv;
layout(location = 0) out vec4 color;

// Bright light weighs less, or one glint would outweigh everything around it.
vec3 squeeze(vec3 c) { return c / (1.0 + max(c.r, max(c.g, c.b))); }
vec3 spread(vec3 c) { return c / max(1.0 - max(c.r, max(c.g, c.b)), 1e-3); }

/** Cubic sampling in five taps; plain linear sampling would blur a little more with every frame. */
vec3 sharp(vec2 uv) {
  vec2 at = uv / texel, middle = floor(at - 0.5) + 0.5, f = at - middle;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2, p12 = (middle + w2 / w12) * texel, p0 = (middle - 1.0) * texel, p3 = (middle + 2.0) * texel;
  vec4 sum = vec4(texture(before, p12).rgb, 1.0) * w12.x * w12.y;
  sum += vec4(texture(before, vec2(p12.x, p0.y)).rgb, 1.0) * w12.x * w0.y + vec4(texture(before, vec2(p12.x, p3.y)).rgb, 1.0) * w12.x * w3.y;
  sum += vec4(texture(before, vec2(p0.x, p12.y)).rgb, 1.0) * w0.x * w12.y + vec4(texture(before, vec2(p3.x, p12.y)).rgb, 1.0) * w3.x * w12.y;
  return max(sum.rgb / sum.a, 0.0);
}

void main() {
  color = texture(source, vUv);
  color.rgb = finite(color.rgb);
  // A thin line moves with what is nearest around it, not with the ground behind.
  float front = texture(depth, vUv).r;
  vec3 now = squeeze(color.rgb * exposure), least = now, most = now;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    if (x == 0 && y == 0) continue;
    vec2 uv = vUv + vec2(x, y) * texel;
    vec3 c = squeeze(finite(texture(source, uv).rgb) * exposure);
    least = min(least, c);
    most = max(most, c);
    float d = texture(depth, uv).r;
    front = reversed ? max(front, d) : min(front, d);
  }
  vec3 view = viewAt(vUv, isSky(front) ? 0.5 : front);
  vec4 clip = toBefore * vec4(view, isSky(front) ? 0.0 : 1.0);
  vec2 uv = clip.xy / max(clip.w, 1e-9) * 0.5 + 0.5;
  float share = held;
  if (clip.w <= 0.0 || any(lessThan(uv, texel)) || any(greaterThan(uv, 1.0 - texel))) share = 0.0;
  // Waves move by themselves: their glitter is not a flicker.
  vec3 here = viewAt(vUv, texture(depth, vUv).r);
  float over = (toLevel * vec4(here, 1.0)).y - lake;
  if (lakeOn && abs(over) < 0.0006 * -here.z * length(toLevel[0].xyz)) share = 0.0;
  if (share == 0.0) return;
  vec3 was = clamp(squeeze(sharp(uv) * exposureBefore), least, most);
  color.rgb = spread(mix(now, was, share)) / exposure;
}`;
