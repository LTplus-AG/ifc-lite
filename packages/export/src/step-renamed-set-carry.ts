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
import { copySetIdentity } from './step-overlay-property-base.js';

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
export type CarriedQuantityEdits = Map<QuantitySet, Map<string, Readonly<QuantityMutation> | undefined>>;

/** Carry un-migrated pending quantity edits from prior names onto renamed type-owned quantity sets. */
export function carryRenamedTypeQuantityEdits(
  view: MutablePropertyView,
  entityId: number,
  ownBase: readonly QuantitySet[],
  sourceBase: readonly { readonly name: string; readonly globalId?: string; readonly quantities: readonly { name: string }[] }[],
  projected: QuantitySet[],
  qsetNames: Set<string>,
  carried: CarriedQuantityEdits,
): QuantitySet[] {
  const prior = new Map<QuantitySet, Set<string>>();
  const fileNames = new Map<QuantitySet, string>();
  const fileMembers = new Map<QuantitySet, Set<string>>();
  const byId = new Map<number, QuantitySet>();
  for (const set of ownBase) {
    const id = (set as { expressId?: number }).expressId;
    if (id !== undefined) byId.set(id, set);
    const file = sourceBase.find(s => id !== undefined && 'expressId' in s && s.expressId === id)
      ?? sourceBase.find(s => set.globalId && s.globalId === set.globalId);
    const names = new Set(id === undefined ? [] : getPriorSetNames(view, id));
    if (file) {
      fileNames.set(set, file.name);
      fileMembers.set(set, new Set(file.quantities.map(q => q.name)));
      names.add(file.name);
    }
    names.delete(set.name);
    if (names.size) prior.set(set, names);
  }
  if (!prior.size) return projected;
  const aliases = new Set([...prior.values()].flatMap(names => [...names]));

  // A file-only reader has one overlay slot per address. Keep the last
  // write per native owner too, since a sibling can reuse that exact slot.
  const namesAtWrite = new Map(fileNames);
  const address = (set: string, name: string) => JSON.stringify([set, name]);
  type Write = { owner?: QuantitySet; order: number; edit: QuantityMutation };
  const history = new Map<string, Map<QuantitySet | undefined, Write>>();
  function ownerOf(setName: string, name: string, names?: Map<QuantitySet, string>) {
    const matches = ownBase.filter(s => (names ? names.get(s) : s.name) === setName);
    return matches.find(s => names ? fileMembers.get(s)?.has(name) : s.quantities.some(q => q.name === name)) ?? matches[0];
  }
  for (const [order, row] of (view.getMutations?.() ?? []).entries()) {
    if (row.undone) continue;
    const set = byId.get(row.entityId);
    if (set && ((row.type === 'UPDATE_ATTRIBUTE' && row.attributeName === 'Name')
      || (row.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && row.attributeName === '@2'))) {
      namesAtWrite.set(set, typeof row.newValue === 'string' ? row.newValue : '');
    }
    const oldName = row.psetName;
    if (row.entityId !== entityId || oldName === undefined || !aliases.has(oldName) || !row.type.endsWith('_QUANTITY')) continue;
    const record = (name: string, edit: QuantityMutation) => {
      const key = address(oldName, name);
      const owner = ownerOf(oldName, name, namesAtWrite);
      let writes = history.get(key);
      if (!writes) history.set(key, writes = new Map());
      // Iteration order identifies the owner of the live overlay slot.
      writes.delete(owner);
      writes.set(owner, { owner, order, edit });
    };
    if (row.propName) {
      if (row.type === 'DELETE_QUANTITY') record(row.propName, { operation: 'DELETE' });
      else if (typeof row.newValue === 'number') record(row.propName, {
        operation: 'SET', value: row.newValue, quantityType: row.quantityType,
        unit: row.unitFromFile ? undefined : row.unit, unitRemoved: row.unitRemoved, unitSiScale: row.unitSiScale,
      });
    } else if (row.type === 'CREATE_QUANTITY') {
      const members: unknown = row.newValue;
      if (Array.isArray(members)) for (const member of members) {
        if (typeof member?.name === 'string' && typeof member.value === 'number') {
          record(member.name, { operation: 'SET', value: member.value, quantityType: member.quantityType, unit: member.unit });
        }
      }
    }
  }

  const result = projected.map(set => copySetIdentity(set, { ...set, quantities: [...set.quantities] }));
  const projection = (base: QuantitySet) => result.find(s => base.globalId ? s.globalId === base.globalId : s.name === base.name);
  const consumed = new Map<string, Set<string>>();
  type Candidate = { oldName: string; mut: Readonly<QuantityMutation>; order?: number; displaced?: boolean };
  const moves = new Map<QuantitySet, Map<string, Candidate[]>>();
  function plan(base: QuantitySet | undefined, name: string, row: Candidate): void {
    if (!base || !prior.get(base)?.has(row.oldName) || !projection(base)) return;
    if (view.getQuantityMutation?.(entityId, base.name, name)) return;
    let members = moves.get(base);
    if (!members) moves.set(base, members = new Map());
    const rows = members.get(name) ?? [];
    rows.push(row);
    members.set(name, rows);
  }
  const seen = new Set<string>();
  function remember(oldName: string, name: string): void {
    if (!aliases.has(oldName)) return;
    const key = address(oldName, name);
    if (seen.has(key)) return;
    seen.add(key);
    const mut = view.getQuantityMutation?.(entityId, oldName, name);
    if (!mut || mut.setRenameSources?.length) return;
    const writes = [...history.get(key)?.values() ?? []];
    const write = writes.pop();
    for (const previous of writes) {
      plan(previous.owner, name, { oldName, mut: previous.edit, order: previous.order, displaced: true });
    }
    const base = write ? write.owner : ownerOf(oldName, name, fileNames)
      ?? [...prior].find(([, names]) => names.has(oldName))?.[0];
    plan(base, name, { oldName, mut, order: write?.order });
  }
  for (const change of view.getEffectiveChanges?.() ?? []) {
    if (change.entityId === entityId && change.kind === 'quantity' && change.setName !== undefined && change.name) {
      remember(change.setName, change.name);
    }
  }
  // A synthetic set can be hidden by a sibling taking its name. Its members
  // then appear in that sibling's projection. Deletions appear in neither.
  for (const set of projected) for (const member of set.quantities) remember(set.name, member.name);
  for (const [base, names] of prior) for (const oldName of names) {
    for (const member of base.quantities) remember(oldName, member.name);
  }

  function mark(set: QuantitySet, name: string, mutation?: Readonly<QuantityMutation>) {
    let edits = carried.get(set);
    if (!edits) carried.set(set, edits = new Map());
    edits.set(name, mutation);
  }
  for (const [base, members] of moves) for (const [name, rows] of members) {
    if (rows.length > 1 && rows.some(row => row.order === undefined)) {
      console.warn(`[ifc-lite] Cannot order pending edits for ${base.name}.${name} on #${entityId}. Keeping their original addresses.`);
      continue;
    }
    const { mut } = rows.reduce((a, b) => (a.order ?? -1) > (b.order ?? -1) ? a : b);
    const target = projection(base)!;
    const own = base.quantities.find(q => q.name === name);
    if (mut.operation === 'DELETE') {
      target.quantities = target.quantities.filter(q => q.name !== name);
    } else if (typeof mut.value === 'number') {
      const next: Quantity = {
        name, type: mut.quantityType ?? own?.type ?? 0, value: mut.value,
        unit: mut.unitRemoved ? undefined : (mut.unit ?? own?.unit),
      };
      const idx = target.quantities.findIndex(q => q.name === name);
      if (idx >= 0) target.quantities[idx] = next;
      else target.quantities.push(next);
    } else continue;
    mark(target, name, mut);
    qsetNames.add(base.name);
    for (const { oldName, displaced } of rows) {
      // A later owner now occupies this slot. Its projection is intentional.
      if (displaced) continue;
      let moved = consumed.get(oldName);
      if (!moved) consumed.set(oldName, moved = new Set());
      moved.add(name);
      const sibling = ownerOf(oldName, name);
      const copy = sibling && projection(sibling);
      if (!sibling || !copy) continue;
      // Undo the name-based projection on the sibling, including the unit
      // declaration the writer would otherwise read at the old address.
      copy.quantities = copy.quantities.filter(q => q.name !== name);
      const idx = sibling.quantities.findIndex(q => q.name === name);
      if (idx >= 0) copy.quantities.splice(idx, 0, sibling.quantities[idx]);
      mark(copy, name);
    }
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
