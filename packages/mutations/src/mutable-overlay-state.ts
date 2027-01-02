/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { detachedIds, restoreDetached, type DetachedSets, type DetachedSet } from './detached-sets.js';
import { deletedRecordIdsForSnapshot, isSetRecordDeleted, restoreDeletedRecordIds, type DeletedSetRecords } from './deleted-set-records.js';
import { overlayChanged } from './overlay-change-tracker.js';
import { isIfcRootType, OverlayRevisions, type ShapelessEdit } from './overlay-revisions.js';
import { bumpHistoryRewrites, historyRewriteCount, indexedHistory } from './indexed-mutation-history.js';
import { cloneMaterializedOverlay } from './sparse-overlay.js';
import { withoutEntityExposure } from './entity-read-barrier.js';
import { sameOverlayValue } from './overlay-value-equality.js';
import { OrderedOverlayMap } from './ordered-overlay-map.js';
import { NewEntityMap } from './new-entity-map.js';
import { earlierLists } from './list-edit-order.js';
import { ownRows } from './stored-set-rows.js';
import { overlayRowKey, overlayRowPrefix } from './overlay-row-key.js';
import type { ExpressIdLimit } from './express-id-watermark.js';
import { ownedSetPropertyMutations } from './same-name-set-claims.js';
import { overlayReferenceCandidates } from './overlay-reference-candidates.js';
import type { OverlayPropertySet } from './property-overlay-ops.js';
import type { PropertySet, QuantitySet } from '@ifc-lite/data';
import { propertyKey, type IfcAttributeValue, type PropertyMutation, type QuantityMutation, type AttributeMutation, type EntityTypeMutation, type Mutation, type NewEntity, type SetOverlaySnapshot } from './types.js';
import { validatePropertySetOverlay } from './property-replay.js';
/** Overlay rows removed by deleteEntity and restored by restoreNewEntity for a forgotten creation. */
export interface ForgottenEntityOverlay {
  propertyEntries: Array<[key: string, mutation: PropertyMutation]>;
  quantityEntries: Array<[key: string, mutation: QuantityMutation]>;
  attributeEntries: Array<[key: string, mutation: AttributeMutation]>;
  positionalAttrs: Map<number, IfcAttributeValue> | null;
  typeMutation: EntityTypeMutation | null;
  newPsets: Map<string, PropertySet> | null;
  newQsets: Map<string, QuantitySet> | null;
  detachedSets?: Map<string, DetachedSet>;
  deletedPsetKeys: string[]; deletedPsetRecords?: Map<string, Set<number>>;
  deletedQsetKeys: string[]; deletedQsetRecords?: Map<string, Set<number>>;
  createdEntity?: NewEntity;
  /** This entity's own records, removed from the append-only `mutationHistory`. */
  historyEntries: Mutation[];
  /** The surviving row each of them stood before, null at the end; not in saved snapshots. */
  historyAnchors?: Array<string | null>;
}
/** Internal mutable overlay state; source tables and extractors are never copied. */
export class MutableOverlayState extends OverlayRevisions {
  protected propertyTargets: Map<string, readonly [string, string]> = new Map();
  protected quantityTargets: Map<string, readonly [string, string]> = new Map();
  protected propertyMutations: Map<string, PropertyMutation> = new OrderedOverlayMap();
  protected quantityMutations: Map<string, QuantityMutation> = new Map();
  /** Index mutation keys by entity to keep reads proportional to its own edits. */
  protected propertyKeysByEntity: Map<number, Set<string>> = new OrderedOverlayMap();
  protected quantityKeysByEntity: Map<number, Set<string>> = new Map();
  protected attributeKeysByEntity: Map<number, Set<string>> = new Map();
  /** Earlier names for late room edits, scoped to this session and its committed drafts (#15089). */
  protected priorSetNames: Map<number, Set<string>> = new Map();
  protected detachedSets: DetachedSets = new Map();
  protected deletedPsets: Set<string> = new Set(); protected deletedPsetRecords: DeletedSetRecords = new Map();
  protected deletedQsets: Set<string> = new Set(); protected deletedQsetRecords: DeletedSetRecords = new Map();
  protected newPsets: Map<number, Map<string, OverlayPropertySet>> = new OrderedOverlayMap(); // entityId -> psetName -> PropertySet
  protected blindPropertyEntities: Set<number> = new Set();
  protected newQsets: Map<number, Map<string, QuantitySet>> = new Map(); // entityId -> qsetName -> QuantitySet
  protected attributeMutations: Map<string, AttributeMutation> = new Map(); // `${entityId}:attr:${attrName}`
  protected positionalAttrMutations: Map<number, Map<number, IfcAttributeValue>> = new Map(); // entityId -> argIndex -> value
  protected typeMutations: Map<number, EntityTypeMutation> = new Map(); // entityId -> retype intent
  protected newEntities: NewEntityMap = new NewEntityMap();
  /** Creation positions of added records, live or deleted, that differ from the express id. */
  protected creationPositions: Map<number, number> = new Map();
  protected positionFloor = 1; // No position is lower, also not in an open undo record. A merge lowers it.
  // Class and possible-reference rows; no geometry payload is copied here.
  protected overriddenEntities: NewEntityMap = new NewEntityMap();
  protected overriddenSourceIds: Set<number> = new Set();
  protected tombstones: Set<number> = new Set();
  /**
   * `getEffectiveChanges()` uses these IDs to distinguish deleted creations from
   * source entities. Both are absent from `newEntities`. `restoreNewEntity` removes the ID.
   */
  protected forgottenCreatedEntities: Set<number> = new Set();
  /** Rows purged when a creation is forgotten; undo-of-delete restores them
   * with their original journal. Omitting the purge leaves dangling exported
   * psets/relationships; omitting the stash loses edits on undo (#1967). */
  protected forgottenEntityOverlay: Map<number, ForgottenEntityOverlay> = new Map();
  /**
   * Overlay-entity → source-entity aliases for property/quantity reads.
   *
   * Duplicates borrow the source's base sets, but their edits target only
   * the duplicate's overlay id.
   *
   * Aliases follow at most one hop (no chains). They never affect
   * STEP export — the export overlay emits the duplicate exactly as
   * the StoreEditor recorded it, with whatever new IfcRel*ByProperties
   * the caller chose to add.
   */
  protected entityAliases: Map<number, number> = new Map();
  private allocatedId = 0;
  protected sourceWatermark = 0;
  protected minNextExpressId: () => number = () => 1;
  protected expressIdFloor(): number { return Math.max(this.sourceWatermark + 1, this.minNextExpressId()); }
  private onNextExpressIdChange?: () => void;
  protected expressIdLimit?: ExpressIdLimit; // ids after the model's own can be another model's (#14699)
  private allocatorNotificationDepth = 0;
  protected get nextAllocatedId(): number { return this.allocatedId; }
  protected set nextAllocatedId(id: number) {
    if (id === this.allocatedId) return;
    this.allocatedId = id;
    if (this.allocatorNotificationDepth === 0) this.onNextExpressIdChange?.();
  }

  /** Whether a session-created entity inherits from `IfcRoot`; undefined when `id` is not a created record. */
  protected createdHasGlobalId(id: number): boolean | undefined {
    const created = this.newEntities.get(id);
    return created ? isIfcRootType(this.typeMutations.get(id)?.newType ?? created.type) : undefined;
  }

  /** Supply external ownership without coupling mutations to a registry. The floor is read again on clear, because
   * published ownership is permanent. Where `limit` refuses the next id, creating throws `ExpressIdsExhaustedError`. */
  configureExpressIdAllocator(minNextExpressId: () => number, onChange?: () => void, limit?: ExpressIdLimit): void {
    [this.minNextExpressId, this.expressIdLimit] = [minNextExpressId, limit];
    this.onNextExpressIdChange = onChange;
    this.nextAllocatedId = Math.max(this.nextAllocatedId, this.sourceWatermark, minNextExpressId() - 1);
  }

  protected resetExpressIdAllocator(): void {
    this.nextAllocatedId = Math.max(this.sourceWatermark, this.minNextExpressId() - 1);
  }

  /** Seed the express-ID allocator above the parsed source. This changes no
   * IFC content; transactions validate the allocator separately from revision. */
  setExpressIdWatermark(maxExistingId: number): void {
    this.sourceWatermark = Math.max(this.sourceWatermark, maxExistingId);
    this.nextAllocatedId = Math.max(this.nextAllocatedId, maxExistingId);
  }
  /** Snapshot candidate ids for effective attribute reads. Includes named,
   * positional and type overrides even when written without journal records;
   * callers apply their normal live-entity and attribute-layout checks. */
  getAttributeOverrideEntityIds(createdTypes?: readonly string[], referencedId?: number): number[] {
    if (createdTypes || referencedId !== undefined) {
      if (this.overriddenEntities.size === 0 && this.overriddenSourceIds.size === 0) return [];
      const rows = referencedId === undefined
        ? createdTypes!.flatMap(type => [...this.overriddenEntities.ofType(type)])
        : [...this.overriddenEntities.referencing(referencedId)].filter(row => !createdTypes || createdTypes.some(type => type.toUpperCase() === row.type.toUpperCase()));
      return [...new Set([...rows.map(row => row.expressId), ...this.overriddenSourceIds])];
    }
    return [...new Set([...this.attributeKeysByEntity.keys(), ...this.positionalAttrMutations.keys(), ...this.typeMutations.keys()])];
  }
  /** About how many values one `getNewEntitiesReferencing` and one `getAttributeOverrideEntityIds`
   * read together: created rows whose arrays a caller holds (one each until first read) and edited source ids. */
  getReferenceLookupSize(): number { return this.newEntities.refreshSize() + this.overriddenEntities.refreshSize() + this.overriddenSourceIds.size; }

  /** Possible references introduced by overrides. Combine with authored/source
   * reference candidates and verify through the effective record grammar. */
  getAttributeOverrideReferenceCandidates(id: number): number[] {
    return Array.from(this.overriddenEntities.referencing(id), row => row.expressId);
  }
  private journal: Mutation[] = indexedHistory([]);
  protected get mutationHistory(): Mutation[] { return this.journal; }
  protected set mutationHistory(rows: Mutation[]) { this.journal = indexedHistory(rows, historyRewriteCount(this.journal) + 1); }

  /** Current quantity override, including skipHistory and Undo. */
  getQuantityMutation(entityId: number, qsetName: string, quantityName: string): Readonly<QuantityMutation> | undefined { return this.quantityMutations.get(overlayRowKey(entityId, qsetName, quantityName)); }
  /** Current property overrides targeting `psetName` on `entityId`, from the overlay index. */
  getPropertyMutationsForSet(entityId: number, psetName: string): Array<readonly [string, Readonly<PropertyMutation>]> {
    return ownedSetPropertyMutations(entityId, psetName, this.propertyKeysByEntity, this.propertyMutations);
  }

  /** Narrow creations by effective class; source rows remain conservative
   * candidates because this overlay does not own the immutable source index. */
  protected indexAttributeOverride(entityId: number): void {
    if (!this.attributeKeysByEntity.has(entityId) && !this.positionalAttrMutations.has(entityId) && !this.typeMutations.has(entityId)) {
      this.overriddenEntities.delete(entityId); this.overriddenSourceIds.delete(entityId); return;
    }
    const created = this.newEntities.get(entityId);
    const values: unknown[] = [...(this.positionalAttrMutations.get(entityId)?.values() ?? [])];
    for (const key of this.attributeKeysByEntity.get(entityId) ?? []) {
      const edit = this.attributeMutations.get(key); values.push(edit?.value, earlierLists(edit));
    }
    const type = this.typeMutations.get(entityId)?.newType ?? created?.type ?? '';
    const attributes = overlayReferenceCandidates(values, type.toUpperCase().startsWith('IFCREL'));
    if (created) {
      this.overriddenEntities.set(entityId, { expressId: entityId, type, attributes });
      this.overriddenSourceIds.delete(entityId);
    } else {
      this.overriddenEntities.set(entityId, { expressId: entityId, type: '', attributes });
      this.overriddenSourceIds.add(entityId);
    }
  }

  protected setAttributeMutation(entityId: number, key: string, mutation: AttributeMutation): void {
    this.attributeMutations.set(key, mutation);
    this.markAttributeChanged(entityId, mutation.attribute);
    let bucket = this.attributeKeysByEntity.get(entityId);
    if (!bucket) {
      bucket = new Set();
      this.attributeKeysByEntity.set(entityId, bucket);
    }
    bucket.add(key);
    this.indexAttributeOverride(entityId);
  }

  protected deleteAttributeMutation(entityId: number, key: string): boolean {
    const attribute = this.attributeMutations.get(key)?.attribute, removed = this.attributeMutations.delete(key);
    if (removed) {
      this.markAttributeChanged(entityId, attribute ?? '');
      const bucket = this.attributeKeysByEntity.get(entityId);
      if (bucket) {
        bucket.delete(key);
        if (bucket.size === 0) this.attributeKeysByEntity.delete(entityId);
      }
      this.indexAttributeOverride(entityId);
    }
    return removed;
  }

  protected setPropertyMutation(entityId: number, key: string, mutation: PropertyMutation, target?: readonly [string, string]): void {
    if (target) this.propertyTargets.set(key, target);
    const sources = mutation.setRenameSources ?? this.propertyMutations.get(key)?.setRenameSources;
    this.propertyMutations.set(key, sources ? { ...mutation, setRenameSources: sources } : mutation);
    this.markOverlayChanged(entityId, 'property');
    let bucket = this.propertyKeysByEntity.get(entityId);
    if (!bucket) {
      bucket = new Set();
      this.propertyKeysByEntity.set(entityId, bucket);
    }
    bucket.add(key);
  }

  protected deletePropertyMutation(entityId: number, key: string): boolean {
    const removed = this.propertyMutations.delete(key);
    if (removed) {
      this.markOverlayChanged(entityId, 'property');
      const bucket = this.propertyKeysByEntity.get(entityId);
      if (bucket) {
        bucket.delete(key);
        if (bucket.size === 0) this.propertyKeysByEntity.delete(entityId);
      }
    }
    return removed;
  }

  protected setQuantityMutation(entityId: number, key: string, mutation: QuantityMutation, target?: readonly [string, string]): void {
    if (target) this.quantityTargets.set(key, target);
    const sources = mutation.setRenameSources ?? this.quantityMutations.get(key)?.setRenameSources;
    this.quantityMutations.set(key, sources ? { ...mutation, setRenameSources: sources } : mutation);
    this.markOverlayChanged(entityId, 'quantity');
    let bucket = this.quantityKeysByEntity.get(entityId);
    if (!bucket) {
      bucket = new Set();
      this.quantityKeysByEntity.set(entityId, bucket);
    }
    bucket.add(key);
  }

  protected deleteQuantityMutation(entityId: number, key: string): boolean {
    const removed = this.quantityMutations.delete(key);
    if (removed) {
      this.markOverlayChanged(entityId, 'quantity');
      const bucket = this.quantityKeysByEntity.get(entityId);
      if (bucket) {
        bucket.delete(key);
        if (bucket.size === 0) this.quantityKeysByEntity.delete(entityId);
      }
    }
    return removed;
  }

  /** Deep-copy only the rows owned by this set on this entity (#5965). */
  protected captureSetOverlay(kind: SetOverlaySnapshot['kind'], entityId: number, setName: string): SetOverlaySnapshot {
    const maskKey = `${entityId}:${setName}`, prefix = overlayRowPrefix(entityId, setName);
    // The text of a stored row is the same for both kinds.
    const rowsUnder = <M>(keys: Set<string> | undefined, rows: Map<string, M>) => [...(keys ?? [])].filter(key => key.startsWith(prefix))
      .map((key): [string, M] => [propertyKey(entityId, setName, key.slice(prefix.length)), rows.get(key)!]);
    const detached = detachedIds(this.detachedSets, entityId, kind, setName), ownRows = true;
    return structuredClone(kind === 'property'
      ? {
        kind, entityId, setName, ownRows, ...detached, ...deletedRecordIdsForSnapshot(this.deletedPsetRecords, entityId, setName), masked: this.deletedPsets.has(maskKey),
        entries: rowsUnder(this.propertyKeysByEntity.get(entityId), this.propertyMutations),
        created: this.newPsets.get(entityId)?.get(setName) ?? null,
      }
      : {
        kind, entityId, setName, ownRows, ...detached, ...deletedRecordIdsForSnapshot(this.deletedQsetRecords, entityId, setName), masked: this.deletedQsets.has(maskKey),
        entries: rowsUnder(this.quantityKeysByEntity.get(entityId), this.quantityMutations),
        created: this.newQsets.get(entityId)?.get(setName) ?? null,
      });
  }

  /** Replace the set's current rows with its undo or redo snapshot (#5965). */
  restoreSetOverlay(snapshot: SetOverlaySnapshot): void {
    const copy = structuredClone(snapshot);
    validatePropertySetOverlay(copy);
    const { entityId, setName } = copy;
    restoreDetached(this.detachedSets, copy); restoreDeletedRecordIds(copy.kind === 'property' ? this.deletedPsetRecords : this.deletedQsetRecords, copy);
    this.markOverlayChanged(entityId, copy.kind);
    const prefix = overlayRowPrefix(entityId, setName);
    const maskKey = `${entityId}:${setName}`;
    const [masks, sets] = copy.kind === 'property'
      ? [this.deletedPsets, this.newPsets as Map<number, Map<string, unknown>>]
      : [this.deletedQsets, this.newQsets as Map<number, Map<string, unknown>>];
    if (copy.masked) masks.add(maskKey); else masks.delete(maskKey);
    const entitySets = sets.get(entityId) ?? new Map<string, unknown>();
    if (copy.created) entitySets.set(setName, copy.created); else entitySets.delete(setName);
    if (entitySets.size > 0) sets.set(entityId, entitySets); else sets.delete(entityId);
    if (copy.kind === 'property') {
      for (const key of this.propertyKeysByEntity.get(entityId) ?? []) if (key.startsWith(prefix)) this.deletePropertyMutation(entityId, key);
      for (const [member, row] of ownRows(copy)) this.setPropertyMutation(entityId, prefix + member, row as PropertyMutation, [setName, member]);
    } else {
      for (const key of this.quantityKeysByEntity.get(entityId) ?? []) if (key.startsWith(prefix)) this.deleteQuantityMutation(entityId, key);
      for (const [member, row] of ownRows(copy)) this.setQuantityMutation(entityId, prefix + member, row as QuantityMutation, [setName, member]);
    }
  }

  /** Capture both sides for undo / redo (#5965). */
  protected stampSetOverlay(mutation: Mutation, before: SetOverlaySnapshot): void {
    this.markOverlayChanged(mutation.entityId, before.kind);
    mutation.setOverlay = { before, after: this.captureSetOverlay(before.kind, before.entityId, before.setName) };
  }

  /** Keep a replayed deletion, also of a quantity that this view does not show. It is then `retained` in the
   * history, with the rows of this view: undo restores them, not those of the view that recorded it (#14841). */
  protected replayQuantityDeletion(mutation: Mutation, setName: string, name: string, retained: boolean): void {
    const { entityId } = mutation, before = retained ? this.captureSetOverlay('quantity', entityId, setName) : undefined;
    this.setQuantityMutation(entityId, overlayRowKey(entityId, setName, name), { operation: 'DELETE' }, [setName, name]);
    const record = { ...mutation };
    if (before) this.stampSetOverlay(record, before);
    if (retained) this.mutationHistory.push(record);
  }

  /** Whether a base property set is masked by a whole-set deletion. */
  isPropertySetDeleted(entityId: number, psetName: string, recordId?: number): boolean { return isSetRecordDeleted(this.deletedPsets, this.deletedPsetRecords, entityId, psetName, recordId); }

  /** Whether a base quantity set is masked by a whole-set deletion. */
  isQuantitySetDeleted(entityId: number, qsetName: string, recordId?: number): boolean { return isSetRecordDeleted(this.deletedQsets, this.deletedQsetRecords, entityId, qsetName, recordId); }

  /** Borrowed only for synchronous comparison; never returned to callers. */
  protected overlayState() {
    return {
      propertyTargets: this.propertyTargets, quantityTargets: this.quantityTargets,
      propertyMutations: this.propertyMutations,
      quantityMutations: this.quantityMutations,
      propertyKeysByEntity: this.propertyKeysByEntity,
      quantityKeysByEntity: this.quantityKeysByEntity,
      attributeKeysByEntity: this.attributeKeysByEntity,
      priorSetNames: this.priorSetNames,
      detachedSets: this.detachedSets,
      deletedPsets: this.deletedPsets, deletedPsetRecords: this.deletedPsetRecords,
      blindPropertyEntities: this.blindPropertyEntities,
      deletedQsets: this.deletedQsets, deletedQsetRecords: this.deletedQsetRecords,
      newPsets: this.newPsets,
      newQsets: this.newQsets,
      attributeMutations: this.attributeMutations,
      positionalAttrMutations: this.positionalAttrMutations,
      typeMutations: this.typeMutations,
      newEntities: this.newEntities,
      creationPositions: this.creationPositions, positionFloor: this.positionFloor,
      overriddenEntities: this.overriddenEntities,
      overriddenSourceIds: this.overriddenSourceIds,
      tombstones: this.tombstones,
      forgottenCreatedEntities: this.forgottenCreatedEntities,
      forgottenEntityOverlay: this.forgottenEntityOverlay,
      entityAliases: this.entityAliases,
      nextAllocatedId: this.nextAllocatedId,
      mutationHistory: this.mutationHistory,
    };
  }

  protected copyOverlayState(): ReturnType<MutableOverlayState['overlayState']> {
    return cloneMaterializedOverlay(this.overlayState());
  }

  /** `detachedFrom`: this is a new copy of that overlay. `shapeless`: the kind of a publication that holds no other edit. */
  protected restoreOverlayState(state: ReturnType<MutableOverlayState['copyOverlayState']>, detachedFrom?: OverlayRevisions,
    changedIds?: ReadonlySet<number> | null, shapeless?: ShapelessEdit): void {
    this.withDeferredAllocatorNotification(() => {
      const prevJournal = this.journal, prevRewrites = historyRewriteCount(prevJournal);
      Object.assign(this, state);
      if (detachedFrom) this.adoptRevisions(detachedFrom);
      else { this.countEdit(shapeless); if (this.journal !== prevJournal) bumpHistoryRewrites(this.journal, prevRewrites + 1); }
      // Cloned snapshots carry plain Maps: restore indexes before notifying readers (#10139).
      this.propertyMutations = OrderedOverlayMap.from(this.propertyMutations);
      this.propertyKeysByEntity = OrderedOverlayMap.from(this.propertyKeysByEntity);
      this.newPsets = OrderedOverlayMap.from(this.newPsets);
      this.newEntities = NewEntityMap.from(this.newEntities, this.creationPositions);
      this.overriddenEntities = NewEntityMap.from(this.overriddenEntities);
      // Detached initialization stays silent; a live restoration notifies once the view is whole.
      if (!detachedFrom) for (const id of changedIds ?? [undefined]) overlayChanged(this, id);
    });
  }

  /** Allocator observers may read records, indexes, history and revision synchronously. */
  protected withDeferredAllocatorNotification<T>(action: () => T): T {
    const previousId = this.nextAllocatedId;
    this.allocatorNotificationDepth++;
    try { return action(); }
    finally {
      if (--this.allocatorNotificationDepth === 0 && this.nextAllocatedId !== previousId) this.onNextExpressIdChange?.();
    }
  }

  protected matchesOverlayState(state: ReturnType<MutableOverlayState['copyOverlayState']>): boolean {
    return withoutEntityExposure(() => sameOverlayValue(this.overlayState(), state));
  }
}
