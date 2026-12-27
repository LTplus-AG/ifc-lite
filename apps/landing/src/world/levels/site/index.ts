/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Stop 0, IfcSite: a Swiss lake, its city and the Alps at first light, from an aircraft. One unit is a kilometre. */
import { Color, Group, type Texture } from 'three';
import type { Level, LevelLook, LoadLevel } from '../../contract.js';
import { siteLife } from '../../life/site.js';
import { createCountry } from './country.js';
import { Daylight, daylightUniforms } from './daylight.js';
import { createLamps } from './lamps.js';
import { drawHeights } from './heights.js';
import { createSky } from './sky.js';

const UNIT = 1000;
const ramp = (from: number, to: number, x: number): number => {
  const k = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return k * k * (3 - 2 * k);
};

export const load: LoadLevel = async (context) => {
  const day = new Daylight();
  const uniforms = daylightUniforms(day, UNIT);
  const heightMap = { value: null as Texture | null };
  const builtUp = { value: 0 };
  const [mistNoise, mistMap] = await Promise.all([context.texture('site/noise.webp', 'data'), context.texture('site/glow.webp', 'data')]);
  const maps = { mistNoise: { value: mistNoise }, mistMap: { value: mistMap } };
  const [country, wide, near] = await Promise.all([
    createCountry(context, UNIT, { rings: ['wide', 'alps', 'mid', 'near', 'home'], uniforms, heightMap, mistNoise, mistMap, builtUp }),
    createLamps(context, 'site/lamps-wide.bin', 250, 0.9, uniforms, maps),
    createLamps(context, 'site/lamps-near.bin', 27, 1, uniforms, maps),
  ]);
  // What follows goes onto the graphics card, and a visitor who has left by now gets none of it.
  const life = await siteLife(context, maps);
  const heights = await drawHeights(context.renderer, country.root, country.land, 24, context.quality === 'low' ? 512 : 1024, context.signal, context.turn)
    .catch((error: unknown) => {
      // The land drawn so far is on the graphics card by now.
      country.dispose();
      throw error;
    });
  heightMap.value = heights.texture;
  const sky = createSky(uniforms);
  const root = new Group();
  root.add(sky, country.root, wide.points, near.points);

  const look: LevelLook = { exposure: 1, background: new Color(0x05070c), ink: 'light', bloom: 0.5, occlusion: 0, contours: 0.2 };

  const level: Level = {
    root,
    look,
    life,
    update({ t, time, mode }) {
      day.set(t);
      uniforms.sunElevation.value = day.elevation;
      uniforms.mistAmount.value = mode === 'render' ? day.mist : 0;
      uniforms.lampLight.value = day.lamps;
      uniforms.clockTime.value = time;
      builtUp.value = ramp(0.22, 0.55, t);
      const draws = mode === 'render' ? 1 : 0;
      const space = 1 - ramp(-0.3, 0, t);
      wide.update({ fade: draws * (1 - 0.35 * ramp(-0.3, 0.1, t)), space });
      near.update({ fade: draws * ramp(-0.6, -0.42, t), space });
      look.bloom = 0.25 + 0.35 * day.lamps;
    },
    dispose() {
      country.dispose();
      heights.dispose();
      wide.dispose();
      near.dispose();
      sky.geometry.dispose();
      sky.material.dispose();
    },
  };
  return level;
};
