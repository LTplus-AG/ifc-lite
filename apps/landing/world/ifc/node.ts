/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The steel in OG2 that carries the setback: OG3 steps back, so its column line lands on a transfer beam, and the beam
 * is bolted to a column on the grid. The south assembly holds the connection the page zooms into.
 */
import { ANCHORS, CLEAR, CORE, LEVELS } from './grid.ts';
import { boltHead, fillet, headCorner, hexNut, shank } from './fasteners.ts';
import type { Element, ElementSpec, Model } from './model.ts';
import { bar, box } from './shapes.ts';
import type { Profile, Solid } from './shapes.ts';
import type { Vec2, Vec3 } from './step.ts';
import { STYLES } from './styles.ts';

const HEB = {
  200: { kind: 'i', b: 0.2, h: 0.2, tw: 0.009, tf: 0.015, r: 0.018 },
  360: { kind: 'i', b: 0.3, h: 0.36, tw: 0.0125, tf: 0.0225, r: 0.027 },
  500: { kind: 'i', b: 0.3, h: 0.5, tw: 0.0145, tf: 0.028, r: 0.027 },
} as const satisfies Record<number, Profile>;

/** Connection faces along x: beam end = plate front, plate back = column flange, flange inside. */
const COLUMN_X = 9.75;
const FLANGE = COLUMN_X - HEB[360].h / 2;
const PLATE = 0.04075;
const FRONT = FLANGE - PLATE;
const FLANGE_BACK = FLANGE + HEB[360].tf;
const STUB_X = 8.45;
const WASHER = 0.003;
const NUT = 0.018;
const BOLT = { d: 0.02, length: 0.1, pitch: 0.0025 };
const code = 'C 3|Column construction';
const S355 = 'Steel S355J2';
const paint = STYLES.steelPaint;

function eight(at: Vec2, h: number): Solid {
  const w = h * 0.58;
  const s = h * 0.17;
  const c = h * 0.14;
  const [x, y] = at;
  const octagon = (x0: number, y0: number, x1: number, y1: number, k: number): Vec2[] => [
    [x0 + k, y0], [x1 - k, y0], [x1, y0 + k], [x1, y1 - k], [x1 - k, y1], [x0 + k, y1], [x0, y1 - k], [x0, y0 + k],
  ];
  return {
    kind: 'extrude', depth: 0.0004, at: [0, 0, 0.01245], style: STYLES.zinc,
    profile: { kind: 'poly', outer: octagon(x, y, x + w, y + h, c), holes: [
      octagon(x + s, y + s, x + w - s, y + h / 2 - s / 2, c / 2), octagon(x + s, y + h / 2 + s / 2, x + w - s, y + h - s, c / 2),
    ] },
  };
}

/** Grade mark on the head, raised 0.35 mm. */
const gradeMark = (): Solid[] => {
  const h = 0.0056;
  return [
    eight([-0.0044, 0.0024], h), eight([0.0012, 0.0024], h),
    { kind: 'extrude', profile: { kind: 'circle', r: 0.0005 }, depth: 0.0004, at: [-0.0001, 0.003, 0.01245], style: STYLES.zinc },
  ];
};

function bolts(model: Model, prefix: string, y: number, z: number, add: (spec: Part) => Element): void {
  const hero = ANCHORS.bolt.position;
  let n = 0;
  for (const dz of [0.17, 0.07, -0.07, -0.17]) for (const dy of [-0.07, 0.07]) {
    n += 1;
    const isHero = Math.abs(y + dy - hero[1]) < 1e-6 && Math.abs(z + dz - hero[2]) < 1e-6;
    // Local Z points out of the head, towards the room; X points to a corner of the hexagon.
    const turn = ((isHero ? 142 : 142 + n * 23) * Math.PI) / 180;
    const frame = {
      at: [FRONT - WASHER, y + dy, z + dz] as Vec3, axis: [-1, 0, 0] as Vec3, x: [0, Math.cos(turn), Math.sin(turn)] as Vec3,
    };
    add({
      ...frame, type: 'IfcMechanicalFastener', name: `${prefix} Bolt ${n}`, predefined: 'BOLT', objectType: 'M20 x 100 - 8.8, ISO 4017', tag: `M20-${n}`,
      ...(isHero ? { setOut: headCorner } : { shape: 'bolt M20x100' }),
      attributes: { NominalDiameter: BOLT.d, NominalLength: BOLT.length },
      solids: [boltHead(STYLES.zinc), ...gradeMark(), shank(BOLT.d, BOLT.pitch, 0.0002, -0.08, -BOLT.length, STYLES.zinc)],
      psets: {
        Pset_MechanicalFastenerBolt: { HeadShape: 'Hexagon', NutShape: 'Hexagon', WasherShape: 'Round', NutsCount: { value: 1, type: 'IfcCountMeasure' }, WashersCount: { value: 2, type: 'IfcCountMeasure' } },
        Bolt: {
          StrengthGrade: '8.8', NominalDiameter: { value: BOLT.d, type: 'IfcPositiveLengthMeasure' }, NominalLength: { value: BOLT.length, type: 'IfcPositiveLengthMeasure' },
          ThreadPitch: { value: BOLT.pitch, type: 'IfcPositiveLengthMeasure' }, Coating: 'Zinc flake',
        },
        Pset_ManufacturerOccurrence: { AssemblyPlace: 'SITE' },
      },
      quantities: { Bolt_Quantities: { Weight: { value: 0.297, kind: 'IfcQuantityWeight' } } },
      material: 'Steel 8.8',
    });
    const ring = (z0: number): Solid => ({ kind: 'extrude', profile: { kind: 'tube', r: 0.0185, wall: 0.008 }, depth: WASHER, at: [0, 0, z0], style: STYLES.zinc });
    const washer = { type: 'IfcMechanicalFastener', predefined: 'USERDEFINED', objectType: 'Washer ISO 7089 - 20 - 200 HV', material: 'Steel 200 HV', attributes: { NominalDiameter: BOLT.d } };
    add({ ...frame, ...washer, name: `${prefix} Bolt ${n} Washer`, shape: 'washer head', solids: [ring(-WASHER)] });
    const back = -(FLANGE_BACK - FRONT) - 2 * WASHER;
    add({ ...frame, ...washer, name: `${prefix} Bolt ${n} Washer nut side`, shape: 'washer nut', solids: [ring(back)] });
    const nut = hexNut(0.03, NUT, BOLT.d / 2 - 0.0002, STYLES.zinc);
    add({
      ...frame, type: 'IfcMechanicalFastener', name: `${prefix} Bolt ${n} Nut`, predefined: 'USERDEFINED', objectType: 'Hexagon nut ISO 4032 - M20 - 8',
      attributes: { NominalDiameter: BOLT.d }, material: 'Steel 8', shape: 'nut M20',
      solids: [{ ...nut, points: nut.points.map(([a, b, c]): Vec3 => [a, b, c + back - NUT]) }],
    });
  }
}

type Part = Omit<ElementSpec, 'storey' | 'discipline' | 'parent' | 'code'>;

function welds(y: number, z: number, prefix: string, add: (spec: Part) => Element): void {
  const beam = HEB[500];
  const [legA8, legA6] = [0.0113, 0.0085];
  const web = beam.tw / 2;
  const inner = beam.h / 2 - beam.tf;
  const root = web + beam.r + 0.002;
  const half = beam.b / 2 - 0.004;
  const west: Vec3 = [-1, 0, 0];
  const at = (dy: number, dz: number): Vec3 => [0, dy, dz];
  const s = STYLES.weld;
  const seams: [string, Solid[]][] = [
    ['flange top', [
      fillet(at(-half, beam.h / 2), at(half, beam.h / 2), west, [0, 0, 1], legA8, s),
      fillet(at(-half, inner), at(-root, inner), west, [0, 0, -1], legA8, s), fillet(at(root, inner), at(half, inner), west, [0, 0, -1], legA8, s),
    ]],
    ['flange bottom', [
      fillet(at(-half, -beam.h / 2), at(half, -beam.h / 2), west, [0, 0, -1], legA8, s),
      fillet(at(-half, -inner), at(-root, -inner), west, [0, 0, 1], legA8, s), fillet(at(root, -inner), at(half, -inner), west, [0, 0, 1], legA8, s),
    ]],
    ['web south', [fillet(at(-web, -inner + beam.r), at(-web, inner - beam.r), west, [0, -1, 0], legA6, s)]],
    ['web north', [fillet(at(web, -inner + beam.r), at(web, inner - beam.r), west, [0, 1, 0], legA6, s)]],
  ];
  for (const [name, solids] of seams) {
    const flange = name.startsWith('flange');
    add({
      type: 'IfcFastener', name: `${prefix} Weld ${name}`, predefined: 'WELD', objectType: `Fillet weld a ${flange ? 8 : 6}`, at: [FRONT, y, z], shape: `weld ${name}`, solids,
      psets: { Pset_FastenerWeld: { Type1: 'Fillet', Process: 'GMAW 135', a: { value: flange ? 0.008 : 0.006, type: 'IfcPositiveLengthMeasure' } } }, material: 'Filler G3Si1',
    });
  }
}

function assembly(model: Model, prefix: string, y: number): void {
  const level = LEVELS[2];
  const z = ANCHORS.node.position[2];
  const beam = HEB[500];
  const column = HEB[360];
  const [e, soffit] = [level.elevation, level.elevation + CLEAR];
  const parent = model.add({
    type: 'IfcElementAssembly', name: prefix, storey: level.name, discipline: 'structure', predefined: 'RIGID_FRAME', solids: [], at: [COLUMN_X, y, e],
    objectType: 'Transfer frame under the OG3 setback', code,
    psets: { Pset_ElementAssemblyCommon: { Reference: 'TF 01' } },
  });
  const add = (spec: Part): Element => model.add({ ...spec, storey: level.name, discipline: 'structure', parent, code });
  const plate = (name: string, objectType: string, min: Vec3, max: Vec3, predefined: string): void => {
    add({
      type: 'IfcPlate', name: `${prefix} ${name}`, predefined, objectType, solids: [box(min, max, paint)], material: S355,
      psets: { Pset_PlateCommon: { Reference: objectType.split(' ')[0], LoadBearing: true, IsExternal: false } },
    });
  };
  const top = z + beam.h / 2;
  add({
    type: 'IfcColumn', name: `${prefix} Column HEB 360`, predefined: 'COLUMN', objectType: 'HEB 360', at: [COLUMN_X, y, e], shape: 'column HEB 360',
    solids: [{ kind: 'extrude', profile: column, depth: CLEAR - 0.055, at: [0, 0, 0.03], axis: [0, 0, 1], x: [0, 1, 0], style: paint }],
    psets: { Pset_ColumnCommon: { Reference: 'HEB 360', FireRating: 'R 60', LoadBearing: true, IsExternal: false } },
    quantities: { Qto_ColumnBaseQuantities: { Length: { value: CLEAR - 0.055, kind: 'IfcQuantityLength' }, NetWeight: { value: 142 * (CLEAR - 0.055), kind: 'IfcQuantityWeight' } } },
    material: S355,
  });
  const beamLength = FRONT - CORE.x1 - 0.02;
  add({
    type: 'IfcBeam', name: `${prefix} Beam HEB 500`, predefined: 'BEAM', objectType: 'HEB 500', at: [CORE.x1 + 0.02, y, z], shape: 'beam HEB 500',
    solids: [bar([0, 0, 0], [beamLength, 0, 0], beam, paint)],
    psets: { Pset_BeamCommon: { Reference: 'HEB 500', Span: { value: Number((COLUMN_X - CORE.x1).toFixed(3)), type: 'IfcPositiveLengthMeasure' }, FireRating: 'R 60', LoadBearing: true, IsExternal: false } },
    quantities: { Qto_BeamBaseQuantities: { Length: { value: beamLength, kind: 'IfcQuantityLength' }, NetWeight: { value: 187 * beamLength, kind: 'IfcQuantityWeight' } } },
    material: S355,
  });
  add({
    type: 'IfcColumn', name: `${prefix} Stub HEB 200`, predefined: 'COLUMN', objectType: 'HEB 200', at: [STUB_X, y, top], shape: 'stub HEB 200',
    solids: [{ kind: 'extrude', profile: HEB[200], depth: soffit - top - 0.02, at: [0, 0, 0], axis: [0, 0, 1], x: [0, 1, 0], style: paint }],
    psets: { Pset_ColumnCommon: { Reference: 'HEB 200', FireRating: 'R 60', LoadBearing: true, IsExternal: false } }, material: S355,
  });
  plate('End plate', 'PL 40 x 300 x 540', [FRONT, y - 0.15, 9.08], [FLANGE, y + 0.15, 9.62], 'FLANGE_PLATE');
  plate('Cap plate', 'PL 25 x 400 x 320', [COLUMN_X - 0.2, y - 0.16, soffit - 0.025], [COLUMN_X + 0.2, y + 0.16, soffit], 'COVER_PLATE');
  plate('Base plate', 'PL 30 x 460 x 400', [COLUMN_X - 0.23, y - 0.2, e], [COLUMN_X + 0.23, y + 0.2, e + 0.03], 'BASE_PLATE');
  plate('Wall plate', 'PL 20 x 340 x 560', [CORE.x1, y - 0.17, z - 0.28], [CORE.x1 + 0.02, y + 0.17, z + 0.27], 'FLANGE_PLATE');
  plate('Stub plate', 'PL 20 x 260 x 260', [STUB_X - 0.13, y - 0.13, soffit - 0.02], [STUB_X + 0.13, y + 0.13, soffit], 'COVER_PLATE');
  const gap = 0.0006;
  for (const [side, sign] of [['south', -1], ['north', 1]] as const) {
    const across = (from: number, to: number): [number, number] => (sign > 0 ? [y + from, y + to] : [y - to, y - from]);
    const [a, b] = across(column.tw / 2 + gap, column.b / 2 - 0.002);
    for (const [name, h] of [['top', beam.h / 2 - beam.tf / 2], ['bottom', -beam.h / 2 + beam.tf / 2]] as const) {
      plate(`Column stiffener ${name} ${side}`, 'PL 20 x 142 x 315', [FLANGE_BACK, a, z + h - 0.01], [FLANGE + column.h - column.tf, b, z + h + 0.01], 'STIFFENER_PLATE');
    }
    const [c, d] = across(beam.tw / 2 + gap, beam.b / 2 - 0.003);
    for (const [name, dx] of [['west', -0.0925], ['east', 0.0925]] as const) {
      plate(`Beam stiffener ${name} ${side}`, 'PL 15 x 140 x 444', [STUB_X + dx - 0.0075, c, z - beam.h / 2 + beam.tf], [STUB_X + dx + 0.0075, d, z + beam.h / 2 - beam.tf], 'STIFFENER_PLATE');
    }
  }
  bolts(model, prefix, y, z, add);
  welds(y, z, prefix, add);
  // Anchors of the base plate and the wall plate: threaded rod, washer, nut.
  const nut = hexNut(0.03, NUT, 0.0098, STYLES.zinc);
  const anchor: Solid[] = [
    { kind: 'extrude', profile: { kind: 'tube', r: 0.0185, wall: 0.008 }, depth: WASHER, at: [0, 0, 0], style: STYLES.zinc },
    { ...nut, points: nut.points.map(([u, v, w]): Vec3 => [u, v, w + WASHER]) },
    { kind: 'extrude', profile: { kind: 'circle', r: 0.0095 }, depth: 0.09, at: [0, 0, -0.06], style: STYLES.zinc },
  ];
  const anchors: [string, Vec3, Vec3, Vec3][] = [
    ...[-0.19, 0.19].flatMap((dx) => [-0.16, 0.16].map((dy, i): [string, Vec3, Vec3, Vec3] =>
      [`base ${dx < 0 ? 'west' : 'east'} ${i + 1}`, [COLUMN_X + dx, y + dy, e + 0.03], [0, 0, 1], [1, 0, 0]])),
    ...[-0.12, 0.12].flatMap((dz) => [-0.1, 0.1].map((dy, i): [string, Vec3, Vec3, Vec3] =>
      [`wall ${dz < 0 ? 'low' : 'high'} ${i + 1}`, [CORE.x1 + 0.02, y + dy, z + dz], [1, 0, 0], [0, 1, 0]])),
  ];
  for (const [name, at, axis, x] of anchors) {
    add({
      type: 'IfcMechanicalFastener', name: `${prefix} Anchor ${name}`, predefined: 'ANCHORBOLT', objectType: 'Anchor M20 - 8.8, bonded', at, axis, x, shape: 'anchor M20',
      solids: anchor, attributes: { NominalDiameter: 0.02 }, material: 'Steel 8.8',
    });
  }
}

const NODE = 'OG2 Node';
/** The bolt at anchors.json `bolt`. */
export const HERO_BOLT = `${NODE} Bolt 3`;

export function node(model: Model): void {
  const [y, x] = [ANCHORS.node.position[1], ANCHORS.bolt.position[0]];
  if (Math.abs(FRONT - WASHER - 0.00625 - x) > 1e-5) throw new Error('The bolt anchor is not in the middle of the head');
  assembly(model, NODE, y);
  assembly(model, `${NODE} north`, -y);
  // The set-back columns of OG3 that the beams carry.
  const above = LEVELS[3];
  for (const [side, at] of [['south', y], ['north', -y]] as const) {
    model.add({
      type: 'IfcColumn', name: `OG3 Column HEB 200 ${side}`, storey: above.name, discipline: 'structure', predefined: 'COLUMN', objectType: 'HEB 200',
      at: [STUB_X, at, above.elevation],
      solids: [{ kind: 'extrude', profile: HEB[200], depth: CLEAR, at: [0, 0, 0], axis: [0, 0, 1], x: [0, 1, 0], style: paint }],
      psets: { Pset_ColumnCommon: { Reference: 'HEB 200', FireRating: 'R 60', LoadBearing: true, IsExternal: false } }, material: S355, code,
    });
  }
}
