/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Stop 4, `IfcSpace`: the corner room on OG2, eye level, looking south-east past the steel to the lake.
 * Built from the IFC file by world/blender/space*.py; the light is path-traced and baked for the rest pose.
 */
import { Box3, Color, Group, Mesh, Vector3 } from 'three';
import anchors from '../../../../world/anchors.json';
import type { Level, LevelContext, LoadLevel } from '../../contract.js';
import { disposeBaked, loadBaked } from './bake.js';
import { followWires, NO_SECTION } from './baked.js';
import { loadFacts } from './facts.js';
import { dome, paneMaterial, type Opening } from './view.js';

/** IFC metres. The focus is the level's origin in journey.ts; the eye follows from the rest pose there. */
const FOCUS = [8.2, -3.4, 8.0] as const;
const EYE = [4.1295, -0.8567, 7.9581] as const;
/** Where the storey around is cut open, and a height above all that is in the room; in level units. */
const SECTION = anchors.building.section - FOCUS[2];
const FULL = 2.4;
const ROOM = { min: [3.25, -5, 6.8], max: [12.2, 0, 9.9] } as const;

/** The glazed walls in level units. Level z is IFC -y, so the east wall runs from z = -3.4 (north) to 1.6 (south). */
const EAST: Opening = { axis: 0, at: ROOM.max[0] - FOCUS[0], from: FOCUS[1] - 0, to: FOCUS[1] + 5, low: ROOM.min[2] - FOCUS[2], high: ROOM.max[2] - FOCUS[2] };
const SOUTH: Opening = { axis: 2, at: FOCUS[1] + 5, from: ROOM.min[0] - FOCUS[0], to: ROOM.max[0] - FOCUS[0], low: EAST.low, high: EAST.high };

/** In this level's t. The camera comes down to the height of the section at the end of it. */
const RISE = { from: -0.41, to: -0.3 } as const;

export const load: LoadLevel = async (context: LevelContext): Promise<Level> => {
  const [baked, view, around] = await Promise.all([
    loadBaked(context, {
      stop: 'space',
      focus: FOCUS,
      unit: 1,
      eye: EYE,
      probeAt: [7.6, -2.2, 8.0],
      box: ROOM,
      sheen: { floor: { roughness: 0.6, strength: 0.4 }, steel: { roughness: 0.5, strength: 0.8 } },
    }),
    context.texture('space/view.webp', 'data'),
    context.texture('space/around.webp', 'data'),
  ]);
  const facts = await loadFacts(context, baked.sheet.parts);
  const root = new Group();
  root.add(baked.group);
  if (!baked.sheet.around) throw new Error('space.json has no `around`');
  const outside = dome({ texture: view, ...baked.sheet.view }, { texture: around, ...baked.sheet.around }, EAST, SOUTH, 400);
  root.add(outside);
  const glass = baked.meshes.get('glass');
  if (glass) {
    glass.material = paneMaterial(baked.room);
    glass.renderOrder = 10;
    followWires(glass);
  }
  const pickables = [...baked.meshes.values()].filter((mesh) => mesh !== glass);
  return {
    root,
    look: {
      exposure: 2 ** 1.45,
      background: new Color(0.012, 0.012, 0.011),
      bloom: 0.12,
      occlusion: 0,
      ink: 'light',
    },
    // The storey shows the same room, cut open. This one takes over slowly, for only its light is another: it has a ceiling.
    fade: { in: [-0.66, -0.38], out: [0.55, 0.85], whole: true },
    // Room, facade and terrace, IFC x 3.26..13.1, y -6.6..-0.01, z 6.78..9.005. The storey's own walls stay in front of it
    // until they leave, and so do its red cut faces, which lie just above.
    replaces: new Box3(new Vector3(-4.94, -1.22, -3.39), new Vector3(4.9, SECTION - 0.005, 3.2)),
    pickables,
    describe: facts.describe,
    update({ t }) {
      // What the section cut off grows back once the walls around have left: tops of the windows, beam, ducts and ceiling.
      const share = Math.min(1, Math.max(0, (t - RISE.from) / (RISE.to - RISE.from)));
      baked.room.top.value = share < 1 ? SECTION + (FULL - SECTION) * share * share * (3 - 2 * share) : NO_SECTION;
    },
    dispose() {
      disposeBaked(baked);
      if (outside instanceof Mesh) {
        outside.geometry.dispose();
        for (const material of [outside.material].flat()) material.dispose();
      }
    },
  };
};
