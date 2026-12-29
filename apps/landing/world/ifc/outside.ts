/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Outside: the entrance canopy, paving on the set-back terraces, planters. */
import { LEVELS, NORTH, SOUTH } from './grid.ts';
import type { Model } from './model.ts';
import { bar, box } from './shapes.ts';
import type { Solid } from './shapes.ts';
import type { Vec3 } from './step.ts';
import { STYLES } from './styles.ts';

function canopy(model: Model): void {
  const [x0, x1, y0, y1] = [0.25, 3.0, -7.35, -5.14];
  const z = 2.62;
  const s = STYLES.bronze;
  const solids: Solid[] = [
    box([x0, y0, z], [x1, y1, z + 0.012], s), box([x0, y0, z + 0.012], [x1, y0 + 0.012, z + 0.14], s),
    box([x0, y0 + 0.012, z + 0.012], [x0 + 0.012, y1, z + 0.14], s), box([x1 - 0.012, y0 + 0.012, z + 0.012], [x1, y1, z + 0.14], s),
    box([x0 + 0.012, y0 + 0.012, z + 0.1], [x1 - 0.012, y1, z + 0.108], STYLES.membrane),
  ];
  for (const x of [x0 + 0.25, x1 - 0.25]) {
    solids.push(box([x - 0.006, y0 + 0.02, z + 0.012], [x + 0.006, y1, z + 0.1], s));
    solids.push(bar([x, y0 + 0.75, z + 0.1], [x, -6.38, 3.08], { kind: 'circle', r: 0.008 }, STYLES.galvanised));
  }
  model.add({
    type: 'IfcCovering', name: 'EG Entrance canopy', storey: 'EG', discipline: 'architecture', predefined: 'USERDEFINED', objectType: 'Folded aluminium canopy',
    at: [0, 0, 0], solids, psets: { Pset_CoveringCommon: { Reference: 'VD 01', IsExternal: true } }, material: 'Aluminium EN AW-6060 anodised', code: 'E 3|Elements in exterior walls',
  });
  for (const [i, x] of [0.95, 2.3].entries()) {
    model.add({
      type: 'IfcLightFixture', name: `EG Entrance downlight ${i + 1}`, storey: 'EG', discipline: 'services', predefined: 'POINTSOURCE', objectType: 'Recessed downlight LED 2700 K',
      at: [x, -6.2, z], shape: 'downlight', solids: [
        { kind: 'extrude', profile: { kind: 'tube', r: 0.05, wall: 0.006 }, depth: 0.01, at: [0, 0, -0.004], style: STYLES.railing },
        { kind: 'extrude', profile: { kind: 'circle', r: 0.044 }, depth: 0.004, at: [0, 0, -0.002], style: STYLES.lamp },
      ],
      psets: { Pset_LightFixtureTypeCommon: { Reference: 'LE 02', NumberOfSources: 1, TotalWattage: { value: 12, type: 'IfcPowerMeasure' } } },
      system: 'Lighting|LIGHTING', material: 'Aluminium, black', code: 'D 1|Electrical installations',
    });
  }
  model.add({
    type: 'IfcCovering', name: 'EG Entrance mat', storey: 'EG', discipline: 'architecture', predefined: 'FLOORING', objectType: 'Entrance mat in aluminium profile', at: [0.65, -4.9, 0],
    solids: [box([0, 0, 0.001], [2, 1.4, 0.012], STYLES.gasket), ...Array.from({ length: 34 }, (_, i) => box([0.005, 0.02 + i * 0.04, 0.012], [1.995, 0.042 + i * 0.04, 0.016], STYLES.membrane))],
    psets: { Pset_CoveringCommon: { Reference: 'BB 05', IsExternal: false } }, material: 'Ribbed nylon', code: 'G 2|Floor covering',
  });
}

function terrace(model: Model): void {
  for (const level of LEVELS.slice(3)) {
    const [x0, x1, y0, y1] = [level.inner.x1 + 0.2, level.slabEast - 0.12, SOUTH + 0.62, NORTH - 0.62];
    const size = 0.6;
    const pitch = size + 0.005;
    const columns = Math.floor((x1 - x0) / pitch);
    const rows = Math.floor((y1 - y0) / pitch);
    // The last pavers are cut to fit, so the field ends in straight lines.
    const solids: Solid[] = [];
    for (let i = 0; i <= columns; i++) for (let j = 0; j <= rows; j++) {
      const [a, b] = [x0 + i * pitch, y0 + j * pitch];
      const [c, d] = [Math.min(a + size, x1), Math.min(b + size, y1)];
      if (c - a > 0.05 && d - b > 0.05) solids.push(box([a, b, 0.004], [c, d, 0.028], STYLES.paver));
    }
    model.add({
      type: 'IfcCovering', name: `${level.name} Terrace paving`, storey: level.name, discipline: 'architecture', predefined: 'FLOORING', objectType: 'Pavers 600 x 600 x 24 with open joints',
      at: [0, 0, level.elevation], solids,
      psets: { Pset_CoveringCommon: { Reference: 'BB 24', IsExternal: true, Finish: 'Flamed', Combustible: false } },
      quantities: { Qto_CoveringBaseQuantities: { NetArea: { value: (x1 - x0) * (y1 - y0), kind: 'IfcQuantityArea' }, Width: { value: 0.024, kind: 'IfcQuantityLength' } } },
      material: 'Natural stone, Swiss gneiss', code: 'G 2|Floor covering',
    });
  }
}

function planter(l: number, w: number, h: number): Solid[] {
  const t = 0.005;
  const s = STYLES.corten;
  return [
    box([0, 0, 0.03], [l, t, h], s), box([0, w - t, 0.03], [l, w, h], s), box([0, t, 0.03], [t, w - t, h], s), box([l - t, t, 0.03], [l, w - t, h], s),
    box([0, -0.012, h], [l, t + 0.02, h + 0.006], s), box([0, w - t - 0.02, h], [l, w + 0.012, h + 0.006], s),
    box([-0.012, -0.012, h], [t + 0.02, w + 0.012, h + 0.006], s), box([l - t - 0.02, -0.012, h], [l + 0.012, w + 0.012, h + 0.006], s),
    box([0.06, 0.06, 0], [l - 0.06, w - 0.06, 0.03], STYLES.gasket), box([t, t, 0.03], [l - t, w - t, h - 0.06], STYLES.soil),
  ];
}

function planters(model: Model): void {
  const spots: [string, string, Vec3, Vec3, number][] = [
    ['OG3', '1', [12.2, -4.6, 10.23], [0, 1, 0], 2.4], ['OG3', '2', [12.2, -0.6, 10.23], [0, 1, 0], 2.4], ['OG3', '3', [12.2, 3.0, 10.23], [0, 1, 0], 1.6],
    ['OG4', '1', [8.95, -4.2, 13.63], [0, 1, 0], 2.4], ['OG4', '2', [8.95, 1.4, 13.63], [0, 1, 0], 2.4],
    ['EG', '1', [-0.55, -5.75, 0], [1, 0, 0], 0.7], ['EG', '2', [3.75, -5.75, 0], [1, 0, 0], 1.6],
  ];
  for (const [storey, n, at, x, length] of spots) {
    model.add({
      type: 'IfcFurniture', name: `${storey} Planter ${n}`, storey, discipline: 'architecture', predefined: 'USERDEFINED', objectType: 'Planter in weathering steel', at, x,
      shape: `planter ${length}`, solids: planter(length, 0.5, 0.52),
      psets: { Pset_FurnitureTypeCommon: { Reference: 'PF 50', NominalHeight: { value: 0.52, type: 'IfcPositiveLengthMeasure' }, NominalLength: { value: length, type: 'IfcPositiveLengthMeasure' } } },
      material: 'Weathering steel S355J0WP', code: 'J 1|Furniture',
    });
  }
}

export function outside(model: Model): void {
  canopy(model);
  terrace(model);
  planters(model);
}
