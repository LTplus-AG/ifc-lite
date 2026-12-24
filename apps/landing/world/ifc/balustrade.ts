/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Balustrades: vertical flat bars between a bottom flat and a handrail, one IfcRailing per bay, posts fixed to the slab edge. */
import { LEVELS, NORTH, SOUTH, WEST, gridBetween } from './grid.ts';
import type { Model } from './model.ts';
import { box } from './shapes.ts';
import type { Solid } from './shapes.ts';
import type { Vec3 } from './step.ts';
import { STYLES } from './styles.ts';

const HEIGHT = 1.0;
const INSET = 0.03;

/** x runs along the edge, y into the building, z up from the slab. */
function railing(width: number): Solid[] {
  const s = STYLES.railing;
  const solids: Solid[] = [
    box([0, 0, HEIGHT - 0.012], [width, 0.05, HEIGHT], s),
    box([0, 0.02, HEIGHT - 0.035], [width, 0.03, HEIGHT - 0.012], s),
    box([0, 0.013, 0.08], [width, 0.037, 0.09], s),
  ];
  const spaces = Math.ceil(width / 0.11);
  for (let i = 1; i < spaces; i++) {
    const x = (width * i) / spaces;
    solids.push(box([x - 0.004, 0.013, 0.09], [x + 0.004, 0.037, HEIGHT - 0.035], s));
  }
  // Post pair at the bay line with a base plate and two anchor heads.
  solids.push(
    box([0.002, 0.005, 0.01], [0.012, 0.045, HEIGHT - 0.012], s), box([0.028, 0.005, 0.01], [0.038, 0.045, HEIGHT - 0.012], s),
    box([-0.03, -0.015, 0], [0.07, 0.085, 0.01], s),
    { kind: 'extrude', profile: { kind: 'circle', r: 0.009 }, depth: 0.01, at: [0.02, 0.066, 0.01], style: STYLES.galvanised },
  );
  return solids;
}

export function balustrades(model: Model): void {
  for (const level of LEVELS.slice(1)) {
    const [x0, x1, y0, y1] = [WEST + INSET, level.slabEast - INSET, SOUTH + INSET, NORTH - INSET];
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
        model.add({
          type: 'IfcRailing', name: `${level.name} Railing ${side}${i + 1}`, storey: level.name, discipline: 'architecture',
          predefined: 'BALUSTRADE', objectType: 'Flat bar balustrade', at: at(lines[i]), x,
          shape: `railing ${width.toFixed(3)}`, solids: railing(width),
          psets: { Pset_RailingCommon: {
            Reference: 'GE 100', Height: { value: HEIGHT, type: 'IfcPositiveLengthMeasure' }, Diameter: { value: 0.05, type: 'IfcPositiveLengthMeasure' }, IsExternal: true,
          } },
          quantities: { Qto_RailingBaseQuantities: { Length: { value: width, kind: 'IfcQuantityLength' } } },
          material: 'Steel S235 powder coated', code: 'E 3|Elements in exterior walls',
        });
      }
    }
  }
}
