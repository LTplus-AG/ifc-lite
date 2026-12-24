/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The recessed facade: one IfcCurtainWall per bay, made of a frame, insulated panes, a sliding door or a larch panel.
 * Bay axes: x runs along the wall anticlockwise around the building, y points into the room (0 is the inner face), z up.
 */
import { CLEAR, LEVELS, gridBetween } from './grid.ts';
import type { Level } from './grid.ts';
import type { Element, Model } from './model.ts';
import { box } from './shapes.ts';
import type { Solid } from './shapes.ts';
import type { Vec3 } from './step.ts';
import { STYLES } from './styles.ts';

type Fill = 'glass' | 'panel' | 'door' | 'entrance';

/** Frame depth, mullion width, sill and head heights. */
const D = 0.14;
const M = 0.06;
const SILL = 0.07;
const HEAD = 0.09;
const TOP = CLEAR - HEAD;

const code = { frame: 'E 3|Elements in exterior walls', skin: 'E 2|Exterior wall finish above ground' };

/** Aluminium profile with a rebate shadow: an outer cap in front of a wider body. */
const mullion = (x: number, w: number, z0: number, z1: number): Solid[] => [
  box([x - w / 2, -D + 0.03, z0], [x + w / 2, 0, z1], STYLES.bronze),
  box([x - w / 2 + 0.012, -D, z0], [x + w / 2 - 0.012, -D + 0.03, z1], STYLES.bronze),
];

function frame(width: number, posts: readonly number[]): Solid[] {
  const solids: Solid[] = [
    // Threshold with a sloped-looking double step and a drip that stands proud of the frame.
    box([0, -D - 0.045, 0], [width, -D + 0.02, 0.03], STYLES.bronze),
    box([0, -D + 0.02, 0], [width, 0, SILL], STYLES.bronze),
    box([0, -D, TOP], [width, 0, CLEAR], STYLES.bronze),
    box([0, -D - 0.02, CLEAR - 0.05], [width, -D, CLEAR], STYLES.bronze),
  ];
  for (const x of posts) solids.push(...mullion(x, M, SILL, TOP));
  return solids;
}

/** A sash ring between two posts: stiles, rails and a black gasket line around the glass. */
function sash(x0: number, x1: number, z0: number, z1: number, y: number, w: number): Solid[] {
  const d = 0.05;
  const g = 0.006;
  const ring = (a: number, b: number, c: number, e: number, t: number, y0: number, y1: number, style: Solid['style']): Solid[] => [
    box([a, y0, c], [a + t, y1, e], style), box([b - t, y0, c], [b, y1, e], style),
    box([a + t, y0, c], [b - t, y1, c + t], style), box([a + t, y0, e - t], [b - t, y1, e], style),
  ];
  return [
    ...ring(x0, x1, z0, z1, w, y, y + d, STYLES.bronze),
    ...ring(x0 + w, x1 - w, z0 + w, z1 - w, g, y + 0.008, y + d - 0.008, STYLES.gasket),
  ];
}

/** Two 8 mm lites, 16 mm apart, with a spacer bar around the edge. */
function pane(x0: number, x1: number, z0: number, z1: number, y: number): Solid[] {
  const s = 0.012;
  const mid: [number, number] = [y + 0.0081, y + 0.0239];
  return [
    box([x0, y, z0], [x1, y + 0.008, z1], STYLES.glass),
    box([x0, y + 0.024, z0], [x1, y + 0.032, z1], STYLES.glass),
    box([x0, mid[0], z0], [x0 + s, mid[1], z1], STYLES.spacer), box([x1 - s, mid[0], z0], [x1, mid[1], z1], STYLES.spacer),
    box([x0 + s, mid[0], z0], [x1 - s, mid[1], z0 + s], STYLES.spacer), box([x0 + s, mid[0], z1 - s], [x1 - s, mid[1], z1], STYLES.spacer),
  ];
}

/** Vertical larch boards of three widths with open joints in front of a dark wind paper. */
function boards(x0: number, x1: number): Solid[] {
  const widths = [0.085, 0.12, 0.066];
  const gap = 0.007;
  const solids: Solid[] = [box([x0, -0.075, SILL], [x1, -0.0001, TOP], STYLES.gasket)];
  let x = x0 + gap;
  for (let i = 0; x < x1 - 0.03; i++) {
    const end = Math.min(x + widths[(i * 2 + (i % 5 === 0 ? 1 : 0)) % 3], x1 - gap);
    solids.push(box([x, -0.1 - (i % 3) * 0.003, SILL + 0.012], [end, -0.0755, TOP - 0.012], STYLES.timber));
    x = end + gap;
  }
  return solids;
}

function sliding(x0: number, x1: number): Solid[] {
  const mid = (x0 + x1) / 2;
  const w = 0.055;
  const leaf = (a: number, b: number, y: number): Solid[] => [
    ...sash(a, b, SILL, TOP, y, w),
    ...pane(a + w + 0.004, b - w - 0.004, SILL + w + 0.004, TOP - w - 0.004, y + 0.009),
  ];
  const handle = mid - w / 2 + 0.03;
  return [
    ...leaf(x0, mid + w / 2, -0.125), ...leaf(mid - w / 2, x1, -0.062),
    box([handle - 0.008, 0.026, 0.86], [handle + 0.008, 0.04, 1.24], STYLES.aluminium),
    box([handle - 0.006, -0.012, 0.9], [handle + 0.006, 0.026, 0.915], STYLES.aluminium),
    box([handle - 0.006, -0.012, 1.185], [handle + 0.006, 0.026, 1.2], STYLES.aluminium),
  ];
}

/** Double swing door with full-height pulls, a fanlight above it. */
function entrance(x0: number, x1: number): Solid[] {
  const mid = (x0 + x1) / 2;
  const w = 0.07;
  const head = 2.4;
  const y = -0.1;
  const solids: Solid[] = [box([x0, y, head], [x1, y + 0.08, head + 0.07], STYLES.bronze)];
  for (const [a, b] of [[x0, mid - 0.003], [mid + 0.003, x1]] as const) {
    solids.push(...sash(a, b, 0.032, head - 0.004, y, w), ...pane(a + w + 0.004, b - w - 0.004, 0.032 + w + 0.004, head - w - 0.008, y + 0.009));
    const pull = a === x0 ? b - 0.035 : a + 0.035;
    solids.push({ kind: 'extrude', profile: { kind: 'circle', r: 0.014 }, depth: 1.7, at: [pull, y - 0.06, 0.35], style: STYLES.oak });
    for (const z of [0.5, 1.9]) solids.push(box([pull - 0.006, y - 0.06, z], [pull + 0.006, y, z + 0.012], STYLES.aluminium));
  }
  solids.push(...sash(x0, x1, head + 0.07, TOP, y, 0.03), ...pane(x0 + 0.034, x1 - 0.034, head + 0.104, TOP - 0.034, y + 0.009));
  return solids;
}

interface Bay { level: Level; id: string; at: Vec3; x: Vec3; width: number; fills: Fill[]; last: boolean }

function bay(model: Model, { level, id, at, x, width, fills, last }: Bay): void {
  const name = `${level.name} Facade ${id}`;
  const common = { storey: level.name, discipline: 'architecture', at, x } as const;
  const wall: Element = model.add({
    ...common, type: 'IfcCurtainWall', name, solids: [], objectType: 'Recessed facade bay', tag: `FA-${level.index}${id}`,
    psets: { Pset_CurtainWallCommon: {
      Reference: 'FA 140', IsExternal: true, FireRating: 'E 30', AcousticRating: 'Rw 42 dB',
      ThermalTransmittance: { value: 0.9, type: 'IfcThermalTransmittanceMeasure' },
    } },
    quantities: { Qto_CurtainWallQuantities: {
      Length: { value: width, kind: 'IfcQuantityLength' }, Height: { value: CLEAR, kind: 'IfcQuantityLength' },
      GrossSideArea: { value: width * CLEAR, kind: 'IfcQuantityArea' },
    } },
    code: code.frame,
  });
  // Splits: a panel takes 1.1 m, the entrance 2 m, the rest is shared equally.
  const fixedWidth: Partial<Record<Fill, number>> = { panel: 1.1, entrance: 2 };
  const free = fills.filter((fill) => !fixedWidth[fill]).length;
  const share = (width - fills.reduce((sum, fill) => sum + (fixedWidth[fill] ?? 0), 0)) / Math.max(free, 1);
  const posts = [M / 2];
  let cursor = 0;
  const spans = fills.map((fill) => {
    const start = cursor;
    cursor += fixedWidth[fill] ?? share;
    if (cursor < width - 1e-6) posts.push(cursor);
    return { fill, start, end: cursor };
  });
  if (last) posts.push(width - M / 2);
  const shape = `${width.toFixed(3)} ${fills.join()} ${last}`;
  model.add({
    ...common, type: 'IfcMember', name: `${name} Frame`, parent: wall, predefined: 'MULLION',
    objectType: 'Aluminium mullions, transoms and sill 60 x 140', shape: `frame ${shape}`, solids: frame(width, posts),
    psets: { Pset_MemberCommon: { Reference: 'FA 140', IsExternal: true, LoadBearing: false } },
    material: 'Aluminium EN AW-6060 anodised', code: code.frame,
  });
  spans.forEach(({ fill, start, end }, i) => {
    const x0 = i === 0 ? M : start + M / 2;
    const x1 = i === spans.length - 1 ? width - (last ? M : 0) : end - M / 2;
    const key = `${fill} ${x0.toFixed(4)} ${x1.toFixed(4)}`;
    const label = `${name} ${i + 1}`;
    if (fill === 'entrance') {
      model.add({
        ...common, type: 'IfcDoor', name: `${label} Entrance door`, parent: wall, predefined: 'DOOR', objectType: 'Double swing door with fanlight',
        shape: key, solids: entrance(x0, x1), attributes: { OverallHeight: 2.4, OverallWidth: x1 - x0 },
        psets: { Pset_DoorCommon: {
          Reference: 'TE 20', IsExternal: true, HandicapAccessible: true, FireExit: true, SecurityRating: 'RC 2',
          ThermalTransmittance: { value: 1.1, type: 'IfcThermalTransmittanceMeasure' },
        } },
        material: 'Aluminium EN AW-6060 anodised', code: code.frame,
      });
    } else if (fill === 'door') {
      model.add({
        ...common, type: 'IfcDoor', name: `${label} Sliding door`, parent: wall, predefined: 'DOOR', objectType: 'Lift and slide door, two leaves',
        shape: key, solids: sliding(x0, x1), attributes: { OverallHeight: TOP - SILL, OverallWidth: x1 - x0 },
        psets: { Pset_DoorCommon: {
          Reference: 'TS 24', IsExternal: true, GlazingAreaFraction: { value: 0.86, type: 'IfcPositiveRatioMeasure' }, HandicapAccessible: true,
          ThermalTransmittance: { value: 0.95, type: 'IfcThermalTransmittanceMeasure' }, AcousticRating: 'Rw 40 dB',
        } },
        quantities: { Qto_DoorBaseQuantities: {
          Width: { value: x1 - x0, kind: 'IfcQuantityLength' }, Height: { value: TOP - SILL, kind: 'IfcQuantityLength' },
        } },
        material: 'Aluminium EN AW-6060 anodised', code: code.frame,
      });
    } else if (fill === 'panel') {
      model.add({
        ...common, type: 'IfcCovering', name: `${label} Larch panel`, parent: wall, predefined: 'CLADDING',
        objectType: 'Vertical larch boards on insulated panel', shape: key, solids: boards(x0, x1),
        psets: { Pset_CoveringCommon: { Reference: 'BK 24', IsExternal: true, FireRating: 'EI 30', Combustible: true, Finish: 'Untreated larch' } },
        material: 'Larch, Swiss', code: code.skin,
      });
    } else {
      const w = 0.03;
      model.add({
        ...common, type: 'IfcPlate', name: `${label} Glass`, parent: wall, predefined: 'CURTAIN_PANEL',
        objectType: 'Insulating glass 8 / 16 Ar / 8', shape: key,
        solids: [...sash(x0, x1, SILL, TOP, -0.105, w), ...pane(x0 + w + 0.004, x1 - w - 0.004, SILL + w + 0.004, TOP - w - 0.004, -0.096)],
        psets: { Pset_PlateCommon: {
          Reference: 'GL 32', IsExternal: true, LoadBearing: false, ThermalTransmittance: { value: 0.6, type: 'IfcThermalTransmittanceMeasure' },
        } },
        quantities: { Qto_PlateBaseQuantities: {
          Width: { value: 0.032, kind: 'IfcQuantityLength' }, NetArea: { value: (x1 - x0) * (TOP - SILL), kind: 'IfcQuantityArea' },
        } },
        material: 'Float glass', code: code.frame,
      });
    }
  });
}

/** Which bays carry timber: a shifting rhythm, so no storey repeats the one below. The corner room stays glazed. */
function rhythm(level: Level, side: string, i: number, width: number): Fill[] {
  if (width < 2) return ['glass'];
  if (level.index === 0 && side === 'S') return i === 4 ? ['glass', 'entrance', 'glass'] : ['glass', 'glass', 'glass'];
  if ((side === 'N' || side === 'W') && (i + level.index) % 2 === 0) return width > 3 ? ['panel', 'panel', 'glass'] : ['panel', 'glass'];
  const beat = (i * 2 + level.index * 3) % 5;
  const corner = level.name === 'OG2' && ((side === 'S' && i >= 5) || (side === 'E' && i < 2));
  if (!corner && beat === 1) return ['panel', 'glass'];
  if (!corner && beat === 3) return width > 3 ? ['glass', 'panel'] : ['panel', 'glass'];
  return beat % 2 === 0 ? ['door'] : ['glass', 'glass'];
}

export function facade(model: Model): void {
  for (const level of LEVELS) {
    const { x0, x1, y0, y1 } = level.inner;
    const z = level.elevation;
    const sides: [string, number[], (u: number) => Vec3, Vec3][] = [
      ['S', gridBetween(x0, x1), (u) => [u, y0, z], [1, 0, 0]],
      ['E', gridBetween(y0, y1), (u) => [x1, u, z], [0, 1, 0]],
      ['N', gridBetween(-x1, -x0), (u) => [-u, y1, z], [-1, 0, 0]],
      ['W', gridBetween(-y1, -y0), (u) => [x0, -u, z], [0, -1, 0]],
    ];
    for (const [side, lines, at, x] of sides) {
      for (let i = 0; i + 1 < lines.length; i++) {
        const width = lines[i + 1] - lines[i];
        bay(model, { level, id: `${side}${i + 1}`, at: at(lines[i]), x, width, fills: rhythm(level, side, i, width), last: i + 2 === lines.length });
      }
    }
    const corners: [string, Vec3, Vec3][] = [
      ['SW', [x0, y0, z], [0, -1, 0]], ['SE', [x1, y0, z], [1, 0, 0]], ['NE', [x1, y1, z], [0, 1, 0]], ['NW', [x0, y1, z], [-1, 0, 0]],
    ];
    for (const [corner, at, x] of corners) {
      model.add({
        type: 'IfcMember', name: `${level.name} Facade corner ${corner}`, storey: level.name, discipline: 'architecture', at, x,
        predefined: 'POST', objectType: 'Corner post 140 x 140', shape: 'corner post',
        solids: [
          box([0, -D + 0.03, 0], [D - 0.03, 0, CLEAR], STYLES.bronze),
          box([0, -D, 0], [D - 0.045, -D + 0.03, CLEAR], STYLES.bronze),
          box([D - 0.03, -D + 0.045, 0], [D, 0, CLEAR], STYLES.bronze),
        ],
        psets: { Pset_MemberCommon: { Reference: 'FA 140', IsExternal: true, LoadBearing: false } },
        material: 'Aluminium EN AW-6060 anodised', code: code.frame,
      });
    }
  }
}
