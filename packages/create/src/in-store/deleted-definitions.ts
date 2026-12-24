/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { extractPredefinedPropertySetNames, extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { PARAMETER_VALUES_SET, type EffectiveChange, type MutablePropertyView, type Mutation, type StoreEditor } from '@ifc-lite/mutations';
import { createStyleEntityReader } from './style-entity-reader.js';

/**
 * The property and quantity set records `source` no longer has, although its
 * relationships still list them until export. A deletion by name hides every set
 * of that name; one by GlobalId hides only that set, so a derived element must
 * still get its namesakes (#14560). `sourceChanges` is the source's change list where the
 * caller has it: making it reads every quantity of the source from the file (#14881).
 */
export function deletedDefinitions(view: MutablePropertyView | null, source: number, sourceChanges?: readonly EffectiveChange[]): (id: number, type: string | null | undefined, attributes: readonly unknown[]) => boolean {
  const changes = (sourceChanges ?? view?.getEffectiveChanges(source) ?? []).filter(change => change.entityId === source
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
export function carryDetachedSets(store: IfcDataStore, editor: StoreEditor, target: number, changes: readonly EffectiveChange[]): void {
  const detached = changes.filter(change => change.setGlobalId !== undefined);
  if (!detached.length) return;
  const view = editor.getMutationView(), read = createStyleEntityReader(store, editor);
  // The view refuses a detach under the name of a read-only set the target has, or
  // one that selects another record. Without it only such a host's list differs:
  // the target is not related to the detached set.
  const base = view.resolveBaseEntityId(target);
  const readOnly = new Set([PARAMETER_VALUES_SET, ...extractPredefinedPropertySetNames(store, base, view, target)]);
  const listed = { 'pset-deleted': extractPropertiesOnDemand(store, base, view, target), 'qset-deleted': extractQuantitiesOnDemand(store, base, view) };
  const rows: Mutation[] = [];
  for (const { kind, setName, setGlobalId, setExpressId } of detached) {
    if (kind !== 'pset-deleted' && kind !== 'qset-deleted') continue;
    // A kept set may have taken over the GlobalId since, so select the record by what it is called now.
    // Replay refuses a blank GlobalId, so a cleared one keeps the selector of the detach.
    const now = setExpressId === undefined ? undefined : read(setExpressId)?.attributes;
    const name = typeof now?.[2] === 'string' ? now[2] : setName, globalId = typeof now?.[0] === 'string' && now[0].trim() ? now[0] : setGlobalId;
    if (name === undefined || (kind === 'pset-deleted' && readOnly.has(name))) continue;
    if (setExpressId !== undefined && listed[kind].some(set => set.name === name && set.globalId === globalId
      && 'expressId' in set && set.expressId !== setExpressId)) continue;
    rows.push({
      id: '', timestamp: 0, modelId: '', entityId: target, type: kind === 'qset-deleted' ? 'DETACH_QUANTITY_SET' : 'DETACH_PROPERTY_SET',
      psetName: name, setGlobalId: globalId, ...(setExpressId !== undefined && { setExpressId }),
    });
  }
  // Replayed, because the target's own relationships do not list these sets.
  view.applyMutations(rows);
}
