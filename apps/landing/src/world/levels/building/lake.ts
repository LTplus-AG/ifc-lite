/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The lake before the quay. `building.py reflection` took the picture it mirrors from below the water, where the
 * visitor's mirror image stands at rest, so house, trees and sky meet the water line exactly. Waves only bend the ray.
 */
import { Mesh, PlaneGeometry, ShaderMaterial, type Texture, Vector3 } from 'three';
import type { LevelContext } from '../../contract.js';
import { STOPS } from '../../journey.js';
import { direction } from '../../route.js';
import { originOf } from './house.js';
import { EVERYWHERE, HAZE, type Motion, type Spread } from './materials.js';

/** Degrees, headings clockwise from the building's north, as GLINT in world/blender/building_live.py. */
const GLINT = { west: -75, east: 30, bottom: 0, top: 36 } as const;
/** Metres in building axes: LAKE in building_context.py, and a point on the front the visitor looks at. */
const LEVEL = -1.45;
const FRONT = new Vector3(4, 0, 6.6);

/** All of the lake but its rim. The city's water ends in it (levels/city/water.ts), so the lake does not change on the way in. */
export const LAKE_GLSL = /* glsl */ `
uniform sampler2D reflection;
uniform float scale, time;
uniform vec3 below, front, facing, haze, rest;
uniform float reach;
uniform vec4 frame;
/** 0 at the rest pose, 1 where the mirror image no longer fits. */
float away;
float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1130)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
/** Value noise and its slope. */
vec3 noise(vec2 p) {
  vec2 i = floor(p), f = p - i;
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0), du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  float a = hash(i), b = hash(i + vec2(1.0, 0.0)), c = hash(i + vec2(0.0, 1.0)), d = hash(i + vec2(1.0));
  return vec3(a + (b - a) * u.x + (c - a) * u.y + (a - b - c + d) * u.x * u.y,
    du * (vec2(b - a, c - a) + (a - b - c + d) * u.yx));
}
/** Slope of one set of waves, faded out where they get smaller than a pixel; what is lost comes back as \`rough\`. */
vec2 waves(vec2 p, vec2 pitch, vec2 drift, float height, float pixel, inout float rough) {
  vec2 slope = noise(p * pitch + drift * time).yz * pitch * height;
  float keep = smoothstep(1.2, 0.25, pixel * pitch.y);
  rough += (1.0 - keep) * height * pitch.y * 0.5;
  return slope * keep;
}
vec3 mirrored(vec3 at, vec3 ray) {
  // Everything mirrored stands on the front of the house. That is true at rest, and close enough on the way.
  float along = dot(front - at, facing) / min(-0.05, dot(ray, facing));
  vec3 seen = normalize(at + ray * clamp(along, 10.0, 400.0) - below);
  float heading = degrees(atan(seen.x, -seen.z)), rise = degrees(asin(clamp(seen.y, -1.0, 1.0)));
  vec2 uv = vec2((heading - frame.x) / (frame.y - frame.x), (frame.w - rise) / (frame.w - frame.z));
  // Only from the rest pose does it fit what stands above the water. Further off it blurs into light and dark, and so
  // it does past its own edges: from tree to hill to sky, but no outline of a tree that is not there.
  vec2 inside = smoothstep(vec2(0.0), vec2(0.08), uv) * smoothstep(vec2(0.0), vec2(0.08, 0.01), 1.0 - uv);
  vec3 plain = textureLod(reflection, vec2(0.5, clamp(uv.y, 0.04, 0.96)), 7.0).rgb;
  vec3 drawn = textureLod(reflection, clamp(uv, 0.002, 0.998), 5.0 * away).rgb;
  vec3 shore = mix(plain, drawn, inside.x * inside.y * (1.0 - 0.75 * away));
  // Out over the lake there is only sky to mirror, paler towards the horizon.
  vec3 open = haze * mix(0.95, 0.6, smoothstep(0.0, 0.5, ray.y));
  return mix(shore, open, smoothstep(-0.35, 0.1, dot(ray, facing)));
}
/** Share of light a smooth surface throws back. The index is that of building_context.py: water through a polariser. */
float mirror(float c) {
  float g = sqrt(1.17 * 1.17 - 1.0 + c * c);
  float a = (g - c) / (g + c), b = (c * (g + c) - 1.0) / (c * (g - c) + 1.0);
  return 0.5 * a * a * (1.0 + b * b);
}
/** The lake at a place on it, in building metres; toCamera runs from there to the camera. */
vec3 lakeLight(vec3 place, vec3 toCamera) {
  float far = length(toCamera);
  vec3 toEye = toCamera / far;
  vec2 p = place.xz;
  away = smoothstep(0.35, 1.3, distance(place + toCamera, rest) / reach);
  // Seen at a slant a pixel covers much more water lengthwise than across.
  float pixel = far * 0.0006 / max(0.08, sqrt(max(toEye.y, 0.0)));
  float rough = 0.002;
  float gust = mix(0.12, 0.42, smoothstep(0.36, 0.68, noise(p * vec2(0.024, 0.06) + time * 0.012).x));
  vec2 slope = waves(p, vec2(0.30, 0.66), vec2(0.05, 0.22), 0.017, pixel, rough);
  slope += waves(p * mat2(0.94, 0.34, -0.34, 0.94), vec2(0.9, 2.1), vec2(0.21, 0.55), 0.010 * gust, pixel, rough);
  slope += waves(p * mat2(0.90, -0.43, 0.43, 0.90), vec2(1.9, 4.3), vec2(-0.35, 0.90), 0.007 * gust, pixel, rough);
  slope += waves(p * mat2(0.98, 0.17, -0.17, 0.98), vec2(3.9, 8.7), vec2(0.60, 1.30), 0.004 * gust, pixel, rough);
  vec3 light = vec3(0.0);
  float share = 0.0;
  // Waves too small to draw smear the mirror image upwards and downwards.
  for (int i = 0; i < LAKE_TAPS; i++) {
    float spread = (float(i) / float(LAKE_TAPS - 1) - 0.5) * 3.4 * rough;
    vec3 n = normalize(vec3(-slope.x, 1.0, -slope.y) + spread * vec3(toEye.x, 0.0, toEye.z));
    vec3 ray = reflect(-toEye, n);
    ray.y = abs(ray.y);
    light += mirrored(place, ray);
    share += mirror(max(0.0, dot(toEye, n)));
  }
  light *= scale / float(LAKE_TAPS);
  share /= float(LAKE_TAPS);
  vec3 colour = mix(vec3(0.0052, 0.0235, 0.0265), light, share);
  // Open water lies darker under the haze than the hills do.
  return mix(colour, haze * 0.55, 0.6 * (1.0 - exp(-max(0.0, far - 45.0) / 2500.0)));
}`;

/** What LAKE_GLSL needs. */
export function lakeUniforms(reflection: Texture, scale: number, time: { value: number }): Record<string, { value: unknown }> {
  const rest = STOPS.find((stop) => stop.id === 'building');
  if (!rest) throw new Error('no stop building');
  const eye = new Vector3(...direction(rest.azimuth, rest.elevation)).multiplyScalar(rest.distance).add(originOf('building'));
  const below = new Vector3(eye.x, 2 * LEVEL - eye.y, eye.z);
  return {
    reflection: { value: reflection }, scale: { value: scale }, time, below: { value: below }, rest: { value: eye }, reach: { value: rest.distance }, front: { value: FRONT },
    facing: { value: new Vector3(eye.x - FRONT.x, 0, eye.z - FRONT.z).normalize() }, haze: { value: HAZE }, frame: { value: [GLINT.west, GLINT.east, GLINT.bottom, GLINT.top] },
  };
}

/** Rays for each point of the lake: single waves need more where the picture is large. */
export const lakeTaps = (quality: LevelContext['quality']): number => (quality === 'low' ? 3 : 7);

export interface Lake {
  mesh: Mesh<PlaneGeometry, ShaderMaterial>;
  dispose(): void;
}

export async function lake(context: LevelContext, scale: number, motion: Motion, time: { value: number }, ring?: Spread): Promise<Lake> {
  const reflection = await context.texture('building/reflection.avif', 'light');
  const material = new ShaderMaterial({
    name: 'lake',
    defines: { LAKE_TAPS: lakeTaps(context.quality) },
    uniforms: { ...lakeUniforms(reflection, scale, time), whole: motion.whole, spread: ring ?? { value: EVERYWHERE } },
    vertexShader: /* glsl */ `
varying vec3 vPlace;
varying vec3 vToEye;
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  vPlace = position;
  vToEye = cameraPosition - world.xyz;
  gl_Position = projectionMatrix * viewMatrix * world;
}`,
    fragmentShader: /* glsl */ `
${LAKE_GLSL}
uniform float whole, spread;
varying vec3 vPlace;
varying vec3 vToEye;
void main() {
  // As shown() in materials.ts: until the ring arrives the parent's own lake stays.
  float shown = spread > 9e5 ? 1.0 : 1.0 - smoothstep(0.45, 1.0, length(vPlace.xz) / spread);
  gl_FragColor = vec4(whole > 0.5 ? haze : lakeLight(vPlace, vToEye), shown);
}`,
  });
  // From under the garden to far out; its corner in the north-west would lie on land.
  const geometry = new PlaneGeometry(3000, 1500).rotateX(-Math.PI / 2).translate(0, LEVEL, 750 + 20);
  const mesh = new Mesh(geometry, material);
  mesh.name = 'lake';
  mesh.frustumCulled = false;
  return { mesh, dispose() { geometry.dispose(); material.dispose(); } };
}
