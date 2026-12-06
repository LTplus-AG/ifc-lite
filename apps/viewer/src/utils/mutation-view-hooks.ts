/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lightweight WeakMap registry for mutation-view base-store ownership and
 * inspection snapshots. Separated from `configureMutationView.ts` so boot-time
 * store plumbing (`settled-store`, `mutation-view-store-binding`, `model-compat`)
 * does not pull `@ifc-lite/create`, `@ifc-lite/mutations`, or `@ifc-lite/parser`
 * into the cold startup bundle.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';

const baseStoreByView = new WeakMap<MutablePropertyView, IfcDataStore>();
const inspectionSource = new WeakMap<MutablePropertyView, MutablePropertyView>();

type MutationViewConfigurator = (mutationView: MutablePropertyView, dataStore: IfcDataStore) => void;
let configurator: MutationViewConfigurator | null = null;

/** Registered by `configureMutationView.ts` when loaded. */
export function registerMutationViewConfigurator(fn: MutationViewConfigurator): void {
  configurator = fn;
}

/** Record which store a view's base readers are bound to. */
export function setMutationViewBaseStore(view: MutablePropertyView, dataStore: IfcDataStore): void {
  baseStoreByView.set(view, dataStore);
}

/** The store `view`'s base readers currently read, or `undefined` if it was never configured here. */
export function mutationViewBaseStore(view: MutablePropertyView): IfcDataStore | undefined {
  return baseStoreByView.get(view);
}

/** Preserve source ownership alongside the detached overlay and base readers. */
export function snapshotMutationViewForInspection(view: MutablePropertyView): MutablePropertyView {
  const snapshot = view.snapshotForInspection();
  inspectionSource.set(snapshot, view);
  const base = baseStoreByView.get(view);
  if (base) baseStoreByView.set(snapshot, base);
  return snapshot;
}

/** Compare operation ownership against the live overlay across held rerenders. */
export function mutationViewIdentity(view: MutablePropertyView | undefined): MutablePropertyView | undefined {
  return view && (inspectionSource.get(view) ?? view);
}

/** Rebind an already-configured view to a newer source-backed store (#5672). */
export function rebindConfiguredMutationView(view: MutablePropertyView, dataStore: IfcDataStore): void {
  if (!configurator) {
    throw new Error('Mutation view configurator is not registered.');
  }
  configurator(view, dataStore);
}
