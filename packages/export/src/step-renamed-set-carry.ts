/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Helpers for carrying pending set edits across set-record renames during STEP
 * export (#15089):
 * 1. Preserving live siblings that take the old name of a `renameProperty`
 *    moved set while keeping the deleted source record available for unit,
 *    value, and GlobalId recovery.
 * 2. Carrying un-migrated pending edits on renamed type-owned quantity sets
 *    when the caller's view did not have a type-aware quantity extractor.
 */

import { getPriorSetNames, type MutablePropertyView, type QuantityMutation } from '@ifc-lite/mutations';
import type { Quantity, QuantitySet } from '@ifc-lite/data';

/** Set names on `entityId` that are `renamedFrom` sources of a `renameProperty` move. */
export function renamedPropertySourceNames(view: MutablePropertyView, entityId: number): Set<string> {
  const sources = new Set<string>();
  for (const set of view.getForEntity?.(entityId, () => []) ?? []) {
    if (set.renamedFrom) sources.add(set.renamedFrom);
  }
  return sources;
}

/** Whether `entityId` has any live (non-rename-removal) property edit directly under `setName`. */
export function hasLivePropertyEditForSet(view: MutablePropertyView, entityId: number, setName: string): boolean {
  for (const [, mut] of view.getPropertyMutationsForSet?.(entityId, setName) ?? []) {
    if (!mut.renameRemoval || mut.deleteAll) return true;
  }
  return false;
}

// Indexed by projected record, since another set can have the same name.
export type CarriedQuantityEdits = Map<QuantitySet, Map<string, Readonly<QuantityMutation>>>;

/** Carry un-migrated pending quantity edits from prior names onto renamed type-owned quantity sets. */
export function carryRenamedTypeQuantityEdits(
  view: MutablePropertyView,
  entityId: number,
  ownBase: readonly QuantitySet[],
  sourceBase: readonly { readonly name: string; readonly globalId?: string }[],
  projected: QuantitySet[],
  qsetNames: Set<string>,
  carried: CarriedQuantityEdits,
): QuantitySet[] {
  const liveNames = new Set(ownBase.map(set => set.name));
  const pendingBySet = new Map<string, Map<string, Readonly<QuantityMutation>>>();
  function remember(setName: string, name: string): void {
    const mut = view.getQuantityMutation?.(entityId, setName, name);
    if (!mut) return;
    let rows = pendingBySet.get(setName);
    if (!rows) pendingBySet.set(setName, rows = new Map());
    rows.set(name, mut);
  }
  for (const change of view.getEffectiveChanges?.() ?? []) {
    if (change.entityId !== entityId || change.kind !== 'quantity' || !change.setName || !change.name) continue;
    remember(change.setName, change.name);
  }
  // A reader unaware of type-owned sets creates a synthetic set. Its effective
  // change is just qset-added, so read the individual edits from its members.
  const synthetic = projected.filter(set => !set.globalId && !liveNames.has(set.name));
  for (const set of synthetic) {
    for (const member of set.quantities) remember(set.name, member.name);
  }

  const result = projected.map(set => ({ ...set, quantities: [...set.quantities] }));
  const consumed = new Map<string, Set<string>>();
  for (const current of ownBase) {
    const setId = (current as { expressId?: number }).expressId;
    const priorNames = new Set<string>();
    if (setId !== undefined) {
      for (const name of getPriorSetNames(view, setId)) priorNames.add(name);
    }
    const fileMatch = current.globalId ? sourceBase.find(s => s.globalId === current.globalId) : undefined;
    if (fileMatch && fileMatch.name !== current.name) priorNames.add(fileMatch.name);
    priorNames.delete(current.name);
    if (priorNames.size === 0) continue;

    const target = result.find(set => (current.globalId ? set.globalId === current.globalId : set.name === current.name));
    if (!target) continue;

    let applied = false;
    for (const oldName of priorNames) {
      if (liveNames.has(oldName)) continue;
      // A deletion has no synthetic member to enumerate. Only native
      // members can reappear, so consult their exact old overlay addresses.
      for (const member of current.quantities) {
        if (view.getQuantityMutation?.(entityId, oldName, member.name)?.operation === 'DELETE') {
          remember(oldName, member.name);
        }
      }
      const rows = pendingBySet.get(oldName);
      if (!rows) continue;
      for (const [name, mut] of rows) {
        if (view.getQuantityMutation?.(entityId, current.name, name)) continue;
        if (mut.operation === 'DELETE') {
          target.quantities = target.quantities.filter(q => q.name !== name);
        } else if (mut.operation === 'SET' && typeof mut.value === 'number') {
          const idx = target.quantities.findIndex(q => q.name === name);
          const next: Quantity = {
            name,
            type: mut.quantityType ?? target.quantities[idx]?.type ?? 0,
            value: mut.value,
            unit: mut.unitRemoved ? undefined : (mut.unit ?? target.quantities[idx]?.unit),
          };
          if (idx >= 0) target.quantities[idx] = next;
          else target.quantities.push(next);
        } else continue;
        let edits = carried.get(target);
        if (!edits) carried.set(target, edits = new Map());
        edits.set(name, mut);
        applied = true;
        let moved = consumed.get(oldName);
        if (!moved) consumed.set(oldName, moved = new Set());
        moved.add(name);
        rows.delete(name);
      }
    }
    if (applied) qsetNames.add(current.name);
  }
  // Leave conflicting members where they were. Only an emptied synthetic
  // source disappears. Native empty sets still drive ownership removal.
  return result.filter(set => {
    const moved = consumed.get(set.name);
    if (set.globalId || !moved) return true;
    set.quantities = set.quantities.filter(q => !moved.has(q.name));
    if (set.quantities.length) return true;
    qsetNames.delete(set.name);
    return false;
  });
}
