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
import type { ClassificationInfo } from './classification-resolver.js';

const IFCX_PARSE_CLASSIFICATIONS_SYMBOL = Symbol.for('ifc-lite.ifcx.classifications');
const IFCX_CLASSIFICATIONS_SYMBOL = Symbol.for('ifc-lite.store.ifcxClassifications');

function readOptionalString(entry: object, key: string): string | undefined {
  const value: unknown = Reflect.get(entry, key);
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/**
 * Read resolved IFCX classifications carried on an `IfcxParseResult` via its
 * non-enumerable symbol, returning fresh cloned entries keyed by expressId.
 */
export function readIfcxClassifications(
  source: object,
): Map<number, ClassificationInfo[]> | undefined {
  const raw: unknown = Reflect.get(source, IFCX_PARSE_CLASSIFICATIONS_SYMBOL);
  if (!(raw instanceof Map) || raw.size === 0) return undefined;
  const resolved = new Map<number, ClassificationInfo[]>();
  for (const [id, list] of raw) {
    if (typeof id !== 'number' || !Array.isArray(list)) continue;
    const items: ClassificationInfo[] = [];
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      const system = readOptionalString(entry, 'system');
      const identification = readOptionalString(entry, 'identification');
      const name = readOptionalString(entry, 'name');
      const location = readOptionalString(entry, 'location');
      const description = readOptionalString(entry, 'description');
      if (!system && !identification && !name && !location && !description) continue;
      items.push({
        ...(system ? { system } : {}),
        ...(identification ? { identification } : {}),
        ...(name ? { name } : {}),
        ...(location ? { location } : {}),
        ...(description ? { description } : {}),
      });
    }
    if (items.length > 0) resolved.set(id, items);
  }
  return resolved.size > 0 ? resolved : undefined;
}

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
