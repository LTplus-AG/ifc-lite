/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Joins a parent level and its child, each drawn whole in its own units, into one picture and one depth.
 *
 * Neither is see-through. The child takes over inside a sphere that grows from its origin, first where it lies
 * in front, then where the parent still covers it. Where both have the same surface the change of light is a wide,
 * soft blend; everywhere else it is a clean cut, like a section plane moving through the model. Only a child that asks
 * to come in as a whole blends evenly over the picture, and a parent that thins by itself lets it show through.
 *
 * What of the parent the child leaves uncovered goes from the origin outwards too, or from the horizon inwards.
 */
import { FINITE, SPACE } from './common.js';

/**
 * How much has changed over at a point, from its distance to the child's origin in camera distances. merge.test.ts runs
 * this very text, so it keeps to plain numbers.
 */
export const SHARES = /* glsl */ `
/** How far the sphere has passed a point: weight 0 is no sphere, 0.5 reaches 0.6 camera distances, 1 is everything. */
float reached(float away, float weight, float soft) {
  float radius = 0.6 * weight / max(1.0 - weight, 1e-6);
  return smoothstep(-soft, soft, log(max(radius, 1e-6) / max(away, 1e-6)));
}
/** The child's share where only the parent is, or the parent is in front. */
float left(float away, float parentWeight, float soft, bool farFirst) {
  if (farFirst) return 1.0 - reached(away, parentWeight, soft);
  return reached(away, 1.0 - parentWeight, soft);
}
/** The child's share where both are sky. That is the farthest of all, so it is done before the hills before it go. */
float leftSky(float parentWeight, bool farFirst) {
  if (farFirst) return 1.0 - smoothstep(0.92, 1.0, parentWeight);
  return 1.0 - parentWeight;
}
/** The child's share where it is only partly there yet: never less than what the parent has already given up. */
float veiled(float share, float alpha, float behind) {
  return max(share * alpha, behind);
}
/** The child's share where the parent in front of it is blending away. */
float thinned(float share, float alpha) {
  return max(share, 1.0 - alpha);
}`;

export const MERGE = /* glsl */ `
precision highp float;
${SPACE}
${FINITE}
uniform sampler2D parentColor, parentDepth, childColor, childDepth;
uniform float parentWeight, childWeight, parentExposure, childExposure;
uniform mat4 toChild;        // view space (camera distance 1) to the child's units
uniform vec3 boxMin, boxMax; // where the child takes the parent's place
uniform bool boxed;
uniform bool portal;         // the child is seen through a window in the parent
uniform mat4 toParent;       // view space to the parent's units
uniform float window;        // half width of that window, parent units
uniform float flood;         // 0..1, the window opens to the whole frame
uniform bool farFirst;       // the parent goes from the horizon inwards
uniform bool veil;           // the child's alpha says how much of it is there
uniform bool thins;          // the parent's alpha says how much of its front is still there
uniform bool whole;          // the child comes in everywhere at the same time
uniform sampler2D childVeil; // the child's picture, also while its wires are joined, whose own alpha is their ink
in vec2 vUv;
layout(location = 0) out vec4 color;

float windowMask(float parentAway) {
  vec3 eye = toParent[3].xyz;
  vec3 ray = mat3(toParent) * viewAt(vUv, reversed ? 0.5 : 0.9);
  float reach = -eye.y / min(ray.y, -1e-6);
  vec2 hit = eye.xz + ray.xz * reach;
  float edge = window - max(abs(hit.x), abs(hit.y));
  float inside = clamp(edge / max(fwidth(edge), 1e-7) + 0.5, 0.0, 1.0);
  float away = -viewAt(vUv, reversed ? 0.5 : 0.9).z * reach;
  float clear = step(away, parentAway * 1.01);
  return max(ray.y < 0.0 ? inside * clear : 0.0, flood);
}

${SHARES}
/** From the child's origin to a point, in camera distances. */
float awayFrom(vec3 view) {
  return length((toChild * vec4(view, 1.0)).xyz) / length(toChild[0].xyz);
}

void main() {
  float dp = texture(parentDepth, vUv).r;
  float dc = texture(childDepth, vUv).r;
  vec4 parent = texture(parentColor, vUv), child = texture(childColor, vUv);
  parent.rgb = min(mended(parentColor, vUv) * parentExposure, vec3(200.0));
  child.rgb = min(mended(childColor, vUv) * childExposure, vec3(200.0));
  float zp = distanceAt(dp);
  float zc = distanceAt(dc);
  if (portal) {
    float mask = windowMask(zp) * childWeight;
    color = mix(parent, child, mask);
    gl_FragDepth = mask > 0.5 ? dc : dp;
    return;
  }
  bool open = isSky(dp);
  bool here = !isSky(dc);
  if (open && !here) {
    color = mix(parent, child, leftSky(parentWeight, farFirst));
    gl_FragDepth = dp;
    return;
  }
  vec3 atParent = viewAt(vUv, dp);
  vec3 atChild = viewAt(vUv, dc);
  bool same = here && !open && abs(zp - zc) < 0.01 * zc;
  float soft = same ? 1.5 : 0.02;
  // One surface in both levels must not change in two directions, pixel by pixel as rounding puts one or the other in front.
  bool front = here && (open || zc <= zp * 1.003 || (farFirst && same));
  bool yields = false;
  if (here && boxed && !front) {
    vec3 p = (toChild * vec4(atParent, 1.0)).xyz;
    yields = all(greaterThan(p, boxMin)) && all(lessThan(p, boxMax));
  }
  float behind = open ? leftSky(parentWeight, farFirst) : left(awayFrom(atParent), parentWeight, soft, farFirst);
  float share = behind;
  if (front || yields) {
    share = whole ? max(childWeight, behind) : reached(awayFrom(yields ? atParent : atChild), childWeight, soft);
    // The edges of leaves inside a crown are only partly there, and would let the parent through as a rash of dots.
    if (veil) share = veiled(share, smoothstep(0.0, 0.7, texture(childVeil, vUv).a), behind);
  }
  if (thins && here) share = thinned(share, clamp(parent.a, 0.0, 1.0));
  color = mix(parent, child, share);
  gl_FragDepth = share > 0.5 ? dc : dp;
}`;
