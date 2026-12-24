/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** The conflicts that keep two views from being merged, also those that only undo would bring back (#14779). */
import type { CompoundInverse } from './compound-inverse.js';
import type { CompoundRecord } from './compound-recording.js';
import type { OverlaySnapshot } from './cooperative-overlay-access.js';

function setTarget(key: string): number {
  return Number(key.slice(0, key.indexOf(':')));
}

function structuralIds(state: OverlaySnapshot): number[] {
  return [
    ...state.newEntities.keys(),
    ...state.tombstones, ...state.forgottenCreatedEntities, ...state.forgottenEntityOverlay.keys(),
    ...state.entityAliases.keys(), ...state.entityAliases.values(),
    ...state.typeMutations.keys(), ...state.positionalAttrMutations.keys(),
  ];
}

/** Entities the records of a session name, collected in one pass. An edit back to the old value counts, unlike in `getEffectiveChanges`. */
export function editedIds(state: OverlaySnapshot): Set<number> {
  return new Set([
    ...structuralIds(state), ...state.attributeKeysByEntity.keys(),
    ...state.propertyKeysByEntity.keys(), ...state.quantityKeysByEntity.keys(),
    ...Array.from(changedSets(state, 'property'), setTarget),
    ...Array.from(changedSets(state, 'quantity'), setTarget),
  ]);
}

function changedSets(state: OverlaySnapshot, kind: 'property' | 'quantity'): Set<string> {
  const property = kind === 'property';
  const result = new Set(property ? state.deletedPsets : state.deletedQsets);
  for (const [id, rows] of state.detachedSets) {
    for (const row of rows.values()) if (row.kind === kind) result.add(id + ':' + row.name);
  }
  // Redo restores the whole matching set snapshot, including its detach
  // masks. An undone selector still owns that target in the merged journal.
  const detach = property ? 'DETACH_PROPERTY_SET' : 'DETACH_QUANTITY_SET';
  for (const row of state.mutationHistory) {
    const snapshot = row.setOverlay?.after;
    if (snapshot?.kind === kind) result.add(snapshot.entityId + ':' + snapshot.setName);
    else if (row.type === detach && row.psetName !== undefined) result.add(row.entityId + ':' + row.psetName);
  }
  for (const [id, sets] of property ? state.newPsets : state.newQsets) {
    for (const name of sets.keys()) result.add(id + ':' + name);
  }
  return result;
}

function modifiedSets(state: OverlaySnapshot, kind: 'property' | 'quantity'): Set<string> {
  const result = changedSets(state, kind);
  const rows = kind === 'property' ? state.propertyMutations : state.quantityMutations;
  const targets = kind === 'property' ? state.propertyTargets : state.quantityTargets;
  for (const key of rows.keys()) {
    const target = targets.get(key);
    if (!target) throw new Error('An overlay edit has no set target.');
    result.add(setTarget(key) + ':' + target[0]);
  }
  return result;
}

/** Refuse edits of a whole element or a whole set that the other state has edits on. */
export function assertCompatible(from: OverlaySnapshot, other: OverlaySnapshot, why = ''): void {
  const otherEntities = editedIds(other);
  for (const id of structuralIds(from)) {
    if (otherEntities.has(id)) throw new Error(`Conflicting overlay edits on entity #${id}${why}.`);
  }
  for (const kind of ['property', 'quantity'] as const) {
    const otherSets = modifiedSets(other, kind);
    for (const key of changedSets(from, kind)) {
      if (otherSets.has(key)) throw new Error(`Conflicting overlay edits on ${kind} set ${key}${why}.`);
    }
  }
}

type Entries = CompoundInverse['maps'][number]['entries'];

/** Add what `entries` bring back to `target`. An edited value counts as it is in `current`. */
function bringBack(target: Map<unknown, unknown>, entries: Entries, current: Map<unknown, unknown> | undefined): void {
  for (const { key, present, value, nested } of entries) {
    if (nested?.kind === 'map') {
      const row = current?.get(key), members = (target.get(key) ?? new Map()) as Map<unknown, unknown>;
      bringBack(members, nested.entries, row instanceof Map ? row : undefined);
      if (members.size) target.set(key, members);
    } else if (nested?.kind === 'set') {
      const members = nested.entries.filter(entry => entry.present).map(entry => entry.key);
      if (members.length) target.set(key, new Set([...(target.get(key) ?? []) as Set<unknown>, ...members]));
    } else if (!nested ? present : current?.has(key)) target.set(key, nested ? current?.get(key) : value);
  }
}

/** All that undo of the records brings back, as one state. `clear()` leaves it nowhere else. */
function broughtBack(state: OverlaySnapshot, records: readonly CompoundRecord[]): OverlaySnapshot {
  const result: OverlaySnapshot = { ...state };
  for (const [field, value] of Object.entries(state)) {
    if (value instanceof Map) Object.assign(result, { [field]: new Map() });
    else if (value instanceof Set) Object.assign(result, { [field]: new Set() });
  }
  result.mutationHistory = records.flatMap(({ inverse }) => inverse.history.map(row => row.mutation));
  for (const { inverse } of records) {
    for (const { field, entries } of inverse.maps) {
      bringBack(result[field] as Map<unknown, unknown>, entries, state[field] as Map<unknown, unknown>);
    }
    for (const { field, entries } of inverse.sets) {
      for (const { key, present } of entries) if (present) (result[field] as Set<unknown>).add(key);
    }
  }
  // A value that only changed kept its set, which the records then do not name.
  for (const [rows, targets, kept] of [[result.propertyMutations, result.propertyTargets, state.propertyTargets],
    [result.quantityMutations, result.quantityTargets, state.quantityTargets]] as const) {
    for (const key of rows.keys()) {
      const target = targets.get(key) ?? kept.get(key);
      if (target) targets.set(key, target);
      else rows.delete(key); // The record that removed the set later names both.
    }
  }
  return result;
}

interface Side { state: OverlaySnapshot; records: readonly CompoundRecord[] }

/** Undo must not bring back an edit that a merge of the two views would refuse, or overwrite one that undo in the other view brings back. */
export function assertUndoCompatible(left: Side, right: Side): void {
  const why = ', which undo of a compound edit would bring back';
  const [a, b] = [left, right].map(({ state, records }) => records.length ? broughtBack(state, records) : undefined);
  for (const [from, other] of [[a, right.state], [b, left.state], [a, b]]) {
    if (!from || !other) continue;
    assertCompatible(from, other, why);
    assertCompatible(other, from, why);
  }
  if (!a || !b) return;
  for (const field of ['attributeMutations', 'propertyMutations', 'quantityMutations'] as const) {
    for (const key of a[field].keys()) if (b[field].has(key)) throw new Error(`Conflicting overlay edits on ${key}${why}.`);
  }
}
