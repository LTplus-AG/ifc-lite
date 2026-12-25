/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Interior: partitions, stairs, the lift car, luminaires, blinds, curtains and a few pieces of furniture. */
import { CLEAR, CORE, CORRIDOR, LEVELS } from './grid.ts';
import type { Level } from './grid.ts';
import { DOOR_HEIGHT, doorOpenings } from './doors.ts';
import type { Doorway } from './doors.ts';
import type { Model } from './model.ts';
import { bar, box, rod } from './shapes.ts';
import type { Solid } from './shapes.ts';
import { PARTITION } from './spaces.ts';
import type { Vec2, Vec3 } from './step.ts';
import { STYLES } from './styles.ts';

const SPLIT = -7.8;

function partitions(model: Model, level: Level): void {
  const { x0, x1, y0, y1 } = level.inner;
  const w = PARTITION;
  const door = (name: string, along: 'x' | 'y', from: number, face: number, kind: Doorway['kind'] = 'leaf'): Doorway =>
    ({ name: `Door ${name}`, kind, along, from, to: from + 0.95, face: [face, face + w], height: DOOR_HEIGHT });
  const walls: { name: string; min: Vec2; max: Vec2; doors: Doorway[] }[] = [
    { name: 'corner room north', min: [CORE.x1, 0], max: [x1, w], doors: [door('north-east', 'x', CORE.x1 + 0.35, 0)] },
    { name: 'corridor south', min: [SPLIT + w, CORRIDOR.y0], max: [CORE.x1 - CORE.wall, CORRIDOR.y0 + w],
      doors: [door('south 1', 'x', -6.2, CORRIDOR.y0, 'glazed'), door('south 2', 'x', 0.6, CORRIDOR.y0, 'glazed')] },
    { name: 'corridor north', min: [SPLIT + w, 0], max: [CORE.x0, w], doors: [door('north', 'x', -5.4, 0)] },
    { name: 'west', min: [SPLIT, y0], max: [SPLIT + w, y1], doors: [door('south-west', 'y', -1.25, SPLIT), door('north-west', 'y', 0.4, SPLIT)] },
    { name: 'far west', min: [x0, 0], max: [SPLIT, w], doors: [] },
  ];
  for (const { name, min, max, doors } of walls) {
    const length = Math.max(max[0] - min[0], max[1] - min[1]);
    model.add({
      type: 'IfcWall', name: `${level.name} Partition ${name}`, storey: level.name, discipline: 'architecture', predefined: 'PARTITIONING',
      objectType: 'Stud partition 125 mm, double boarded', at: [0, 0, level.elevation],
      solids: [box([...min, 0], [...max, CLEAR], STYLES.plaster)],
      ...(doors.length > 0 && { openings: doorOpenings(model, level, doors) }),
      psets: { Pset_WallCommon: { Reference: 'TW 125', FireRating: 'EI 30', LoadBearing: false, IsExternal: false, AcousticRating: 'Rw 52 dB', Combustible: false } },
      quantities: { Qto_WallBaseQuantities: {
        Length: { value: length, kind: 'IfcQuantityLength' }, Width: { value: w, kind: 'IfcQuantityLength' }, Height: { value: CLEAR, kind: 'IfcQuantityLength' },
        GrossSideArea: { value: length * CLEAR, kind: 'IfcQuantityArea' },
      } },
      material: 'Gypsum board on steel studs', code: 'G 1|Partition walls, doors, gates',
    });
  }
}

const RISERS = 20;
const RISER = 0.17;
const GOING = 0.26;

/** One flight rising along +y from the origin: sawtooth top, sloping soffit. */
function flight(width: number): Solid[] {
  const n = RISERS / 2;
  const top: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    top.push([i * GOING, (i + 1) * RISER]);
    if (i < n - 1) top.push([(i + 1) * GOING, (i + 1) * RISER]);
  }
  const run = (n - 1) * GOING;
  // Profile (y, z) extruded along x.
  const outline: Vec2[] = [[0, 0], [0.28, 0], [run, (n - 1) * RISER - 0.1], [run, n * RISER], ...top.reverse().slice(1)];
  return [{ kind: 'extrude', profile: { kind: 'poly', outer: outline }, depth: width, at: [0, 0, 0], axis: [1, 0, 0], x: [0, 1, 0], style: STYLES.precast }];
}

function stairs(model: Model, level: Level): void {
  const [x0, x1, y0, y1] = [CORE.x0 + CORE.wall, CORE.stair - CORE.wall, 1.3, CORE.y1 - CORE.wall];
  const width = 1.5;
  const run = (RISERS / 2 - 1) * GOING;
  const half = (RISERS / 2) * RISER;
  const z = level.elevation;
  const base = { storey: level.name, code: 'C 4|Floor construction, roof construction' } as const;
  const stair = model.add({
    ...base, type: 'IfcStair', name: `${level.name} Stair`, discipline: 'structure', predefined: 'HALF_TURN_STAIR', objectType: 'Precast stair, 20 risers', solids: [],
    at: [0, 0, z],
    psets: { Pset_StairCommon: {
      Reference: 'TR 150', FireRating: 'R 60', NumberOfRiser: { value: RISERS, type: 'IfcCountMeasure' }, NumberOfTreads: { value: RISERS - 2, type: 'IfcCountMeasure' },
      RiserHeight: { value: RISER, type: 'IfcPositiveLengthMeasure' }, TreadLength: { value: GOING, type: 'IfcPositiveLengthMeasure' }, IsExternal: false,
    } },
  });
  const flights: [string, Vec3, Vec3][] = [['1', [x0, y0, z], [1, 0, 0]], ['2', [x1, y0 + run, z + half], [-1, 0, 0]]];
  for (const [n, at, x] of flights) {
    model.add({
      ...base, type: 'IfcStairFlight', name: `${level.name} Stair flight ${n}`, discipline: 'structure', parent: stair, predefined: 'STRAIGHT', shape: 'stair flight',
      objectType: 'Precast flight, 10 risers', at, x, solids: flight(width),
      attributes: { NumberOfRisers: RISERS / 2, NumberOfTreads: RISERS / 2 - 1, RiserHeight: RISER, TreadLength: GOING }, material: 'Concrete C50/60 precast',
    });
    const s = STYLES.railing;
    const slope = RISER / GOING;
    const solids: Solid[] = [bar([width + 0.03, 0, 1.05], [width + 0.03, run, 1.05 + run * slope], { kind: 'rect', x: 0.04, y: 0.012 }, s)];
    for (let i = 0; i * 0.11 < run; i++) {
      const y = 0.02 + i * 0.11;
      solids.push(box([width + 0.018, y, y * slope + 0.02], [width + 0.042, y + 0.008, y * slope + 1.046], s));
    }
    model.add({
      ...base, type: 'IfcRailing', name: `${level.name} Stair railing ${n}`, discipline: 'architecture', parent: stair, predefined: 'HANDRAIL', shape: 'stair railing',
      objectType: 'Flat bar stair railing', at, x, solids, material: 'Steel S235 powder coated',
    });
  }
  model.add({
    ...base, type: 'IfcSlab', name: `${level.name} Stair landing`, discipline: 'structure', parent: stair, predefined: 'LANDING', objectType: 'Precast landing 200 mm',
    at: [0, 0, z], solids: [box([x0, y0 + run, half - 0.2], [x1, y1, half], STYLES.precast)],
    psets: { Pset_SlabCommon: { Reference: 'PO 200', FireRating: 'REI 60', LoadBearing: true, IsExternal: false } }, material: 'Concrete C50/60 precast',
  });
}

function liftCar(model: Model): void {
  const [x0, x1, y0, y1] = [CORE.stair + 0.2, CORE.lift - CORE.wall - 0.2, CORE.wall + 1.27, CORE.y1 - CORE.wall - 1.4];
  const s = STYLES.aluminium;
  const h = 2.35;
  model.add({
    type: 'IfcTransportElement', name: 'OG1 Lift car', storey: 'OG1', discipline: 'services', predefined: 'ELEVATOR', objectType: 'Passenger lift, 8 persons, 630 kg',
    at: [0, 0, LEVELS[1].elevation], attributes: {},
    solids: [
      box([x0, y0, -0.06], [x1, y1, 0], STYLES.gasket), box([x0, y0, h], [x1, y1, h + 0.05], s), box([x0, y0, 0], [x0 + 0.03, y1, h], s),
      box([x1 - 0.03, y0, 0], [x1, y1, h], s), box([x0 + 0.03, y1 - 0.03, 0], [x1 - 0.03, y1, h], s), box([x0 + 0.2, y0 + 0.2, h - 0.02], [x1 - 0.2, y1 - 0.2, h], STYLES.lamp),
    ],
    psets: { Pset_TransportElementElevator: { FireFightingLift: false, ClearWidth: { value: x1 - x0 - 0.06, type: 'IfcPositiveLengthMeasure' } } },
    material: 'Stainless steel 1.4301', code: 'D 9|Conveying systems',
  });
}

/** A hanging curtain: a wave profile, extruded over its height. */
function curtain(width: number, height: number): Solid[] {
  const n = Math.round(width / 0.028);
  const wave = (i: number): Vec2 => [(width * i) / n, 0.05 * Math.sin((i * Math.PI) / 2.5) + 0.012 * Math.sin(i * 0.9)];
  const front = Array.from({ length: n + 1 }, (_, i) => wave(i));
  const back = front.map(([x, y]): Vec2 => [x, y + 0.004]).reverse();
  return [
    { kind: 'extrude', profile: { kind: 'poly', outer: [...front, ...back] }, depth: height, at: [0, 0, 0.02], style: STYLES.linen },
    box([-0.05, -0.012, height + 0.03], [width + 0.05, 0.012, height + 0.05], STYLES.bronze),
  ];
}

function textiles(model: Model, level: Level): void {
  const { x0, x1, y0, y1 } = level.inner;
  const height = CLEAR - 0.06;
  const spots: [Vec3, Vec3, number][] = [[[x0 + 0.2, y0 + 0.16, 0], [1, 0, 0], 0.9], [[-3.05, y0 + 0.16, 0], [1, 0, 0], 1.3], [[x0 + 0.4, y1 - 0.16, 0], [1, 0, 0], 1.3]];
  if (level.name !== 'OG2') spots.push([[x1 - 1.35, y0 + 0.16, 0], [1, 0, 0], 1.1], [[x1 - 0.16, 1.2, 0], [0, 1, 0], 1.3]);
  spots.forEach(([at, x, width], i) => {
    if ((i + level.index) % 4 === 3) return;
    model.add({
      type: 'IfcFurnishingElement', name: `${level.name} Curtain ${i + 1}`, storey: level.name, discipline: 'architecture', objectType: 'Linen curtain on ceiling track',
      at: [at[0], at[1], level.elevation], x, shape: `curtain ${width}`, solids: curtain(width, height), material: 'Linen', code: 'J 1|Furniture',
    });
  });
}

/** Exterior screens: a cassette under the slab edge, cloth, bottom bar and two guide cables. */
function screens(model: Model, level: Level): void {
  const { x1, y0, y1 } = level.inner;
  const drops = [0.75, 0, 1.45, 0.35, 0, 2.2, 0, 1.1, 0.5, 0];
  const place = (id: string, at: Vec3, x: Vec3, width: number, drop: number): void => {
    const top = CLEAR - 0.13;
    const solids: Solid[] = [box([0, -0.05, top], [width, 0.05, CLEAR], STYLES.bronze)];
    for (const u of [0.03, width - 0.03]) solids.push(rod([u, 0, 0], top, 0.002, STYLES.galvanised));
    if (drop > 0) solids.push(box([0.045, -0.001, top - drop], [width - 0.045, 0.001, top], STYLES.screen), box([0.04, -0.012, top - drop - 0.03], [width - 0.04, 0.012, top - drop], STYLES.bronze));
    model.add({
      type: 'IfcShadingDevice', name: `${level.name} Screen ${id}`, storey: level.name, discipline: 'architecture', predefined: 'AWNING', objectType: 'Vertical fabric screen, cable guided',
      at: [at[0], at[1], level.elevation], x, shape: `screen ${width.toFixed(3)} ${drop}`, solids,
      psets: { Pset_ShadingDeviceCommon: { Reference: 'SO 01', ShadingDeviceType: 'Fabric screen', IsExternal: true, MechanicalOperated: true } },
      material: 'Glass fibre fabric', code: 'E 3|Elements in exterior walls',
    });
  };
  for (let i = 0; i < 7; i++) {
    const x = -9.75 + i * 3.25;
    if (x + 3.25 > x1 + 0.5) break;
    place(`S${i + 1}`, [x + 0.14, y0 - 0.3, 0], [1, 0, 0], 2.97, drops[(i * 3 + level.index * 7) % drops.length]);
  }
  for (const [i, y] of [y0 + 1.75, 0].entries()) if (y + 3 < y1) place(`E${i + 1}`, [x1 + 0.3, y + 0.14, 0], [0, 1, 0], 2.97, drops[(i * 5 + level.index * 3 + 1) % drops.length]);
}

export function interior(model: Model): void {
  for (const level of LEVELS) {
    partitions(model, level);
    if (level.index < LEVELS.length - 1) stairs(model, level);
    textiles(model, level);
    if (level.index > 0) screens(model, level);
  }
  liftCar(model);
}
