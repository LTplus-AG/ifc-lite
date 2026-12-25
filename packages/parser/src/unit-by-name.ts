/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from './columnar-parser.js';
import { EntityExtractor } from './entity-extractor.js';
import { resolveUnitByRef, type ResolvedUnit } from './project-units.js';

/** The unit records that say a size. */
const SIZED_UNITS = ['IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCCONVERSIONBASEDUNITWITHOFFSET', 'IFCDERIVEDUNIT'];

const byName = new WeakMap<object, ReadonlyMap<string, ResolvedUnit | null>>();

/**
 * The unit of the file that a property's `unit` names. An edited value has the name alone, without a size: one that
 * came with a copied element, or from a list of changes. `null` when the file has no such unit, or has the name for
 * units of different sizes: what the name alone would mean is a guess (#14926).
 */
export function fileUnitByName(store: IfcDataStore, name: string): ResolvedUnit | null {
  if (!store.source?.length || !store.entityIndex) return null;
  let units = byName.get(store.entityIndex);
  if (!units) byName.set(store.entityIndex, units = readUnits(store));
  return units.get(name) ?? null;
}

function readUnits(store: IfcDataStore): ReadonlyMap<string, ResolvedUnit | null> {
  const units = new Map<string, ResolvedUnit | null>(), extractor = new EntityExtractor(store.source);
  for (const type of SIZED_UNITS) {
    // @raw-entity-enumeration-ok the name of a unit was read from the file's own unit records
    for (const id of store.entityIndex.byType.get(type) ?? []) {
      const entry = resolveUnitByRef(extractor, store.entityIndex, id);
      if (!entry || entry.monetary) continue;
      const { symbol, siScale, siOffset } = entry.resolved, known = units.get(symbol);
      const normalized = siOffset === 0 ? { symbol, siScale } : entry.resolved;
      const same = known === undefined || (known?.siScale === siScale && (known?.siOffset ?? 0) === (siOffset ?? 0));
      units.set(symbol, same ? normalized : null);
    }
  }
  return units;
}
