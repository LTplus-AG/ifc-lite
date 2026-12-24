/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Stop 2: the building on its lawn by the lake, a summer afternoon. Towards stop 3 everything above the section plane lifts away. */
import { ramp } from '../../composer.js';
import type { LoadLevel } from '../../contract.js';
import { houseLife } from '../../life/house.js';
import { backdrop } from './backdrop.js';
import { lake } from './lake.js';
import { disposeHouse, dress, Facts, json, originOf, sunlit, type Scales } from './house.js';
import { EVERYWHERE, makeMotion } from './materials.js';
import { heightAt, redSlab, spreadAt } from './rise.js';

/** The lift, in this level's t. It is over before the storey level opens over this one (its `fade.in`). */
export const LIFT = { from: 0.1, to: 0.7 } as const;
export const EXPOSURE = 1.8661;

export const load: LoadLevel = async (context) => {
  const motion = makeMotion();
  const scales = await json<Scales>(context, 'building/scales.json');
  const time = { value: 0 };
  const ring = { value: EVERYWHERE };
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const origin = originOf('building');
  motion.origin.value.copy(origin);
  const [house, garden, sky, water] = await Promise.all([
    dress(context, 'house.glb', 'building', scales, motion),
    dress(context, 'garden.glb', 'building', scales, motion, {}, ring, sunlit),
    backdrop(context, 'building', scales.sky ?? 1),
    lake(context, scales.reflection ?? 1, motion, time, ring),
  ]);
  const facts = new Facts(context, 'building/facts.json');
  const { root } = sky;
  const red = redSlab(origin);
  for (const part of [house.group, garden.group, water.mesh]) {
    part.position.copy(origin).negate();
    root.add(part);
  }
  root.add(red.mesh);
  root.updateMatrixWorld(true);
  /** Storeys that do not stand yet have no name either. */
  let finished = true;

  return {
    root,
    life: await houseLife(context, 'building'),
    look: { exposure: EXPOSURE, background: sky.colour, occlusion: 0, ink: 'light' },
    // Open from the start, because until SPREAD this level holds nothing but the rising house. The alpha of the
    // surroundings then lets the city through, which leaves over the same stretch (levels/city).
    fade: { in: [-0.66, -0.64], out: [0.74, 0.92], veil: true },
    pickables: house.pickables,
    describe: (object, face) => (finished ? facts.describe(object, face) : null),
    update({ t, mode, time: now }) {
      time.value = now;
      motion.whole.value = mode === 'render' ? 0 : 1;
      const height = heightAt(t, calm.matches);
      finished = height === Infinity;
      motion.cut.value = finished ? EVERYWHERE : height - origin.y;
      house.group.visible = height > 0;
      red.lay(height);
      ring.value = spreadAt(t);
      garden.group.visible = water.mesh.visible = ring.value > 0;
      motion.lift.value = Math.min(1, Math.max(0, (t - LIFT.from) / (LIFT.to - LIFT.from)));
      const open = ramp(0.3, 0.72, t);
      motion.indoors.value.x = open;
      motion.above.value = open;
    },
    dispose() {
      disposeHouse(house);
      disposeHouse(garden);
      water.dispose();
      sky.dispose();
      red.dispose();
    },
  };
};
