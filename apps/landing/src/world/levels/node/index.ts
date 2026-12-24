/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stop 5, `IfcElementAssembly`: HEB 500 beam to HEB 360 column, end plate, eight M20 bolts, in raking light off the lake.
 * Sizes from the IFC file; light path-traced in the finished room by world/blender/node.py.
 */
import { Box3, Color, Group, Vector3 } from 'three';
import type { Level, LevelContext, LoadLevel } from '../../contract.js';
import { disposeBaked, loadBaked } from '../space/bake.js';
import { loadFacts } from '../space/facts.js';
import { backdrop } from './backdrop.js';

/** IFC metres; the focus is the level's origin in journey.ts. */
const FOCUS = [9.6, -3.25, 9.35] as const;
const EYE = [8.9316, -3.8518, 9.3814] as const;

export const load: LoadLevel = async (context: LevelContext): Promise<Level> => {
  const [baked, view] = await Promise.all([
    loadBaked(context, {
      stop: 'node',
      focus: FOCUS,
      unit: 0.1,
      eye: EYE,
      probeAt: [9.3, -3.62, 9.36],
      box: { min: [3.25, -5, 6.8], max: [12.2, 0, 9.9] },
      sheen: { steel: { roughness: 0.45, strength: 1 }, bolts: { roughness: 0.35, strength: 1.6 }, hero: { roughness: 0.35, strength: 1.6 } },
    }),
    context.texture('node/view.webp', 'data'),
  ]);
  const facts = await loadFacts(context, baked.sheet.parts);
  const root = new Group();
  root.add(baked.group);
  const behind = backdrop(view, baked.sheet.view.scale, baked.room.eye);
  root.add(behind);
  const hero = baked.meshes.get('hero');
  return {
    root,
    look: {
      exposure: 2 ** 1.1,
      background: new Color(0.02, 0.02, 0.019),
      bloom: 0.06,
      occlusion: 0,
      focus: { distance: 8.1, strength: 0.3 },
      ink: 'light',
    },
    fade: { in: [-0.6, -0.25], out: [0.6, 0.9] },
    // The room's own plainer steel yields to this one: IFC x 8.45..10.0, y -3.5..-3.0, z 8.2..9.95.
    replaces: new Box3(new Vector3(-11.5, -11.5, -2.5), new Vector3(4, 6, 2.5)),
    pickables: [...baked.meshes.values()],
    describe: facts.describe,
    update({ t }) {
      // The bolt stop draws its own head, washer and seal in far more detail.
      if (hero) hero.visible = t < 0.8;
      behind.visible = t > -0.55;
    },
    dispose() {
      disposeBaked(baked);
      behind.geometry.dispose();
      behind.material.dispose();
    },
  };
};
