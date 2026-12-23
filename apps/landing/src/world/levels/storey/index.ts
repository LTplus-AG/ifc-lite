/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stop 3: storey OG2 cut open 2.2 m above its floor, sun falling in. On the way to the next stop its walls and furniture
 * leave before the camera dives below their tops; the floor stays under the room, garden and lake around it.
 */
import anchors from '../../../../world/anchors.json';
import type { LoadLevel } from '../../contract.js';
import { houseLife } from '../../life/house.js';
import { backdrop } from '../building/backdrop.js';
import { lake } from '../building/lake.js';
import { disposeHouse, dress, Facts, json, originOf, type Scales } from '../building/house.js';
import { EVERYWHERE, makeMotion, type Tint } from '../building/materials.js';
import { EXPOSURE } from '../building/index.js';
import { leaving } from './leave.js';
import { dimensions } from './lines.js';

/** Height of the section plane; world/blender/parts.py reads the same number. */
const PLANE = anchors.building.section;
/** Just above boards and tiles. */
const FLOOR = anchors.room.floor + 0.035;
/** In this level's t: walls and furniture go once the room of the next stop stands. */
const LEAVE = { from: 0.54, to: 0.6 } as const;

const ramp = (from: number, to: number, value: number): number => {
  const share = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return share * share * (3 - 2 * share);
};

/** From above one sees the sunny side of the leaves; their light was measured from the lake. Both after the stills. */
const sunlit = (name: string): Tint => {
  if (name.startsWith('leaves-leaves')) return [1.3, 1.25, 1.1];
  return name.startsWith('leaves-plants') ? [1.05, 1, 1.1] : [2.45, 2.15, 1.6];
};

export const load: LoadLevel = async (context) => {
  const still = makeMotion();
  const standing = { ...still, there: { value: 1 }, sink: { value: EVERYWHERE }, base: { value: FLOOR - originOf('storey').y }, origin: { value: originOf('storey') } };
  // What grew on the terraces above has left with them.
  const bare = { ...still, lift: { value: 1 } };
  const [own, shared] = await Promise.all([
    json<Scales>(context, 'storey/scales.json'),
    json<Scales>(context, 'building/scales.json'),
  ]);
  const time = { value: 0 };
  const origin = originOf('storey');
  const [house, garden, sky, water] = await Promise.all([
    dress(context, 'house.glb', 'storey', { ...own, mirror: shared.mirror ?? 1 }, standing, { mirror: 'building' }),
    // The same garden; only the ground is lit anew, by the short shadow of the open house.
    dress(context, 'garden.glb', 'building', { ...shared, ground: own.ground ?? 1 }, bare, { ground: 'storey' }, undefined, sunlit),
    backdrop(context, 'storey', own.sky ?? 1),
    lake(context, shared.reflection ?? 1, still, time),
  ]);
  const leave = leaving(house, PLANE - origin.y);
  const facts = new Facts(context, 'storey/facts.json');
  const lines = dimensions(PLANE, origin);
  const { root } = sky;
  for (const part of [house.group, garden.group, water.mesh]) {
    part.position.copy(origin).negate();
    root.add(part);
  }
  root.add(lines.object);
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
      still.whole.value = mode === 'render' ? 0 : 1;
      leave(1 - ramp(LEAVE.from, LEAVE.to, t));
      lines.show(ramp(-0.2, -0.04, t) * (1 - ramp(0.12, 0.34, t)), mode === 'drawing');
    },
    dispose() {
      for (const part of [house, garden]) disposeHouse(part);
      lines.dispose();
      water.dispose();
      sky.dispose();
    },
  };
};
