/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { compileNameMatcher } from '@ifc-lite/lists';
import type { BimBackend, EntityRef } from '../types.js';
import { QueryReader } from './query.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

/** bim.query — Chainable entity queries + entity data access */
export class QueryNamespace extends QueryReader {
  constructor(backend: BimBackend) {
    super(backend);
  }

  /**
   * Get a single property value. `psetName` / `propName` accept Bonsai-style
   * `/regex/` patterns (e.g. `/Pset_.*Common/`), so one call can read across
   * several matching property sets; a plain name is an exact match. Returns the
   * first match in set/property order.
   */
  property(ref: EntityRef, psetName: string, propName: string): string | number | boolean | null {
    const psets = this.properties(ref);
    const matchSet = compileNameMatcher(psetName);
    const matchProp = compileNameMatcher(propName);
    for (const pset of psets) {
      if (!matchSet(pset.name)) continue;
      const prop = pset.properties.find(p => matchProp(p.name));
      if (prop) return prop.value ?? null;
    }
    return null;
  }

  /**
   * Get a single quantity value. Supports 2-arg (ref, quantityName) or 3-arg
   * (ref, qsetName, quantityName). Qset / quantity names accept Bonsai-style
   * `/regex/` patterns (e.g. `/Qto_.*BaseQuantities/`), so one call can read a
   * quantity across several matching sets; a plain name is an exact match.
   * Returns the first match in set/quantity order.
   */
  quantity(ref: EntityRef, qsetNameOrQuantityName: string, quantityName?: string): number | null {
    const qsets = this.quantities(ref);
    if (quantityName !== undefined) {
      // 3-arg: (ref, qsetName, quantityName)
      const matchSet = compileNameMatcher(qsetNameOrQuantityName);
      const matchQuant = compileNameMatcher(quantityName);
      for (const qset of qsets) {
        if (!matchSet(qset.name)) continue;
        const qty = qset.quantities.find(q => matchQuant(q.name) && Reflect.get(q, MISSING_MEASUREMENT_SYMBOL) !== true);
        if (qty != null) return qty.value ?? null;
      }
      return null;
    }
    // 2-arg: (ref, quantityName) — search all qsets
    const matchQuant = compileNameMatcher(qsetNameOrQuantityName);
    for (const qset of qsets) {
      const qty = qset.quantities.find(q => matchQuant(q.name) && Reflect.get(q, MISSING_MEASUREMENT_SYMBOL) !== true);
      if (qty != null) return qty.value ?? null;
    }
    return null;
  }
}
