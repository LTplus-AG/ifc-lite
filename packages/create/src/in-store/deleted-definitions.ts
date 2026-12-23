/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractPredefinedPropertySetNames, type IfcDataStore } from '@ifc-lite/parser';
import { PARAMETER_VALUES_SET, type EffectiveChange, type MutablePropertyView } from '@ifc-lite/mutations';

/**
 * The property and quantity set records `source` no longer has, although its
 * relationships still list them until export. A deletion by name hides every set
 * of that name; one by GlobalId hides only that set, so a derived element must
 * still get its namesakes (#14560).
 */
export function deletedDefinitions(view: MutablePropertyView | null, source: number): (id: number, type: string | null | undefined, attributes: readonly unknown[]) => boolean {
  const changes = (view?.getEffectiveChanges(source) ?? []).filter(change => change.entityId === source
    && (change.kind === 'pset-deleted' || change.kind === 'qset-deleted'));
  return (id, type, [globalId, , name]) => {
    const definition = type?.toUpperCase();
    const kind = definition === 'IFCELEMENTQUANTITY' ? 'qset-deleted' : 'pset-deleted';
    // A detach never applies to a predefined set, and export ignores it there as well (#14584).
    const detachable = definition === 'IFCPROPERTYSET' || definition === 'IFCELEMENTQUANTITY';
    return changes.some(change => change.kind === kind && (detachable || change.setGlobalId === undefined) && (change.setExpressId !== undefined
      ? change.setExpressId === id
      : typeof name === 'string' && change.setName === name
        && (change.setGlobalId === undefined || change.setGlobalId === globalId)));
  };
}

/** Repeat the source's detaches by GlobalId on `target`. A host that reads the new
 * element through its source would otherwise show the detached sets on it again. */
export function carryDetachedSets(store: IfcDataStore, view: MutablePropertyView, target: number, changes: readonly EffectiveChange[]): void {
  const detached = changes.filter(change => change.setGlobalId !== undefined);
  if (!detached.length) return;
  // The view refuses a detach under the name of a read-only set the target has.
  // Without it only such a host's list differs: the target is not related to the detached set.
  const readOnly = new Set([PARAMETER_VALUES_SET, ...extractPredefinedPropertySetNames(store, view.resolveBaseEntityId(target), view, target)]);
  // Replayed, because the target's own relationships do not list these sets.
  view.applyMutations(detached.filter(({ kind, setName }) => kind === 'qset-deleted' || !readOnly.has(setName!))
    .map(({ kind, setName, setGlobalId, setExpressId }) => ({
      id: '', timestamp: 0, modelId: '', entityId: target, type: kind === 'qset-deleted' ? 'DETACH_QUANTITY_SET' : 'DETACH_PROPERTY_SET',
      psetName: setName, setGlobalId, ...(setExpressId !== undefined && { setExpressId }),
    })));
}
