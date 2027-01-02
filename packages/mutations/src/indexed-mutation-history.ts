// SPDX-License-Identifier: MPL-2.0
/** Array-compatible internal journal. Bounded entity deletion uses indexed
 * rows; enumeration and explicit array rewrites still cost the rows requested. */
import type { Mutation } from './types.js';
import { atHistoryAnchors } from './at-history-anchors.js';
import type { CompoundInverse } from './compound-inverse.js';
import { observeMutationRow } from './mutation-row-barrier.js';
import { sameOverlayValue } from './overlay-value-equality.js';

type Node = { row: Mutation; previous: string | null; next: string | null; position: number };
/** One entity's rows in journal order, and those of them that are not undone. `members`: the rows by the set
 * and member they name, once one is asked for; the edits of a whole set stand under the set alone. */
type EntityRows = { all: string[]; live: string[]; members?: Map<string, string[]> };
const memberKey = ({ psetName, propName, setOverlay }: Pick<Mutation, 'psetName' | 'propName' | 'setOverlay'>): string => JSON.stringify(setOverlay ? [psetName] : [psetName, propName ?? null]);
const stores = new WeakMap<Mutation[], History>();
class History {
  readonly nodes = new Map<string, Node>();
  // Creation usually contributes one journal row per entity. Keep that ID
  // inline, promoting only multi-row entities to a collection (#8452).
  readonly entities = new Map<number, string | Set<string>>();
  readonly reads = new Map<string, Mutation>();
  readonly removed = new Map<string, { mutation: Mutation; beforeId: string | null }>();
  /** The entities whose rows were asked for in order, so that an undo does not collect and sort them again.
   * Every method that adds, removes or replaces a row keeps these current. */
  private readonly ordered = new Map<number, EntityRows>();
  head: string | null = null;
  tail: string | null = null;
  length: number;
  position: number;
  rewrites: number;
  untrusted: boolean;
  base?: History;
  private order?: string[];
  private inheritedTail: string | null;
  constructor(base?: History, initialRewrites = 0) {
    this.base = base; this.length = base?.length ?? 0; this.position = base?.position ?? 0;
    this.rewrites = base?.rewrites ?? initialRewrites;
    this.untrusted = base?.untrusted ?? false;
    this.inheritedTail = base?.last() ?? null;
  }
  private readonly onRowMutate = (): void => { this.rewrites++; };
  private readonly onRowUntrusted = (): void => { this.untrusted = true; this.rewrites++; };
  has(id: string): boolean { return this.nodes.has(id) || (!this.removed.has(id) && !!this.base?.has(id)); }
  get(id: string): Mutation {
    const own = this.nodes.get(id)?.row;
    if (own) return own;
    let row = this.reads.get(id);
    if (!row) { row = observeMutationRow(structuredClone(this.base!.get(id)), this.onRowMutate, this.onRowUntrusted); this.reads.set(id, row); }
    return row;
  }
  /** A row to look at only: reading it in a draft makes no copy. */
  peek(id: string): Mutation { return this.nodes.get(id)?.row ?? this.reads.get(id) ?? this.base!.peek(id); }
  first(): string | null {
    let id = this.base?.first() ?? null;
    while (id !== null && this.removed.has(id)) id = this.base!.next(id);
    return id ?? this.head;
  }
  last(): string | null {
    if (this.tail !== null) return this.tail;
    let id = this.inheritedTail;
    while (id !== null && this.removed.has(id)) id = this.base!.previous(id);
    return id;
  }
  next(id: string): string | null {
    const own = this.nodes.get(id);
    if (own) return own.next;
    let next = this.base?.next(id) ?? null;
    while (next !== null && this.removed.has(next)) next = this.base!.next(next);
    return next ?? this.head;
  }
  previous(id: string): string | null {
    const own = this.nodes.get(id);
    if (own?.previous) return own.previous;
    let previous = own ? this.inheritedTail : this.base?.previous(id) ?? null;
    while (previous !== null && this.removed.has(previous)) previous = this.base!.previous(previous);
    return previous;
  }
  *values(): IterableIterator<Mutation> {
    let id = this.first();
    while (id !== null) { yield this.get(id); id = this.next(id); }
  }
  indexEntity(entityId: number, id: string): void {
    const bucket = this.entities.get(entityId);
    if (bucket === undefined) this.entities.set(entityId, id);
    else if (typeof bucket === 'string') {
      if (bucket !== id) this.entities.set(entityId, new Set([bucket, id]));
    } else bucket.add(id);
  }
  unindexEntity(entityId: number, id: string): void {
    const bucket = this.entities.get(entityId);
    if (typeof bucket === 'string') {
      if (bucket === id) this.entities.delete(entityId);
    } else if (bucket) {
      bucket.delete(id);
      if (!bucket.size) this.entities.delete(entityId);
      else if (bucket.size === 1) this.entities.set(entityId, bucket.values().next().value!);
    }
  }
  append(row: Mutation): void {
    if (this.has(row.id)) throw new Error('Duplicate mutation journal identity');
    const stored = observeMutationRow(row, this.onRowMutate, this.onRowUntrusted);
    const node: Node = { row: stored, previous: this.tail, next: null, position: ++this.position };
    if (this.tail !== null) this.nodes.get(this.tail)!.next = stored.id;
    else this.head = stored.id;
    this.tail = stored.id; this.nodes.set(stored.id, node);
    this.indexEntity(stored.entityId, stored.id); this.length++; this.order = undefined;
    const rows = this.ordered.get(stored.entityId);
    rows?.all.push(stored.id);
    if (!stored.undone) rows?.live.push(stored.id);
    if (rows?.members) this.addMember(rows.members, stored);
  }
  private addMember(members: Map<string, string[]>, row: Mutation): void {
    const key = memberKey(row), ids = members.get(key);
    if (ids) ids.push(row.id); else members.set(key, [row.id]);
  }
  /** Cancel the removal of a base row, so it never left its place. */
  reinstate(row: Mutation): boolean {
    const id = row.id;
    if (!this.removed.delete(id)) return false;
    this.reads.set(id, observeMutationRow(row, this.onRowMutate, this.onRowUntrusted));
    let next = this.base!.next(id);
    while (next !== null && this.removed.has(next)) next = this.base!.next(next);
    if (next === null) this.inheritedTail = id;
    // Rows removed from just before it named a successor beyond it.
    const between = new Set<string>();
    for (let at = this.base!.previous(id); at !== null; at = this.base!.previous(at)) {
      const gone = this.removed.get(at);
      if (!gone) break;
      if (gone.beforeId === null || !between.has(gone.beforeId)) gone.beforeId = id;
      between.add(at);
    }
    this.length++; this.rewrites++; this.order = undefined; this.ordered.delete(row.entityId);
    return true;
  }
  erase(id: string): void {
    const own = this.nodes.get(id);
    if (this.has(id)) this.ordered.delete(this.peek(id).entityId);
    if (own) {
      if (own.previous !== null) this.nodes.get(own.previous)!.next = own.next;
      else this.head = own.next;
      if (own.next !== null) this.nodes.get(own.next)!.previous = own.previous;
      else this.tail = own.previous;
      this.nodes.delete(id);
      this.unindexEntity(own.row.entityId, id);
    } else if (this.base?.has(id) && !this.removed.has(id)) {
      const next = this.next(id);
      if (id === this.inheritedTail) this.inheritedTail = this.previous(id);
      // A restored row keeps its id but sits in this draft's tail, so it is no base successor.
      const inBase = next !== null && !this.nodes.has(next) && this.base.has(next);
      this.removed.set(id, { mutation: structuredClone(this.base.get(id)), beforeId: inBase ? next : null });
      this.reads.delete(id);
    } else return;
    this.length--; this.rewrites++; this.order = undefined;
  }
  replaceRow(id: string, row: Mutation): void {
    const own = this.nodes.get(id);
    if (!own && !this.has(id)) return;
    this.rewrites++;
    const stored = observeMutationRow(row, this.onRowMutate, this.onRowUntrusted);
    const old = own?.row ?? this.peek(id), { entityId } = old, rows = this.ordered.get(entityId);
    if (rows?.members && memberKey(old) !== memberKey(stored)) rows.members = undefined;
    if (own) {
      if (entityId !== stored.entityId) this.unindexEntity(entityId, id);
      own.row = stored;
    } else this.reads.set(id, stored);
    if (!own || entityId !== stored.entityId) this.indexEntity(stored.entityId, id);
    if (entityId !== stored.entityId) { this.ordered.delete(entityId); this.ordered.delete(stored.entityId); return; }
    const live = rows?.live;
    if (!live) return;
    const at = this.placeOf(live, id), listed = live[at] === id;
    if (listed && stored.undone) live.splice(at, 1);
    else if (!listed && !stored.undone) live.splice(at, 0, id);
  }
  /** Where a row stands among `ids`, which are in journal order, or where it belongs. */
  placeOf(ids: readonly string[], id: string): number {
    const position = this.positionOf(id);
    let low = 0, high = ids.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (this.positionOf(ids[middle]) < position) low = middle + 1; else high = middle;
    }
    return low;
  }
  /** Whether the entity has no other row than its own one here, as most have (#8452): then none is before or after it. */
  isLone(id: number): boolean { return !this.base && typeof this.entities.get(id) === 'string'; }
  rowsOf(id: number): EntityRows {
    const known = this.ordered.get(id);
    if (known) return known;
    const all = this.entityIds(id), rows: EntityRows = { all, live: all.filter(key => !this.peek(key).undone) };
    if (all.length > 1) this.ordered.set(id, rows); // Most entities have a single row (#8452).
    return rows;
  }
  /** The sorted id lists of one member and of its whole set, building the member index once per entity. */
  memberBuckets(id: number, psetName: string, propName: string): { own: string[]; whole: string[] } {
    const rows: EntityRows = this.rowsOf(id);
    if (!rows.members) {
      rows.members = new Map();
      for (const key of rows.all) this.addMember(rows.members, this.peek(key));
    }
    const own = rows.members.get(memberKey({ psetName, propName })) ?? [];
    const whole = rows.members.get(JSON.stringify([psetName])) ?? [];
    return { own, whole };
  }
  private entityIds(id: number): string[] {
    const ids = new Set(this.base?.rowsOf(id).all);
    const bucket = this.entities.get(id);
    if (typeof bucket === 'string') ids.add(bucket);
    else for (const key of bucket ?? []) ids.add(key);
    return [...ids].filter(key => this.has(key) && this.peek(key).entityId === id)
      .sort((a, b) => this.positionOf(a) - this.positionOf(b));
  }
  positionOf(id: string): number { return this.nodes.get(id)?.position ?? this.base!.positionOf(id); }
  keys(): string[] {
    if (!this.order) {
      this.order = []; let id = this.first();
      while (id !== null) { this.order.push(id); id = this.next(id); }
    }
    return this.order;
  }
  slice(start = 0, end = this.length): Mutation[] {
    const clamp = (n: number) => n < 0 ? Math.max(0, this.length + Math.trunc(n)) : Math.min(this.length, Math.trunc(n));
    start = clamp(start); end = clamp(end);
    const out: Mutation[] = [];
    if (start >= end) return out;
    // Tail reads, including transaction appends, never enumerate the prefix.
    if (this.length - start <= end) {
      let id = this.last();
      for (let i = this.length - 1; id !== null && i >= start; i--, id = this.previous(id)) if (i < end) out.push(this.get(id));
      out.reverse();
    } else {
      let id = this.first();
      for (let i = 0; id !== null && i < end; i++, id = this.next(id)) if (i >= start) out.push(this.get(id));
    }
    return out;
  }
  replace(rows: Mutation[]): void {
    this.base = undefined; this.inheritedTail = null; this.nodes.clear(); this.entities.clear(); this.reads.clear(); this.removed.clear(); this.ordered.clear();
    this.head = this.tail = null; this.length = this.position = 0; this.rewrites++; this.order = undefined;
    for (const row of rows) this.append(row);
  }
}

function facade(store: History): Mutation[] {
  const target: Mutation[] = [];
  const arrayIndex = (key: PropertyKey) => typeof key === 'string' && /^(0|[1-9]\d*)$/.test(key) ? Number(key) : null;
  const view = new Proxy(target, {
    get(_target, key) {
      if (key === 'length') return store.length;
      if (key === Symbol.iterator) return () => store.values();
      if (key === 'push') return (...rows: Mutation[]) => { for (const row of rows) store.append(row); return store.length; };
      if (key === 'slice') return (start?: number, end?: number) => store.slice(start, end);
      const index = arrayIndex(key);
      if (index !== null) { const id = store.keys()[index]; return id === undefined ? undefined : store.get(id); }
      const method: unknown = Reflect.get(target, key);
      if (typeof method !== 'function' || key === 'constructor') return method;
      return (...args: unknown[]) => {
        const rows = [...store.values()];
        const result: unknown = Reflect.apply(method, rows, args);
        if (['splice', 'pop', 'shift', 'unshift', 'sort', 'reverse', 'fill', 'copyWithin'].includes(String(key))) store.replace(rows);
        return result;
      };
    },
    has(_target, key) { const i = arrayIndex(key); return i === null ? Reflect.has(target, key) : i < store.length; },
    ownKeys() { return [...store.keys().map((_, i) => String(i)), 'length']; },
    getOwnPropertyDescriptor(_target, key) {
      if (key === 'length') return { value: store.length, writable: true, enumerable: false, configurable: false };
      const i = arrayIndex(key), id = i === null ? undefined : store.keys()[i];
      return id === undefined ? undefined : { value: store.get(id), writable: true, enumerable: true, configurable: true };
    },
    set(_target, key, value: unknown) {
      const rows = [...store.values()];
      const result = Reflect.set(rows, key, value); store.replace(rows); return result;
    },
    deleteProperty(_target, key) {
      const i = arrayIndex(key);
      if (i === null) return Reflect.deleteProperty(target, key);
      const id = store.keys()[i]; if (id !== undefined) store.erase(id); return true;
    },
  });
  stores.set(view, store); return view;
}

export function indexedHistory(rows: Mutation[], initialRewrites = 0): Mutation[] {
  if (stores.has(rows)) return rows;
  const store = new History(undefined, initialRewrites); for (const row of rows) store.append(row);
  return facade(store);
}
export function historyRewriteCount(rows: Mutation[]): number {
  const s = stores.get(rows);
  return s?.untrusted ? -1 : (s?.rewrites ?? 0);
}
export function bumpHistoryRewrites(rows: Mutation[], minRewrites: number): void { const s = stores.get(rows); if (s && s.rewrites < minRewrites) s.rewrites = minRewrites; }
export function materializeHistory(rows: Mutation[]): Mutation[] { return stores.has(rows) ? [...rows] : rows; }
export function historyForEntity(rows: Mutation[], entityId: number): Mutation[] {
  const store = stores.get(rows);
  return store ? store.rowsOf(entityId).all.map(id => store.get(id)) : rows.filter(row => row.entityId === entityId);
}
function storeOf(rows: Mutation[]): History {
  const store = stores.get(rows);
  if (!store) throw new Error('Expected an indexed mutation journal');
  return store;
}
/** The rows of an entity that wrote one member of a set, or the whole set. */
export function historyForMember(rows: Mutation[], entityId: number, psetName: string, propName: string): Mutation[] {
  const store = storeOf(rows);
  const { own, whole } = store.memberBuckets(entityId, psetName, propName);
  const ids = whole.length ? [...own, ...whole].sort((a, b) => store.positionOf(a) - store.positionOf(b)) : own;
  return ids.map(id => store.get(id));
}
/** Lazy newest-first walk of one member and its whole set before `before` (or all), O(log N) per stop without visiting other members. */
export function* historyForMemberBefore(rows: Mutation[], entityId: number, psetName: string, propName: string, before?: Mutation): IterableIterator<Mutation> {
  const store = storeOf(rows);
  const { own, whole } = store.memberBuckets(entityId, psetName, propName);
  const limit = before && store.has(before.id) ? store.positionOf(before.id) : Infinity;
  let i = (limit < Infinity ? store.placeOf(own, before!.id) : own.length) - 1;
  let j = (limit < Infinity ? store.placeOf(whole, before!.id) : whole.length) - 1;
  while (i >= 0 && store.positionOf(own[i]!) >= limit) i--;
  while (j >= 0 && store.positionOf(whole[j]!) >= limit) j--;
  while (i >= 0 || j >= 0) {
    const pickOwn = j < 0 || (i >= 0 && store.positionOf(own[i]!) > store.positionOf(whole[j]!));
    yield store.get(pickOwn ? own[i--]! : whole[j--]!);
  }
}
/** The journal's own row of that number, if it still has one. */ export function historyRow(rows: Mutation[], id: string): Mutation | undefined { const store = storeOf(rows); return store.nodes.get(id)?.row ?? (store.has(id) ? store.get(id) : undefined); }
/** The rows of the same entity before `row`, newest first; only those asked for are visited. */
export function* historyBefore(rows: Mutation[], { id, entityId }: Mutation): IterableIterator<Mutation> {
  const store = storeOf(rows);
  if (store.isLone(entityId)) return;
  const { all } = store.rowsOf(entityId);
  for (let at = store.placeOf(all, id) - 1; at >= 0; at--) yield store.get(all[at]);
}
/** The rows of `entityId` after row `id` that are not undone, without visiting the undone ones. */
export function liveHistoryAfter(rows: Mutation[], { id, entityId }: Mutation): Mutation[] {
  const store = storeOf(rows);
  if (store.isLone(entityId) && store.entities.get(entityId) === id) return []; // `row` can be of another entity.
  const { live } = store.rowsOf(entityId), at = store.placeOf(live, id);
  return live.slice(live[at] === id ? at + 1 : at).map(key => store.get(key));
}
/** Walk live rows strictly after `id` across all entities without materializing `order`. */
export function* liveJournalAfter(rows: Mutation[], id: string): IterableIterator<Mutation> {
  const store = storeOf(rows);
  for (let at = store.next(id); at !== null; at = store.next(at)) { const row = store.peek(at); if (!row.undone) yield row; }
}
/** Monotonic journal position of row `id`. */ export function historyPosition(rows: Mutation[], id: string): number { return storeOf(rows).positionOf(id); }
/** For each of one entity's rows, the next row of another entity; null at the end. */
export function entityHistoryAnchors(rows: Mutation[], entityId: number): Array<string | null> {
  const store = storeOf(rows);
  const ids = store.rowsOf(entityId).all, anchors = ids.map(id => store.next(id));
  for (let i = ids.length - 2; i >= 0; i--) if (anchors[i] === ids[i + 1]) anchors[i] = anchors[i + 1]!;
  return anchors;
}
/** Exchange the row with the same id for `row`; its position stays. */ export function replaceHistoryRow(rows: Mutation[], row: Mutation): void { storeOf(rows).replaceRow(row.id, row); }
/** Take one entity's rows out of the journal, or only those of `type`, without visiting other rows. */
export function purgeEntityHistory(rows: Mutation[], entityId: number, type?: Mutation['type']): Mutation[] {
  const store = storeOf(rows);
  const removed = historyForEntity(rows, entityId).filter(row => type === undefined || row.type === type);
  for (const row of removed) store.erase(row.id);
  return removed;
}
export function forkHistory(rows: Mutation[]): Mutation[] { return facade(new History(stores.get(indexedHistory(rows))!)); }

/** Returns undefined for an explicit whole-array rewrite; the existing full
 * comparison path remains appropriate for those operations (undo/import). */
export function finishHistory(original: Mutation[], next: Mutation[]) {
  const base = stores.get(original), draft = stores.get(next);
  if (!base || draft?.base !== base) return undefined;
  const changed = [...draft.reads].filter(([id, row]) => !draft.removed.has(id) && !sameOverlayValue(base.get(id), row));
  // One clone boundary for the appended batch, as on the whole-array path.
  // Per-row calls multiply serialization setup during bounded creation (#8452).
  const added = draft.nodes.size ? structuredClone([...draft.nodes.values()].map(node => node.row)) : [];
  const deleted = [...draft.removed];
  const updates = changed.map(([id, row]) => [id, structuredClone(row)] as const);
  const history: CompoundInverse['history'] = [
    ...deleted.map(([, row]) => ({ index: 0, mutation: row.mutation, beforeId: row.beforeId })),
    ...changed.map(([id]) => ({ index: 0, mutation: structuredClone(base.get(id)), update: true as const })),
  ];
  return {
    history, written: added.filter(row => !base.has(row.id)).map(row => row.id),
    changed: deleted.length > 0 || updates.length > 0 || added.length > 0,
    publish() {
      for (const [id] of deleted) base.erase(id);
      for (const [id, row] of updates) base.replaceRow(id, row);
      for (const row of added) base.append(row);
      if (draft.rewrites > base.rewrites) base.rewrites = draft.rewrites;
      if (draft.untrusted) base.untrusted = true;
      return original;
    },
  };
}

/** Undo of a purge. Rows purged since the draft began return to their places;
 * older ones are new to the draft, so a recorded step owns them as its own. */
export function restoreEntityHistory(rows: Mutation[], entityId: number, entries: Mutation[], anchors?: (string | null)[]): void {
  const store = storeOf(rows);
  purgeEntityHistory(rows, entityId, 'DELETE_ENTITY');
  for (const row of entries) if (!store.reinstate(row)) store.append(row);
  if (anchors?.some((id, i) => id !== null && store.has(id) && store.positionOf(id) < store.positionOf(entries[i]!.id))) {
    store.replace(atHistoryAnchors(store.values(), entries, anchors));
  }
}
