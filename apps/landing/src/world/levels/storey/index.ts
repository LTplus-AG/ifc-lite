/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stop 3: storey OG2 cut open 2.2 m above its floor, sun falling in. On the way to the next stop its walls and furniture
 * leave before the camera dives below their tops; the floor stays under the room, garden and lake around it.
 */
import anchors from '../../../../world/anchors.json';
import { Vector2 } from 'three';
import type { LoadLevel } from '../../contract.js';
import { houseLife } from '../../life/house.js';
import { backdrop } from '../building/backdrop.js';
import { lake } from '../building/lake.js';
import { disposeHouse, dress, Facts, json, originOf, sunlit, type Scales } from '../building/house.js';
import { DIM, EVERYWHERE, makeMotion } from '../building/materials.js';
import { EXPOSURE } from '../building/index.js';
import { BEHIND, leaving } from './leave.js';
import { dimensions } from './lines.js';
import { outside } from './outside.js';

/** Height of the section plane; world/blender/parts.py reads the same number. */
const PLANE = anchors.building.section;
/** Just above boards and tiles. */
const FLOOR = anchors.room.floor + 0.035;
/** In this level's t: walls and furniture go once the room of the next stop stands. */
const LEAVE = { from: 0.54, to: 0.6 } as const;
/** The view from the room: when it takes the place of garden, lake and sky, and when it settles into that of the room. */
const VIEW = { from: 0.47, to: 0.61, settled: [0.58, 0.78] } as const;
/** Exposure of the room, levels/space. */
const INDOORS = 2 ** 1.45;

const ramp = (from: number, to: number, value: number): number => {
  const share = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return share * share * (3 - 2 * share);
};

export const load: LoadLevel = async (context) => {
  const still = makeMotion();
  const standing = { ...still, there: { value: 1 }, sink: { value: EVERYWHERE }, indoors: { value: new Vector2(0, 1) }, base: { value: FLOOR - originOf('storey').y }, origin: { value: originOf('storey') } };
  // What grew on the terraces above has left with them.
  const bare = { ...still, lift: { value: 1 } };
  const [own, shared] = await Promise.all([
    json<Scales>(context, 'storey/scales.json'),
    json<Scales>(context, 'building/scales.json'),
  ]);
  const time = { value: 0 };
  const origin = originOf('storey');
  const [house, garden, sky, water, view] = await Promise.all([
    dress(context, 'house.glb', 'storey', { ...own, mirror: shared.mirror ?? 1 }, standing, { mirror: 'building' }),
    // The same garden; only the ground is lit anew, by the short shadow of the open house.
    dress(context, 'garden.glb', 'building', { ...shared, ground: own.ground ?? 1 }, bare, { ground: 'storey' }, undefined, sunlit),
    backdrop(context, 'storey', own.sky ?? 1),
    lake(context, shared.reflection ?? 1, still, time),
    outside(context, EXPOSURE / INDOORS, BEHIND),
  ]);
  const leave = leaving(house, PLANE - origin.y);
  const facts = new Facts(context, 'storey/facts.json');
  const lines = dimensions(PLANE, origin);
  const { root } = sky;
  for (const part of [house.group, garden.group, water.mesh]) {
    part.position.copy(origin).negate();
    root.add(part);
  }
  root.add(lines.object, view.mesh);
  root.updateMatrixWorld(true);

  return {
    root,
    life: await houseLife(context, 'storey'),
    look: { exposure: EXPOSURE, background: sky.colour, occlusion: 0, ink: 'light' },
    // It leaves only once the room's own wall covers the left edge of a wide picture; past that wall the room has no picture.
    fade: { in: [-0.28, -0.12], out: [0.8, 0.92], thins: true },
    pickables: house.pickables,
    describe: (object, face) => facts.describe(object, face),
    update({ t, mode, time: now }) {
      time.value = now;
      // The rooms are as dim as the building level leaves them, then the day falls in.
      standing.indoors.value.y = DIM + (1 - DIM) * ramp(-0.26, -0.03, t);
      still.whole.value = mode === 'render' ? 0 : 1;
      leave(1 - ramp(LEAVE.from, LEAVE.to, t));
      view.show(mode === 'render' ? ramp(VIEW.from, VIEW.to, t) : 0, ramp(...VIEW.settled, t));
      lines.show(ramp(-0.2, -0.04, t) * (1 - ramp(0.12, 0.34, t)), mode === 'drawing');
    },
    dispose() {
      for (const part of [house, garden]) disposeHouse(part);
      lines.dispose();
      water.dispose();
      view.dispose();
      sky.dispose();
    },
  };
};
