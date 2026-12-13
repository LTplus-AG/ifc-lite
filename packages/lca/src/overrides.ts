/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { materialKey, type Assignment } from './calculate.js';

/**
 * A what-if: swap the factor a material uses, optionally scaling its quantity
 * (a timber section replacing steel is usually bigger). Keyed by material
 * name, so one override applies to every element using that material.
 */
export interface Override {
  materialName: string;
  code: string;
  quantityFactor?: number;
  /**
   * The matched code was wrong and `code` is what the element is really made
   * of, so a supplied `kg` still describes it. Default: a what-if swap, where
   * that mass belongs to the old material and is ignored.
   */
  correction?: boolean;
}

/**
 * Layer overrides over the matched assignments. Later overrides win. A
 * what-if that changes the code records the originally matched one in
 * `replaces`, also across repeated calls.
 */
export function applyOverrides(
  base: ReadonlyMap<string, Assignment>,
  overrides: readonly Override[],
): Map<string, Assignment> {
  const out = new Map(base);
  for (const o of overrides) {
    if (o.quantityFactor !== undefined && !(Number.isFinite(o.quantityFactor) && o.quantityFactor >= 0)) {
      throw new RangeError(`quantityFactor for '${o.materialName}' must be a finite number >= 0`);
    }
    const key = materialKey(o.materialName);
    const prev = out.get(key);
    // A correction fixes the current code but not where a supplied kg came
    // from: after an earlier swap it still belongs to the original material.
    const original = o.correction ? prev?.replaces : (prev?.replaces ?? prev?.code);
    const replaces = original !== undefined && original !== o.code ? { replaces: original } : {};
    out.set(key, { code: o.code, quantityFactor: o.quantityFactor, ...replaces });
  }
  return out;
}
