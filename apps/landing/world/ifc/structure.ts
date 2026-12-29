/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Concrete: slabs with a chamfered, drip-nosed edge, outboard piers, core walls, columns, the roof slab. */
import { ANCHORS, BAY, CLEAR, CORE, LEVELS, NORTH, ROOF, ROOF_ELEVATION, SLAB, SOUTH, WEST } from './grid.ts';
import type { Level } from './grid.ts';
import type { Model, PropertySets, Quantities } from './model.ts';
import { box, rectangle, rim } from './shapes.ts';
import type { Solid } from './shapes.ts';
import type { Vec2 } from './step.ts';
import { DOORWAYS, doorOpenings } from './doors.ts';
import type { Doorway } from './doors.ts';
import { STYLES } from './styles.ts';

/** Width of the edge strip that carries the chamfer and the drip. */
const EDGE = 0.4;

/** Edge section, (inward, height below the top), counter-clockwise: chamfers, drip nose and groove. */
const edgeSection = (t: number): Vec2[] => [
  [EDGE, -t], [EDGE, 0], [0.012, 0], [0, -0.012], [0, -t - 0.02], [0.006, -t - 0.026], [0.05, -t - 0.026],
  [0.056, -t - 0.02], [0.056, -t + 0.012], [0.076, -t + 0.012], [0.076, -t],
].map(([x, z]) => [x, z] as const).reverse();

function slabSolids(x1: number, thickness: number, holes: readonly (readonly Vec2[])[]): Solid[] {
  return [
    {
      kind: 'extrude', depth: thickness, at: [0, 0, -thickness], style: STYLES.concrete,
      profile: { kind: 'poly', outer: rectangle(WEST + EDGE, SOUTH + EDGE, x1 - EDGE, NORTH - EDGE), holes },
    },
    rim([WEST, SOUTH], [x1, NORTH], edgeSection(thickness), STYLES.concrete),
  ];
}

const stairHole = rectangle(CORE.x0 + CORE.wall, CORE.y0 + 1.3, CORE.stair - CORE.wall, CORE.y1 - CORE.wall);
const liftHole = rectangle(CORE.stair, CORE.y0 + CORE.wall + 1.2, CORE.lift - CORE.wall, CORE.y1 - CORE.wall - 1.2);
const riserHole = rectangle(CORE.lift, CORE.y0 + CORE.wall, CORE.x1 - CORE.wall, CORE.y0 + 2.2);

export interface SlabRevision { storey: string; withoutFireRating: boolean }

function slab(model: Model, level: Level, revision?: SlabRevision): void {
  const ground = level.index === 0;
  const holes = ground ? [] : [stairHole, liftHole, riserHole];
  const holeArea = holes.reduce((sum, [a, , c]) => sum + (c[0] - a[0]) * (c[1] - a[1]), 0);
  const area = (level.slabEast - WEST) * (NORTH - SOUTH) - holeArea;
  const common: PropertySets[string] = {
    Reference: ground ? 'BP 300' : 'DE 300', FireRating: ground ? 'REI 90' : 'REI 60', LoadBearing: true, IsExternal: ground,
    ThermalTransmittance: { value: ground ? 0.17 : 0.45, type: 'IfcThermalTransmittanceMeasure' }, Combustible: false,
  };
  if (revision && revision.storey === level.name && revision.withoutFireRating) delete common.FireRating;
  model.add({
    type: 'IfcSlab', name: `${level.name} Slab`, storey: level.name, discipline: 'structure',
    predefined: ground ? 'BASESLAB' : 'FLOOR', objectType: 'In-situ concrete slab 300 mm', tag: `DE-${level.index}`,
    at: [0, 0, level.elevation], solids: slabSolids(level.slabEast, SLAB, holes),
    psets: {
      Pset_SlabCommon: common,
      Pset_ConcreteElementGeneral: { StrengthClass: 'C30/37', ExposureClass: 'XC4 XF1', ReinforcementStrengthClass: 'B500B' },
    },
    quantities: {
      Qto_SlabBaseQuantities: {
        Width: { value: SLAB, kind: 'IfcQuantityLength' }, GrossArea: { value: area + holeArea, kind: 'IfcQuantityArea' },
        NetArea: { value: area, kind: 'IfcQuantityArea' }, NetVolume: { value: area * SLAB, kind: 'IfcQuantityVolume' },
      },
    },
    material: 'Concrete C30/37', code: ground ? 'C 1|Base slab, foundation' : 'C 4|Floor construction, roof construction',
  });
}

/** Pier positions along a long side; the last one steps back with the storey. */
function pierLines(level: Level): number[] {
  const inset = 0.2;
  const xs = [WEST + inset];
  for (let x = WEST + BAY; x < level.east - 0.1; x += BAY) xs.push(x);
  xs.push(level.east - inset);
  return xs;
}

function piers(model: Model, level: Level): void {
  const [w, d] = [0.24, 0.36];
  const quantities: Quantities = {
    Qto_ColumnBaseQuantities: {
      Length: { value: CLEAR, kind: 'IfcQuantityLength' }, CrossSectionArea: { value: w * d, kind: 'IfcQuantityArea' },
      NetVolume: { value: w * d * CLEAR, kind: 'IfcQuantityVolume' },
    },
  };
  for (const [side, y] of [['S', SOUTH + 0.06 + d / 2], ['N', NORTH - 0.06 - d / 2]] as const) {
    pierLines(level).forEach((x, i) => {
      const c = 0.012;
      const outline: Vec2[] = [
        [-w / 2 + c, -d / 2], [w / 2 - c, -d / 2], [w / 2, -d / 2 + c], [w / 2, d / 2 - c],
        [w / 2 - c, d / 2], [-w / 2 + c, d / 2], [-w / 2, d / 2 - c], [-w / 2, -d / 2 + c],
      ];
      model.add({
        type: 'IfcColumn', name: `${level.name} Pier ${side}${i + 1}`, storey: level.name, discipline: 'structure',
        predefined: 'COLUMN', objectType: 'Precast concrete pier 240 x 360', tag: `ST-${level.index}${side}${i + 1}`,
        at: [x, y, level.elevation],
        solids: [{ kind: 'extrude', profile: { kind: 'poly', outer: outline }, depth: CLEAR, at: [0, 0, 0], style: STYLES.precast }],
        psets: { Pset_ColumnCommon: { Reference: 'ST 240x360', FireRating: 'R 60', LoadBearing: true, IsExternal: true } },
        quantities, material: 'Concrete C50/60 precast', code: 'C 3|Column construction',
      });
    });
  }
}

function coreWalls(model: Model, level: Level): void {
  const { x0, x1, y0, y1, wall, stair, lift } = CORE;
  const plan: { name: string; min: Vec2; max: Vec2; length: number; doors: readonly Doorway[] }[] = [
    { name: 'west', min: [x0, y0 + wall], max: [x0 + wall, y1 - wall], length: y1 - y0 - 2 * wall, doors: [] },
    { name: 'east', min: [x1 - wall, y0 + wall], max: [x1, y1 - wall], length: y1 - y0 - 2 * wall, doors: [] },
    { name: 'north', min: [x0, y1 - wall], max: [x1, y1], length: x1 - x0, doors: [] },
    { name: 'stair', min: [stair - wall, y0 + wall], max: [stair, y1 - wall], length: y1 - y0 - 2 * wall, doors: [] },
    { name: 'shaft', min: [lift - wall, y0 + wall], max: [lift, y1 - wall], length: y1 - y0 - 2 * wall, doors: [] },
    { name: 'lift front', min: [stair, y0 + wall + 1], max: [lift - wall, y0 + wall + 1.2], length: lift - wall - stair, doors: DOORWAYS['lift front'] },
    { name: 'south', min: [x0, y0], max: [x1, y0 + wall], length: x1 - x0, doors: DOORWAYS.south },
    { name: 'room west', min: [x1 - wall, SOUTH + 1.5], max: [x1, y0], length: 5, doors: DOORWAYS['room west'] },
  ];
  for (const { name, min, max, length, doors } of plan) {
    model.add({
      type: 'IfcWall', name: `${level.name} Core wall ${name}`, storey: level.name, discipline: 'structure',
      predefined: 'SHEAR', objectType: 'In-situ concrete wall 200 mm', at: [0, 0, level.elevation],
      solids: [box([...min, 0], [...max, CLEAR], STYLES.concreteCore)],
      ...(doors.length > 0 && { openings: doorOpenings(model, level, doors) }),
      psets: {
        Pset_WallCommon: {
          Reference: 'WA 200', FireRating: 'REI 90', LoadBearing: true, IsExternal: false,
          AcousticRating: 'Rw 58 dB', ExtendToStructure: true, Combustible: false,
        },
      },
      quantities: {
        Qto_WallBaseQuantities: {
          Length: { value: length, kind: 'IfcQuantityLength' }, Width: { value: wall, kind: 'IfcQuantityLength' },
          Height: { value: CLEAR, kind: 'IfcQuantityLength' }, GrossSideArea: { value: length * CLEAR, kind: 'IfcQuantityArea' },
        },
      },
      material: 'Concrete C30/37', code: 'C 2|Wall construction',
    });
  }
}

function columns(model: Model, level: Level): void {
  const places: [string, number, number][] = [
    ['W1', -9.75, -3.25], ['W2', -9.75, 3.25], ['M1', -6.5, -3.25], ['M2', -6.5, 3.25],
  ];
  // OG2 carries the setback in steel, OG3 stands on it: see node.ts.
  if (level.index < 2) places.push(['E1', 9.75, -3.25], ['E2', 9.75, 3.25], ['C1', 6.5, 3.25]);
  for (const [name, x, y] of places) {
    model.add({
      type: 'IfcColumn', name: `${level.name} Column ${name}`, storey: level.name, discipline: 'structure', predefined: 'COLUMN',
      objectType: 'Concrete column dia. 300', at: [x, y, level.elevation],
      solids: [{ kind: 'extrude', profile: { kind: 'circle', r: 0.15 }, depth: CLEAR, at: [0, 0, 0], style: STYLES.precast }],
      psets: { Pset_ColumnCommon: { Reference: 'ST 300', FireRating: 'R 60', LoadBearing: true, IsExternal: false } },
      material: 'Concrete C50/60 precast', code: 'C 3|Column construction',
    });
  }
}

function roof(model: Model): void {
  const east = LEVELS[LEVELS.length - 1].east;
  const solids: Solid[] = [
    ...slabSolids(east, SLAB, [riserHole]),
    rim([WEST + 0.03, SOUTH + 0.03], [east - 0.03, NORTH - 0.03], [[0, 0], [0.18, 0], [0.18, 0.4], [0, 0.4]], STYLES.concrete),
  ];
  const area = (east - WEST) * (NORTH - SOUTH);
  model.add({
    type: 'IfcSlab', name: 'Roof Slab', storey: ROOF, discipline: 'structure', predefined: 'ROOF',
    objectType: 'In-situ concrete roof slab 300 mm with parapet', at: [0, 0, ROOF_ELEVATION], solids,
    psets: {
      Pset_SlabCommon: {
        Reference: 'DA 300', FireRating: 'REI 60', LoadBearing: true, IsExternal: true,
        ThermalTransmittance: { value: 0.14, type: 'IfcThermalTransmittanceMeasure' }, Combustible: false,
      },
    },
    quantities: { Qto_SlabBaseQuantities: {
      Width: { value: SLAB, kind: 'IfcQuantityLength' }, GrossArea: { value: area, kind: 'IfcQuantityArea' },
      GrossVolume: { value: area * SLAB, kind: 'IfcQuantityVolume' },
    } },
    material: 'Concrete C30/37', code: 'C 4|Floor construction, roof construction',
  });
}

export function structure(model: Model, revision?: SlabRevision): void {
  if (Math.abs(ANCHORS.room.ceiling - ANCHORS.room.floor - CLEAR) > 1e-6) throw new Error('The room anchor does not fit the storey height');
  for (const level of LEVELS) {
    slab(model, level, revision);
    piers(model, level);
    coreWalls(model, level);
    columns(model, level);
  }
  roof(model);
}
