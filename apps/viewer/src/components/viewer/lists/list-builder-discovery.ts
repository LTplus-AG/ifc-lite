/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import { ENTITY_ATTRIBUTES, type DiscoveredColumns } from '@ifc-lite/lists';
import type { FederatedModel } from '@/store/types';
import { discoverFilterValues } from '@/lib/search/filter-schema';
import { getLegacyMutationView } from '@/sdk/adapters/model-compat';

export interface StoreWithView {
  store: IfcDataStore;
  view: MutablePropertyView | undefined;
}

export interface ListConditionValues {
  materials: string[];
  classifications: string[];
  propertyValues: Map<string, string[]>;
}

/** Pair each list source with its own live overlay, including legacy mode. */
export function storesWithMutationViews(
  stores: readonly IfcDataStore[],
  models: ReadonlyMap<string, FederatedModel>,
  mutationViews: ReadonlyMap<string, MutablePropertyView>,
  modelIds?: readonly string[],
): StoreWithView[] {
  const viewsByStore = new Map(Array.from(models.values(), (model) => [
    model.ifcDataStore, mutationViews.get(model.id),
  ] as const));
  return stores.map((store, index) => {
    const modelId = modelIds?.[index];
    const view = models.size > 0
      ? modelId ? mutationViews.get(modelId) : viewsByStore.get(store)
      : getLegacyMutationView(mutationViews);
    return { store, view };
  });
}

/** Merge sampled condition suggestions from every live model. */
export function discoverConditionValues(stores: readonly StoreWithView[]): ListConditionValues {
  const materials = new Set<string>();
  const classifications = new Set<string>();
  const propertyValues = new Map<string, Set<string>>();
  for (const { store, view } of stores) {
    const values = discoverFilterValues(store, view);
    values.materials.forEach((name) => materials.add(name));
    values.classifications.forEach((name) => classifications.add(name));
    for (const [key, entries] of values.propertyValues) {
      let bucket = propertyValues.get(key);
      if (!bucket) { bucket = new Set(); propertyValues.set(key, bucket); }
      for (const value of entries) bucket.add(value);
    }
  }
  const sort = (values: Set<string>) => Array.from(values).sort();
  return {
    materials: sort(materials),
    classifications: sort(classifications),
    propertyValues: new Map(Array.from(propertyValues, ([key, values]) => [key, sort(values)])),
  };
}

/** Union per-provider complete-discovery results into one sorted column set. */
export function mergeDiscoveredColumns(parts: DiscoveredColumns[]): DiscoveredColumns {
  const properties = new Map<string, Set<string>>();
  const quantities = new Map<string, Set<string>>();
  const merge = (target: Map<string, Set<string>>, src: Map<string, string[]>) => {
    for (const [k, arr] of src) {
      let b = target.get(k);
      if (!b) { b = new Set(); target.set(k, b); }
      for (const v of arr) b.add(v);
    }
  };
  for (const d of parts) { merge(properties, d.properties); merge(quantities, d.quantities); }
  const toSorted = (m: Map<string, Set<string>>) => {
    const out = new Map<string, string[]>();
    for (const [k, s] of m) out.set(k, Array.from(s).sort());
    return out;
  };
  return { attributes: [...ENTITY_ATTRIBUTES], properties: toSorted(properties), quantities: toSorted(quantities) };
}
