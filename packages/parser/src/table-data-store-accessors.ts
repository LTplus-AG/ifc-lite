/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from './columnar-parser.js';
import type { IfcStoreData } from './data-store-accessors.js';
import { entityAccessors } from './entity-source.js';

/**
 * Lightweight store accessor wiring for table-backed and synthetic stores that
 * never hold STEP on-demand property/quantity maps (`createSyntheticDataStore`,
 * `buildTabularDataStore`). Keeps those callers off `columnar-parser.ts` and
 * the STEP on-demand extractors.
 */
export function attachTableDataStoreAccessors(store: IfcStoreData): IfcDataStore {
  const full = store as IfcDataStore;
  Object.assign(full, entityAccessors(() => full));
  full.getProperties = (expressId) => full.properties.getForEntity(expressId);
  full.getQuantities = (expressId) => full.quantities.getForEntity(expressId);
  return full;
}
