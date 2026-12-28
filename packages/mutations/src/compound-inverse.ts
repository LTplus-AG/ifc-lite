/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Package-private touched-entry inverse. Prior unchanged graphs and journal
 * prefixes must never be retained once per operation (#6232 D5). */
import type { OverlaySnapshot } from './cooperative-overlay-access.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import { OrderedOverlayMap } from './ordered-overlay-map.js';
import { NewEntityMap } from './new-entity-map.js';
import { withoutEntityExposure } from './entity-read-barrier.js';
import type { Mutation, NewEntity } from './types.js';

type MapField = { [K in keyof OverlaySnapshot]: OverlaySnapshot[K] extends Map<infer _Key, infer _Value> ? K : never }[keyof OverlaySnapshot];
type SetField = { [K in keyof OverlaySnapshot]: OverlaySnapshot[K] extends Set<infer _Value> ? K : never }[keyof OverlaySnapshot];
/** `bucket`: the edit added or removed the whole nested collection. Its members are restored one by one,
 * because after a merge the collection can also hold members of the other view (#14779). */
interface Entry { key: unknown; present: boolean; value?: unknown; nested?: ValueInverse; bucket?: true; position?: number }
type Anchor = { key: unknown; before?: unknown };
type CollectionInverse = ({ kind: 'map'; entries: Entry[] }
  | { kind: 'set'; entries: Array<{ key: unknown; present: boolean }> }) & { keyOrder?: Anchor[] };
type ValueInverse = CollectionInverse | { kind: 'object'; entries: Entry[] }
  | { kind: 'array'; entries: Entry[]; length: number };

/** Map/Set edits can only remove keys or append them. Match the retained
 * prefix of the new order against the old one, anchoring each displaced
 * run to the next retained key. New keys disappear on undo. */
export function priorKeyOrder(old: Map<unknown, unknown> | Set<unknown>, next: Map<unknown, unknown> | Set<unknown>): Anchor[] | undefined {
  if (old instanceof NewEntityMap) return undefined; // each entry carries its position
  const keys = next.keys();
  const displaced: Anchor[] = [];
  let pending = 0;
  let current = keys.next();
  for (const key of old.keys()) {
    while (!current.done && !old.has(current.value)) current = keys.next();
    if (current.done || !Object.is(key, current.value)) {
      displaced.push({ key });
      continue;
    }
    while (pending < displaced.length) displaced[pending++].before = key;
    current = keys.next();
  }
  return displaced.length ? displaced : undefined;
}

function bucketInverse(key: unknown, old: unknown, next: unknown): Entry | undefined {
  const bucket = old ?? next;
  if ((old && next) || !(bucket instanceof Map || bucket instanceof Set)) return undefined;
  const none = bucket instanceof Map ? new Map<unknown, unknown>() : new Set<unknown>();
  const nested = collectionInverse((old ?? none) as typeof none, (next ?? none) as typeof none, 1);
  return { key, present: Boolean(old), nested, bucket: true };
}

function entryInverse(key: unknown, present: boolean, old: unknown, next: unknown, depth: number): Entry {
  if (depth > 64) throw new Error('Compound inverse nesting exceeds its supported depth');
  if ((old instanceof Map && next instanceof Map) || (old instanceof Set && next instanceof Set)) {
    const nested = collectionInverse(old, next, depth + 1);
    nested.keyOrder = priorKeyOrder(old, next);
    return { key, present, nested };
  }
  const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object'
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
  if ((Array.isArray(old) && Array.isArray(next)) || (plain(old) && plain(next))) {
    const a = old as Record<string, unknown>, b = next as Record<string, unknown>;
    const entries: Entry[] = [];
    for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (Object.hasOwn(a, field) !== Object.hasOwn(b, field) || !sameOverlayValue(a[field], b[field])) {
        entries.push(entryInverse(field, Object.hasOwn(a, field), a[field], b[field], depth + 1));
      }
    }
    return { key, present, nested: Array.isArray(old) ? { kind: 'array', entries, length: old.length } : { kind: 'object', entries } };
  }
  return { key, present, value: structuredClone(old) };
}

function restoreValue(target: unknown, inverse: ValueInverse): void {
  if (inverse.kind === 'map' || inverse.kind === 'set') {
    if (!(target instanceof Map) && !(target instanceof Set)) throw new Error('Overlay collection changed before undo');
    restoreCollection(target, inverse);
    return;
  }
  if (!target || typeof target !== 'object' || (inverse.kind === 'array' && !Array.isArray(target))) {
    throw new Error('Overlay value changed before undo');
  }
  const object = target as Record<string, unknown>;
  for (const entry of inverse.entries) {
    const key = entry.key as string;
    if (entry.nested) restoreValue(object[key], entry.nested);
    else if (entry.present) Object.defineProperty(object, key, { value: structuredClone(entry.value), enumerable: true, writable: true, configurable: true });
    else delete object[key];
  }
  if (inverse.kind === 'array') (target as unknown[]).length = inverse.length;
}

function collectionInverse(old: Map<unknown, unknown> | Set<unknown>, next: Map<unknown, unknown> | Set<unknown>, depth = 0): CollectionInverse {
  if (old instanceof Set && next instanceof Set) {
    return { kind: 'set', entries: [...new Set([...old, ...next])].filter(key => old.has(key) !== next.has(key))
      .map(key => ({ key, present: old.has(key) })) };
  }
  if (!(old instanceof Map) || !(next instanceof Map)) throw new Error('Overlay collection type changed');
  const entries: Entry[] = [];
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    const a: unknown = old.get(key), b: unknown = next.get(key);
    if (old.has(key) === next.has(key) && sameOverlayValue(a, b)) continue;
    entries.push((depth === 0 && bucketInverse(key, a, b)) || entryInverse(key, old.has(key), a, b, depth + 1));
  }
  return { kind: 'map', entries };
}

/** An added record returns to its creation position; other entries are appended. */
function putBack(target: Map<unknown, unknown>, { key, value, position }: Entry): void {
  if (target instanceof NewEntityMap) target.set(key as number, structuredClone(value) as NewEntity, position);
  else target.set(key, structuredClone(value));
}

function restoreNested(target: Map<unknown, unknown>, key: unknown, nested: ValueInverse): void {
  if (!(target instanceof NewEntityMap)) {
    restoreValue(target.get(key), nested);
    return;
  }
  // The map finds the old class of a record by the record it holds, so hand it a new one (#14741).
  const present: unknown = target.get(key as number);
  const child: unknown = withoutEntityExposure(() => structuredClone(present));
  restoreValue(child, nested);
  target.set(key as number, child as NewEntity);
}

function restoreCollection(target: Map<unknown, unknown> | Set<unknown>, inverse: CollectionInverse): void {
  if (target instanceof Set && inverse.kind === 'set') {
    for (const entry of inverse.entries) {
      if (entry.present) target.add(entry.key);
      else target.delete(entry.key);
    }
  } else if (target instanceof Map && inverse.kind === 'map') {
    for (const entry of inverse.entries) {
      if (entry.bucket && entry.nested) {
        const present: unknown = target.get(entry.key), bucket: unknown = present ?? (entry.nested.kind === 'set' ? new Set() : new Map());
        if (!present) target.set(entry.key, bucket);
        restoreValue(bucket, entry.nested);
        if (!entry.present && (bucket as Map<unknown, unknown> | Set<unknown>).size === 0) target.delete(entry.key);
      } else if (entry.nested) {
        restoreNested(target, entry.key, entry.nested);
      } else if (entry.present) putBack(target, entry);
      else target.delete(entry.key);
    }
  } else throw new Error('Overlay collection changed before undo');
  if (!inverse.keyOrder) return;
  if (target instanceof OrderedOverlayMap) {
    for (const { key, before } of inverse.keyOrder) {
      if (target.has(key)) target.place(key, target.has(before) ? before : undefined);
    }
    return;
  }
  const displaced = new Set(inverse.keyOrder.map(entry => entry.key));
  const order: unknown[] = [];
  let index = 0;
  for (const key of target.keys()) {
    if (displaced.has(key)) continue;
    while (index < inverse.keyOrder.length && Object.is(inverse.keyOrder[index].before, key)) {
      order.push(inverse.keyOrder[index++].key);
    }
    order.push(key);
  }
  while (index < inverse.keyOrder.length) order.push(inverse.keyOrder[index++].key);
  for (const key of order) {
    if (!target.has(key)) continue;
    if (target instanceof Map) {
      const value: unknown = target.get(key);
      target.delete(key);
      target.set(key, value);
    } else {
      target.delete(key);
      target.add(key);
    }
  }
}
export interface CompoundInverse {
  maps: Array<{ field: MapField; entries: Entry[]; keyOrder?: Anchor[] }>;
  sets: Array<{ field: SetField; keyOrder?: Anchor[]; entries: Array<{ key: unknown; present: boolean }> }>;
  /** Prior positions of records that the edit removed and added again elsewhere (#14449). */
  places?: Array<{ field: MapField; positions: Array<[id: number, position: number]> }>;
  /** Null after a merge, which puts rows of the other view between (#14779). */
  historyLength: number | null;
  /** `nextId` is the row after a row that is known by its index. */
  history: Array<{ index: number; mutation: Mutation; beforeId?: string | null; nextId?: string | null; update?: true }>;
}

export function captureCompoundInverse(
  before: OverlaySnapshot, after: OverlaySnapshot,
  sparseOrders?: ReadonlyMap<keyof OverlaySnapshot, Anchor[] | undefined>,
): CompoundInverse {
  const inverse: CompoundInverse = { maps: [], sets: [], historyLength: before.mutationHistory.length, history: [] };
  for (const field of Object.keys(before) as Array<keyof OverlaySnapshot>) {
    const old = before[field], next = after[field];
    if (!(old instanceof Map || old instanceof Set) || !(next instanceof Map || next instanceof Set)) continue;
    const keyOrder = sparseOrders?.has(field) ? sparseOrders.get(field) : priorKeyOrder(old, next);
    if (old instanceof Map && next instanceof Map) {
      const inverseMap = collectionInverse(old as Map<unknown, unknown>, next as Map<unknown, unknown>);
      if (inverseMap.kind !== 'map') throw new Error('Expected an overlay map');
      const entries = inverseMap.entries;
      if (entries.length || keyOrder) inverse.maps.push({ field: field as MapField, entries, keyOrder });
    } else if (old instanceof Set && next instanceof Set) {
      const a = old as Set<unknown>, b = next as Set<unknown>;
      const entries = [...new Set([...a, ...b])].filter(key => a.has(key) !== b.has(key))
        .map(key => ({ key, present: a.has(key) }));
      if (entries.length || keyOrder) inverse.sets.push({ field: field as SetField, entries, keyOrder });
    }
  }
  const remaining = new Map(after.mutationHistory.map(m => [m.id, m]));
  before.mutationHistory.forEach((mutation, index) => {
    if (!sameOverlayValue(mutation, remaining.get(mutation.id))) {
      inverse.history.push({ index, mutation: structuredClone(mutation), nextId: before.mutationHistory[index + 1]?.id ?? null });
    }
  });
  return inverse;
}

/** The records present before and after the edit that did not keep their position. `ids` holds at least these. */
export function changedPlaces(old: NewEntityMap, next: NewEntityMap, ids: Iterable<number>): Array<[id: number, position: number]> {
  const positions: Array<[number, number]> = [];
  for (const id of ids) {
    if (old.has(id) && next.has(id) && old.positionOf(id) !== next.positionOf(id)) positions.push([id, old.positionOf(id)]);
  }
  return positions;
}

/** A present record keeps its position when it is set, so take it out first. */
function restorePlaces(target: NewEntityMap, positions: ReadonlyArray<[id: number, position: number]>): void {
  for (const [id, position] of positions) {
    const row = target.get(id);
    if (!row || target.positionOf(id) === position) continue;
    target.delete(id);
    target.set(id, row, position);
  }
}

export function restoreCompoundInverse(state: OverlaySnapshot, inverse: CompoundInverse, writtenCount: number): void {
  for (const { field, entries, keyOrder } of inverse.maps) {
    restoreCollection(state[field] as Map<unknown, unknown>, { kind: 'map', entries, keyOrder });
  }
  for (const { field, positions } of inverse.places ?? []) {
    const target = state[field];
    if (!(target instanceof NewEntityMap)) throw new Error('Overlay collection changed before undo');
    restorePlaces(target, positions);
  }
  for (const { field, entries, keyOrder } of inverse.sets) {
    restoreCollection(state[field], { kind: 'set', entries, keyOrder });
  }
  state.mutationHistory = state.mutationHistory.slice(0, -writtenCount);
  // Indexed removals record their live successor at removal time. Reverse
  // replay puts that successor back before reinserting an earlier row.
  const indexed = inverse.history.filter(row => row.beforeId !== undefined).reverse();
  const positional = inverse.history.filter(row => row.beforeId === undefined && !row.update);
  for (const { index, mutation, beforeId } of [...positional, ...indexed]) {
    const existing = state.mutationHistory.findIndex(m => m.id === mutation.id);
    if (existing >= 0) state.mutationHistory.splice(existing, 1);
    const at = beforeId === undefined ? index : beforeId === null ? state.mutationHistory.length
      : state.mutationHistory.findIndex(m => m.id === beforeId);
    if (at < 0) throw new Error('Compound journal successor disappeared before undo');
    state.mutationHistory.splice(at, 0, structuredClone(mutation));
  }
  for (const { mutation } of inverse.history.filter(row => row.update)) {
    const index = state.mutationHistory.findIndex(row => row.id === mutation.id);
    if (index < 0) throw new Error('Edited journal row disappeared before undo');
    state.mutationHistory[index] = structuredClone(mutation);
  }
  if (inverse.historyLength !== null && state.mutationHistory.length !== inverse.historyLength) throw new Error('Compound history changed; cannot restore its journal');
  // Preserve the current allocator: undo never permits express ID reuse.
}
