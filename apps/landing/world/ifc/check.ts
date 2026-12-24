/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Checks on the tessellated result, so a wrong placement stops the build. */
import { ROOF, ROOF_ELEVATION, SLAB } from './grid.ts';
import type { Model } from './model.ts';
import type { Bounds } from './tessellate.ts';

/** Elements that leave their storey on purpose, metres below its slab soffit and above its ceiling. */
const EXCEPTIONS: readonly { name: RegExp; below: number; above: number; why: string }[] = [
  { name: / Slab$/, below: 0.03, above: 0, why: 'drip nose below the soffit' },
  { name: / Stair (flight|railing) 2$/, below: 0, above: 1.45, why: 'the upper flight and its rail end on the next floor' },
  { name: / Duct riser (supply|return) 1$/, below: 0, above: SLAB, why: 'risers pass through the slab' },
];
const TOLERANCE = 0.001;

/** Every body stays between the soffit of its own floor slab and the soffit of the next one. */
export function checkHeights(model: Model, bounds: ReadonlyMap<number, Bounds>): void {
  const floors = [...model.storeys].map(([name, { elevation }]) => ({ name, elevation }));
  const wrong: string[] = [];
  for (const element of model.elements) {
    const box = bounds.get(element.id);
    if (!box) continue;
    const i = floors.findIndex(({ name }) => name === element.storey);
    const exception = EXCEPTIONS.find(({ name }) => name.test(element.name));
    const low = floors[i].elevation - SLAB - (exception?.below ?? 0);
    const high = (element.storey === ROOF ? ROOF_ELEVATION + 2.5 : floors[i + 1].elevation - SLAB) + (exception?.above ?? 0);
    if (box.min[2] < low - TOLERANCE || box.max[2] > high + TOLERANCE) {
      wrong.push(`${element.name} (${element.type}): z ${box.min[2].toFixed(3)}..${box.max[2].toFixed(3)}, allowed ${low.toFixed(3)}..${high.toFixed(3)}`);
    }
  }
  if (wrong.length > 0) throw new Error(`${wrong.length} elements leave their storey:\n${wrong.join('\n')}`);
}
