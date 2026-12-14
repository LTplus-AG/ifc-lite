/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Overlay-backed implementation of {@link EffectiveEntityIndex} when structural
 * mutations (creates, tombstones, or retypes) are queued in a view.
 */

import { getAttributeNamesAcrossSchemas } from '@ifc-lite/parser';
import {
  OVERLAY_BYTE_OFFSET,
  type IfcAttributeValue,
  type MutablePropertyView,
} from '@ifc-lite/mutations';
import { registerCreatedRows, type CreatedRows } from './effective-index-created-rows.js';
import type { CompleteEntityIndex, ExportEntityRef } from './entity-iteration.js';
import type { EffectiveEntityIndex } from './effective-index.js';
import {
  authoredEntityRefs,
  groupsFromAttributeValues,
  hasQueuedSourceMutation,
  sourceBackedRefGroups,
} from './effective-index-refs.js';

/** {@link EffectiveEntityIndex} view folding overlay creates, tombstones, and retypes over the source index. */
export class OverlayIndex implements EffectiveEntityIndex {
  private readonly base: CompleteEntityIndex;
  private readonly sourceByType: Map<string, number[]>;
  private readonly view: MutablePropertyView;
  private readonly created: CreatedRows;
  private readonly tombstones: ReadonlySet<number>;
  private readonly retypes: ReadonlyMap<number, { newType: string }>;
  private cachedByType: Map<string, number[]> | null = null;
  private readonly cachedRefs = new Map<number, readonly number[]>();

  constructor(
    base: CompleteEntityIndex,
    sourceByType: Map<string, number[]>,
    view: MutablePropertyView,
    created: CreatedRows,
    tombstones: ReadonlySet<number>,
    retypes: ReadonlyMap<number, { newType: string }>,
  ) {
    this.base = base;
    this.sourceByType = sourceByType;
    this.view = view;
    this.created = created;
    registerCreatedRows(this, created);
    this.tombstones = tombstones;
    this.retypes = retypes;
  }

  get(id: number): ExportEntityRef | undefined {
    if (this.tombstones.has(id)) return undefined;
    const overlay = this.created.get(id);
    if (overlay) {
      return { type: overlay.type, byteOffset: OVERLAY_BYTE_OFFSET, byteLength: 0 };
    }
    return this.base.get(id);
  }

  has(id: number): boolean {
    if (this.tombstones.has(id)) return false;
    return this.created.has(id) || this.base.has(id);
  }

  get size(): number {
    let live = 0;
    for (const id of this.tombstones) if (this.base.has(id)) live++;
    return this.base.size - live + this.created.size;
  }

  *[Symbol.iterator](): IterableIterator<[number, ExportEntityRef]> {
    for (const entry of this.base) {
      if (this.tombstones.has(entry[0])) continue;
      yield entry;
    }
    for (const [id, entity] of this.created) {
      yield [id, { type: entity.type, byteOffset: OVERLAY_BYTE_OFFSET, byteLength: 0 }];
    }
  }

  typeOf(id: number): string | undefined {
    const ref = this.get(id);
    if (!ref) return undefined;
    return this.effectiveType(id, ref.type);
  }

  effectiveType(id: number, recordType: string): string {
    return (this.retypes.get(id)?.newType ?? recordType).toUpperCase();
  }

  isOverlayCreated(id: number): boolean {
    return this.created.has(id);
  }

  isDeleted(id: number): boolean {
    return this.tombstones.has(id);
  }

  /**
   * A created record's outgoing references, read off the authored payload.
   *
   * The UNION of the creation payload and every queued override, not the
   * override applied on top of it. Over-inclusion keeps an entity in an export
   * closure that a later edit may have stopped pointing at — harmless, it is
   * one extra record. Under-inclusion drops one the file still references,
   * which is a broken file. The asymmetry decides it.
   */
  refsOf(id: number): readonly number[] | undefined {
    const entity = this.created.get(id);
    if (!entity || this.tombstones.has(id)) return undefined;
    const cached = this.cachedRefs.get(id);
    if (cached) return cached;
    const out: number[] = [];
    for (const value of entity.attributes) out.push(...authoredEntityRefs(value));
    if (typeof this.view.getPositionalMutationsForEntity === 'function') {
      const positional = this.view.getPositionalMutationsForEntity(id);
      if (positional) for (const value of positional.values()) out.push(...authoredEntityRefs(value));
    }
    if (typeof this.view.getAttributeMutationsForEntity === 'function') {
      for (const { value } of this.view.getAttributeMutationsForEntity(id)) {
        out.push(...authoredEntityRefs(value));
      }
    }
    this.cachedRefs.set(id, out);
    return out;
  }

  /**
   * See the interface doc: unlike {@link refsOf} (a deliberate UNION — see its
   * own doc for why over-inclusion is harmless there), this is the EFFECTIVE
   * groups: an override REPLACES its slot's group rather than adding a second
   * one alongside it. `refsOf`'s union is safe only for a consumer that treats
   * extra ids as harmless closure growth; `relationshipRefsSurviveExclusion`
   * is a BLOCKING predicate, so a stale, since-superseded group (e.g. a
   * `RelatedObjects` list retargeted away from a hidden entity by a later
   * `setPositionalAttribute`) must not still be able to veto bridging on the
   * value it was overridden away from.
   *
   * Resolved per authored attribute SLOT, same precedence
   * {@link effectiveAttributeRef} uses for one named attribute: a
   * `getAttributeMutationsForEntity` override (most specific — names the slot
   * by schema attribute name) wins, else a `getPositionalMutationsForEntity`
   * override at that index, else the creation payload's own value at that
   * index. Not cached: only called for `IFCREL*` entities, and only when a
   * `visibleOnly`/deletion filter is active, so the extra pass is rare.
   */
  refGroupsOf(
    id: number,
    sourceGroups?: ReadonlyArray<number | readonly number[] | undefined>,
  ): ReadonlyArray<number | readonly number[]> | undefined {
    const entity = this.created.get(id);
    if (entity) {
      if (this.tombstones.has(id)) return undefined;

      const effective: Array<IfcAttributeValue | string | undefined> = entity.attributes.slice();

      if (typeof this.view.getPositionalMutationsForEntity === 'function') {
        const positional = this.view.getPositionalMutationsForEntity(id);
        if (positional) for (const [index, value] of positional) effective[index] = value;
      }

      if (typeof this.view.getAttributeMutationsForEntity === 'function') {
        const effectiveType = this.retypes.get(id)?.newType ?? entity.type;
        // Cross-schema, not the IFC4 pin — see `applyAttributeMutations` in
        // `step-exporter.ts` for why: an IFC4X3-only class resolves no slots
        // under the pin, so a named override on one was silently ignored
        // here while emission (which already uses this resolver) applied it,
        // leaving `refGroupsOf` answering from the STALE, pre-override value
        // (#2637 follow-up).
        const names = getAttributeNamesAcrossSchemas(effectiveType);
        for (const { name, value } of this.view.getAttributeMutationsForEntity(id)) {
          const index = names.indexOf(name);
          if (index >= 0) effective[index] = value;
        }
      }

      return groupsFromAttributeValues(effective);
    }

    // Source-backed: this class has no parsed attribute list of its own —
    // delegate to the shared resolver both this branch and `sourceOnly`'s
    // wiring use, since a source-backed id's mutations answer identically
    // either way (structural overlay activity elsewhere in the model has no
    // bearing on THIS id's own positional/attribute edits).
    if (this.tombstones.has(id)) return undefined;
    return sourceBackedRefGroups(this.view, this.base, this.retypes, id, sourceGroups);
  }

  hasSourceMutation(id: number): boolean {
    // Overlay-created ids answer through `refsOf` instead — see that method's
    // own doc for why its UNION is the right answer there. A tombstoned id
    // has no line to walk into regardless of what it once carried.
    if (this.created.has(id) || this.tombstones.has(id)) return false;
    return hasQueuedSourceMutation(this.view, id);
  }

  effectiveAttributeRef(id: number, attrName: string): number | undefined {
    const entity = this.created.get(id);
    if (!entity || this.tombstones.has(id)) return undefined;

    // An attribute-name mutation is the most recent, most specific override —
    // `setAttribute(id, 'RelatingBuildingElement', ...)` names exactly this
    // slot, so it wins regardless of where it landed positionally.
    if (typeof this.view.getAttributeMutationsForEntity === 'function') {
      for (const { name, value } of this.view.getAttributeMutationsForEntity(id)) {
        if (name === attrName) return authoredEntityRefs(value)[0];
      }
    }

    // No named override — fall back to the positional slot the schema says
    // this attribute lives at, so a positional mutation (or the untouched
    // creation payload) still answers correctly. Cross-schema resolver — see
    // the identical note in `refGroupsOf` above.
    const effectiveType = this.retypes.get(id)?.newType ?? entity.type;
    const index = getAttributeNamesAcrossSchemas(effectiveType).indexOf(attrName);
    if (index < 0) return undefined;

    if (typeof this.view.getPositionalMutationsForEntity === 'function') {
      const positional = this.view.getPositionalMutationsForEntity(id);
      const value = positional?.get(index);
      if (value !== undefined) return authoredEntityRefs(value)[0];
    }

    return authoredEntityRefs(entity.attributes[index])[0];
  }

  get byType(): Map<string, number[]> {
    if (this.cachedByType) return this.cachedByType;
    // Arrays stay SHARED with the store until a key changes; a changed key gets ONE fresh
    // array (`owned`) that later appends grow: the store is never mutated, N appends are O(N).
    const out = new Map(this.sourceByType);
    const owned = new Set<string>();

    const removeByType = new Map<string, Set<number>>();
    const markRemoved = (id: number): void => {
      const sourceType = this.base.get(id)?.type.toUpperCase();
      if (!sourceType) return;
      let bucket = removeByType.get(sourceType);
      if (!bucket) removeByType.set(sourceType, (bucket = new Set()));
      bucket.add(id);
    };
    for (const id of this.tombstones) markRemoved(id);
    for (const [id, retype] of this.retypes) {
      if (this.created.has(id)) continue;
      if (this.base.get(id)?.type.toUpperCase() !== retype.newType.toUpperCase()) markRemoved(id);
    }
    for (const [type, ids] of removeByType) {
      const arr = out.get(type);
      if (arr) { out.set(type, arr.filter((id) => !ids.has(id))); owned.add(type); }
    }

    const append = (type: string, id: number): void => {
      const arr = out.get(type);
      if (arr && owned.has(type)) arr.push(id);
      else { out.set(type, arr ? [...arr, id] : [id]); owned.add(type); }
    };
    for (const id of this.created.keys()) { const type = this.typeOf(id); if (type) append(type, id); }
    for (const [id, retype] of this.retypes) {
      if (this.created.has(id) || this.tombstones.has(id) || !this.base.has(id)) continue;
      const target = retype.newType.toUpperCase();
      if (this.base.get(id)?.type.toUpperCase() !== target) append(target, id);
    }

    this.cachedByType = out;
    return out;
  }
}
