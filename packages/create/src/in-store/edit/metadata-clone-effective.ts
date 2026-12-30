/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { extractPropertiesOnDemand, extractQuantitiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { PARAMETER_VALUES_SET, propertyKey, quantityKey, type Mutation, type EffectiveChange, type MutablePropertyView, type StoreEditor } from '@ifc-lite/mutations';
import { unroundedPropertyValue } from '@ifc-lite/export/step-records';
import { copiedUnits } from '../copied-quantity-unit.js';
import { carryDetachedSets } from '../deleted-definitions.js';

/** #7251: virtual and edited source sets have effective values that raw
 * relationship sharing cannot carry. Use the same overlay API after memberships,
 * preserving the native builder's same-name metadata priority. Current edits
 * are authoritative; append-only history must never resurrect an undone set. */
const writesByEditor = new WeakMap<StoreEditor, number>();
const MAX_EFFECTIVE_METADATA_WRITES = 10000;

/** Atomic split/copy batches share one draft editor; the budget therefore covers
 * the complete operation, including assembly parts and repeated source copies.
 * `sourceChanges` is the source's change list where the caller has it (#14881). */
export function cloneEffectiveMetadata(view: MutablePropertyView, editor: StoreEditor, source: number, targets: number[], store: IfcDataStore, sourceChanges?: readonly EffectiveChange[], existingPropertyNames?: (target: number) => ReadonlySet<string>): void {
  if (!view.hasChanges(source)) return;
  // Older structural implementations may ignore the new optional entity ID.
  const changes = (sourceChanges ?? view.getEffectiveChanges(source)).filter(row => row.entityId === source);
  const propertyNames = new Set(changes.filter(row => row.kind === 'pset-added' || row.kind === 'property').map(row => row.setName));
  const quantityNames = new Set(changes.filter(row => row.kind === 'qset-added' || row.kind === 'quantity').map(row => row.setName));
  // Whole-set additions group their members in the change list. A prior copy
  // can still carry DELETE overrides against its saved definitions (#9352).
  // Read those definitions, then consult current overrides rather than history.
  const baseId = view.resolveBaseEntityId(source);
  const savedProperties = extractPropertiesOnDemand(store, baseId, view, source);
  const savedQuantities = extractQuantitiesOnDemand(store, baseId, view);
  for (const set of savedProperties) {
    if (!propertyNames.has(set.name)) continue;
    for (const member of set.properties) if (view.getPropertyMutation(source, set.name, member.name)?.operation === 'DELETE'
      && !changes.some(row => row.kind === 'property' && row.setName === set.name && row.name === member.name)) {
      changes.push({ entityId: source, kind: 'property', setName: set.name, name: member.name, deleted: true });
    }
  }
  for (const set of savedQuantities) {
    if (!quantityNames.has(set.name)) continue;
    for (const member of set.quantities) if (view.getQuantityMutation(source, set.name, member.name)?.operation === 'DELETE'
      && !changes.some(row => row.kind === 'quantity' && row.setName === set.name && row.name === member.name)) {
      changes.push({ entityId: source, kind: 'quantity', setName: set.name, name: member.name, deleted: true });
    }
  }
  const deletedProperties = new Set<string>();
  const pathOf = (set: string, name: string) => JSON.stringify([set, name]); // `A:B` with `C` is not `A` with `B:C`
  for (const change of changes) if (change.kind === 'property' && change.deleted && change.setName !== undefined && change.name !== undefined) {
    deletedProperties.add(pathOf(change.setName, change.name));
  }
  // A readerless view sees only its own writes. Project them over the saved
  // members before deciding that a deletion emptied the entire set (#14977).
  const propertiesOf = (id: number) => view.getForEntity(id, view.hasPropertyBase?.() === false
    ? base => (id === source ? savedProperties : extractPropertiesOnDemand(store, base, view, id)).map(set => ({
      ...set, globalId: set.globalId ?? '',
      // A detach follows the native record even when its GlobalId changes.
      ...('expressId' in set && { expressId: set.expressId }),
    })) : undefined);
  const sourceProperties = propertiesOf(source);
  const sourceQuantities = view.getQuantitiesForEntity(source, view.hasQuantityBase?.() === false ? () => savedQuantities : undefined);
  const properties = namedMembers(sourceProperties.filter(set => !set.predefined && propertyNames.has(set.name)), set => set.properties)
    .map(set => ({ ...set, members: set.members.map(property => ({ ...property, value: unroundedPropertyValue(store, view, source, set.name, property) })) }));
  const quantities = namedMembers(sourceQuantities.filter(set => quantityNames.has(set.name)), set => set.quantities).filter(set => set.members.length > 0);
  const writes = targets.length * (properties.reduce((sum, set) => sum + 1 + set.members.length
    + set.members.filter(property => property.dataType !== undefined).length, 0)
    + quantities.reduce((sum, set) => sum + 1 + set.members.length
      + set.members.filter(quantity => view.getQuantityMutation(source, set.name, quantity.name, { includeReplaced: true })?.unitRemoved).length, 0)
    + changes.filter(change => change.deleted || change.setGlobalId !== undefined).length);
  const total = (writesByEditor.get(editor) ?? 0) + writes;
  if (total > MAX_EFFECTIVE_METADATA_WRITES) throw new Error('Effective metadata cloning exceeds 10000 writes in one operation; no metadata is silently omitted');
  writesByEditor.set(editor, total);
  const units = copiedUnits(store, view, source);
  for (const target of targets) {
    const targetSets = propertiesOf(target), existingProperties = new Set([...targetSets.map(set => set.name), ...(existingPropertyNames?.(target) ?? [])]);
    // The inputs of a parametric object are read-only: such a target keeps its own, whatever the source changed in a set of that name.
    const inputs = targetSets.some(set => set.globalId === PARAMETER_VALUES_SET) ? PARAMETER_VALUES_SET : undefined;
    const existingQuantities = new Set(view.getQuantitiesForEntity(target).map(set => set.name));
    let relatedSets: ReadSets | undefined;
    for (const set of properties) {
      if (set.name === inputs) continue;
      if (existingProperties.has(set.name)) {
        if (readsSameSet(set.name, sourceProperties, targetSets)) carrySharedPropertyEdits(view, source, target, set);
        continue;
      }
      const edits = editsWithoutRename(view, source, set.name);
      const related = edits.length > 0 && !view.isPropertySetDeleted(source, set.name)
        && sharesFileSets(store, set.name, savedProperties, relatedSets ??= extractPropertiesOnDemand(store, view.resolveBaseEntityId(target), view, target));
      const propertyUnits = new Map(set.members.map(property => [property, units.property(property)] as const));
      const mutation = view.createPropertySet(target, set.name, set.members.map(property => ({ name: property.name, value: property.value, type: property.type, unit: propertyUnits.get(property),
        ...(related && property.dataType !== undefined && { dataType: property.dataType }) })));
      existingProperties.add(set.name);
      if (related) {
        // The view's reader does not show that the target has the saved sets (#15377). The created set shows
        // its members until then; as edits they would be saved from the text shown, which has no bounds or lists.
        keepOnlyEdits(view, mutation, edits);
        continue;
      }
      retainDeletedMembers(view, mutation, changes);
      if (view.isPropertySetDeleted(source, set.name)) retainDeletedSet(view, mutation);
      // The constructor preserves empty/null members; typed values also retain
      // their native declared data type through the normal mutation writer.
      for (const property of set.members) if (property.dataType !== undefined && !deletedProperties.has(pathOf(set.name, property.name))) {
        view.setProperty(target, set.name, property.name, property.value, property.type, propertyUnits.get(property), false, property.dataType);
      }
    }
    // The source hides a saved set that the copy was not linked to. Once a host
    // reads the copy through its source, only this mask keeps the set away.
    carryDetachedSets(store, editor, target, changes);
    // The target may share a predefined set of the name, which stays (#14924).
    for (const { kind, setName, setGlobalId } of changes) {
      if (setName === undefined || setName === inputs || setGlobalId !== undefined) continue;
      if (kind === 'pset-deleted' && !existingProperties.has(setName)) retainDeletedSet(view, view.deletePropertySet(target, setName, { besidePredefined: true }));
      if (kind === 'qset-deleted' && !existingQuantities.has(setName)) retainDeletedSet(view, view.deleteQuantitySet(target, setName));
    }
    for (const change of changes) {
      if (!change.deleted || change.setName === undefined || change.setName === inputs) continue;
      if (change.kind === 'property' && !properties.some(set => set.name === change.setName)) retainDeletedSet(view, view.deletePropertySet(target, change.setName, { besidePredefined: true }));
      if (change.kind === 'quantity' && !quantities.some(set => set.name === change.setName)) retainDeletedSet(view, view.deleteQuantitySet(target, change.setName));
    }
    for (const set of quantities) {
      if (set.name === inputs || existingQuantities.has(set.name)) continue;
      const quantityUnits = set.members.map((quantity, i) => units.quantity(set.from[i], quantity));
      const mutation = view.createQuantitySet(target, set.name, set.members.map((quantity, i) => ({ name: quantity.name, value: quantity.value, quantityType: quantity.type, unit: quantityUnits[i] ?? undefined })));
      retainDeletedMembers(view, mutation, changes);
      if (view.isQuantitySetDeleted(source, set.name)) retainDeletedSet(view, mutation);
      // The copy may read the source's saved set, so a unit the session removed is removed here as well.
      set.members.forEach((quantity, i) => { if (quantityUnits[i] === null) view.setQuantity(target, set.name, quantity.name, quantity.value, quantity.type, null); });
      existingQuantities.add(set.name);
    }
  }
}

/** Named mutations claim the first owning instance of each member. Keep that
 * priority in the overlay while export retains the distinct saved definitions.
 * `from` holds the set each member was read from. */
function namedMembers<S extends { name: string }, M extends { name: string }>(
  sets: readonly S[], members: (set: S) => readonly M[],
): { name: string; members: M[]; from: S[] }[] {
  const groups = new Map<string, { name: string; members: M[]; from: S[]; names: Set<string> }>();
  for (const set of sets) {
    const group = groups.get(set.name) ?? { name: set.name, members: [], from: [], names: new Set<string>() };
    for (const member of members(set)) if (!group.names.has(member.name)) {
      group.names.add(member.name); group.members.push(member); group.from.push(set);
    }
    groups.set(set.name, group);
  }
  return [...groups.values()];
}

/** Whether both elements read a set of this name from the same saved record, by
 * its GlobalId. A set that a builder wrote for the target has its own. */
function readsSameSet(name: string, source: readonly { name: string; globalId?: string }[], target: readonly { name: string; globalId?: string }[]): boolean {
  const saved = new Set(source.filter(set => set.name === name).map(set => set.globalId ?? ''));
  return target.some(set => set.name === name && saved.has(set.globalId ?? ''));
}

type ReadSets = ReturnType<typeof extractPropertiesOnDemand>;
type SetEdits = ReturnType<MutablePropertyView['getPropertyMutationsForSet']>;

/** The session's edits in a set of `source`, or none when one is a rename: it can reach another set too. */
function editsWithoutRename(view: MutablePropertyView, source: number, setName: string): SetEdits {
  const edits = view.getPropertyMutationsForSet(source, setName);
  return edits.some(([, edit]) => edit.renamedFrom || edit.renameRemoval || edit.renameDestination) ? [] : edits;
}

/** Whether every set of this name that the source has is a record of the file that the target is related to as well. */
function sharesFileSets(store: IfcDataStore, name: string, source: ReadSets, target: ReadSets): boolean {
  const recordsOf = (sets: ReadSets) => sets.filter(set => set.name === name)
    .map(set => 'expressId' in set && typeof set.expressId === 'number' ? set.expressId : null);
  const own = recordsOf(source), related = new Set(recordsOf(target));
  // @raw-entity-enumeration-ok point lookup: whether the file itself holds a set that was read with the session's edits
  return own.length > 0 && own.every(id => id !== null && related.has(id) && store.entityIndex.byId.has(id));
}

/** Leave only `edits` of what `mutation` wrote: export then takes every other member from the saved set. */
function keepOnlyEdits(view: MutablePropertyView, mutation: Mutation, edits: SetEdits): void {
  const after = mutation.setOverlay?.after;
  if (after?.kind !== 'property') throw new Error('Property set creation must journal its set overlay');
  // An edit that kept the file's unit does not name it, but beside a created member the row must have the same unit.
  const units = new Map(after.created?.properties.map(({ name, unit }) => [name, unit] as const));
  after.entries = edits.map(([name, edit]) => [propertyKey(after.entityId, after.setName, name),
    { ...edit, ...(edit.operation === 'SET' && units.has(name) && { unit: units.get(name) }) }]);
  view.restoreSetOverlay(after);
}

/** The target already reads the source's saved set, without the session's edits.
 * Give it the same edits over that set: the shared record stays untouched, and
 * export writes the target its own set, with every unedited member as saved. */
function carrySharedPropertyEdits(view: MutablePropertyView, source: number, target: number, set: { name: string; members: Parameters<MutablePropertyView['createPropertySet']>[2] }): void {
  const edits = view.getPropertyMutationsForSet(source, set.name);
  if (!edits.length || view.getPropertyMutationsForSet(target, set.name).length > 0) return;
  // With no reader a later copy discovers SETs through the session's created
  // set. Keep only those members there. The rest retain their IFC records.
  const written = view.hasPropertyBase?.() === false
    ? new Set(edits.filter(([, edit]) => edit.operation === 'SET').map(([name]) => name)) : undefined;
  // Each member names the unit of its edit, not the file's: the set overlay is refused if they differ.
  const units = new Map(edits.map(([name, edit]) => [name, edit.unit]));
  const members = written ? set.members.filter(member => written.has(member.name)).map(member => ({ ...member, unit: units.get(member.name) })) : set.members;
  // Only the ordinary set is edited if a predefined one shares its name.
  const mutation = view.createPropertySet(target, set.name, members, true);
  const after = mutation.setOverlay?.after;
  if (after?.kind !== 'property') throw new Error('Property set creation must journal its set overlay');
  if (!written || !members.length) after.created = null;
  after.entries = edits.map(([name, edit]) => [propertyKey(target, set.name, name), { ...edit }]);
  // A renamed member keeps the unit and scale of the property it was: the set overlay is refused without them.
  const origins = new Map(edits.map(([name, edit]) => [name, edit.renamedFrom?.property]));
  if (after.created) after.created = { ...after.created, properties: after.created.properties.map(p => {
    const origin = origins.get(p.name);
    return origin ? { ...origin, name: p.name } : p;
  }) };
  view.restoreSetOverlay(after);
}

/** A whole-set snapshot journals deleted members too, so Undo/Redo and export
 * cannot resurrect a saved member absent from the effective source (#9296). */
function retainDeletedMembers(view: MutablePropertyView, mutation: Mutation, changes: readonly EffectiveChange[]): void {
  const after = mutation.setOverlay?.after;
  if (!after) return;
  const deleted = changes.filter(change => change.deleted && change.setName === after.setName && change.name !== undefined
    && change.kind === (after.kind === 'property' ? 'property' : 'quantity'));
  if (!deleted.length) return;
  if (after.kind === 'property') for (const change of deleted) {
    after.entries = after.entries.filter(([key]) => key !== propertyKey(after.entityId, after.setName, change.name!));
    after.entries.push([propertyKey(after.entityId, after.setName, change.name!), { operation: 'DELETE' }]);
  }
  else for (const change of deleted) {
    after.entries = after.entries.filter(([key]) => key !== quantityKey(after.entityId, after.setName, change.name!));
    after.entries.push([quantityKey(after.entityId, after.setName, change.name!), { operation: 'DELETE' }]);
  }
  view.restoreSetOverlay(after);
}

/** The target's saved definitions are reached through new relationships, so its
 * ordinary source-id extractor cannot see the set that this mask must hide. */
function retainDeletedSet(view: MutablePropertyView, mutation: Mutation): void {
  const after = mutation.setOverlay?.after;
  if (!after) throw new Error('Metadata deletion must journal its set overlay');
  after.masked = true;
  view.restoreSetOverlay(after);
}
