/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { materialKey, nonNegative, type Assignment } from './calculate.js';

/**
 * A what-if: swap the factor a material uses, optionally scaling its quantity
 * (a timber section replacing steel is usually bigger). Keyed by material
 * name, so one override applies to every element using that material.
 */
export interface Override {
  materialName: string;
  code: string;
  quantityFactor?: number;
}

/**
 * Layer what-if overrides over the matched assignments. Later overrides win.
 * Changing the code records the originally matched one in `replaces`, also
 * across repeated calls. An override on an unassigned material is its first
 * assignment, so a supplied kg stays. To fix a wrong match, edit the base
 * assignments instead: the authored quantities still describe that material.
 */
export function applyOverrides(
  base: ReadonlyMap<string, Assignment>,
  overrides: readonly Override[],
): Map<string, Assignment> {
  const out = new Map(base);
  for (const o of overrides) {
    if (o.quantityFactor !== undefined && !nonNegative(o.quantityFactor)) {
      throw new RangeError(`quantityFactor for '${o.materialName}' must be a finite number >= 0`);
    }
    const key = materialKey(o.materialName);
    // '' is where unnamed shares group; an override there would price every element without a material.
    if (key === '') throw new RangeError('an override needs a material name');
    // Against the base, so stacked overrides on one material equal the last one alone.
    const prev = base.get(key);
    const original = prev?.replaces ?? prev?.code;
    const swap = original !== undefined && original !== o.code;
    out.set(key, { code: o.code, quantityFactor: o.quantityFactor, ...(swap ? { replaces: original } : {}) });
  }
  return out;
}
