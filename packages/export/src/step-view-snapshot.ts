/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The copies of an edit view that an export reads. */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { StepExportOptions } from './step-exporter.js';
import { readStorePropertyBase } from './step-overlay-property-base.js';
import { exporterQuantityBase } from './step-property-set-collection.js';

/** The view copies reader functions. Give our fallback reader its own store
 * binding too, so reusing the live view elsewhere cannot redirect a paused read. */
export function snapshotStepView(view: MutablePropertyView): MutablePropertyView | undefined {
  const copy = view.snapshotForInspection?.();
  if (copy) view.onExportSnapshot?.(copy);
  const base = exporterQuantityBase.get(view);
  if (copy && base) exporterQuantityBase.set(copy, { store: base.store });
  return copy;
}

/** The view that a STEP export reads: `view`, or a copy in which the deletion of a set and the edits of
 * one of its name attached later are told apart by their records, as for any two sets of one name (#15377). */
export function settledStepView(store: IfcDataStore, view: MutablePropertyView, options: Pick<StepExportOptions, 'applyMutations'>): MutablePropertyView {
  if (options.applyMutations === false) return view;
  const settled = view.settledForFile?.(id => readStorePropertyBase(store, view, id)) ?? view;
  if (settled === view) return view;
  view.onExportSnapshot?.(settled);
  const base = exporterQuantityBase.get(view);
  if (base) exporterQuantityBase.set(settled, { store: base.store });
  return settled;
}
