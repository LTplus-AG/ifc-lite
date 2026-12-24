/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
/**
 * The house from the lake and the storey cut open. Clouds pass, so the sun leaves facade, rooms and garden and comes
 * back; gusts go through the trees and stir their shadows; small waves run over the mirror image in the lake.
 */
import { Scene } from 'three';
import type { LevelContext } from '../contract.js';
import { originOf } from '../levels/building/house.js';
import { STOPS } from '../journey.js';
import { UPRIGHT } from '../route.js';
import { PICTURE_GLSL, REST_GLSL, restView, sheet, stopIndex } from './overlay.js';
import type { Life } from './types.js';
import { NOISE_GLSL, sunshine } from './weather.js';

type Stop = 'building' | 'storey';

/** The sun's share of the light where the map cannot be used: that of the water, and a cautious one for the garden. */
const OPEN: Record<Stop, number> = { building: 0.5, storey: 0.4 };

const LIGHT = /* glsl */ `
${PICTURE_GLSL}
${REST_GLSL}
${NOISE_GLSL}
uniform sampler2D sunMap;
uniform vec3 origin;
uniform vec2 sun;
uniform float strength, time, open, upright, turned;
void main() {
  float depth = depthHere();
  if (nothingAt(depth)) discard;
  vec3 place = placeAt(depth);
  vec3 at = place + origin;
  // Red: the sun's own share of the light here. Green: leaves.
  vec2 spot = restUv(place), margin = min(spot, 1.0 - spot);
  vec2 map = texture2D(sunMap, clamp(spot, 0.002, 0.998)).rg;
  // An upright screen looks past the edge of the map, onto open ground or water. Seen from another side, as the storey
  // is there, the map would throw the shapes of the wide picture onto the wrong things: then the light dims evenly.
  float known = 1.0 - max(turned, upright * (1.0 - smoothstep(0.0, 0.08, min(margin.x, margin.y))));
  map = mix(vec2(open, 0.0), map, known);
#ifdef TOWN
  // Shadows of single clouds wander over the hillside; one that reaches the shore takes half a minute to go by.
  float shine = 1.0 - 0.85 * smoothstep(0.53, 0.64, billow(at.xz / vec2(210.0, 170.0) + vec2(-time * 0.034, time * 0.013) + 0.31));
#else
  // The edge of the shadow crosses the garden from west to east.
  float shine = mix(sun.x, sun.y, clamp(at.x / 70.0 + 0.5, 0.0, 1.0));
#endif
  float stays = 1.0 - map.r * (1.0 - shine);
#ifdef WIND
  // A gust is a field some twenty metres wide. Where it passes, twigs swing to and fro and turn their leaves.
  float gust = smoothstep(0.38, 0.72, billow(at.xz / 21.0 + vec2(-time * 0.16, time * 0.05)));
  vec2 swing = vec2(sin(time * 1.9 + at.x * 0.7), cos(time * 1.4 + at.z * 0.6)) * (0.12 + 0.5 * gust);
  vec2 twig = vec2(at.x + at.z * 0.6, at.y * 0.9 + at.z * 0.5) * 2.6 + swing;
  float leaf = drift(twig) + 0.6 * drift(twig * 2.7 + swing * 1.6) - 0.8;
  stays *= 1.0 + map.g * (0.10 + 0.34 * gust) * leaf;
  // Their shadows stir where sun and shade share a place on land.
  float dapple = known * step(-1.25, at.y) * (1.0 - map.g) * smoothstep(0.08, 0.35, map.r) * smoothstep(0.86, 0.55, map.r);
  stays *= 1.0 + dapple * (0.06 + 0.22 * gust) * shine * (drift(at.xz * 1.9 + swing * 1.3) - 0.5);
#endif
#ifdef LAKE
  if (at.y < -1.25) {
    float pixel = distance(cameraPosition, place) * 0.0004;
    vec2 wind = mat2(0.94, 0.34, -0.34, 0.94) * at.xz;
    float ripple = (drift(wind * vec2(0.24, 0.9) + vec2(time * 0.08, time * 0.42)) - 0.5) * smoothstep(1.4, 0.3, pixel);
    ripple += 0.7 * (drift(wind * vec2(0.7, 2.6) + vec2(-time * 0.2, time * 0.95)) - 0.5) * smoothstep(0.5, 0.1, pixel);
    float breeze = billow(at.xz / vec2(34.0, 13.0) + vec2(time * 0.03, time * 0.045)) - 0.5;
    stays *= 1.0 + 0.34 * ripple + 0.20 * breeze;
  }
#endif
  gl_FragColor = vec4(vec3(0.0), mix(1.0, max(stays, 0.05), strength));
}`;

export async function houseLife(context: LevelContext, stop: Stop): Promise<Life> {
  const low = context.quality === 'low';
  const sunMap = await context.texture(`life/${stop}-sun.avif`, 'data');
  const uniforms = {
    sunMap: { value: sunMap }, restMatrix: { value: restView(stopIndex(stop)) }, origin: { value: originOf(stop) },
    sun: { value: [1, 1] }, strength: { value: 0 }, time: { value: 0 }, open: { value: OPEN[stop] }, upright: { value: 0 }, turned: { value: 0 },
  };
  const defines: Record<string, string> = low ? {} : { WIND: '' };
  if (stop === 'building') Object.assign(defines, { TOWN: '' }, low ? {} : { LAKE: '' });
  const quad = sheet({ fragmentShader: LIGHT, uniforms, defines });
  const scene = new Scene();
  scene.add(quad);
  const life: Life = {
    scene,
    update({ time, strength, camera }) {
      const tall = camera.aspect < UPRIGHT ? STOPS[stopIndex(stop)].upright : undefined;
      uniforms.upright.value = tall ? 1 : 0;
      uniforms.turned.value = tall?.turn ? 1 : 0;
      uniforms.time.value = time;
      uniforms.strength.value = strength;
      uniforms.sun.value = [sunshine(time), sunshine(Math.max(0, time - 5))];
    },
    dispose() {
      quad.geometry.dispose();
      quad.material.dispose();
    },
  };
  context.signal.addEventListener('abort', () => life.dispose(), { once: true });
  return life;
}
