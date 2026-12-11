/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Mutable overlay over immutable or on-demand properties; changes apply on reads. */

import { registerOverlayOrigin, trackEntityChanges, type EntityChangeTracker } from './overlay-change-tracker.js';
import { historyForEntity, purgeEntityHistory } from './indexed-mutation-history.js';
import { runSparseAtomic } from './sparse-atomic.js';
import { readEntitySnapshot } from './entity-read-barrier.js';
import { registerCooperativeOverlay } from './cooperative-overlay-access.js';
import { PropertyValueType, QuantityType, type PropertyTable, type PropertySet, type Property, type QuantitySet } from '@ifc-lite/data';
import { normalizeExtractedSets, predefinedSetRefusal } from './base-property-sets.js';
import { encodeNonFiniteNumbers, decodeNonFiniteNumbers } from './nonfinite-json.js';
import type { IfcAttributeValue, PropertyValue, PropertyMutation, EntityTypeMutation, Mutation, NewEntity, EffectiveChange } from './types.js';
import { propertyKey, quantityKey, attributeKey, generateMutationId } from './types.js';
import { changesForEntity } from './effective-entity-changes.js';
import { collectEffectiveChanges, type AttributeExtractor } from './effective-changes.js';
import { applyMutationsBatch } from './apply-mutations.js';
import { MutableOverlayState, type ForgottenEntityOverlay } from './mutable-overlay-state.js';
import {
  createPropertySetOverlay, deletePropertySetOverlay, readPropertiesForEntity,
  readPropertyValue, removePropertyOverlay, writePropertyOverlay, type PropertyOverlayContext,
} from './property-overlay-ops.js';
import {
  createQuantitySetOverlay, deleteQuantityOverlay, deleteQuantitySetOverlayOp,
  readQuantitiesForEntity, removeQuantityMutationOverlay,
  writeQuantityOverlay, type QuantityOverlayContext,
} from './quantity-overlay-ops.js';

export type { AttributeExtractor } from './effective-changes.js';

/**
 * Function type for on-demand property extraction
 * Allows globalId to be optional to match extractPropertiesOnDemand return type
 */
export type PropertyExtractor = (entityId: number, view?: MutablePropertyView, occurrenceId?: number) => Array<{
  name: string;
  globalId?: string;
  properties: Array<{ name: string; type: number; value: unknown; values?: string[]; unit?: string; unitSiScale?: number; unitSiOffset?: number; dataType?: string; structure?: Property['structure'] }>;
  predefined?: true;
}>;

/**
 * Function type for on-demand quantity extraction. `view` is the view asking (a draft reads its own edits), `occurrenceId` the entity asked about before any alias.
 */
export type QuantityExtractor = (entityId: number, view: MutablePropertyView, occurrenceId: number) => QuantitySet[];
/** A set the view's quantity base reads differently from the file (a refreshed `Qto_*` of an edited element). */
export type QuantityBaseRevision = { readonly entityId: number; readonly setName: string };

export class MutablePropertyView extends MutableOverlayState {
  /** Bound to this instance's mutation registry, including across module copies. */
  trackEntityChanges(): EntityChangeTracker { return trackEntityChanges(this); }
  private onDemandExtractor: PropertyExtractor | null = null;
  private quantityExtractor: QuantityExtractor | null = null;
  private quantityBaseRevisions: ((view: MutablePropertyView) => Iterable<QuantityBaseRevision>) | null = null;
  private attributeExtractor: AttributeExtractor | null = null;
  private expressIdFloor(): number { return Math.max(this.sourceWatermark + 1, this.minNextExpressId()); }

  constructor(private readonly baseTable: PropertyTable | null, private readonly modelId: string) {
    super();
    registerCooperativeOverlay(this, { modelId,
      transact: (edit, record) => runSparseAtomic(this, edit, record),
      capture: () => this.overlayState(),
      rebuild: snapshot => {
        const draft = this.detachedReadView(snapshot);
        draft.configureExpressIdAllocator(() => this.expressIdFloor());
        for (const id of draft.getAttributeOverrideEntityIds()) draft.indexAttributeOverride(id);
        return draft.overlayState();
      },
      matches: snapshot => this.matchesOverlayState(snapshot),
      publish: (snapshot, changedIds) => this.restoreOverlayState(snapshot, undefined, changedIds),
      draft: snapshot => {
        const draft = this.detachedReadView(snapshot);
        draft.configureExpressIdAllocator(() => this.expressIdFloor());
        registerOverlayOrigin(draft, this);
        return draft;
      },
    });
  }

  /** Copy the effective overlay and its read configuration for inspection of
   * this revision. Source data stays shared. Edits to the copy are detached. */
  snapshotForInspection(): MutablePropertyView { return this.detachedReadView(this.copyOverlayState()); }

  private detachedReadView(state: ReturnType<MutableOverlayState['copyOverlayState']>): MutablePropertyView {
    const snapshot = new MutablePropertyView(this.baseTable, this.modelId);
    snapshot.onDemandExtractor = this.onDemandExtractor;
    snapshot.quantityExtractor = this.quantityExtractor;
    snapshot.quantityBaseRevisions = this.quantityBaseRevisions;
    snapshot.attributeExtractor = this.attributeExtractor;
    snapshot.predefinedSetNames = this.predefinedSetNames;
    snapshot.restoreOverlayState(state, this.getMutationRevision());
    return snapshot;
  }

  /**
   * Stage synchronous overlay edits and publish them together (#4243).
   * Throws leave the original overlay, history and allocator untouched.
   * Source tables/extractors are shared read-only; mutable state is detached
   * both before editing and on commit, so an escaped draft cannot edit this view.
   * External effects (files, renderer or network) belong outside this callback.
   */
  runAtomic<T>(edit: (draft: MutablePropertyView) => T): T {
    return runSparseAtomic(this, edit, false).result;
  }

  /**
   * Prepare an overlay publication without changing live IFC state (#4243).
   * Use for commands that must validate other synchronous resources first.
   * `validate` and `commit` reject intervening edits, including skip-history
   * edits. Commit is idempotent; the prepared draft is never published by reference.
   */
  prepareAtomic<T>(edit: (draft: MutablePropertyView) => T): { result: T; validate(): void; commit(): void; rollback(): void } {
    const original = this.copyOverlayState();
    const draft = this.detachedReadView(structuredClone(original));
    draft.configureExpressIdAllocator(() => this.expressIdFloor());
    const result = edit(draft);
    if (result !== null && (typeof result === 'object' || typeof result === 'function')
      && 'then' in result && typeof result.then === 'function') {
      void Promise.resolve(result).catch(error => console.error('Discarded asynchronous overlay transaction failed', error));
      throw new TypeError('Overlay transactions must be synchronous; prepare asynchronous work before editing');
    }
    const prepared = draft.copyOverlayState();
    // Keep the rollback checkpoint detached from maps published to live readers.
    const publication = structuredClone(prepared);
    let committed = false;
    let rolledBack = false;
    const validate = () => {
      if (rolledBack) throw new Error('The prepared IFC transaction was rolled back.');
      if (!committed && !this.matchesOverlayState(original)) throw new Error('The IFC overlay changed during a prepared transaction.');
    };
    validate(); // A callback that re-enters the original view cannot erase that edit.
    return { result, validate, commit: () => {
      if (rolledBack) throw new Error('The prepared IFC transaction was rolled back.');
      if (committed) return;
      validate();
      this.restoreOverlayState(publication);
      committed = true;
    }, rollback: () => {
      if (!committed || rolledBack) return;
      if (!this.matchesOverlayState(prepared)) throw new Error('The IFC overlay changed after the prepared transaction committed.');
      this.restoreOverlayState(original);
      rolledBack = true;
    } };
  }

  /** The next expressId that `createEntity` would allocate. */
  peekNextExpressId(): number {
    return this.nextAllocatedId + 1;
  }

  /**
   * Names of the predefined property sets (`IfcDoorLiningProperties` and its
   * kin) an entity carries, empty ones included. Only the edit refusal reads it.
   */
  setPredefinedSetNames(lookup: ((baseId: number, entityId: number, current: MutablePropertyView) => readonly string[]) | null): void {
    this.predefinedSetNames = lookup ?? undefined;
  }
  private predefinedSetNames: ((baseId: number, entityId: number, current: MutablePropertyView) => readonly string[]) | undefined;

  /**
   * Set an on-demand property extractor function
   * This is used when properties are extracted lazily from the source buffer
   */
  setOnDemandExtractor(extractor: PropertyExtractor): void {
    this.onDemandExtractor = extractor;
  }

  /**
   * Set an on-demand quantity extractor function
   */
  setQuantityExtractor(extractor: QuantityExtractor): void {
    this.quantityExtractor = extractor;
  }

  /** Name the sets the quantity base revises, so a full export writes them as it writes an edited set. Installed beside `setQuantityExtractor`. */
  setQuantityBaseRevisions(provider: ((view: MutablePropertyView) => Iterable<QuantityBaseRevision>) | null): void { this.quantityBaseRevisions = provider; }
  getQuantityBaseRevisions(): Iterable<QuantityBaseRevision> { return this.quantityBaseRevisions?.(this) ?? []; }

  /** Whether property reads have a source beneath the edits. Without one, a reader
   * holding a source store can pass its property provider to getForEntity. */
  hasPropertyBase(): boolean {
    return this.onDemandExtractor !== null || this.baseTable !== null;
  }

  /** Whether quantity reads have a configured source beneath the edits. */
  hasQuantityBase(): boolean {
    return this.quantityExtractor !== null;
  }

  /**
   * Set the base entity-attribute extractor (Name, Description, ObjectType,
   * Tag, ...), used only to resolve `previousValue` in `getEffectiveChanges()`.
   * Without one, attribute `previousValue` falls back to whatever `oldValue`
   * the overlay entry itself carries — which undo can leave stale/absent (see
   * `getEffectiveChanges()` doc).
   */
  setAttributeExtractor(extractor: AttributeExtractor): void {
    this.attributeExtractor = extractor;
  }

  /**
   * Get base properties for an entity (before mutations)
   * Uses on-demand extraction if available, otherwise falls back to base table.
   *
   * Follows the entityAliases map for overlay duplicates so a fresh
   * duplicate inherits its source's psets without paying the cost of
   * eagerly cloning them into the overlay.
   */
  getBasePropertiesForEntity(entityId: number): PropertySet[] {
    const baseId = this.resolveBaseEntityId(entityId);
    // Prefer on-demand extraction if available (client-side WASM parsing)
    if (this.onDemandExtractor) {
      return normalizeExtractedSets(this.onDemandExtractor(baseId, this, entityId));
    }
    // Fallback to pre-built property table
    if (this.baseTable) {
      return this.baseTable.getForEntity(baseId);
    }
    return [];
  }

  getForEntity(entityId: number, baseProvider?: (baseId: number) => PropertySet[]): PropertySet[] { return readPropertiesForEntity(this.overlayContext(), entityId, baseProvider); }
  getPropertyValue(entityId: number, psetName: string, propName: string): PropertyValue | null { return readPropertyValue(this.overlayContext(), entityId, psetName, propName); }

  /** Throws when the edit would land in a predefined set; see `predefinedSetRefusal`. */
  private refusePredefinedSet(entityId: number, psetName: string, action: string, propName?: string, preferOrdinary = false): void {
    const baseSets = this.getBasePropertiesForEntity(entityId);
    const predefinedNames = this.predefinedSetNames?.(this.resolveBaseEntityId(entityId), entityId, this);
    // Only resolve effective ownership when a predefined set shares this name.
    if (!baseSets.some(set => set.predefined && set.name === psetName)
      && !predefinedNames?.includes(psetName)
      && !this.newPsets.get(entityId)?.get(psetName)?.predefined) return;

    const refusal = predefinedSetRefusal(
      this.getForEntity(entityId, () => baseSets), psetName, action, propName,
      baseSets,
      name => this.deletedPsets.has(`${entityId}:${name}`),
      predefinedNames, preferOrdinary,
    );
    if (refusal) throw new Error(refusal);
  }

  setProperty(
    entityId: number, psetName: string, propName: string, value: PropertyValue,
    valueType: PropertyValueType = PropertyValueType.String, unit?: string, skipHistory: boolean = false, dataType?: string,
  ): Mutation { return writePropertyOverlay(this.overlayContext(), entityId, psetName, propName, value, valueType, unit, skipHistory, dataType); }
  deleteProperty(entityId: number, psetName: string, propName: string, skipHistory: boolean = false): Mutation | null { return removePropertyOverlay(this.overlayContext(), entityId, psetName, propName, skipHistory); }
  createPropertySet(
    entityId: number, psetName: string,
    properties: Array<{ name: string; value: PropertyValue; type?: PropertyValueType; unit?: string; dataType?: string }>,
  ): Mutation { return createPropertySetOverlay(this.overlayContext(), entityId, psetName, properties); }
  deletePropertySet(entityId: number, psetName: string): Mutation { return deletePropertySetOverlay(this.overlayContext(), entityId, psetName); }

  // ---------------------------------------------------------------------------
  // Quantity mutations
  // ---------------------------------------------------------------------------

  /**
   * Get base quantities for an entity (before mutations)
   *
   * Follows the entityAliases map for overlay duplicates so a fresh
   * duplicate inherits its source's qsets.
   */
  private getBaseQuantitiesForEntity(entityId: number): QuantitySet[] {
    const baseId = this.resolveBaseEntityId(entityId);
    if (this.quantityExtractor) {
      return this.quantityExtractor(baseId, this, entityId);
    }
    return [];
  }

  getQuantitiesForEntity(entityId: number, baseProvider?: (baseId: number) => QuantitySet[], includeEmptyInstances = false): QuantitySet[] {
    return readQuantitiesForEntity(this.overlayContext(), entityId, baseProvider, includeEmptyInstances);
  }
  createQuantitySet(entityId: number, qsetName: string, quantities: Array<{ name: string; value: number; quantityType: QuantityType; unit?: string }>): Mutation {
    return createQuantitySetOverlay(this.overlayContext(), entityId, qsetName, quantities);
  }
  setQuantity(entityId: number, qsetName: string, quantName: string, value: number, qType: QuantityType = QuantityType.Count, unit?: string | null, skipHistory: boolean = false): Mutation {
    return writeQuantityOverlay(this.overlayContext(), entityId, qsetName, quantName, value, qType, unit, skipHistory);
  }
  deleteQuantity(entityId: number, qsetName: string, quantName: string, skipHistory: boolean = false): Mutation | null { return deleteQuantityOverlay(this.overlayContext(), entityId, qsetName, quantName, skipHistory); }
  deleteQuantitySet(entityId: number, qsetName: string): Mutation { return deleteQuantitySetOverlayOp(this.overlayContext(), entityId, qsetName); }
  removeQuantityMutation(entityId: number, qsetName: string, quantName?: string): void { removeQuantityMutationOverlay(this.overlayContext(), entityId, qsetName, quantName); }

  // ---------------------------------------------------------------------------
  // Attribute mutations
  // ---------------------------------------------------------------------------

  /**
   * Set an entity attribute value (Name, Description, ObjectType, Tag, etc.)
   */
  setAttribute(
    entityId: number,
    attrName: string,
    value: string,
    oldValue?: string,
    skipHistory: boolean = false,
  ): Mutation {
    const key = attributeKey(entityId, attrName);

    this.setAttributeMutation(entityId, key, {
      attribute: attrName,
      value,
      oldValue,
    });

    const mutation: Mutation = {
      id: generateMutationId(),
      type: 'UPDATE_ATTRIBUTE',
      timestamp: Date.now(),
      modelId: this.modelId,
      entityId,
      attributeName: attrName,
      newValue: value,
      oldValue: oldValue ?? null,
    };

    if (!skipHistory) {
      this.mutationHistory.push(mutation);
    }
    return mutation;
  }

  /**
   * Set a positional STEP argument on an entity by zero-based index.
   *
   * This is the only path for editing non-IfcRoot entities (e.g. profile
   * dimensions on `IfcRectangleProfileDef`) where attributes have no symbolic
   * names. Values follow the same conventions as `NewEntity.attributes`:
   * numbers become `#expressId` references when paired with a reference slot,
   * otherwise REAL/INTEGER literals; strings become quoted STEP strings;
   * `null` becomes `$`.
   */
  setPositionalAttribute(
    entityId: number,
    index: number,
    value: IfcAttributeValue,
    skipHistory: boolean = false,
  ): Mutation {
    if (!Number.isInteger(index) || index < 0) {
      throw new Error(`setPositionalAttribute: index must be a non-negative integer, got ${index}`);
    }

    let entityMap = this.positionalAttrMutations.get(entityId);
    if (!entityMap) {
      entityMap = new Map();
      this.positionalAttrMutations.set(entityId, entityMap);
    }
    const oldValue = entityMap.has(index) ? entityMap.get(index)! : null;
    entityMap.set(index, value);
    this.indexAttributeOverride(entityId);
    this.markOverlayChanged(entityId);

    const mutation: Mutation = {
      id: generateMutationId(),
      type: 'UPDATE_POSITIONAL_ATTRIBUTE',
      timestamp: Date.now(),
      modelId: this.modelId,
      entityId,
      attributeName: `@${index}`,
      oldValue: oldValue as PropertyValue,
      newValue: value as PropertyValue,
    };

    if (!skipHistory) {
      this.mutationHistory.push(mutation);
    }
    return mutation;
  }

  /** Get all positional argument overrides for an entity, keyed by index. */
  getPositionalMutationsForEntity(entityId: number): Map<number, IfcAttributeValue> | null {
    return this.positionalAttrMutations.get(entityId) ?? null;
  }

  /**
   * Drop a single positional override. Used by undo to roll a
   * setPositionalAttribute back to "no override" when there was no prior
   * value. Mirrors `removeAttributeMutation` for symmetric naming.
   */
  removePositionalMutation(entityId: number, index: number): void {
    const entityMap = this.positionalAttrMutations.get(entityId);
    if (!entityMap) return;
    if (entityMap.delete(index)) this.markOverlayChanged(entityId);
    if (entityMap.size === 0) {
      this.positionalAttrMutations.delete(entityId);
    }
    this.indexAttributeOverride(entityId);
  }

  // ---------------------------------------------------------------------------
  // Entity-type mutations (retype / reassign class)
  // ---------------------------------------------------------------------------

  /**
   * Change an entity's IFC class in place ("retype" / reassign class).
   *
   * The entity keeps its expressId, so its geometry, placement, representation
   * and every `IfcRel*` reference (all keyed by `#id`) carry over unchanged.
   * At export the exporter re-lays-out the entity's attributes BY NAME against
   * the target class's declared attribute list — attributes the target class
   * doesn't have are dropped, missing ones become `$`. This mirrors
   * IfcOpenShell's `ifcopenshell.util.schema.reassign_class`.
   *
   * Intended for compatible reassignments — e.g. the building-element subtypes
   * (`IfcBuildingElementProxy` → `IfcColumn` / `IfcBeam` / `IfcMember` /
   * `IfcPlate` / `IfcWall`) that share the IfcElement attribute layout. For
   * such retypes only the class keyword changes (and an optional PredefinedType).
   *
   * @param newType Target IFC class (canonical PascalCase, e.g. "IfcColumn").
   * @param predefinedType Optional PredefinedType for the target class. Unknown
   *   values fall back to USERDEFINED + ObjectType at export.
   */
  setEntityType(
    entityId: number,
    newType: string,
    predefinedType?: string | null,
    oldType?: string,
    skipHistory: boolean = false,
  ): Mutation {
    if (!newType || typeof newType !== 'string') {
      throw new Error('setEntityType: newType is required');
    }
    const trimmed = newType.trim();
    if (trimmed.length === 0) {
      throw new Error('setEntityType: newType cannot be empty');
    }
    // Validate at the shared boundary — `BulkQueryEngine` calls this directly,
    // bypassing `StoreEditor`'s regex/normalizer checks. Without this, a bulk
    // action could record `Column` and later export `#id=COLUMN(...)`.
    if (!/^[Ii][Ff][Cc][A-Za-z][A-Za-z0-9_]*$/.test(trimmed)) {
      throw new Error(
        `setEntityType: "${newType}" is not a recognizable IFC entity name (expected e.g. "IfcColumn")`,
      );
    }

    // The overlay typeMutation is the single source of truth for the effective
    // class — we deliberately do NOT mutate `NewEntity.type` in place. Its
    // `attributes` stay in the AUTHORED layout, and the exporter re-lays-out
    // from that original type up to the effective type. Keeping the record as
    // the only writer makes `removeTypeMutation` a clean revert (no in-place
    // state to roll back), which undo relies on.
    const newEntity = this.newEntities.get(entityId);
    const existing = this.typeMutations.get(entityId);
    // `baseType` is the ORIGINAL class before any retype (sticky; for display
    // and the new-entity source layout). `prevEffective` is the class right
    // before THIS retype (for granular undo).
    const baseType = existing?.oldType ?? oldType ?? newEntity?.type;
    const prevEffective = existing?.newType ?? baseType;

    this.markOverlayChanged(entityId);
    this.typeMutations.set(entityId, {
      newType: trimmed,
      oldType: baseType,
      predefinedType: predefinedType ?? null,
    });
    this.indexAttributeOverride(entityId);

    const mutation: Mutation = {
      id: generateMutationId(),
      type: 'UPDATE_ENTITY_TYPE',
      timestamp: Date.now(),
      modelId: this.modelId,
      entityId,
      entityType: trimmed,
      predefinedType: predefinedType ?? null,
      newValue: trimmed,
      oldValue: prevEffective ?? null,
    };

    if (!skipHistory) {
      this.mutationHistory.push(mutation);
    }
    return mutation;
  }

  /** Get the retype intent for an entity, or null if it hasn't been retyped. */
  getEntityTypeMutation(entityId: number): EntityTypeMutation | null {
    return this.typeMutations.get(entityId) ?? null;
  }

  /** All retype intents, keyed by expressId. Returns a defensive copy. */
  getTypeMutations(): Map<number, EntityTypeMutation> {
    return new Map(this.typeMutations);
  }

  /**
   * Drop a retype intent, reverting the entity to its original class. Because
   * `setEntityType` never mutates `NewEntity.type` in place, this is a complete
   * revert for both source-buffer and overlay-created entities — nothing else
   * to roll back.
   */
  removeTypeMutation(entityId: number): void {
    if (this.typeMutations.delete(entityId)) this.markOverlayChanged(entityId);
    this.indexAttributeOverride(entityId);
  }

  // ---------------------------------------------------------------------------
  // Entity-level mutations (create / delete)
  // ---------------------------------------------------------------------------

  /**
   * Create a new entity in the overlay. Returns the freshly-allocated
   * expressId. Callers must ensure `setExpressIdWatermark` has been seeded
   * from the underlying store before calling this for the first time.
   */
  createEntity(type: string, attributes: IfcAttributeValue[]): NewEntity {
    if (!type || typeof type !== 'string') {
      throw new Error('createEntity: type is required');
    }
    return this.withDeferredAllocatorNotification(() => {
      // Preserve canonical PascalCase for consumers; the STEP exporter upper-cases
      // at write time, and callers may still supply UPPERCASE STEP tokens.
      const expressId = ++this.nextAllocatedId;
      const creationId = generateMutationId();
      const entity: NewEntity = {
        expressId,
        type: type.trim(),
        attributes: attributes.slice(),
        creationId,
      };
      this.newEntities.set(expressId, entity);
      this.indexAttributeOverride(expressId);
      this.markOverlayChanged(expressId);
      this.mutationHistory.push({
        id: creationId,
        type: 'CREATE_ENTITY',
        timestamp: Date.now(),
        modelId: this.modelId,
        entityId: expressId,
        attributeName: entity.type,
      });
      return entity;
    });
  }

  /**
   * Tombstone an entity; false if already tombstoned. Created entities also
   * leave newEntities, so create-then-delete emits no record. Tombstones must
   * remain visible to isDeleted and export guards: forgetting alone emitted
   * dangling property relationships (#2012).
   * Count deletions only for IDs in the source store: created-then-deleted IDs
   * are absent from both the source and newEntities and must not count twice.
   */
  deleteEntity(expressId: number): boolean {
    if (this.newEntities.has(expressId)) {
      this.newEntities.delete(expressId);
      this.markOverlayChanged(expressId);
      // Both sets are needed: `tombstones` is what the unified isDeleted() /
      // getEffectiveEntityIndex() answer from (#2036), while
      // `forgottenCreatedEntities` is what collectEffectiveChanges()'s row
      // filter uses to drop ALL rows for a created-then-deleted entity
      // (create and delete cancel out) rather than keeping an entity-deleted
      // row the way a tombstoned source entity does.
      this.tombstones.add(expressId);
      this.forgottenCreatedEntities.add(expressId);
      // Purge every other overlay trace of this entity — property/quantity/
      // attribute/positional/type mutations, `newPsets`/`newQsets`, and this
      // entity's own mutation-history records — BEFORE pushing the
      // DELETE_ENTITY record below, so that record is the only history entry
      // left for this id. See `forgottenEntityOverlay`'s doc for why this is
      // a stash-and-remove rather than an outright discard.
      this.stashAndPurgeEntityOverlay(expressId);
      this.mutationHistory.push({
        id: generateMutationId(),
        type: 'DELETE_ENTITY',
        timestamp: Date.now(),
        modelId: this.modelId,
        entityId: expressId,
      });
      return true;
    }
    if (this.tombstones.has(expressId)) return false;
    this.tombstones.add(expressId);
    this.markOverlayChanged(expressId);
    this.mutationHistory.push({
      id: generateMutationId(),
      type: 'DELETE_ENTITY',
      timestamp: Date.now(),
      modelId: this.modelId,
      entityId: expressId,
    });
    return true;
  }

  /** Returns all overlay-created entities in insertion order. */
  getNewEntities(): NewEntity[] {
    return Array.from(this.newEntities.values());
  }

  /** Created entities authored as `type`, in creation order, from an index (#5413). */
  getNewEntitiesOfType(type: string): IterableIterator<NewEntity> { return this.newEntities.ofType(type); }
  /** Authored reference candidates, before named/positional overrides. */
  *getNewEntitiesReferencing(id: number): IterableIterator<NewEntity> { for (const row of this.newEntities.peekReferencing(id)) yield readEntitySnapshot(row); }
  /** Read-only borrows; use the ordinary getters when retaining mutable arrays.
   * Borrowed rows are frozen copies. Inside a transaction they read unmodified
   * rows without copying them into the draft, so a scan of the session adds
   * nothing to the commit's comparison (#8452). */
  readNewEntity(id: number): NewEntity | null { const row = this.newEntities.peek(id); return row ? readEntitySnapshot(row) : null; }
  /** Authored creation class at one ID; no attribute borrow or draft copy. */
  getNewEntityType(id: number): string | null { return this.newEntities.peek(id)?.type ?? null; }
  readNewEntities(): NewEntity[] { return Array.from(this.newEntities.peekValues(), readEntitySnapshot); }
  *readNewEntitiesOfType(type: string): IterableIterator<NewEntity> { for (const row of this.newEntities.peekOfType(type)) yield readEntitySnapshot(row); }
  /** Ids and authored classes of created entities (of `type`, when given), in creation order; reads no payload, copies no row. */
  *readNewEntityKinds(type?: string): IterableIterator<{ expressId: number; type: string }> {
    for (const row of type === undefined ? this.newEntities.peekValues() : this.newEntities.peekOfType(type)) yield { expressId: row.expressId, type: row.type };
  }
  /** Bounds of IDs this overlay created (live, forgotten, or stashed/undoable).
   * Both bounds cover all retained creations (zero if absent).
   * Source tombstones and source-only allocator floors are never creation claims. */
  getCreatedExpressIdBounds(): { lowest: number; highest: number } {
    let lowest = Infinity, highest = 0;
    for (const ids of [this.newEntities.keys(), this.forgottenCreatedEntities]) for (const id of ids) {
      lowest = Math.min(lowest, id);
      highest = Math.max(highest, id);
    }
    return { lowest: lowest === Infinity ? 0 : lowest, highest };
  }
  /** Whether the overlay created `id` and still holds it; reads no payload. */
  hasNewEntity(id: number): boolean { return this.newEntities.has(id); }
  /** Number of overlay-created entities; reads no payload. */
  getNewEntityCount(): number { return this.newEntities.size; }
  /** Relative order of a live creation; do not persist across undo/restoration. */
  getNewEntityCreationOrder(id: number): number | null { if (!this.newEntities.has(id)) return null; const order = this.newEntities.positionOf(id); return Number.isFinite(order) ? order : null; }

  /** Exact positional scalar-reference projection; null includes malformed values.
   * First use indexes this class; subsequent writes maintain it, including drafts. */
  getNewEntityReferenceSlotIds(type: string, slot: number, target: number | null): number[] {
    return [...this.newEntities.referenceSlotIds(type, slot, target)];
  }

  getNewEntity(expressId: number): NewEntity | null {
    return this.newEntities.get(expressId) ?? null;
  }

  isDeleted(expressId: number): boolean {
    return this.tombstones.has(expressId);
  }

  /**
   * Reverse `deleteEntity` for an existing-entity tombstone. Returns true if
   * a tombstone was removed; false if the id was not tombstoned. Used by
   * undo of a DELETE_ENTITY mutation on a source-buffer entity. Overlay-only
   * entities are restored via a separate path (`restoreNewEntity`).
   */
  restoreFromTombstone(expressId: number): boolean {
    const removed = this.tombstones.delete(expressId);
    if (removed) this.markOverlayChanged(expressId);
    return removed;
  }

  /**
   * Alias an overlay-only entity to a source entity for property /
   * quantity reads. Used by the duplicate flow so a fresh duplicate
   * inherits its source's psets / qsets in the property panel without
   * eagerly cloning them. Edits on the duplicate stay scoped to the
   * duplicate's own id (override slots are keyed by entity id, not
   * by base id).
   *
   * Pass `null` as the source to clear an existing alias.
   */
  setEntityAlias(overlayId: number, sourceId: number | null): void {
    if (sourceId === null) {
      if (this.entityAliases.delete(overlayId)) this.markOverlayChanged(overlayId);
      return;
    }
    if (sourceId === overlayId) return;
    this.entityAliases.set(overlayId, sourceId);
    this.markOverlayChanged(overlayId);
  }

  /** Read the alias for a given overlay id, or null if none. */
  getEntityAlias(overlayId: number): number | null {
    return this.entityAliases.get(overlayId) ?? null;
  }

  /**
   * Resolve to the base id used for property/quantity reads. Returns
   * the input id when no alias is set. Aliases follow at most one
   * hop — chained duplicates resolve to their immediate source, not
   * the original.
   */
  resolveBaseEntityId(entityId: number): number {
    return this.entityAliases.get(entityId) ?? entityId;
  }

  /**
   * Re-add an overlay-only entity to `newEntities`. Pairs with `deleteEntity`
   * to support undo of a freshly-created-and-then-deleted entity. The caller
   * is responsible for stashing the `NewEntity` record between delete and
   * restore (the slice's undo stack does this).
   */
  restoreNewEntity(entity: NewEntity): void {
    this.withDeferredAllocatorNotification(() => {
      this.newEntities.set(entity.expressId, entity);
      this.markOverlayChanged(entity.expressId);
      // Undo both delete markers so effective reads and the review diff see the row.
      this.tombstones.delete(entity.expressId);
      this.forgottenCreatedEntities.delete(entity.expressId);
      // Imported/restored IDs must not be handed out by the next allocation.
      if (entity.expressId > this.nextAllocatedId) this.nextAllocatedId = entity.expressId;
      this.unstashEntityOverlay(entity.expressId);
      this.indexAttributeOverride(entity.expressId);
    });
  }

  /**
   * Move every current overlay entry for `expressId` out of the live maps
   * and into `forgottenEntityOverlay`, and drop this entity's own records
   * from `mutationHistory`. Called by `deleteEntity` when it forgets a
   * created entity. Only stashes a key if something was actually captured,
   * so `unstashEntityOverlay` on a plain (never-edited) create is a no-op.
   */
  private stashAndPurgeEntityOverlay(expressId: number): void {
    const stash: ForgottenEntityOverlay = {
      propertyEntries: [],
      quantityEntries: [],
      attributeEntries: [],
      positionalAttrs: null,
      typeMutation: null,
      newPsets: null,
      newQsets: null,
      deletedPsetKeys: [],
      deletedQsetKeys: [],
      historyEntries: [],
    };

    for (const key of Array.from(this.propertyKeysByEntity.get(expressId) ?? [])) {
      const mutation = this.propertyMutations.get(key);
      if (mutation) stash.propertyEntries.push([key, mutation]);
      this.deletePropertyMutation(expressId, key);
    }

    for (const key of Array.from(this.quantityKeysByEntity.get(expressId) ?? [])) {
      const mutation = this.quantityMutations.get(key);
      if (mutation) stash.quantityEntries.push([key, mutation]);
      this.deleteQuantityMutation(expressId, key);
    }

    for (const key of Array.from(this.attributeKeysByEntity.get(expressId) ?? [])) {
      const mutation = this.attributeMutations.get(key);
      if (mutation) stash.attributeEntries.push([key, mutation]);
      this.deleteAttributeMutation(expressId, key);
    }

    const positional = this.positionalAttrMutations.get(expressId);
    if (positional) {
      stash.positionalAttrs = new Map(positional);
      this.positionalAttrMutations.delete(expressId);
    }

    const typeMutation = this.typeMutations.get(expressId);
    if (typeMutation) {
      stash.typeMutation = typeMutation;
      this.typeMutations.delete(expressId);
    }

    const psets = this.newPsets.get(expressId);
    if (psets) {
      stash.newPsets = new Map(psets);
      this.newPsets.delete(expressId);
    }

    const qsets = this.newQsets.get(expressId);
    if (qsets) {
      stash.newQsets = new Map(qsets);
      this.newQsets.delete(expressId);
    }

    const psetPrefix = `${expressId}:`;
    for (const key of Array.from(this.deletedPsets)) {
      if (!key.startsWith(psetPrefix)) continue;
      stash.deletedPsetKeys.push(key);
      this.deletedPsets.delete(key);
    }
    for (const key of Array.from(this.deletedQsets)) {
      if (!key.startsWith(psetPrefix)) continue;
      stash.deletedQsetKeys.push(key);
      this.deletedQsets.delete(key);
    }

    stash.historyEntries = purgeEntityHistory(this.mutationHistory, expressId);

    const hasStashedData =
      stash.propertyEntries.length > 0 ||
      stash.quantityEntries.length > 0 ||
      stash.attributeEntries.length > 0 ||
      stash.positionalAttrs !== null ||
      stash.typeMutation !== null ||
      stash.newPsets !== null ||
      stash.newQsets !== null ||
      stash.deletedPsetKeys.length > 0 ||
      stash.deletedQsetKeys.length > 0 ||
      stash.historyEntries.length > 0;
    if (hasStashedData) {
      this.forgottenEntityOverlay.set(expressId, stash);
    }
    this.indexAttributeOverride(expressId);
  }

  /**
   * Reverse `stashAndPurgeEntityOverlay`: put everything `deleteEntity`
   * purged back into the live overlay maps. Called by `restoreNewEntity`.
   * A no-op if nothing was stashed for `expressId`.
   */
  private unstashEntityOverlay(expressId: number): void {
    const stash = this.forgottenEntityOverlay.get(expressId);
    if (!stash) return;
    this.forgottenEntityOverlay.delete(expressId);

    for (const [key, mutation] of stash.propertyEntries) this.setPropertyMutation(expressId, key, mutation);
    for (const [key, mutation] of stash.quantityEntries) this.setQuantityMutation(expressId, key, mutation);
    for (const [key, mutation] of stash.attributeEntries) this.setAttributeMutation(expressId, key, mutation);
    if (stash.positionalAttrs) this.positionalAttrMutations.set(expressId, stash.positionalAttrs);
    if (stash.typeMutation) this.typeMutations.set(expressId, stash.typeMutation);
    if (stash.newPsets) this.newPsets.set(expressId, stash.newPsets);
    if (stash.newQsets) this.newQsets.set(expressId, stash.newQsets);
    for (const key of stash.deletedPsetKeys) this.deletedPsets.add(key);
    for (const key of stash.deletedQsetKeys) this.deletedQsets.add(key);

    // The DELETE_ENTITY `deleteEntity` pushed AFTER the purge (so it would be
    // the only history entry left for this id) is superseded by this
    // restore — same reasoning `forgottenCreatedEntities` already applies to
    // collectEffectiveChanges()'s row filter one layer down: a create and
    // its delete cancel, they don't survive as a create followed by a delete.
    // Re-appending the stashed CREATE_ENTITY/CREATE_PROPERTY records BEHIND
    // that DELETE_ENTITY (the old bug) reordered mutationHistory to
    // DELETE_ENTITY,CREATE_ENTITY,..., which defeats applyMutations()'s
    // skippedCreateIds guard (#2036) on replay: the DELETE_ENTITY is seen
    // before the CREATE_ENTITY it should pair with, so it tombstones an id
    // that was never really deleted — silent data loss through
    // exportMutations()/importMutations() on a published package.
    this.mutationHistory = this.mutationHistory.filter(
      m => !(m.entityId === expressId && m.type === 'DELETE_ENTITY')
    );
    if (stash.historyEntries.length > 0) this.mutationHistory.push(...stash.historyEntries);
  }

  /**
   * Every express id this session deleted — source-buffer entities AND ones it
   * created and then deleted. The two are not distinguishable from this set
   * alone; a caller that needs to tell them apart intersects it with the store's
   * own index (see `deleteEntity`).
   */
  getTombstones(): Set<number> {
    return new Set(this.tombstones);
  }

  /**
   * Get mutated attributes for an entity.
   * Returns only attributes that have been added/modified via mutations.
   */
  getAttributeMutationsForEntity(entityId: number): Array<{ name: string; value: string }> {
    const result: Array<{ name: string; value: string }> = [];
    for (const key of this.attributeKeysByEntity.get(entityId) ?? []) {
      const mutation = this.attributeMutations.get(key);
      if (mutation) result.push({ name: mutation.attribute, value: mutation.value });
    }
    return result;
  }

  /**
   * Every attribute override currently in the overlay, keyed by entity then
   * attribute name.
   *
   * This is the *current* overlay state, not the append-only mutation history:
   * an undone edit has had its overlay entry reset to the pre-edit value (or
   * removed outright), so it does not appear here, whereas its superseded
   * `UPDATE_ATTRIBUTE` record lives on in {@link getMutations} forever. Export
   * must read this — replaying the history resurrects undone edits (#1957).
   */
  getAttributeMutationsByEntity(): Map<number, Map<string, string>> {
    const result = new Map<number, Map<string, string>>();
    for (const entityId of this.attributeKeysByEntity.keys()) {
      const attrs = new Map<string, string>();
      for (const { name, value } of this.getAttributeMutationsForEntity(entityId)) {
        attrs.set(name, value);
      }
      if (attrs.size > 0) result.set(entityId, attrs);
    }
    return result;
  }

  /**
   * Remove an attribute mutation (used by undo for newly set attributes)
   */
  removeAttributeMutation(entityId: number, attrName: string): void {
    this.deleteAttributeMutation(entityId, attributeKey(entityId, attrName));
  }

  /**
   * Get journal mutations from an optional append-only cursor (default: all)
   */
  getMutations(since = 0): Mutation[] {
    return this.mutationHistory.slice(since);
  }
  getMutationCount(): number { return this.mutationHistory.length; }
  /**
   * Get mutations for a specific entity
   */
  getMutationsForEntity(entityId: number): Mutation[] {
    return historyForEntity(this.mutationHistory, entityId);
  }

  /**
   * The live overlay's CURRENT property mutation for one entity's specific
   * pset+prop, or `undefined` when that exact key carries no override right
   * now.
   *
   * Reads `propertyMutations` directly (the same map `getPropertyValue` and
   * `hasChanges` consult) — never `mutationHistory` (see `getMutationsForEntity`
   * above), which is append-only and does not shrink on undo. Undo re-applies
   * the inverse mutation with `skipHistory=true` (`mutationSlice.ts`, "to
   * avoid polluting mutation history"): that inverse call still writes
   * through `setProperty`/`deleteProperty`, so `propertyMutations` — and thus
   * this method — reflects the reverted (or, after redo, re-applied) value
   * immediately, while `getMutationsForEntity` keeps returning the stale
   * pre-undo entry.
   *
   * Unlike `getPropertyValue` (which collapses "no override", "override
   * value is null", and "override is a DELETE marker" all down to a bare
   * `null`), this returns the raw `PropertyMutation` so a caller projecting
   * the overlay onto an EXTERNAL base it doesn't otherwise share with this
   * view (e.g. the IDS bridge's `PropertyOverlayResolver`, #3929) can tell
   * "nothing to apply here" apart from "apply a DELETE" apart from "apply a
   * SET to null". Unlike `getEffectiveChanges()`, this does not require the
   * view's own `getBasePropertiesForEntity` to already know the pset —
   * `setProperty` always writes `propertyMutations` regardless of whether the
   * pset is new-in-session or pre-existing (see its "Always store in
   * propertyMutations for tracking" comment), so this stays correct for a
   * view with no base wired at all (a `MutablePropertyView` overlay used
   * purely as a delta against someone else's separate base).
   */
  getPropertyMutation(entityId: number, psetName: string, propName: string): Readonly<PropertyMutation> | undefined {
    return this.propertyMutations.get(propertyKey(entityId, psetName, propName));
  }

  /**
   * Check if an entity currently carries an overlay change.
   *
   * Reads the live overlay (same footprint as {@link hasPendingChanges}),
   * NOT the append-only `mutationHistory` — undo does not pop history (see
   * `getMutations()`), so a history-based check could report `true` for an
   * entity whose edit was fully undone. Called with no `entityId`, this is
   * exactly {@link hasPendingChanges}.
   *
   * Unlike {@link getModifiedEntityCount} (derived from
   * {@link getEffectiveChanges} so it can't diverge), this is a direct
   * per-entity map lookup kept O(1)-ish for callers that probe many entities
   * (e.g. a per-row "has changes" indicator) — re-deriving effective changes
   * per call would be O(overlay size) each time. That means it can still
   * report `true` for an entity whose only overlay entry is a no-op edit
   * (undo landed it back at the base value, so `previousValue === newValue`
   * — see {@link getEffectiveChanges}'s doc). Over-reporting here is the same
   * safe direction {@link hasPendingChanges} already documents; nothing in
   * this repo reads this per-entity form in production as of #1967.
   */
  hasChanges(entityId?: number): boolean {
    if (entityId === undefined) {
      return this.hasPendingChanges();
    }
    // A create->delete entity is forgotten, not tombstoned (see `deleteEntity`),
    // so any other per-entity map entries it left behind (attribute/property/
    // quantity edits made before the delete) are orphaned — they belong to an
    // entity that will never be exported. `getEffectiveChanges()` already drops
    // every row for these ids with no exception; this must agree (issue: the
    // #1915 forgotten-created blind spot). `restoreNewEntity` removes the id
    // from this set, so a restored entity falls through to the checks below
    // exactly as before.
    if (this.forgottenCreatedEntities.has(entityId)) return false;
    if (this.propertyKeysByEntity.has(entityId)) return true;
    if (this.quantityKeysByEntity.has(entityId)) return true;
    if (this.positionalAttrMutations.has(entityId)) return true;
    if (this.typeMutations.has(entityId)) return true;
    if (this.newPsets.has(entityId)) return true;
    if (this.newQsets.has(entityId)) return true;
    if (this.newEntities.has(entityId)) return true;
    if (this.tombstones.has(entityId)) return true;
    const attrPrefix = `${entityId}:attr:`;
    for (const key of this.attributeMutations.keys()) {
      if (key.startsWith(attrPrefix)) return true;
    }
    const setPrefix = `${entityId}:`;
    for (const key of this.deletedPsets) {
      if (key.startsWith(setPrefix)) return true;
    }
    for (const key of this.deletedQsets) {
      if (key.startsWith(setPrefix)) return true;
    }
    return false;
  }

  /**
   * True when the overlay currently carries anything the STEP exporter would
   * bake (property/quantity overrides, attribute / positional / type edits,
   * pset/qset creates or deletes, or overlay-created/tombstoned entities).
   *
   * Unlike {@link getMutations} / {@link hasChanges}, this reflects the *current
   * overlay footprint* — the same set {@link clear} resets and the exporter
   * reads — rather than the append-only mutation history, which never shrinks.
   * It is deliberately a conservative over-approximation: undoing an edit resets
   * the overlay entry's value (or leaves a no-op DELETE marker) instead of
   * removing it, so a fully-reverted model can still report `true`. That is the
   * safe direction for gating an export bake — over-reporting only costs a
   * redundant (identical-output) re-bake, whereas under-reporting would silently
   * drop edits.
   */
  hasPendingChanges(): boolean {
    return this.getPendingWriteGroupCount() > 0;
  }

  /** Count stored overlay rows or groups, including type-only and unit-only writes. */
  getPendingWriteGroupCount(): number {
    return (
      this.propertyMutations.size + this.quantityMutations.size + this.attributeMutations.size
      + this.positionalAttrMutations.size + this.typeMutations.size
      + this.newPsets.size + this.newQsets.size + this.deletedPsets.size + this.deletedQsets.size
      + this.newEntities.size + this.tombstones.size
    );
  }

  /**
   * Get count of modified entities.
   *
   * Reads the live overlay, NOT `mutationHistory` (issue #1915): undo does
   * not pop history, so a history-based count could over-report — e.g. after
   * `setAttribute` + `removeAttributeMutation` (exactly what undoing a
   * freshly-created attribute mutation does), the overlay is empty again but
   * history still holds the one entry. This must agree with
   * {@link hasPendingChanges}: zero here iff that is `false`.
   *
   * Must also agree with {@link getEffectiveChanges} — an entity contributing
   * zero effective rows (a create -> edit -> delete `deleteEntity` forgot, or
   * an edit fully undone back to its base value) must not be counted here
   * either. `collectModifiedEntityIds` is deliberately DERIVED FROM
   * `getEffectiveChanges()` rather than hand-walking the overlay maps a
   * second time, so the two structurally cannot diverge again (issue: the
   * #1915 forgotten-created blind spot, and the #1967 no-op-edit blind spot
   * that a second hand-rolled walk reintroduced).
   */
  getModifiedEntityCount(): number {
    return this.collectModifiedEntityIds().size;
  }

  /** Distinct entity ids with at least one row in {@link getEffectiveChanges}. */
  private collectModifiedEntityIds(): Set<number> {
    const ids = new Set<number>();
    for (const change of this.getEffectiveChanges()) ids.add(change.entityId);
    return ids;
  }

  /**
   * Enumerate every change the overlay currently carries, as it stands right
   * now — never from `mutationHistory` (see {@link getModifiedEntityCount}).
   * This is what the export-review UI (issue #1915) and any snapshot test
   * should read: `previousValue` is derived from the base data (property
   * table / on-demand extractor / attribute extractor), so an undo→redo
   * cycle reports the true original, not a stale history entry.
   *
   * Whole-pset/qset deletes and creates are reported as a single
   * `pset-added` / `pset-deleted` / `qset-added` / `qset-deleted` row rather
   * than one row per property/quantity inside them (deletePropertySet /
   * createPropertySet also populate individual property/quantity mutations
   * internally — those are intentionally not double-reported here).
   *
   * Deterministic ordering: entityId, then kind, then name, then setName.
   */
  /** With an entity ID, visit only that entity's indexed mutation rows. */
  getEffectiveChanges(entityId?: number): EffectiveChange[] {
    const state = this.overlayState();
    return collectEffectiveChanges(entityId === undefined ? state : changesForEntity(state, entityId, this.attributeKeysByEntity.get(entityId) ?? []), {
      attributeExtractor: this.attributeExtractor,
      resolveBaseEntityId: id => this.resolveBaseEntityId(id),
      getBasePropertiesForEntity: id => this.getBasePropertiesForEntity(id),
      getBaseQuantitiesForEntity: id => this.getBaseQuantitiesForEntity(id),
    });
  }

  /** Clear mutations while preserving the source and externally owned ID floor. */
  clear(): void {
    this.markOverlayChanged();
    this.propertyTargets.clear();
    this.quantityTargets.clear();
    this.propertyMutations.clear();
    this.quantityMutations.clear();
    this.propertyKeysByEntity.clear();
    this.quantityKeysByEntity.clear();
    this.attributeMutations.clear();
    this.attributeKeysByEntity.clear();
    this.deletedPsets.clear();
    this.deletedQsets.clear();
    this.newPsets.clear();
    this.newQsets.clear();
    this.positionalAttrMutations.clear();
    this.typeMutations.clear();
    this.newEntities.clear();
    this.overriddenEntities.clear();
    this.overriddenSourceIds.clear();
    this.tombstones.clear();
    this.forgottenCreatedEntities.clear();
    this.forgottenEntityOverlay.clear();
    this.entityAliases.clear();
    this.mutationHistory = [];
    this.resetExpressIdAllocator(); // last: observers see the cleared history
  }

  /**
   * Apply a batch of mutations (e.g., from imported change set). The
   * dispatcher itself lives in `applyMutationsBatch` (./apply-mutations.js)
   * — this method just supplies the two bits of private state it needs
   * without exposing them publicly.
   */
  applyMutations(mutations: Mutation[]): void {
    for (const mutation of mutations) this.markOverlayChanged(mutation.entityId);
    applyMutationsBatch(
      this,
      mutations,
      (entityId) => this.newEntities.has(entityId),
      (entityId, qsetName) => this.deletedQsets.add(`${entityId}:${qsetName}`),
      (mutation, qsetName, quantName, retainHistory) => {
        this.setQuantityMutation(
          mutation.entityId,
          quantityKey(mutation.entityId, qsetName, quantName),
          { operation: 'DELETE' },
          [qsetName, quantName],
        );
        if (retainHistory) this.mutationHistory.push(mutation);
      },
    );
  }

  /**
   * Export mutations as JSON. Includes every record in `mutationHistory`,
   * including `CREATE_ENTITY` — but see `importMutations` for why replaying
   * that record on another view does not reconstruct the entity.
   */
  exportMutations(): string {
    return JSON.stringify({
      modelId: this.modelId,
      mutations: this.mutationHistory,
      exportedAt: Date.now(),
    }, encodeNonFiniteNumbers, 2);
  }

  /**
   * Import mutations from JSON produced by `exportMutations`.
   *
   * **Not a full inverse of `exportMutations`.** A `CREATE_ENTITY` record
   * carries only the expressId in the history — not the entity's type and
   * attributes — so `importMutations` cannot rebuild the entity from the
   * record alone: it logs a `console.warn` and skips the record, and drops
   * every other mutation recorded against that same entity id in the same
   * batch too (so the round trip is lossy — entity and edits both dropped —
   * rather than leaving an orphaned property/attribute/quantity keyed to an
   * id that was never created on the receiving view).
   *
   * To carry an overlay-created entity across, call `restoreNewEntity()`
   * with its `NewEntity` payload (from `getNewEntity`/`getNewEntities` on
   * the source view) **before** calling `importMutations`. Once the id is
   * live in `newEntities`, its dependent mutations replay normally — only
   * the `console.warn` for the (now redundant) `CREATE_ENTITY` record still
   * fires.
   */
  importMutations(json: string): void {
    const data = JSON.parse(json, decodeNonFiniteNumbers);
    if (data.mutations && Array.isArray(data.mutations)) {
      this.applyMutations(data.mutations);
    }
  }

  private overlayContext(): PropertyOverlayContext & QuantityOverlayContext {
    return {
      ...this.overlayState(),
      modelId: this.modelId,
      resolveBaseEntityId: id => this.resolveBaseEntityId(id),
      getBasePropertiesForEntity: id => this.getBasePropertiesForEntity(id),
      getBaseQuantitiesForEntity: id => this.getBaseQuantitiesForEntity(id),
      refusePredefinedSet: (id, p, a, prop, pref) => this.refusePredefinedSet(id, p, a, prop, pref),
      setPropertyMutation: (id, k, m, t?: readonly [string, string]) => this.setPropertyMutation(id, k, m, t),
      deletePropertyMutation: (id, k) => this.deletePropertyMutation(id, k),
      setQuantityMutation: (id, k, m, t?: readonly [string, string]) => this.setQuantityMutation(id, k, m, t),
      deleteQuantityMutation: (id, k) => this.deleteQuantityMutation(id, k),
      markOverlayChanged: id => this.markOverlayChanged(id),
      captureSetOverlay: (kind, id, name) => this.captureSetOverlay(kind, id, name),
      stampSetOverlay: (m, b) => this.stampSetOverlay(m, b),
      pushHistory: m => this.mutationHistory.push(m),
    };
  }
}
