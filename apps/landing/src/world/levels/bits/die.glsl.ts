/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** GLSL of the die: its light, its blocks and floor, and the same die seen from far away on the full stop. */
import { CENTRE, FLOOR, SIDE } from './die.js';

const f = (v: number): string => (Number.isInteger(v) ? `${v}.0` : String(v));

/** For the table shader of level `point`: turns the face of the decimal point into the die as the camera falls in. */
export const DIE_GLSL = /* glsl */ `
#define DIE
uniform sampler2D uDie;
/** Middle of the full stop on the table, its side, and how far its lights are up. */
uniform vec4 uDot;
vec2 onFace(vec2 at) { return vec2(at.x - uDot.x, uDot.y - at.y) / uDot.z + 0.5; }
/** How far a place on the full stop, its rim and sides included, has turned into the die. */
float onDie(vec2 at) {
  vec2 off = abs(onFace(at) - 0.5);
  return max(off.x, off.y) < 0.56 ? uDot.w : 0.0;
}
vec3 dieOnType(vec3 sheen, vec2 face, float pixel) {
  vec2 uv = onFace(face);
  float inside = step(max(abs(uv.x - 0.5), abs(uv.y - 0.5)), 0.5);
  float wide = uDot.z / pixel;
  vec4 map = textureLod(uDie, uv, max(0.0, log2(1024.0 / wide))) * inside;
  // The blocks shade one another, the more so the smaller the die is on the screen: measured against stop 9, at 210 and 900 pixels.
  vec3 share = mix(vec3(0.31, 0.34, 0.40), vec3(0.66, 0.73, 0.88), smoothstep(150.0, 950.0, wide));
  vec3 lights = vec3(1.0, 0.60, 0.29) * share * (map.r * 0.62 + map.g * 0.10 + map.b * 0.05) + vec3(0.0050, 0.0055, 0.0068);
  return mix(sheen, lights, onDie(face));
}
`;

const COMMON = /* glsl */ `
precision highp float;
uniform sampler2D uDie;
uniform float uPixel;
uniform int uMode;
uniform float uTime;
uniform sampler2D uLand, uLamps;
/** Lamps and ground of the lit bit. 0: gold like the other blocks, 1: the colours of the site level at night. z: the lamps near its rim. */
uniform vec3 uDrift;
const vec3 SODIUM = vec3(1.0, 0.56, 0.23);
const vec3 LAMP = vec3(1.0, 0.74, 0.47);
const vec3 LED = vec3(0.80, 0.90, 1.0);
const vec3 KEY = normalize(vec3(-0.80, 0.46, -0.40));

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float noise(vec2 p) {
  vec2 i = floor(p), g = fract(p);
  g = g * g * (3.0 - 2.0 * g);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), g.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), g.x), g.y);
}
vec4 lightAt(vec2 xz) {
  return texture2D(uDie, (xz - vec2(${f(CENTRE.x)}, ${f(CENTRE.z)})) / ${f(SIDE)} + 0.5);
}

/** How thickly the ground is settled: valleys and the towns in them, seen from very high up at night. */
float settled(vec2 p, float seed) {
  vec2 q = p * 2.6 + seed * vec2(37.0, 91.0);
  q += (vec2(noise(q * 1.7), noise(q * 1.7 + 5.2)) - 0.5) * 0.9;
  float valley = 1.0 - abs(2.0 * noise(q) - 1.0);
  float side = 1.0 - abs(2.0 * noise(q * 2.3 + 11.0) - 1.0);
  float plain = noise(q * 0.8 + 21.0);
  float town = smoothstep(0.55, 0.95, noise(q * 3.4 + 3.0));
  float ground = smoothstep(0.35, 1.0, valley) * smoothstep(0.25, 0.75, plain);
  return clamp(ground * (0.10 + 0.85 * town) + pow(valley, 4.0) * 0.16 + pow(side, 4.0) * 0.07 * plain, 0.0, 1.0);
}
/** One lit face, p in -0.5..0.5: hundreds of small lights of several sizes. Those too small to see melt into a glow. */
vec3 litFace(vec2 p, float seed, float pixel) {
  // From afar only the towns count; the fine valleys between them would look like cracks in a stone.
  float loose = 0.10 + 0.55 * smoothstep(0.30, 0.80, noise(p * 3.2 + seed * vec2(37.0, 91.0)));
  float thick = mix(settled(p, seed), loose, 0.35 * smoothstep(0.006, 0.020, pixel));
  vec3 sum = vec3(0.0);
  float count = 11.0;
  for (int layer = 0; layer < 4; layer++) {
    vec3 mean = mix(SODIUM, LAMP, 0.35) * thick * 1.2;
    float sharp = 1.0 - smoothstep(0.55, 1.05, pixel * count);
    if (sharp > 0.0) {
      vec2 cell = floor(p * count);
      vec2 key = cell + seed * 61.0 + float(layer) * 19.0;
      vec2 off = vec2(hash(key), hash(key + 7.7)) * 0.7 + 0.15;
      vec2 in01 = p * count - cell;
      float near = length(in01 - off) / count;
      vec2 rim = smoothstep(0.0, 0.12, in01) * smoothstep(1.0, 0.88, in01);
      float size = (0.09 + 0.15 * hash(key + 3.1)) / count;
      float wide = max(size, pixel * 0.62);
      float on = step(hash(key + 13.0), pow(settled((cell + 0.5) / count, seed), layer < 2 ? 0.62 : 1.0) * 1.3) * rim.x * rim.y;
      float power = 0.7 + 6.0 * pow(hash(key + 23.0), 5.0);
      float kind = hash(key + 29.0);
      vec3 colour = kind < 0.62 ? SODIUM : kind < 0.92 ? LAMP : LED;
      mean = mix(mean, colour * on * power * exp(-near * near / (wide * wide)) * (size * size) / (wide * wide) * 5.0, sharp);
    }
    sum += mean * (layer == 0 ? 0.42 : 0.30);
    count *= 2.35;
  }
  return (sum + mix(SODIUM, LAMP, 0.3) * (0.10 * thick + 0.022)) * mix(1.0, 2.2, smoothstep(0.08, 0.6, pixel));
}

/**
 * The land of the next lap on the bit the camera falls into: gold like its neighbours at first, in the colours of the
 * night there by the time the site level takes over. Pictures from world/bits/night.py, so nothing in it is finer
 * than a pixel.
 */
vec3 homeland(vec2 p, float pixel) {
  // The gold of the lamps of stop site from far above, see levels/site.
  const vec3 GOLD = vec3(1.0, 0.65, 0.27);
  vec2 uv = p + 0.5;
  vec3 land = texture2D(uLand, uv).rgb;
  land *= land * 0.12;
  vec3 marks = texture2D(uLamps, uv).rgb;
  // Those near the rim come up last, before the site level shows them all.
  float lamps = marks.r * marks.r + marks.b * marks.b * uDrift.z;
  // As warm as its neighbours while it is one of them. From afar it burns brighter than all, so the eye knows where the
  // fall will end.
  vec3 gold = mix(SODIUM, LAMP, 0.35) * mix(1.5, 7.0, smoothstep(0.006, 0.022, pixel));
  vec3 brown = gold * (0.05 + 0.30 * marks.g * marks.g);
  // Mixed by ratio: a plain mean would stay brown nearly to the end, because brown is so much brighter.
  vec3 ground = exp(mix(log(brown), log(max(land, 1e-5)), uDrift.y));
  return ground + mix(gold * 9.0, GOLD * 0.9, uDrift.x) * lamps;
}

/** A little of what stands around the die in the dark: a long low lamp, and the night. */
vec3 room(vec3 r) {
  float lamp = exp((dot(r, KEY) - 1.0) / 0.035);
  float window = exp((dot(r, normalize(vec3(-0.25, 0.80, -0.55))) - 1.0) / 0.10);
  return vec3(1.0, 0.86, 0.70) * lamp * 0.8 + vec3(0.62, 0.74, 0.92) * window * 0.16 + vec3(0.006, 0.007, 0.010);
}
vec3 inAir(vec3 colour, vec3 at, float far) {
  float glow = lightAt(at.xz).a;
  return colour * exp(-far * 0.0011) + mix(SODIUM, LAMP, 0.5) * glow * 0.055 * (1.0 - exp(-far * far / 9000.0));
}
vec3 inked(float lit, vec3 n, float edge) {
  if (uMode == 1) return mix(vec3(0.973, 0.973, 0.956), vec3(0.0056), max(lit * step(0.5, n.y), edge));
  return vec3(0.0044, 0.0044, 0.0038) + vec3(0.62, 0.60, 0.55) * max(edge, lit * 0.10);
}
#define FINISH gl_FragColor = vec4(colour, 1.0);
`;

export const BLOCK_VERTEX = /* glsl */ `
attribute vec4 block; // x, z, height, lit
attribute float seed;
varying vec3 vAt;
varying vec3 vNormal;
varying vec2 vFace;
flat varying vec3 vBlock; // height, lit, seed
void main() {
  vec3 at = position;
  at.y = at.y > 0.5 ? at.y - 1.0 + block.z : 0.0;
  at += vec3(block.x, ${f(FLOOR)}, block.y);
  vAt = at;
  vNormal = normal;
  vFace = position.xz;
  vBlock = vec3(block.z, block.w, seed);
  gl_Position = projectionMatrix * viewMatrix * vec4(at, 1.0);
}
`;

export const BLOCK_FRAGMENT = /* glsl */ `
${COMMON}
varying vec3 vAt;
varying vec3 vNormal;
varying vec2 vFace;
flat varying vec3 vBlock;
void main() {
  vec3 ray = vAt - cameraPosition;
  float far = length(ray);
  ray /= far;
  vec3 n = normalize(vNormal);
  // Of a side seen edge-on the middle of a pixel can lie far outside, below the floor, where the light at its foot would have no end.
  float h = max(vAt.y - ${f(FLOOR)}, 0.0);
  float lit = vBlock.y;
  vec3 colour;
  float pixel = far * uPixel / max(-ray.y, 0.2);
  if (uMode > 0) {
    vec2 rim = smoothstep(0.5 - max(0.03, pixel), 0.5, abs(vFace));
    colour = inked(lit, n, max(rim.x, rim.y) * step(0.5, n.y));
  } else {
    // Anodised aluminium: the raised blocks a shade lighter, each with its own fine grain.
    float grain = noise(vFace * vec2(9.0, 160.0) + vBlock.z * 50.0) - 0.5;
    vec3 metal = mix(vec3(0.060, 0.062, 0.068), vec3(0.155, 0.145, 0.132), lit) * (0.88 + 0.24 * vBlock.z + 0.18 * grain);
    vec3 soft = normalize(n + vec3(grain * 0.05, 0.0, (vBlock.z - 0.5) * 0.05));
    vec4 street = lightAt(vAt.xz + n.xz * 0.42);
    float foot = exp(-h * 1.35);
    float side = 1.0 - max(n.y, 0.0);
    vec3 warm = mix(SODIUM, LAMP, 0.4);
    vec3 light = warm * (street.g * foot * mix(0.6, 3.0, side) + street.b * mix(0.14, 0.9, side) * (0.30 + 0.70 * foot) + street.a * 0.22);
    float open = mix(1.0, clamp(h / 1.8, 0.12, 1.0), side);
    light += vec3(1.0, 0.86, 0.70) * max(dot(n, KEY), 0.0) * 0.42 * open + vec3(0.45, 0.60, 0.85) * 0.035 * open * (0.5 + 0.5 * n.y);
    colour = metal * light + room(reflect(ray, soft)) * mix(0.20, 0.42, lit) * open;
    if (lit > 0.5 && n.y > 0.9) {
      vec2 edge = smoothstep(vec2(0.452 + pixel * 0.5), vec2(0.440 - pixel * 0.5), abs(vFace));
      float away = length(vAt.xz);
      // Those next to the one the camera falls into hold back.
      float share = (0.8 + 1.1 * vBlock.z * vBlock.z) * mix(0.55, 1.0, smoothstep(1.0, 9.0, away));
      vec3 night = away < 0.7 ? homeland(vFace, pixel) : litFace(vFace, vBlock.z, pixel) * share;
      colour = mix(colour, night + vec3(0.004, 0.005, 0.008), edge.x * edge.y);
    }
    colour = inAir(colour, vAt, far);
  }
  FINISH
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export const FLOOR_VERTEX = /* glsl */ `
varying vec3 vAt;
varying vec3 vNormal;
void main() {
  vAt = (modelMatrix * vec4(position, 1.0)).xyz;
  vNormal = normal;
  gl_Position = projectionMatrix * viewMatrix * vec4(vAt, 1.0);
}
`;

export const FLOOR_FRAGMENT = /* glsl */ `
${COMMON}
varying vec3 vAt;
varying vec3 vNormal;
void main() {
  vec3 ray = vAt - cameraPosition;
  float far = length(ray);
  ray /= far;
  vec3 colour;
  if (uMode > 0) {
    colour = inked(0.0, vNormal, 0.0);
  } else if (vAt.y < ${f(FLOOR)} - 100.0) {
    // The table, far below.
    colour = vec3(0.0044, 0.0044, 0.0038) + vec3(0.006, 0.0045, 0.003) * noise(vAt.xz * 0.004);
  } else {
    float grain = noise(vAt.xz * vec2(2.0, 60.0)) - 0.5;
    vec4 street = lightAt(vAt.xz);
    vec3 warm = mix(SODIUM, LAMP, 0.4);
    float up = max(vNormal.y, 0.0);
    vec3 metal = vec3(0.075, 0.072, 0.070) * (1.0 + 0.35 * grain);
    vec3 light = warm * (street.g * 3.6 + street.b * 1.5 + street.a * 0.35) * up + vec3(1.0, 0.86, 0.70) * max(dot(vNormal, KEY), 0.0) * 0.30
      + vec3(0.45, 0.60, 0.85) * 0.03;
    colour = metal * light + room(reflect(ray, normalize(vNormal + vec3(0.0, 0.0, grain * 0.04)))) * 0.16;
    colour = inAir(colour, vAt, far);
  }
  FINISH
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export const LABEL_VERTEX = /* glsl */ `
/** Size of the names and a step to the side: on an upright screen they are smaller, so that one fits whole. */
uniform vec2 uFit;
attribute vec2 centre;
varying vec3 vAt;
varying vec2 vUv;
void main() {
  vAt = position;
  vAt.xz = centre + (position.xz - centre) * uFit.x;
  vAt.x += uFit.y;
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(vAt, 1.0);
}
`;

/** Names milled into the avenues. */
export const LABEL_FRAGMENT = /* glsl */ `
${COMMON}
uniform sampler2D uType;
varying vec3 vAt;
varying vec2 vUv;
void main() {
  float d = (texture2D(uType, vUv).r - 0.5) * 0.24;
  float cover = clamp(0.5 - d / max(fwidth(d), 1e-5), 0.0, 1.0);
  vec4 street = lightAt(vAt.xz);
  vec3 colour = uMode == 1 ? vec3(0.0056) : uMode == 2 ? vec3(0.62, 0.60, 0.55)
    : vec3(0.030, 0.028, 0.026) + mix(SODIUM, LAMP, 0.6) * (street.g * 0.6 + street.b * 0.5 + street.a * 0.3) * 0.5;
  gl_FragColor = vec4(colour, cover * 0.9);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;
