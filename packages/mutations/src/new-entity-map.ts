/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { ReferenceSlotIndex, referenceSlot } from './reference-slot-index.js';
import type { NewEntity } from './types.js';
import { EntityOrder } from './entity-order.js';
import { observeEntityAttributes, withoutEntityExposure } from './entity-read-barrier.js';

// Every `declare`d field of NewEntityMap. A field missing here is enumerable,
// and Safari then fails to clone the map (see the constructor).
const INDEX_FIELDS = ['order', 'byReference', 'referencesById', 'byType', 'unsortedTypes',
  'exposed', 'exposureCallback', 'weakSelf', 'slots', 'exposureListeners'] as const;

/**
 * The overlay's created entities, still an ordinary `Map` by express id, plus
 * a per-class index kept in step with every write (#5413).
 *
 * Effective enumeration asks "the created entities of class X" once per query,
 * and the in-store builders query per element they add. Answering by scanning
 * every created entity made a bulk add O(n²); the index makes it O(matches).
 * Each class bucket preserves creation order, like the map itself. A record
 * set again under another class joins the end of its new bucket, which the next
 * read of that class sorts (#14741).
 */
export class NewEntityMap extends Map<number, NewEntity> {
  // Lazy, and `declare`d so no runtime field is emitted: `Map`'s constructor
  // calls `set` before subclass fields initialise, and an emitted field would
  // then reset whatever `super(entries)` had indexed. List each in INDEX_FIELDS.
  declare private order?: EntityOrder;
  declare private byReference?: Map<number, Set<number>>;
  declare private referencesById?: Map<number, Set<number>>;
  declare private byType?: Map<string, Map<number, NewEntity>>;
  /** Classes that a present record joined out of order. */
  declare private unsortedTypes?: Set<string>;
  /** Rows whose arrays escaped, with how many values each had when last indexed. */
  declare private exposed?: Map<number, number>;
  declare private exposureCallback?: (entity: NewEntity) => void;
  declare private weakSelf?: WeakRef<NewEntityMap>;
  declare private slots?: ReferenceSlotIndex;
  declare private exposureListeners?: Set<(id: number) => void>;

  constructor(entries?: Iterable<readonly [number, NewEntity]> | null) {
    super(entries);
    // WebKit structured-clones a Map's own enumerable properties, so the
    // exposure callback and WeakRef made every snapshot of this map throw
    // DataCloneError there (#12459, #12460, #12461). Non-enumerable fields
    // are skipped; later assignments keep the property non-enumerable.
    for (const field of INDEX_FIELDS) {
      Object.defineProperty(this, field, { value: Reflect.get(this, field), writable: true, enumerable: false, configurable: true });
    }
  }

  /** A record that is not present goes to `position`, or after all others
   * without one; a present record keeps its place. The next ordered read sorts
   * once, however many records an undo puts back before it (#14449). */
  override set(expressId: number, entity: NewEntity, position?: number): this {
    const previous = super.get(expressId);
    if (!previous) (this.order ??= new EntityOrder()).add(expressId, position);
    const key = entity.type.toUpperCase();
    if (previous && previous.type.toUpperCase() !== key) {
      this.unindex(previous);
      if (this.byType?.get(key)?.size) (this.unsortedTypes ??= new Set()).add(key);
    }
    super.set(expressId, entity);
    this.byType ??= new Map();
    let bucket = this.byType.get(key);
    if (!bucket) this.byType.set(key, (bucket = new Map()));
    bucket.set(expressId, entity);
    this.indexReferences(entity);
    if (!this.exposureCallback) {
      const owner = this.weakSelf ??= new WeakRef(this);
      this.exposureCallback = (row: NewEntity) => {
        const map = owner.deref(), id = row.expressId;
        // A replaced row's escaped arrays no longer belong to this index.
        if (map?.peek(id) !== row) return;
        const exposed = map.exposed ??= new Map();
        if (!exposed.has(id)) exposed.set(id, 1);
        for (const listener of map.exposureListeners ?? []) listener(id);
      };
    }
    observeEntityAttributes(entity, this.exposureCallback);
    return this;
  }

  /** Refresh reference projections without re-registering exposure listeners.
   * Returns how many values it read. */
  private indexReferences(entity: NewEntity): number {
    const expressId = entity.expressId, key = entity.type.toUpperCase();
    this.unindexReferences(expressId);
    const references = new Set<number>(), visited = new Set<unknown[]>(), pending: unknown[] = [withoutEntityExposure(() => entity.attributes)];
    let read = 0;
    for (; pending.length; read++) {
      const value = pending.pop();
      if (Array.isArray(value) && !visited.has(value)) { visited.add(value); for (const child of value) pending.push(child); }
      // Native relationship readers also accept parsed numeric endpoints.
      // Keep coordinates/measures out of these buckets; relationship readers
      // verify the effective endpoint grammar after this conservative lookup.
      else if (key.startsWith('IFCREL') && typeof value === 'number' && Number.isSafeInteger(value) && value > 0) references.add(value);
      else if (typeof value === 'string') {
        const token = value.trim();
        if (/^#[0-9]+$/.test(token)) references.add(Number(token.slice(1)));
      }
    }
    this.referencesById ??= new Map();
    this.byReference ??= new Map();
    if (references.size) this.referencesById.set(expressId, references);
    for (const id of references) {
      let bucket = this.byReference.get(id);
      if (!bucket) this.byReference.set(id, bucket = new Set());
      bucket.add(expressId);
    }
    this.slots?.update(entity);
    return read;
  }

  override delete(expressId: number): boolean {
    this.order?.remove(expressId);
    this.slots?.delete(expressId);
    this.exposed?.delete(expressId);
    this.unindexReferences(expressId);
    const previous = super.get(expressId);
    if (previous) this.unindex(previous);
    return super.delete(expressId);
  }

  override clear(): void {
    this.slots?.clear();
    this.order = undefined;
    this.byType?.clear();
    this.unsortedTypes = undefined;
    this.byReference?.clear();
    this.referencesById?.clear();
    this.exposed?.clear();
    super.clear();
  }

  /**
   * `structuredClone` and the cooperative clone copy any `Map` as a plain
   * `Map`, dropping the index. Snapshots restore through this. `positions`
   * holds the creation positions that differ from the express id; without it
   * the given order is kept.
   */
  static from(entities: ReadonlyMap<number, NewEntity>, positions?: ReadonlyMap<number, number>): NewEntityMap {
    if (entities instanceof NewEntityMap) return entities;
    const map = new NewEntityMap();
    for (const [id, row] of entities) map.set(id, row, positions && (positions.get(id) ?? id));
    return map;
  }

  // Every ordered read first sorts records that `set` put back out of order.
  override keys() { this.settle(); return super.keys(); }
  override values() { this.settle(); return super.values(); }
  override entries() { this.settle(); return super.entries(); }
  override [Symbol.iterator]() { return this.entries(); }
  override forEach(callback: (value: NewEntity, key: number, map: Map<number, NewEntity>) => void, self?: unknown): void {
    this.settle();
    super.forEach(callback, self);
  }

  /** Read-only access for borrowers. A transaction draft overrides these to
   * read unmodified rows from its base instead of copying them privately. */
  peek(id: number): NewEntity | undefined { return super.get(id); }
  peekValues(): IterableIterator<NewEntity> { this.settle(); return super.values(); }
  peekOfType(type: string): IterableIterator<NewEntity> { return this.ofType(type); }
  peekReferencing(id: number): IterableIterator<NewEntity> { return this.referencing(id); }

  referenceSlotIds(type: string, slot: number, target: number | null): Iterable<number> {
    this.settle();
    this.refreshReferences();
    type = type.toUpperCase();
    const bucket = this.typeBucket(type);
    if (!bucket?.size) return [];
    // Tiny classes stay bounded without cold projection maps. Growing classes
    // switch to the maintained index after at most this many direct reads.
    if (bucket.size <= 32) return withoutEntityExposure(() => {
      const ids: number[] = [];
      for (const row of bucket.values()) if (row.type.toUpperCase() === type && referenceSlot(row.attributes[slot]) === target) ids.push(row.expressId);
      return ids;
    });
    return (this.slots ??= new ReferenceSlotIndex()).ids(type, slot, target, () => this.ofType(type));
  }

  /** Created entities authored as `type` (case-insensitive), in creation order. */
  ofType(type: string): IterableIterator<NewEntity> {
    this.settle();
    return (this.typeBucket(type.toUpperCase()) ?? new Map<number, NewEntity>()).values();
  }

  /** The records of one class, in creation order. */
  private typeBucket(key: string): Map<number, NewEntity> | undefined {
    const bucket = this.byType?.get(key);
    if (!this.unsortedTypes?.delete(key) || !bucket) return bucket;
    const sorted = new Map([...bucket].sort(([a], [b]) => this.positionOf(a) - this.positionOf(b)));
    this.byType!.set(key, sorted);
    this.slots?.forget(key); // Rebuilt from the sorted records on demand.
    return sorted;
  }

  /** No record is placed after this position. */
  creationOrderEnd(): number { return this.order?.last ?? 0; }
  positionOf(id: number): number { return this.has(id) ? this.order!.positionOf(id) : Infinity; }

  /** Bring the native entries and the buckets into order. Native copies
   * (`structuredClone`) need this first. Ordinary authoring appends and never
   * gets here. */
  settle(): void {
    if (!this.order?.displaced) return;
    const ids = this.order.sort([...super.keys()]);
    const types = new Map<number, string>();
    for (const [type, bucket] of this.byType ?? []) for (const id of bucket.keys()) types.set(id, type);
    const byType = new Map<string, Map<number, NewEntity>>(), byReference = new Map<number, Set<number>>();
    const rows: Array<[number, NewEntity]> = [];
    for (const id of ids) {
      const row = super.get(id), type = types.get(id);
      if (!row || type === undefined) throw new Error('Created entity index is incomplete');
      rows.push([id, row]);
      let bucket = byType.get(type);
      if (!bucket) byType.set(type, bucket = new Map());
      bucket.set(id, row);
      for (const target of this.referencesById?.get(id) ?? []) {
        let references = byReference.get(target);
        if (!references) byReference.set(target, references = new Set());
        references.add(id);
      }
    }
    // Prepare metadata before publication; never reparse unrelated attributes.
    super.clear();
    for (const [id, row] of rows) super.set(id, row);
    this.byType = byType; this.byReference = byReference; this.unsortedTypes = undefined;
    this.slots = undefined; // Rebuilt from the reordered buckets on demand.
  }

  referencesId(entityId: number, targetId: number): boolean { return this.referencesById?.get(entityId)?.has(targetId) ?? false; }

  /** Mutable aliases require rechecking only the rows whose arrays escaped. */
  refreshReferences(): void {
    withoutEntityExposure(() => {
      for (const id of this.exposed?.keys() ?? []) { const row = super.get(id); if (row) this.exposed!.set(id, this.indexReferences(row)); }
    });
  }
  /** About how many values `refreshReferences` reads. A row counts as one until its first refresh. */
  refreshSize(): number {
    let size = 0;
    for (const values of this.exposed?.values() ?? []) size += values;
    return size;
  }

  /** Observe existing mutable aliases and arrays exposed during a transaction. */
  watchAttributeExposure(listener: (id: number) => void): () => void {
    (this.exposureListeners ??= new Set()).add(listener);
    try { for (const id of this.exposed?.keys() ?? []) listener(id); }
    catch (error) { this.exposureListeners.delete(listener); throw error; }
    return () => { this.exposureListeners?.delete(listener); };
  }

  /** Authored reference candidates; effective readers apply queued slot edits. */
  *referencing(id: number): IterableIterator<NewEntity> {
    this.settle();
    this.refreshReferences();
    for (const entityId of this.byReference?.get(id) ?? []) {
      const entity = this.get(entityId);
      if (entity) yield entity;
    }
  }

  private unindexReferences(expressId: number): void {
    for (const id of this.referencesById?.get(expressId) ?? []) {
      const bucket = this.byReference?.get(id);
      bucket?.delete(expressId);
      if (bucket?.size === 0) this.byReference?.delete(id);
    }
    this.referencesById?.delete(expressId);
  }

  private unindex(entity: NewEntity): void {
    const key = entity.type.toUpperCase();
    const bucket = this.byType?.get(key);
    bucket?.delete(entity.expressId);
    if (bucket?.size === 0) this.byType?.delete(key);
  }
}
