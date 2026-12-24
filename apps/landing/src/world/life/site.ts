/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * First light over the lake: the mist in the valleys drifts and thins, the first trains run along the shore and out of
 * the city on their real lines, and early cars string along the motorways.
 */
import { BufferAttribute, BufferGeometry, DynamicDrawUsage, Points, Scene } from 'three';
import type { LevelContext } from '../contract.js';
import { DAYLIGHT_GLSL, Daylight, daylightUniforms } from '../levels/site/daylight.js';
import type { MistMaps } from '../levels/site/lamps.js';
import { MIST_GLSL } from '../levels/site/mist.js';
import { overlay, PICTURE_GLSL, sheet } from './overlay.js';
import { type Point, Way } from './way.js';
import type { Life } from './types.js';

/** The level's own mist with a clock that can stand at two times in one shader. */
const TWO_MISTS = `float mistClock;\n${MIST_GLSL.replaceAll('clockTime', 'mistClock')}`;
/** Mist moves at walking pace; seen for half a minute from 17 km it has to hurry a little. */
const HURRY = 2.2;

const DRIFT = /* glsl */ `
${PICTURE_GLSL}
${DAYLIGHT_GLSL}
${TWO_MISTS}
uniform float strength, time;
void main() {
  float depth = depthHere();
  if (nothingAt(depth)) discard;
  vec3 at = placeAt(depth);
  if (at.y > 0.17) discard;
  vec3 eye = cameraPosition;
  // The picture holds the mist of its own second. What it hides and adds is taken out, and that of now put in.
  mistClock = clockTime;
  vec3 before = mist(vec3(0.0), eye, at, 0.0);
  float through = mist(vec3(1.0), eye, at, 0.0).r - before.r;
  mistClock = clockTime + time * ${HURRY.toFixed(1)};
  vec3 after = mist(vec3(0.0), eye, at, 0.0);
  float clear = mist(vec3(1.0), eye, at, 0.0).r - after.r;
  vec3 air = aerial(vec3(0.0), eye, at);
  vec3 keep = aerial(vec3(1.0), eye, at) - air;
  // What the model of mist over even brown land shows then and now. Only the change between the two is used.
  vec3 land = ambient * vec3(0.07, 0.08, 0.09), weight = vec3(0.3, 0.5, 0.2);
  vec3 was = keep * (land * through + before) + air, is = keep * (land * clear + after) + air;
  float ratio = dot(is, weight) / dot(was, weight);
  // Where it gets brighter, mist covers the picture and adds its own light. Where it gets darker the picture only dims:
  // the land that comes out was never photographed, and taking mist away from it would tear black holes.
  float covers = min(1.0, clear / max(through, 0.02));
  float brighter = smoothstep(0.96, 1.06, ratio);
  float stays = mix(clamp(ratio, 0.2, 1.0), covers, brighter);
  vec3 change = max(vec3(0.0), is - was * covers) * brighter;
  gl_FragColor = vec4(change * strength, mix(1.0, stays, strength));
}`;

const LIGHT_VERTEX = /* glsl */ `
${DAYLIGHT_GLSL}
${TWO_MISTS}
uniform float strength, pixels, time;
attribute vec4 glowing;
varying vec3 vColour;
void main() {
  mistClock = clockTime + time * ${HURRY.toFixed(1)};
  float far = distance(cameraPosition, position);
  vec3 before = position + (cameraPosition - position) * 0.05 / far;
  gl_Position = projectionMatrix * viewMatrix * vec4(before, 1.0);
  float size = pixels * 0.030 / far, drawn = max(size, 1.6);
  gl_PointSize = drawn;
  float air = exp(-far * 0.006) * (1.0 - 0.8 * min(1.0, mistDepth(position.xz) * mistAmount * 1.6) * smoothstep(0.17, 0.05, position.y));
  vColour = glowing.rgb * glowing.a * min(1.0, size * size / (drawn * drawn) * 2.2) * air * strength;
}`;

const LIGHT_FRAGMENT = /* glsl */ `
${PICTURE_GLSL}
varying vec3 vColour;
void main() {
  if (behindPicture()) discard;
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  gl_FragColor = vec4(vColour * exp(-dot(p, p) * 3.2), 1.0);
}`;

interface Train { route: string; speed: number; cars: number; start: number; back: boolean }
/** Lit coaches 25 m long. Speeds in metres a second, `start` is the place on the line at second 0. */
const TRAINS: readonly Train[] = [
  { route: 'kuessnacht', speed: 21, cars: 6, start: 7200, back: false },
  { route: 'rotkreuz', speed: 30, cars: 9, start: 9800, back: true },
  { route: 'sursee', speed: 33, cars: 13, start: 3600, back: false },
  { route: 'hergiswil', speed: 17, cars: 6, start: 5200, back: true },
];
const MOTORWAYS = ['a14', 'a2'] as const;
/** Cars on each of them, both ways together. */
const CARS = 46;
const WARM = [1.0, 0.74, 0.46] as const;
const HEAD = [1.0, 0.90, 0.72] as const;

const scatter = (n: number): number => {
  const x = Math.sin(n * 91.7 + 3.1) * 43758.5453;
  return x - Math.floor(x);
};

/**
 * `maps`: the level's own noise and mist map; without them they are loaded. The still of this stop is of second 0, so
 * the mist sets out from there. The live level may be some seconds on, which is a few pixels in soft mist.
 */
export async function siteLife(context: LevelContext, maps?: MistMaps): Promise<Life> {
  const low = context.quality === 'low';
  const response = await fetch(context.asset('life/site-routes.json'), { signal: context.signal });
  if (!response.ok) throw new Error(`site-routes.json: ${response.status}`);
  const file = (await response.json()) as Record<string, Point[]>;
  const ways = new Map(Object.entries(file).map(([name, points]) => [name, new Way(points)]));
  const wayOf = (name: string): Way => {
    const way = ways.get(name);
    if (!way) throw new Error(`site-routes.json has no ${name}`);
    return way;
  };
  const mistMaps: MistMaps = maps ?? {
    mistNoise: { value: await context.texture('site/noise.webp', 'data') },
    mistMap: { value: await context.texture('site/glow.webp', 'data') },
  };
  const day = new Daylight();
  const hour = { sunElevation: { value: day.elevation }, mistAmount: { value: day.mist }, lampLight: { value: day.lamps } };
  const shared = { ...daylightUniforms(day, 1000), ...hour, ...mistMaps, strength: { value: 0 }, time: { value: 0 }, pixels: { value: 1200 } };

  const scene = new Scene();
  const drift = low ? null : sheet({ fragmentShader: DRIFT, uniforms: shared });
  if (drift) scene.add(drift);

  const lights = TRAINS.reduce((sum, { cars }) => sum + cars * 2 + 1, 0) + MOTORWAYS.length * CARS;
  const geometry = new BufferGeometry();
  const position = new BufferAttribute(new Float32Array(lights * 3), 3).setUsage(DynamicDrawUsage);
  const glowing = new BufferAttribute(new Float32Array(lights * 4), 4).setUsage(DynamicDrawUsage);
  geometry.setAttribute('position', position);
  geometry.setAttribute('glowing', glowing);
  const points = new Points(geometry, overlay({ vertexShader: LIGHT_VERTEX, fragmentShader: LIGHT_FRAGMENT, uniforms: shared }));
  points.frustumCulled = false;
  points.renderOrder = 1;
  points.onBeforeRender = (renderer, _scene, camera) => {
    shared.pixels.value = ((renderer.getRenderTarget()?.height ?? 1200) * camera.projectionMatrix.elements[5]) / 2;
  };
  scene.add(points);

  let next = 0;
  const put = (way: Way, at: number, [r, g, b]: readonly [number, number, number], power: number): void => {
    const [x, y, z, open] = way.at(at);
    position.setXYZ(next, x / 1000, y / 1000, z / 1000);
    glowing.setXYZW(next, r, g, b, power * open);
    next += 1;
  };

  const life: Life = {
    scene,
    update({ time, strength }) {
      shared.strength.value = strength;
      shared.time.value = time;
      next = 0;
      for (const { route, speed, cars, start, back } of TRAINS) {
        const way = wayOf(route);
        const head = way.round(start + time * speed);
        const place = (behind: number): number => (back ? way.long - head + behind : head - behind);
        for (let i = 0; i < cars * 2; i += 1) put(way, place(i * 12.5), WARM, 0.8 + 0.25 * scatter(i));
        put(way, place(-8), HEAD, back ? 1.6 : 0.8);
      }
      MOTORWAYS.forEach((route, r) => {
        const way = wayOf(route);
        for (let i = 0; i < CARS; i += 1) {
          const seed = r * CARS + i;
          const along = way.round(scatter(seed) * way.long + time * (25 + 9 * scatter(seed + 0.5)));
          // Those that come towards us show their headlights, the others only what they throw on the road.
          const towards = i % 2 === 0;
          put(way, towards ? way.long - along : along, HEAD, towards ? 0.42 : 0.14);
        }
      });
      position.needsUpdate = true;
      glowing.needsUpdate = true;
    },
    dispose() {
      drift?.geometry.dispose();
      drift?.material.dispose();
      geometry.dispose();
      points.material.dispose();
    },
  };
  context.signal.addEventListener('abort', () => life.dispose(), { once: true });
  return life;
}
