/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Detached synchronous drafts: copy values on first read, publish only changed
 * entries. Neither transaction setup nor an append visits the session prefix. */
import { forkHistory, finishHistory, materializeHistory } from './indexed-mutation-history.js';
import { KeyOrder, OrderedOverlayMap } from './ordered-overlay-map.js';
import { NewEntityMap } from './new-entity-map.js';
import { withoutEntityExposure } from './entity-read-barrier.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import { captureCompoundInverse, priorKeyOrder, type CompoundInverse } from './compound-inverse.js';
import type { OverlaySnapshot } from './cooperative-overlay-access.js';
import type { NewEntity } from './types.js';
import { EntityOrder, type EntityNeighbours } from './entity-order.js';
import { restoreEntityOrder } from './restore-entity-order.js';
import { cloneOverlay } from './clone-overlay.js';

type Change = { before: unknown; after: unknown; removed: boolean; reordered?: boolean; apply(): void };
const materializers = new WeakMap<object, () => object>();

function materializeCollection(value: unknown): unknown {
  // structuredClone reads Map's native slots, bypassing custom iterators.
  if (value instanceof OrderedOverlayMap) return new Map(value);
  if (value instanceof NewEntityMap) value.settle();
  return (value && typeof value === 'object' ? materializers.get(value)?.() : undefined) ?? value;
}

/** Materialize draft collections; cloning the result drops runtime indexes. */
export function materializeOverlay(state: OverlaySnapshot): OverlaySnapshot {
  return Object.fromEntries(Object.entries(state).map(([key, value]) => [
    key, key === 'mutationHistory' ? materializeHistory(state.mutationHistory) : materializeCollection(value),
  ])) as OverlaySnapshot;
}

export function cloneMaterializedOverlay(state: OverlaySnapshot): OverlaySnapshot {
  return withoutEntityExposure(() => cloneOverlay(materializeOverlay(state)));
}

function sparseMap<K, V, T extends Map<K, V>>(base: T): { value: T; changes(): Change; dispose(): void } {
  const reads = new Map<K, V>(), removed = new Set<K>(), inserted = new Set<K>();
  const baseEntities = base instanceof NewEntityMap ? base : null;
  const localEntities = baseEntities ? new NewEntityMap() : null;
  let retired = false;
  let keyOrder: KeyOrder<K> | undefined;
  // Records this draft put back in place. `order` is complete once it exists;
  // `ranks` is its numbering, rebuilt by the first ordered read after a move.
  let order: EntityOrder | undefined, moved = false;
  let ranks: Map<number, number> | undefined;
  const ordering = (): Map<number, number> | undefined => !moved ? undefined
    : ranks ??= new Map(order!.ids().map((id, i) => [id, i]));
  const gone = new Map<number, EntityNeighbours>();
  // Order of the draft's own records only, built by the first delete of one.
  let own: EntityOrder | undefined;
  // Last live record of the base. Records only leave the base part of a draft,
  // so this moves towards the front and skips each deleted record once.
  let baseEnd: number | null | undefined;
  const positionOf = (id: number): number => ordering()?.get(id) ?? (base instanceof NewEntityMap
    ? inserted.has(id as K) ? base.creationOrderEnd() + localEntities!.positionOf(id) : base.positionOf(id) : Infinity);
  let size = base.size;
  const has = (key: K) => inserted.has(key) || (!removed.has(key) && base.has(key));
  const get = (key: K): V | undefined => {
    if (!has(key)) return undefined;
    if (!reads.has(key)) {
      const row = withoutEntityExposure(() => structuredClone(base.get(key)!));
      reads.set(key, row);
      // `localEntities` exists only when the base is a `NewEntityMap`, a link TypeScript cannot make to the generic `V`.
      localEntities?.set(key as number, row as unknown as NewEntity);
    }
    return reads.get(key);
  };
  function* rawKeys(): MapIterator<K> {
    for (const key of base.keys()) if (!removed.has(key)) yield key;
    yield* inserted;
  }
  function* keys(): MapIterator<K> {
    if (keyOrder) { yield* keyOrder.keys(rawKeys(), has); return; }
    const ranked = ordering();
    if (!ranked) { yield* rawKeys(); return; }
    for (const id of ranked.keys()) if (has(id as K)) yield id as K;
    for (const key of rawKeys()) if (!ranked.has(key as number)) yield key;
  }
  const restoreOrder = (ids: readonly number[]) => { order = EntityOrder.from(ids); moved = true; ranks = undefined; };
  const completeOrder = () => order ??= EntityOrder.from(keys() as Iterable<number>);
  // Without an order of its own the draft follows the links of its base. Each
  // deleted record keeps its live neighbours, so a run of them is one step.
  const live = (at: number | null, side: keyof EntityNeighbours): number | null => {
    while (at !== null && removed.has(at as K)) at = (gone.get(at) ?? baseEntities!.neighboursOf(at))?.[side] ?? null;
    return at;
  };
  const ownOrder = () => own ??= EntityOrder.from(inserted as Iterable<number>);
  const lastOfBase = () => baseEnd = live(baseEnd === undefined ? baseEntities!.lastId() : baseEnd, 'previous');
  const lastId = (): number | null => order ? order.last : inserted.size ? ownOrder().last : lastOfBase();
  const neighboursOf = (id: number): EntityNeighbours | undefined => {
    if (order) return order.neighboursOf(id);
    if (inserted.has(id as K)) {
      const links = ownOrder().neighboursOf(id)!;
      return links.previous !== null ? links : { previous: lastOfBase(), next: links.next };
    }
    const links = baseEntities?.neighboursOf(id);
    if (!links) return undefined;
    return { previous: live(links.previous, 'previous'), next: live(links.next, 'next') ?? (inserted.values().next().value as number | undefined) ?? null };
  };
  // Read-only borrowers see an unmodified row in place. They never receive a
  // mutable alias (borrows are frozen copies), so the row needs no private copy
  // and no comparison when the transaction finishes.
  const peek = (key: K): V | undefined => !has(key) ? undefined : reads.has(key) ? reads.get(key)
    : base instanceof NewEntityMap ? base.peek(key as number) as V | undefined : base.get(key);
  function* peekValues(): MapIterator<V> { for (const key of keys()) yield peek(key)!; }
  function* entries(): MapIterator<[K, V]> { for (const key of keys()) yield [key, get(key)!]; }
  function* values(): MapIterator<V> { for (const key of keys()) yield get(key)!; }
  const target = base instanceof NewEntityMap ? new NewEntityMap()
    : base instanceof OrderedOverlayMap ? new OrderedOverlayMap<K, V>() : new Map<K, V>();
  const value = new Proxy(target, { get(_target, name) {
    // Temporary maps have weak exposure callbacks whose targets survive until
    // the current JS job ends. Release their indexes at scope completion.
    // A caller retaining the draft can still use its private rows afterwards.
    if (retired) {
      retired = false;
      for (const [key, row] of reads) localEntities?.set(key as number, row as NewEntity);
    }
    if (name === 'size') return size;
    if (name === 'place' && base instanceof OrderedOverlayMap) return (key: K, before: K | undefined) => {
      if (!has(key) || (before !== undefined && !has(before))) return;
      (keyOrder ??= new KeyOrder()).place(key, before, rawKeys);
    };
    if (name === 'positionOf' && localEntities) return positionOf;
    // `referencing` below refreshes the private rows twice.
    if (name === 'refreshSize' && base instanceof NewEntityMap) return () => base.refreshSize() + 2 * localEntities!.refreshSize();
    if (name === 'creationOrderEnd' && base instanceof NewEntityMap) return () => base.creationOrderEnd() + localEntities!.creationOrderEnd();
    if (name === 'restoreOrder' && localEntities) return restoreOrder;
    if (name === 'restoreBefore' && localEntities) return (before: ReadonlyMap<number, number | null>) => {
      if (before.size) restoreOrder(restoreEntityOrder(keys() as Iterable<number>, before));
    };
    if (name === 'neighboursOf' && localEntities) return neighboursOf;
    if (name === 'lastId' && localEntities) return lastId;
    if (name === 'place' && localEntities) return (id: number, former: EntityNeighbours) => {
      completeOrder().place(id, former);
      // Publishing re-inserts a row that was deleted and restored here, so it
      // needs this order even when the record ends up where the draft had it.
      moved = true; ranks = undefined;
    };
    if (name === 'referenceSlotIds' && localEntities) return function* (type: string, slot: number, target: number | null) {
      const seen = new Set<number>();
      for (const id of baseEntities!.referenceSlotIds(type, slot, target)) {
        if (removed.has(id as K) || reads.has(id as K)) continue;
        seen.add(id); yield id;
      }
      for (const id of localEntities!.referenceSlotIds(type, slot, target)) {
        if (!seen.has(id) && has(id as K)) yield id;
      }
    };
    if (name === 'watchAttributeExposure' && localEntities) return (listener: (id: number) => void) => localEntities.watchAttributeExposure(listener);
    if (name === 'get') return get;
    if (name === 'peek' && localEntities) return peek;
    if (name === 'peekValues' && localEntities) return peekValues;
    if (name === 'has') return has;
    if (name === 'set') return (key: K, next: V) => {
      if (!has(key)) {
        // A record set again moves to the end. The recorded neighbours no longer
        // describe that order and could lead in a circle, so number it in full.
        if (baseEntities && removed.has(key)) completeOrder();
        size++; keyOrder?.append(key); inserted.add(key); order?.append(key as number); own?.append(key as number);
        if (ranks?.has(key as number)) ranks = undefined;
      }
      reads.set(key, next); localEntities?.set(key as number, next as NewEntity); return value;
    };
    if (name === 'delete') return (key: K) => {
      if (!has(key)) return false;
      keyOrder?.remove(key, rawKeys);
      if (order) order.remove(key as number);
      else if (baseEntities && !inserted.has(key)) gone.set(key as number, neighboursOf(key as number)!);
      own?.remove(key as number);
      size--; inserted.delete(key); removed.add(key); reads.delete(key); localEntities?.delete(key as number); return true;
    };
    if (name === 'clear') return () => { for (const key of keys()) removed.add(key); keyOrder = undefined; order = own = ranks = undefined; moved = false; inserted.clear(); reads.clear(); localEntities?.clear(); size = 0; };
    if (name === 'keys') return keys;
    if (name === 'values') return values;
    if (name === 'entries' || name === Symbol.iterator) return entries;
    if (name === 'forEach') return (fn: (v: V, k: K, map: T) => void, self?: unknown) => {
      for (const [k, v] of entries()) fn.call(self, v, k, value);
    };
    if ((name === 'ofType' || name === 'referencing' || name === 'peekOfType' || name === 'peekReferencing') && base instanceof NewEntityMap) return function* (query: string | number): IterableIterator<NewEntity> {
      const borrow = name === 'peekOfType' || name === 'peekReferencing';
      const kind = name === 'ofType' || name === 'peekOfType' ? 'ofType' : 'referencing';
      const matches = function* () {
        if (kind === 'referencing') localEntities!.refreshReferences();
        const seen = new Set<number>();
        const candidates = kind === 'ofType'
          ? borrow ? base.peekOfType(String(query)) : base.ofType(String(query))
          : borrow ? base.peekReferencing(Number(query)) : base.referencing(Number(query));
        for (const entity of candidates) {
          const key = entity.expressId as K;
          if (removed.has(key)) continue;
          // An untouched row still matches by the base index that found it.
          if (borrow && !reads.has(key)) { seen.add(entity.expressId); yield entity; continue; }
          const next = get(key) as NewEntity;
          // A replaced entry is checked in the private draft bucket below.
          if (kind === 'ofType' ? next.type.toUpperCase() !== String(query).toUpperCase()
            : !localEntities!.referencesId(next.expressId, Number(query))) continue;
          seen.add(next.expressId); yield next;
        }
        const local = kind === 'ofType' ? localEntities!.ofType(String(query)) : localEntities!.referencing(Number(query));
        for (const entity of local) if (!seen.has(entity.expressId) && has(entity.expressId as K)) yield entity;
      };
      yield* ordering() ? [...matches()].sort((a, b) => positionOf(a.expressId) - positionOf(b.expressId)) : matches();
    };
    return Reflect.get(_target, name, _target);
  } }) as T;
  materializers.set(value, () => new Map(entries()));
  return { value, dispose() { localEntities?.clear(); retired = true; }, changes() {
    const before = new Map<K, V>(), after = new Map<K, V>();
    const candidates = [...new Set([...reads.keys(), ...removed])];
    // Inverse replay re-inserts forgotten records. Preserve their original
    // insertion order, independently of the callback's access/delete order.
    if (base instanceof NewEntityMap) candidates.sort((a, b) => base.positionOf(a as number) - base.positionOf(b as number));
    for (const key of candidates) {
      const old = base.get(key), next = get(key);
      if (base.has(key) === has(key) && sameOverlayValue(old, next) && !removed.has(key)) continue;
      if (base.has(key)) before.set(key, structuredClone(old!));
      if (has(key)) after.set(key, structuredClone(next!));
    }
    const finalOrder = moved ? [...keys()] as number[] : undefined;
    return { before, after, removed: removed.size > 0, reordered: Boolean(keyOrder || moved), apply() {
      for (const key of removed) base.delete(key);
      for (const [key, next] of after) base.set(key, structuredClone(next));
      if (base instanceof OrderedOverlayMap) keyOrder?.publish(base);
      if (base instanceof NewEntityMap && finalOrder) base.restoreOrder(finalOrder);
    } };
  } };
}

function sparseSet<T>(base: Set<T>): { value: Set<T>; changes(): Change } {
  const added = new Set<T>(), removed = new Set<T>();
  const has = (key: T) => added.has(key) || (!removed.has(key) && base.has(key));
  function* values(): SetIterator<T> { for (const key of base) if (!removed.has(key)) yield key; yield* added; }
  const value = new Proxy(new Set<T>(), { get(target, name) {
    if (name === 'size') return base.size - removed.size + added.size;
    if (name === 'has') return has;
    if (name === 'add') return (key: T) => { if (!has(key)) added.add(key); return value; };
    if (name === 'delete') return (key: T) => { const had = has(key); if (base.has(key)) removed.add(key); added.delete(key); return had; };
    if (name === 'clear') return () => { for (const key of base) removed.add(key); added.clear(); };
    if (name === Symbol.iterator || name === 'keys' || name === 'values') return values;
    if (name === 'entries') return function* () { for (const key of values()) yield [key, key]; };
    if (name === 'forEach') return (fn: (v: T, k: T, set: Set<T>) => void, self?: unknown) => { for (const key of values()) fn.call(self, key, key, value); };
    return Reflect.get(target, name, target);
  } });
  materializers.set(value, () => new Set(values()));
  return { value, changes: () => ({ before: new Set(removed), after: new Set(added), removed: removed.size > 0, apply() {
    for (const key of removed) base.delete(key);
    for (const key of added) base.add(key);
  } }) };
}

/** A native array facade with a private sparse prefix and append-only tail.
 * Array methods still work normally; only methods that ask for the prefix pay
 * to visit it (delete/undo), never ordinary history appends. */

export function sparseOverlay(original: OverlaySnapshot) {
  const state = { ...original };
  const fields: Array<{ key: keyof OverlaySnapshot; changes(): Change; dispose?(): void }> = [];
  for (const key of Object.keys(original) as Array<keyof OverlaySnapshot>) {
    const base = original[key];
    const draft = base instanceof Map ? sparseMap(base as Map<unknown, unknown>) : base instanceof Set ? sparseSet(base as Set<unknown>) : null;
    if (draft) {
      Object.assign(state, { [key]: draft.value });
      fields.push({ key, changes: draft.changes, ...('dispose' in draft ? { dispose: draft.dispose } : {}) });
    }
  }
  const history = forkHistory(original.mutationHistory);
  state.mutationHistory = history;
  return { state, dispose() { for (const field of fields) field.dispose?.(); }, finish(after: OverlaySnapshot, record: boolean) {
    const changes = fields.map(field => ({ ...field, ...field.changes() }));
    const beforeSmall = { ...original, mutationHistory: [] } as OverlaySnapshot;
    const afterSmall = { ...after, mutationHistory: [] } as OverlaySnapshot;
    for (const change of changes) {
      Object.assign(beforeSmall, { [change.key]: change.before });
      Object.assign(afterSmall, { [change.key]: change.after });
    }
    // A writer may replace a collection altogether (clear/import/undo). Diff
    // that explicit replacement; it already requested work proportional to it.
    for (const change of changes) if (after[change.key] !== state[change.key]) {
      Object.assign(beforeSmall, { [change.key]: original[change.key] });
      Object.assign(afterSmall, { [change.key]: after[change.key] });
    }
    // Sparse maps list touched rows in access order. Only a deletion can
    // disturb existing key order, and only the complete maps know that order.
    const orders = new Map<keyof OverlaySnapshot, ReturnType<typeof priorKeyOrder>>();
    let orderChanged = false;
    if (record) for (const change of changes) {
      const base = original[change.key], next = after[change.key];
      if (next !== state[change.key]) continue;
      if (base instanceof NewEntityMap && next instanceof Map) {
        if (change.removed || change.reordered) {
          const keys = next.keys();
          if (base.size !== next.size) orderChanged = true;
          else for (const key of base.keys()) if (!Object.is(key, keys.next().value)) { orderChanged = true; break; }
        }
        orders.set(change.key, undefined);
        continue;
      }
      const prior = (change.removed || change.reordered) && (base instanceof Map || base instanceof Set)
        && (next instanceof Map || next instanceof Set) ? priorKeyOrder(base, next) : undefined;
      orders.set(change.key, prior);
      if (prior) orderChanged = true;
    }
    const inverse: CompoundInverse | undefined = record ? captureCompoundInverse(beforeSmall, afterSmall, orders) : undefined;
    if (inverse) for (const { field, entries } of inverse.maps) {
      const base = original[field];
      const next = after[field];
      if (base instanceof NewEntityMap && next instanceof Map) for (const entry of entries) {
        if (entry.present && !(next as Map<unknown, unknown>).has(entry.key)) entry.orderBefore = base.neighboursOf(entry.key as number)?.next ?? null;
      }
    }
    const nextHistory = after.mutationHistory;
    const journal = finishHistory(original.mutationHistory, nextHistory);
    let written: string[];
    let tail: OverlaySnapshot['mutationHistory'] | undefined;
    if (journal) {
      written = journal.written;
      if (inverse) { inverse.historyLength = original.mutationHistory.length; inverse.history = journal.history; }
    } else {
      // Undo/import explicitly replace the journal: comparing/materializing it
      // is proportional to the history that operation requested.
      const old = new Set(original.mutationHistory.map(m => m.id));
      written = nextHistory.filter(m => !old.has(m.id)).map(m => m.id);
      if (inverse) {
        const captured = captureCompoundInverse({ ...beforeSmall, mutationHistory: original.mutationHistory }, { ...beforeSmall, mutationHistory: Array.from(nextHistory) });
        inverse.historyLength = captured.historyLength; inverse.history = captured.history;
      }
      tail = structuredClone(Array.from(nextHistory));
    }
    const publication = { ...original, nextAllocatedId: after.nextAllocatedId };
    const replacements = changes.filter(c => after[c.key] !== state[c.key])
      .map(c => [c.key, cloneOverlay(materializeCollection(after[c.key]), `overlay.${c.key}`)] as const);
    // The same sparse differences used for publication invalidate ID-only
    // read inventories, including edits through a draft's mutable arrays.
    const changedIds = replacements.length ? null : new Set<number>();
    if (changedIds) for (const change of changes) {
      for (const rows of [change.before, change.after]) if (rows instanceof Map || rows instanceof Set) {
        for (const key of rows.keys()) {
          const id = typeof key === 'number' ? key : typeof key === 'string' ? Number(/^[0-9]+(?=:)/.exec(key)?.[0]) : NaN;
          if (Number.isSafeInteger(id) && id > 0) changedIds.add(id);
        }
      }
    }
    return { inverse, written, changedIds, before: beforeSmall, after: afterSmall, changed: after.nextAllocatedId !== original.nextAllocatedId
      || orderChanged
      || changes.some(c => !sameOverlayValue(beforeSmall[c.key], afterSmall[c.key]))
      || (journal ? journal.changed : true),
      publish() {
        for (const change of changes) if (after[change.key] === state[change.key]) change.apply();
        for (const [key, value] of replacements) Object.assign(publication, { [key]: value });
        publication.mutationHistory = journal ? journal.publish() : tail!;
        return publication;
      } };
  } };
}
