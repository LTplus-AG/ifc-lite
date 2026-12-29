/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** GLSL shared by the table, the sphere and the backdrop: the type, the lamp and the room. */
import { ADVANCE, BALL, BASELINE, EM, PITCH, RELIEF, SPHERE, TABLE } from './type.js';

const f = (v: number): string => (Number.isInteger(v) ? `${v}.0` : String(v));

export const MAX_BANDS = 8;

export const COMMON = /* glsl */ `
precision highp float;
precision highp int;
#define EM ${f(EM)}
#define ADVANCE ${f(ADVANCE)}
#define PITCH ${f(PITCH)}
#define BASELINE ${f(BASELINE)}
#define RELIEF ${f(RELIEF)}
#define SPHERE ${f(SPHERE)}
#define TABLE ${f(TABLE)}
#define BALL vec3(${f(BALL[0])}, ${f(BALL[1])}, ${f(BALL[2])})
#define SPREAD 0.12
#define PX_EM ${f(60 / ADVANCE)}

uniform sampler2D uGrid;
uniform sampler2D uType;
uniform vec4 uBands[${MAX_BANDS}];
/** Left and right end of the middle column, per band. */
uniform vec2 uLeft[${MAX_BANDS}];
/** The small type on both sides: left end, front edge, first grid column, rows. */
uniform vec4 uFlank;
uniform int uBandCount;
/** How far each kind of ink has risen out of the table: plain, owner, hero, coordinates. */
uniform vec4 uRaise;
uniform float uAwake;
uniform float uPixel;
uniform vec2 uFocus;
uniform int uMode;

const vec3 LAMP = vec3(-34.0, 12.0, -9.5);
const vec3 WARM = vec3(1.0, 0.84, 0.66);
const vec3 COOL = vec3(0.60, 0.72, 0.90);
const vec3 RED = vec3(0.767, 0.0012, 0.0065);
const vec3 NIGHT = vec3(0.0044, 0.0044, 0.0038);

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

struct Row { float left; float front; float size; float row; float rows; float column; };

/** What is set at a point of the table: a band of the middle column, or the small type beside it. */
Row rowAt(vec2 q) {
  int k = 0;
  for (int i = 1; i < uBandCount; i++) if (q.y >= uBands[i].x) k = i;
  float size = EM * uBands[k].y;
  if (q.x < uLeft[k].x - 2.0 * size || q.x > uLeft[k].y + 2.0 * size) return Row(uFlank.x, uFlank.y, EM, 0.0, uFlank.w, uFlank.z);
  return Row(uLeft[k].x, uBands[k].x, size, uBands[k].z, uBands[k].w, 0.0);
}

/** Distance to the outline in em, negative inside. info: ink 0..3, a number per letter, and glyph present. */
float glyph(vec2 q, Row r, out vec3 info) {
  vec2 e = (q - vec2(r.left, r.front)) / r.size;
  vec2 cell = floor(e / vec2(ADVANCE, PITCH));
  info = vec3(0.0, 0.5, 0.0);
  ivec2 at = ivec2(int(cell.x + r.column), int(r.row + r.rows - 1.0 - cell.y));
  if (cell.y < 0.0 || cell.y >= r.rows || cell.x < 0.0 || (r.column < 0.5 && cell.x >= uFlank.z) || at.x >= textureSize(uGrid, 0).x) return SPREAD;
  vec4 g = texelFetch(uGrid, at, 0) * 255.0;
  int code = int(g.x + 0.5);
  info = vec3(floor(g.y / 64.0 + 0.5), hash(vec2(at) + 0.5), code == 0 ? 0.0 : 1.0);
  if (code == 0) return SPREAD;
  vec2 local = e - cell * vec2(ADVANCE, PITCH);
  vec2 texel = vec2(2.0 + local.x * PX_EM, 98.0 - (local.y - BASELINE) * PX_EM);
  if (texel.y < 0.5 || texel.y > 127.5) return SPREAD;
  vec2 uv = (vec2(code % 16, code / 16) * vec2(64.0, 128.0) + texel) / vec2(1024.0, 768.0);
  return (textureLod(uType, uv, 0.0).r - 0.5) * 2.0 * SPREAD;
}

float raiseOf(float ink) {
  return ink < 0.5 ? uRaise.x : ink < 1.5 ? uRaise.y : ink < 2.5 ? uRaise.z : uRaise.w;
}

float lobe(vec3 r, vec3 d, float width) { return exp((dot(r, d) - 1.0) / (width * width)); }

/** What a surface sees: one low warm lamp behind to the left, a dim window above it, darkness elsewhere. */
vec3 room(vec3 r, float rough) {
  float spread = 0.05 + rough;
  vec3 lamp = WARM * 5.0 * lobe(r, normalize(vec3(-0.89, 0.33, -0.31)), spread) * (0.02 / (0.02 + rough * rough) + 0.15);
  // A long soft box above the far end of the table.
  const vec3 W = vec3(-0.268, 0.667, -0.695), U = vec3(0.933, 0.0, -0.360);
  float facing = dot(r, W);
  vec2 box = vec2(dot(r, U), dot(r, cross(U, W))) / max(facing, 0.05);
  vec2 edge = smoothstep(vec2(0.80, 0.27) + spread * vec2(2.2, 1.6), vec2(0.80, 0.27) - spread * vec2(2.2, 1.6), abs(box));
  vec3 window = mix(WARM, vec3(1.0), 0.6) * 1.5 * edge.x * edge.y * step(0.0, facing) * (0.75 - 0.25 * box.x);
  vec3 fill = COOL * 0.05 * smoothstep(-0.2, 1.0, r.y);
  return (lamp + window) * uAwake + fill + NIGHT;
}

/** The pool of light on the table: brightest around the line and the first owners, gone at the far end. */
float pool(vec3 p) {
  vec2 q = (p.xz - vec2(-1.8, -6.0)) / vec2(10.0, 7.4);
  return uAwake * (0.04 + 2.5 * exp(-dot(q, q)));
}

/** Light that reaches a point past the sphere, with a soft edge. */
float pastSphere(vec3 p, vec3 l) {
  p -= BALL;
  float along = -dot(p, l);
  if (along < 0.0) return 1.0;
  float miss = length(p + l * along);
  float soft = 0.05 + along * 0.055;
  return smoothstep(SPHERE - soft, SPHERE + soft, miss);
}

/** Air between the camera and a point: a little warmer towards the lamp. */
vec3 air(vec3 dir) {
  float glow = lobe(dir, normalize(vec3(-0.62, -0.10, -0.78)), 0.62);
  return NIGHT + (WARM * 0.030 * glow + COOL * 0.0025) * uAwake;
}
vec3 throughAir(vec3 colour, vec3 dir, float d) {
  float thick = 1.0 - exp(-pow(max(d - 9.0, 0.0) / 34.0, 1.5));
  return mix(colour, air(dir), thick);
}
`;
