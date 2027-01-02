/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Internal marker distinguishing IFCX-built stores (whose model-wide
 * classification systems live only in `resolvedClassifications` because IFCX
 * carries no `IfcClassification` STEP entities) from server-backed tabular
 * stores, which must preserve strict `byType`/relationship corroboration.
 */

import type { IfcDataStore } from './columnar-parser.js';
import type { ClassificationReadView } from './classification-overlay.js';

const IFCX_CLASSIFICATIONS_SYMBOL = Symbol.for('ifc-lite.store.ifcxClassifications');

/** Attach the non-enumerable IFCX classification marker to `store`. */
export function markIfcxClassificationsStore(store: IfcDataStore): void {
  Object.defineProperty(store, IFCX_CLASSIFICATIONS_SYMBOL, {
    value: true,
    enumerable: false,
    configurable: false,
    writable: false,
  });
}

/**
 * Distinct sorted classification system names carried by an IFCX-built store's
 * `resolvedClassifications`, or `[]` for any store not built by IFCX (including
 * server-backed tabular stores).
 */
export function ifcxClassificationSystemNames(
  store: IfcDataStore,
  view?: ClassificationReadView,
): string[] {
  if (
    Reflect.get(store, IFCX_CLASSIFICATIONS_SYMBOL) !== true ||
    !store.resolvedClassifications
  ) {
    return [];
  }
  const names = new Set<string>();
  for (const [entityId, list] of store.resolvedClassifications) {
    if (view?.isDeleted(entityId)) continue;
    for (const info of list) {
      if (info.system) names.add(info.system);
    }
  }
  return Array.from(names).sort();
}
