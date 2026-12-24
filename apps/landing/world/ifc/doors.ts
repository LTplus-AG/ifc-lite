/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Interior doors with their frames, and the openings they fill. */
import { CORE } from './grid.ts';
import type { Level } from './grid.ts';
import type { Element, Model, Opening } from './model.ts';
import { box } from './shapes.ts';
import type { Solid } from './shapes.ts';
import { STYLES } from './styles.ts';

export interface Doorway {
  name: string;
  kind: 'leaf' | 'glazed' | 'lift';
  /** Direction the wall runs in, the opening along it, and the wall's two faces across it. */
  along: 'x' | 'y';
  from: number;
  to: number;
  face: readonly [number, number];
  height: number;
}

export const DOOR_HEIGHT = 2.2;
const { x0, x1, wall, stair } = CORE;

/** Doorways in the core walls, by wall. */
export const DOORWAYS = {
  south: [
    { name: 'Door stairs', kind: 'glazed', along: 'x', from: x0 + 0.4, to: x0 + 1.4, face: [0, wall], height: DOOR_HEIGHT },
    { name: 'Door lift lobby', kind: 'glazed', along: 'x', from: stair + 0.3, to: stair + 1.5, face: [0, wall], height: DOOR_HEIGHT },
  ],
  'lift front': [{ name: 'Lift door', kind: 'lift', along: 'x', from: stair + 0.45, to: stair + 1.45, face: [wall + 1, wall + 1.2], height: 2.15 }],
  'room west': [{ name: 'Door corner room', kind: 'leaf', along: 'y', from: -1.4, to: -0.4, face: [x1 - wall, x1], height: DOOR_HEIGHT }],
} as const satisfies Record<string, readonly Doorway[]>;

/** Door in an opening `w` wide and `h` high through a wall `t` thick; x along the wall, y through it. */
function leaf(w: number, h: number, t: number, glazed: boolean): Solid[] {
  const f = 0.045;
  const s = STYLES.bronze;
  const gap = 0.004;
  const solids: Solid[] = [
    box([0, -0.008, 0], [f, t + 0.008, h], s), box([w - f, -0.008, 0], [w, t + 0.008, h], s), box([f, -0.008, h - f], [w - f, t + 0.008, h], s),
  ];
  const [a, b, c, d] = [f + gap, w - f - gap, 0.006, h - f - gap];
  if (glazed) {
    const r = 0.09;
    solids.push(
      box([a, 0.02, c], [a + r, 0.07, d], s), box([b - r, 0.02, c], [b, 0.07, d], s),
      box([a + r, 0.02, c], [b - r, 0.07, c + r], s), box([a + r, 0.02, d - r], [b - r, 0.07, d], s),
      box([a + r, 0.04, c + r], [b - r, 0.05, d - r], STYLES.glass),
    );
  } else {
    solids.push(box([a, 0.02, c], [b, 0.065, d], STYLES.oak));
  }
  // Lever handles on both sides, on a slim plate.
  for (const [y0, y1] of [[-0.04, 0.02], [glazed ? 0.07 : 0.065, glazed ? 0.13 : 0.125]] as const) {
    const outer = y0 < 0 ? y0 : y1 - 0.014;
    const x = b - 0.055;
    solids.push(
      box([x - 0.02, y0 < 0 ? 0.016 : y0, 0.95], [x + 0.02, y0 < 0 ? 0.02 : y0 + 0.004, 1.13], STYLES.aluminium),
      box([x - 0.008, y0 < 0 ? y0 : y0 + 0.004, 1.05], [x + 0.008, y0 < 0 ? 0.016 : y1, 1.066], STYLES.aluminium),
      box([x - 0.13, outer, 1.05], [x - 0.008, outer + 0.014, 1.066], STYLES.aluminium),
    );
  }
  return solids;
}

function liftDoor(w: number, h: number, t: number): Solid[] {
  const f = 0.06;
  const s = STYLES.aluminium;
  return [
    box([0, -0.006, 0], [f, t, h], s), box([w - f, -0.006, 0], [w, t, h], s), box([f, -0.006, h - f], [w - f, t, h], s),
    box([f, 0.09, 0.008], [w / 2 - 0.002, 0.12, h - f], s), box([w / 2 + 0.002, 0.09, 0.008], [w - f, 0.12, h - f], s),
    box([f, 0, 0], [w - f, t, 0.006], s),
    box([w + 0.12, -0.012, 1.0], [w + 0.2, 0, 1.22], s), box([w + 0.148, -0.016, 1.09], [w + 0.172, -0.012, 1.114], STYLES.lamp),
  ];
}

function addDoor(model: Model, level: Level, door: Doorway): Element {
  const [w, t] = [door.to - door.from, door.face[1] - door.face[0]];
  const glazed = door.kind === 'glazed';
  const lift = door.kind === 'lift';
  return model.add({
    type: 'IfcDoor', name: `${level.name} ${door.name}`, storey: level.name, discipline: 'architecture', predefined: 'DOOR',
    objectType: lift ? 'Lift landing door, two leaves' : glazed ? 'Glazed fire door in aluminium' : 'Oak door in aluminium frame',
    at: door.along === 'x' ? [door.from, door.face[0], level.elevation] : [door.face[1], door.from, level.elevation],
    ...(door.along === 'y' && { x: [0, 1, 0] as const }),
    shape: `door ${door.kind} ${w.toFixed(3)} ${door.height} ${t.toFixed(3)}`,
    solids: lift ? liftDoor(w, door.height, t) : leaf(w, door.height, t, glazed),
    attributes: { OverallHeight: door.height, OverallWidth: w },
    psets: { Pset_DoorCommon: {
      Reference: lift ? 'TA 100' : glazed ? 'TI 30' : 'TI 10', IsExternal: false, FireRating: lift ? 'E 60' : glazed ? 'EI 30' : 'EI 15',
      SmokeStop: glazed, HandicapAccessible: true, SelfClosing: glazed,
    } },
    quantities: { Qto_DoorBaseQuantities: {
      Width: { value: w, kind: 'IfcQuantityLength' }, Height: { value: door.height, kind: 'IfcQuantityLength' }, Area: { value: w * door.height, kind: 'IfcQuantityArea' },
    } },
    material: lift ? 'Stainless steel 1.4301' : glazed ? 'Aluminium EN AW-6060 anodised' : 'Oak, solid',
    code: 'G 1|Partition walls, doors, gates',
  });
}

/** Creates the doors and gives the holes they need, in building plan coordinates and heights above the storey. */
export function doorOpenings(model: Model, level: Level, doors: readonly Doorway[]): Opening[] {
  return doors.map((door) => {
    const [a, b] = [door.face[0] - 0.05, door.face[1] + 0.05];
    return {
      min: door.along === 'x' ? [door.from, a, -0.05] : [a, door.from, -0.05],
      max: door.along === 'x' ? [door.to, b, door.height] : [b, door.to, door.height],
      filling: addDoor(model, level, door),
    };
  });
}

