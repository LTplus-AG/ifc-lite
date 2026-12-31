/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Minimal `EntityRef` shape consumed by `StoreEditor`. Structurally compatible
 * with `@ifc-lite/parser`'s `EntityRef`.
 */
export interface MutationEntityRef {
  expressId: number;
  type: string;
  byteOffset: number;
  byteLength: number;
  lineNumber: number;
}

/**
 * Minimal entity-by-id index shape. Compatible with `Map<number, EntityRef>`
 * and the parser's `CompactEntityIndex`. Only the read methods are required
 * — the overlay never mutates the underlying index.
 */
export interface MutationEntityByIdIndex {
  get(expressId: number): MutationEntityRef | undefined;
  has(expressId: number): boolean;
  readonly size: number;
  keys(): IterableIterator<number>;
}

/**
 * Minimal `IfcDataStore` shape consumed by `StoreEditor`.
 */
export interface MutationStoreShape {
  /** Bounded reads from a resident or paged source; never requires materialization. */
  source?: { readonly byteLength: number; slice(start: number, end: number): Uint8Array } | null;
  /** IFC schema identifier of the loaded model, when the source provides it. */
  schemaVersion?: string;
  entityIndex: {
    byId: MutationEntityByIdIndex;
  };
  /**
   * Secondary index of property atoms the parser deferred out of `byId` on
   * huge files (`deferPropertyAtomIndex`). These still occupy express ids in
   * the source, so the overlay id allocator must clear them too — otherwise a
   * deferred atom sitting above `max(byId)` gets its id reused for a new
   * overlay entity, producing a duplicate `#ID=` definition once the exporter
   * emits both. See @ifc-lite/export `getCompleteEntityIndex`.
   */
  deferredEntityIndex?: MutationEntityByIdIndex;
  /**
   * The columnar entity table. IFCX-origin and reconstructed collab-room
   * stores leave `entityIndex.byId` empty and carry their membership only
   * here, so the overlay id allocator must clear these ids too — otherwise
   * the first overlay entity is handed express id 1, which the base store
   * already owns (#5008).
   */
  entities?: { expressId: ArrayLike<number>; getTypeName?(expressId: number): string };
  /** Rebuilt room records when the store came from a shared room without STEP bytes. */
  sharedFile?: { readonly records: ReadonlyMap<number, { readonly type: string; readonly attributes: readonly unknown[] }> };
}
