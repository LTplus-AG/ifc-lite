/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Stop 1, IfcFacility: a lakeside quarter from the air on a clear morning. One unit is ten metres. */
import { Color, Mesh, Group, type Object3D, Scene, ShaderMaterial, type Texture, Vector4 } from 'three';
import type { Level, LevelLook, LoadLevel } from '../../contract.js';
import { cityLife } from '../../life/city.js';
import { ramp } from '../../composer.js';
import { poseIn } from '../../route.js';
import { json } from '../building/house.js';
import { spreadAt } from '../building/rise.js';
import { createCountry } from '../site/country.js';
import { Daylight, daylightUniforms } from '../site/daylight.js';
import { drawHeights } from '../site/heights.js';
import { createSky } from '../site/sky.js';
import { risingHouse } from './house.js';
import { createHouses } from './houses.js';
import { LAND, QUARTER, VERTEX } from './shading.js';
import { SunShadow } from './shadow.js';
import { createTrees } from './trees.js';
import { createWater } from './water.js';

const UNIT = 10;
const CITY = 1;
/**
 * Goes from the house outwards, a little behind the building's surroundings (SPREAD in levels/building/rise.ts). Ahead
 * of them the slope would lie bare; long after them its ground and its bright walls would show through theirs.
 */
const LEAVES: [number, number] = [0.765, 0.83];

export const load: LoadLevel = async (context) => {
  const { renderer, quality } = context;
  const low = quality === 'low';
  const day = new Daylight();
  const base = daylightUniforms(day, UNIT);
  const farHeights = { value: null as Texture | null };
  const reach = QUARTER / 1000 - 0.004;
  const [mistNoise, mistMap] = await Promise.all([context.texture('site/noise.webp', 'data'), context.texture('site/glow.webp', 'data')]);
  const [country, land, quarter, suburbs, photoNear, photoFar, photoHome, skyMap, facades, mirror, scales] = await Promise.all([
    createCountry(context, UNIT, { rings: low ? ['mid', 'near', 'home'] : ['alps', 'mid', 'near', 'home'], uniforms: base, heightMap: farHeights, mistNoise, mistMap, hole: new Vector4(-reach, -reach, reach, reach) }),
    context.gltf('city/land.glb'),
    context.gltf('city/houses.glb'),
    context.gltf('city/suburbs.glb'),
    context.texture('city/ground0.avif', 'color'),
    context.texture('city/ground1.avif', 'color'),
    context.texture('site/home.avif', 'color'),
    context.texture('city/sky.webp', 'data'),
    context.texture('city/facade.webp', 'color'),
    // The building's own files: the lake ends up the same as there.
    context.texture('building/reflection.avif', 'light'),
    json<{ reflection: number }>(context, 'building/scales.json'),
  ]);
  const shadow = new SunShadow(new Scene(), low ? 1024 : 2048, UNIT, renderer.capabilities.reversedDepthBuffer);
  const uniforms = {
    ...base, ...shadow.uniforms,
    photoNear: { value: photoNear }, photoFar: { value: photoFar }, photoHome: { value: photoHome }, skyMap: { value: skyMap }, noiseMap: { value: mistNoise }, plotMark: { value: 1 },
    /** 0 at rest, 1 on the way down to the building. */
    closeUp: { value: 0 },
    /** 0 to 1 with the first storey of the new house. */
    rising: { value: 0 },
    /** Metres around the plot that already show the building's own surroundings. */
    taken: { value: 0 },
  };
  // Files are in metres; everything hangs in one group that turns them into level units.
  const metres = new Group();
  metres.scale.setScalar(1 / UNIT);
  metres.add(land.scene, quarter.scene, suburbs.scene);
  metres.updateMatrixWorld(true);
  const houses = createHouses(quarter.scene, suburbs.scene, uniforms, facades);
  const landMaterial = new ShaderMaterial({ name: 'quarter ground', uniforms, vertexShader: VERTEX, fragmentShader: LAND, defines: { TAPS: low ? 4 : 8 } });
  const ground: Mesh[] = [];
  land.scene.traverse((object: Object3D) => {
    if (!(object instanceof Mesh)) return;
    object.material = landMaterial;
    ground.push(object);
  });
  const trees = await createTrees(context, uniforms, shadow);
  metres.updateMatrixWorld(true);

  const solid = shadow.caster();
  for (const mesh of [...houses.casters, ...ground]) {
    const copy = new Mesh(mesh.geometry, solid);
    copy.matrixAutoUpdate = false;
    copy.matrix.copy(mesh.matrixWorld);
    copy.frustumCulled = false;
    shadow.scene.add(copy);
  }
  shadow.scene.add(...trees.casters);
  const house = risingHouse(solid, UNIT);
  shadow.scene.add(house.root);
  // What follows goes onto the graphics card, and a visitor who has left by now gets none of it.
  const life = await cityLife(context);
  const parts: { dispose(): void }[] = [country, houses, trees, house, shadow, landMaterial, ...ground.map((mesh) => mesh.geometry)];
  const free = (): void => { for (const part of parts) part.dispose(); };

  const inKm = (unit: number): Group => {
    const group = new Group();
    group.scale.setScalar(unit);
    return group;
  };
  // The two height pictures want kilometres: the country's own, and the quarter with its roofs for the shore.
  const [far, near] = [inKm(UNIT / 1000), inKm(UNIT / 1000)];
  const turn = context.turn ?? { rank: () => 0, signal: context.signal };
  const heightsOf = async (group: Group, pieces: readonly Mesh[], half: number): Promise<Texture> => {
    const heights = await drawHeights(renderer, group, pieces, half, low ? 512 : 1024, context.signal, turn);
    parts.push(heights);
    return heights.texture;
  };
  let shore: Texture;
  try {
    await shadow.prepare(renderer, turn);
    far.add(country.root);
    farHeights.value = await heightsOf(far, country.land, 24);
    far.remove(country.root);
    near.add(metres);
    shore = await heightsOf(near, [...ground, houses.casters[1]], QUARTER / 1000);
    near.remove(metres);
  } catch (error) {
    // Nobody else knows of these yet: a visitor who leaves in between would leave them on the graphics card.
    free();
    throw error;
  }

  const water = createWater(uniforms, shore, farHeights, { mirror, scale: scales.reflection }, quality, UNIT);
  const sky = createSky(base);
  const root = new Group();
  root.add(sky, country.root, metres, water, ...trees.meshes);
  root.updateMatrixWorld(true);

  const look: LevelLook = { exposure: 1, background: new Color(0x9fb0c0), ink: 'light', bloom: 0.15, occlusion: 0.6 };

  const level: Level = {
    root,
    look,
    life,
    fade: { out: LEAVES },
    update({ t, time, mode }) {
      // The sun of the building's bake is there before the house starts to rise.
      day.set(CITY + (t > 0 ? ramp(0, 0.35, t) : t));
      base.sunElevation.value = day.elevation;
      base.mistAmount.value = mode === 'render' ? day.mist : 0;
      base.lampLight.value = day.lamps;
      base.clockTime.value = time;
      // The plot is marked from far away and gives way to the building.
      uniforms.plotMark.value = 1 - Math.min(1, Math.max(0, (t - 0.7) / 0.1));
      const near = Math.min(1, Math.max(0, (t - 0.08) / 0.3));
      uniforms.closeUp.value = near * near * (3 - 2 * near);
      // Light, haze and colours of the building's level are here before its garden is.
      base.afternoon.value = ramp(0.3, 0.72, t);
      const distance = poseIn(CITY, CITY + t).distance * UNIT;
      uniforms.taken.value = spreadAt(t - 1);
      const moved = house.update(t);
      uniforms.rising.value = Math.min(1, house.height / 3.4);
      shadow.draw(renderer, day.toSun, Math.min(430, Math.max(120, distance * 0.62)), low ? 1.2 : 1.8, moved);
    },
    dispose() {
      free();
      water.geometry.dispose();
      water.material.dispose();
      sky.geometry.dispose();
      sky.material.dispose();
    },
  };
  return level;
};
