/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * The quarter from the air: cloud shadows go over roofs, trees and lake, the sun's path on the water glitters, a paddle
 * steamer runs along the quay, and boats are under sail farther out.
 */
import { Color, Scene } from 'three';
import type { LevelContext } from '../contract.js';
import { Daylight } from '../levels/site/daylight.js';
import { type Course, type Light, sailing } from './boats.js';
import { PICTURE_GLSL, REST_GLSL, restView, sheet, stopIndex } from './overlay.js';
import { type Passage, steamer } from './steamer.js';
import type { Life } from './types.js';
import { NOISE_GLSL } from './weather.js';

/** Metres to level units, and the height of the lake in metres. */
const SCALE = 0.1;
const LAKE = -1.45;

const LIGHT = /* glsl */ `
${PICTURE_GLSL}
${REST_GLSL}
${NOISE_GLSL}
uniform sampler2D sunMap;
uniform float strength, time;
void main() {
  float depth = depthHere();
  if (nothingAt(depth)) discard;
  vec3 at = placeAt(depth) * ${(1 / SCALE).toFixed(1)};
  float share = texture2D(sunMap, restUv(at * ${SCALE.toFixed(3)})).r;
  // Fair-weather clouds a few hundred metres wide, on a light south-west wind. Their edges are as soft as the sun is wide.
  vec2 over = at.xz / 330.0 + vec2(-time * 0.022, time * 0.012);
  float shade = smoothstep(0.53, 0.66, billow(over));
  float stays = 1.0 - share * shade * 0.82;
#ifdef WAVES
  if (abs(at.y - ${LAKE.toFixed(2)}) < 0.35) {
    float pixel = length(fwidth(at.xz));
    vec2 wind = mat2(0.82, 0.57, -0.57, 0.82) * at.xz;
    // Where the still has glitter, single waves flash and go out; elsewhere the breeze moves over the water in fields.
    float spark = drift(wind * vec2(0.21, 0.6) + vec2(time * 0.35, time * 1.4)) * drift(wind * vec2(0.5, 1.1) + vec2(-time * 0.9, time * 0.8));
    float fine = smoothstep(5.0, 1.2, pixel);
    stays *= 1.0 + share * fine * (spark * 3.4 - 0.85) * (1.0 - shade);
    stays *= 1.0 + 0.16 * (billow(at.xz / vec2(70.0, 38.0) + vec2(time * 0.05, -time * 0.035)) - 0.5);
  }
#endif
  gl_FragColor = vec4(vec3(0.0), mix(1.0, max(stays, 0.1), strength));
}`;

/** Metres, x east, z south. */
const PASSAGE: Passage = { at: [39, 155], heading: 186.2, speed: 5.5, way: 1060, behind: 610 };
const COURSES: readonly Course[] = [
  // With the wind from behind and the sails wide open, along the quay and away.
  { from: [-430, 54], heading: 8, speed: 1.9, way: 900, ahead: 105, length: 10, heel: 3, boom: 68 },
  { from: [620, 150], heading: 80, speed: 2.4, way: 700, ahead: 62, length: 12, heel: 12 },
  { from: [380, 420], heading: -52, speed: 1.9, way: 420, ahead: 60, length: 10, heel: 9, boom: 30 },
];

export async function cityLife(context: LevelContext): Promise<Life> {
  const low = context.quality === 'low';
  const day = new Daylight().set(1);
  const light: Light = { toSun: day.toSun, sun: day.sun, sky: day.ambient, haze: new Color().copy(day.horizon).multiplyScalar(0.8), veil: 0.06 };
  const [sunMap, ship] = await Promise.all([context.texture('life/city-sun.avif', 'data'), steamer(context, PASSAGE, light, SCALE, LAKE * SCALE)]);
  const scene = new Scene();
  const uniforms = { time: { value: 0 }, strength: { value: 0 }, sunMap: { value: sunMap }, restMatrix: { value: restView(stopIndex('city')) } };
  const sheetOver = sheet({ fragmentShader: LIGHT, uniforms, defines: low ? {} : { WAVES: '' } });
  sheetOver.renderOrder = -2;
  const fleet = low ? null : sailing(COURSES, light, SCALE, LAKE * SCALE);
  scene.add(sheetOver, ship.group);
  if (fleet) scene.add(fleet.group);
  const life: Life = {
    scene,
    update({ time, strength }) {
      uniforms.time.value = time;
      uniforms.strength.value = strength;
      ship.update(time, strength);
      fleet?.update(time, strength);
    },
    dispose() {
      sheetOver.geometry.dispose();
      sheetOver.material.dispose();
      ship.dispose();
      fleet?.dispose();
    },
  };
  context.signal.addEventListener('abort', () => life.dispose(), { once: true });
  return life;
}
