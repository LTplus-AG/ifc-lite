/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Mutable overlay over immutable or on-demand properties; changes apply on reads. */

import { registerOverlayOrigin, trackEntityChanges, type EntityChangeTracker } from './overlay-change-tracker.js';
import { historyForEntity, purgeEntityHistory } from './indexed-mutation-history.js';
import { runSparseAtomic } from './sparse-atomic.js';
import { readEntitySnapshot } from './entity-read-barrier.js';
import { registerCooperativeOverlay } from './cooperative-overlay-access.js';
import { PropertyValueType, QuantityType, type PropertyTable, type PropertySet, type Property, type QuantitySet, type Quantity } from '@ifc-lite/data';
import { editableOwner, normalizeExtractedSets, predefinedSetRefusal } from './base-property-sets.js';
import { quantityHistoryBefore } from './quantity-history-before.js';
import { computeSetClaims, mutatedMembersForInstance } from './same-name-set-claims.js';
import { encodeNonFiniteNumbers, decodeNonFiniteNumbers } from './nonfinite-json.js';
import type { IfcAttributeValue, PropertyValue, PropertyMutation, QuantityMutation, EntityTypeMutation, Mutation, NewEntity, EffectiveChange } from './types.js';
import { propertyKey, quantityKey, attributeKey, generateMutationId } from './types.js';
import { changesForEntity } from './effective-entity-changes.js';
import { collectEffectiveChanges, type AttributeExtractor } from './effective-changes.js';
import { applyMutationsBatch } from './apply-mutations.js';
import { MutableOverlayState, type ForgottenEntityOverlay } from './mutable-overlay-state.js';
import { deleteQuantityMember, deleteQuantitySetOverlay } from './quantity-member-delete.js';
import { keptExplicitUnit } from './quantity-explicit-unit.js';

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
   * The lookup receives the view it is evaluated for, so a detached draft resolves
   * names from its own overlay, as the on-demand extractor does.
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
  private getBasePropertiesForEntity(entityId: number): PropertySet[] {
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

  /**
   * Get all property sets with mutations applied. An explicit base provider
   * lets an exporter supply its store without changing this live view.
   */
  getForEntity(entityId: number, baseProvider?: (baseId: number) => PropertySet[]): PropertySet[] {
    const result: PropertySet[] = [];
    const seenPsets = new Set<string>();
    // First, add properties from base (on-demand or table) with mutations applied
    const basePsets = baseProvider
      ? baseProvider(this.resolveBaseEntityId(entityId))
      : this.getBasePropertiesForEntity(entityId);

    // Two base psets can share a name (type pset + occurrence pset); a
    // mutation key has no per-instance identity, so figure out up front
    // which instance an edit -- or a brand-new property -- is claimed by:
    // decides both an EXISTING property's SET/DELETE and where a brand-new
    // property lands. Same mechanism `getQuantitiesForEntity` below uses,
    // via `same-name-set-claims.ts`.
    // A predefined set takes no edit (it refuses them), so it never claims a
    // member: an ordinary same-named set keeps the edits recorded against it.
    const claims = computeSetClaims(basePsets, pset => pset.properties, pset => !pset.predefined);

    for (const pset of basePsets) {
      // Skip deleted property sets
      if (this.deletedPsets.has(`${entityId}:${pset.name}`)) {
        continue;
      }

      seenPsets.add(pset.name);

      const mutatedProperties = mutatedMembersForInstance<PropertySet, Property, PropertyMutation, Property>(
        entityId,
        pset,
        pset.properties,
        claims,
        this.propertyMutations,
        this.propertyKeysByEntity.get(entityId),
        propertyKey,
        (prop, mutation) => ({
          name: prop.name,
          type: mutation.valueType ?? prop.type,
          value: mutation.value ?? null,
          unit: mutation.unit ?? prop.unit,
          // An edit that names its own unit replaces the explicit scale too;
          // one that keeps the property's unit keeps its scale.
          ...((mutation.unit === undefined || mutation.unit === prop.unit) && prop.unitSiScale !== undefined ? { unitSiScale: prop.unitSiScale } : {}),
          ...((mutation.unit === undefined || mutation.unit === prop.unit) && prop.unitSiOffset !== undefined ? { unitSiOffset: prop.unitSiOffset } : {}),
          dataType: mutation.dataType ?? prop.dataType,
        }),
        prop => prop,
        (name, mutation) => ({
          name,
          type: mutation.valueType ?? PropertyValueType.String,
          value: mutation.value ?? null,
          unit: mutation.unit,
          dataType: mutation.dataType,
        }),
      );

      if (mutatedProperties.length > 0) {
        result.push({
          name: pset.name,
          globalId: pset.globalId,
          properties: mutatedProperties,
          ...(pset.predefined ? { predefined: true as const } : {}),
        });
      }
    }

    // Add new property sets that don't exist in base
    const newPsetsForEntity = this.newPsets.get(entityId);
    if (newPsetsForEntity) {
      for (const [psetName, pset] of newPsetsForEntity) {
        if (!seenPsets.has(psetName)) {
          result.push(pset);
        }
      }
    }

    return result;
  }

  /**
   * Get a specific property value with mutations applied
   */
  getPropertyValue(
    entityId: number,
    psetName: string,
    propName: string
  ): PropertyValue | null {
    const key = propertyKey(entityId, psetName, propName);
    const mutation = this.propertyMutations.get(key);

    if (mutation) {
      if (mutation.operation === 'DELETE') {
        return null;
      }
      return mutation.value ?? null;
    }

    // Check new property sets
    const newPset = this.newPsets.get(entityId)?.get(psetName);
    if (newPset) {
      const prop = newPset.properties.find(p => p.name === propName);
      if (prop) {
        return prop.value;
      }
    }

    // Fall back to on-demand extraction or base table. Scan every same-named
    // pset (an entity can carry two, e.g. type + occurrence), not just the
    // first -- see findQuantityInBaseSets's doc for why this doesn't import
    // @ifc-lite/query's version.
    // An ordinary set wins over a predefined one of the same name, as the edit path resolves it.
    const owner = editableOwner(this.getBasePropertiesForEntity(entityId).filter(pset => pset.name === psetName), propName);
    return owner?.properties.find(p => p.name === propName)?.value ?? null;
  }

  /** Throws when the edit would land in a predefined set; see `predefinedSetRefusal`. */
  private refusePredefinedSet(entityId: number, psetName: string, action: string, propName?: string): void {
    const sets = this.getBasePropertiesForEntity(entityId);
    // A predefined record with no valued attribute is absent from the display read, but an edit would still
    // create an ordinary set beside it, so the guard asks for the record itself.
    for (const name of this.predefinedSetNames?.(this.resolveBaseEntityId(entityId), entityId, this) ?? []) {
      if (!sets.some(set => set.name === name && set.predefined)) sets.push({ name, globalId: '', properties: [], predefined: true });
    }
    const refusal = predefinedSetRefusal(sets, psetName, action, propName);
    if (refusal) throw new Error(refusal);
  }

  /**
   * Set a property value
   * If the property set doesn't exist, creates it automatically
   * @param skipHistory - If true, don't add to mutation history (used for undo/redo)
   * @param dataType - IFC measure dataType this value was scaled against at
   *   write time (e.g. an IDS correction, #3929/#3943), stored on the
   *   `PropertyMutation` for a read-side overlay that needs to convert it
   *   between unit frames. New, additive, optional — every existing caller
   *   is unaffected.
   */
  setProperty(
    entityId: number,
    psetName: string,
    propName: string,
    value: PropertyValue,
    valueType: PropertyValueType = PropertyValueType.String,
    unit?: string,
    skipHistory: boolean = false,
    dataType?: string
  ): Mutation {
    this.refusePredefinedSet(entityId, psetName, 'edit', propName);
    const key = propertyKey(entityId, psetName, propName);

    // Get old value for undo
    const oldValue = this.getPropertyValue(entityId, psetName, propName);

    // Check if this pset exists in base
    const basePsets = this.getBasePropertiesForEntity(entityId);
    const psetExistsInBase = basePsets.some(p => p.name === psetName);
    const psetExistsInNew = this.newPsets.get(entityId)?.has(psetName);

    // Whether the property already existed BEFORE this call — decided up front
    // because the block below may insert it into `newPsets`. A null value does
    // NOT mean absent (an unset Boolean is present-but-empty), so existence is
    // "had a value OR already an in-session property OR already present in the
    // base pset (even with a null value)" (issue #1107). This drives the CREATE
    // vs UPDATE classification so undo reverts an unset edit instead of
    // deleting the whole property.
    //
    // `oldValue !== null` alone under-detects: a base property that already
    // carries a null value (e.g. an unset Boolean present in the source IFC
    // file, exactly the #1107 shape) makes `getPropertyValue()` return null on
    // the very first edit even though the property genuinely exists — mirrors
    // the `propExistsInBase` check `deleteProperty` below already relies on.
    //
    // The base-pset disjunct is qualified by "not currently masked": once the
    // user has deleted the property (a DELETE marker on this key) or its whole
    // pset (`deletedPsets`), the base row is no longer visible in
    // `getForEntity`, so re-setting it is a CREATE and its undo must remove the
    // property again. Counting the masked base row as present would classify
    // that re-set as an UPDATE with `oldValue: null`, and the viewer's undo
    // handler (mutationSlice.ts, "decide by mutation TYPE") would then replay
    // that null — resurrecting, as a present-but-unset row, the very property
    // the user had deleted.
    const maskedInSession =
      this.deletedPsets.has(`${entityId}:${psetName}`) ||
      this.propertyMutations.get(key)?.operation === 'DELETE';

    const propExistedBefore =
      oldValue !== null ||
      (!maskedInSession &&
        basePsets.some(
          p => p.name === psetName && p.properties.some(prop => prop.name === propName),
        )) ||
      !!this.newPsets.get(entityId)?.get(psetName)?.properties.some(p => p.name === propName);

    // If pset doesn't exist anywhere, create it in newPsets
    if (!psetExistsInBase && !psetExistsInNew) {
      let entityPsets = this.newPsets.get(entityId);
      if (!entityPsets) {
        entityPsets = new Map();
        this.newPsets.set(entityId, entityPsets);
      }
      // Create new property set with this single property
      const pset: PropertySet = {
        name: psetName,
        globalId: `new_${generateMutationId()}`,
        properties: [{
          name: propName,
          type: valueType,
          value: value,
          unit, dataType,
        }],
      };
      entityPsets.set(psetName, pset);
    } else if (psetExistsInNew) {
      // If pset exists in newPsets, add/update the property there
      const entityPsets = this.newPsets.get(entityId)!;
      const pset = entityPsets.get(psetName)!;
      const existingPropIndex = pset.properties.findIndex(p => p.name === propName);
      if (existingPropIndex >= 0) {
        pset.properties[existingPropIndex] = {
          name: propName,
          type: valueType,
          value: value,
          unit, dataType,
        };
      } else {
        pset.properties.push({
          name: propName,
          type: valueType,
          value: value,
          unit, dataType,
        });
      }
    }

    // Always store in propertyMutations for tracking
    this.setPropertyMutation(entityId, key, {
      operation: 'SET',
      value,
      valueType,
      unit,
      dataType,
    }, [psetName, propName]);

    const mutation: Mutation = {
      id: generateMutationId(),
      type: propExistedBefore ? 'UPDATE_PROPERTY' : 'CREATE_PROPERTY',
      timestamp: Date.now(),
      modelId: this.modelId,
      entityId,
      psetName,
      propName,
      oldValue,
      newValue: value,
      valueType,
    };

    if (!skipHistory) {
      this.mutationHistory.push(mutation);
    }
    return mutation;
  }

  /**
   * Delete a property
   * @param skipHistory - If true, don't add to mutation history (used for undo/redo)
   */
  deleteProperty(entityId: number, psetName: string, propName: string, skipHistory: boolean = false): Mutation | null {
    this.refusePredefinedSet(entityId, psetName, 'delete from', propName);
    const key = propertyKey(entityId, psetName, propName);
    const oldValue = this.getPropertyValue(entityId, psetName, propName);
    // The row's types, from any set of that name, so an undo restores it as it was rather than as text (a replay records no undo).
    const row = skipHistory ? undefined : editableOwner(this.getForEntity(entityId).filter(set => set.name === psetName), propName)?.properties.find(prop => prop.name === propName);

    // A property can legitimately exist with a null value — an unset Boolean
    // added from bSDD lives in `newPsets` with value=null (issue #1107). So
    // "absent" means "no value AND not an in-session property"; keying delete
    // purely on `oldValue === null` made the trash button a silent no-op.
    const inNewPset = !!this.newPsets.get(entityId)?.get(psetName)?.properties.some(p => p.name === propName);
    if (oldValue === null && !inNewPset) {
      return null; // Property doesn't exist
    }

    // A DELETE marker in `propertyMutations` only earns its keep when it is
    // masking a value that genuinely exists in the base data — that's what
    // `getForEntity`'s base-pset walk (and `collectPropertyChanges`) needs to
    // skip. A purely in-session property (added via `setProperty`/
    // `createPropertySet`, never in base) has nothing to mask: leaving a
    // DELETE marker for it kept `collectModifiedEntityIds()` counting this
    // entity as modified with zero effective rows to show for it (the same
    // class of bug as the `newPsets` empty-map leak above, #1967 finding
    // 2(b)) — so drop the mutation entry outright instead.
    const basePsets = this.getBasePropertiesForEntity(entityId);
    const propExistsInBase = basePsets.some(
      p => p.name === psetName && p.properties.some(prop => prop.name === propName),
    );
    if (propExistsInBase) {
      this.setPropertyMutation(entityId, key, { operation: 'DELETE' }, [psetName, propName]);
    } else {
      this.deletePropertyMutation(entityId, key);
    }

    // Keep the verbatim newPsets read path (getForEntity / STEP export)
    // consistent with getPropertyValue when the prop lives in an in-session
    // pset: splice it out, and drop the pset if it becomes empty.
    const entityPsets = this.newPsets.get(entityId);
    const newPset = entityPsets?.get(psetName);
    if (entityPsets && newPset) {
      newPset.properties = newPset.properties.filter(p => p.name !== propName);
      if (newPset.properties.length === 0) {
        entityPsets.delete(psetName);
        // An empty Map is still truthy, so leaving it in `newPsets` would keep
        // `collectModifiedEntityIds()` / `hasChanges(entityId)` reporting this
        // entity as modified with zero rows to show for it (maintainer finding
        // 2(b) on #1967 — deleting the last property of an auto-created pset
        // never cleared the entity out of `newPsets`).
        if (entityPsets.size === 0) {
          this.newPsets.delete(entityId);
        }
      }
    }

    const mutation: Mutation = {
      id: generateMutationId(),
      type: 'DELETE_PROPERTY',
      timestamp: Date.now(),
      modelId: this.modelId,
      entityId,
      psetName,
      propName,
      oldValue,
      newValue: null,
      valueType: row?.type, dataType: row?.dataType, unit: row?.unit,
    };

    if (!skipHistory) {
      this.mutationHistory.push(mutation);
    }
    return mutation;
  }

  /**
   * Create a new property set
   */
  createPropertySet(
    entityId: number,
    psetName: string,
    properties: Array<{ name: string; value: PropertyValue; type?: PropertyValueType; unit?: string }>
  ): Mutation {
    this.refusePredefinedSet(entityId, psetName, 'replace');
    const before = this.captureSetOverlay('property', entityId, psetName);
    let entityPsets = this.newPsets.get(entityId);
    if (!entityPsets) {
      entityPsets = new Map();
      this.newPsets.set(entityId, entityPsets);
    }

    const pset: PropertySet = {
      name: psetName,
      globalId: `new_${generateMutationId()}`,
      properties: properties.map(p => ({
        name: p.name,
        type: p.type ?? PropertyValueType.String,
        value: p.value,
        unit: p.unit,
      })),
    };

    entityPsets.set(psetName, pset);

    // Also add individual property mutations for consistency
    for (const prop of properties) {
      const key = propertyKey(entityId, psetName, prop.name);
      this.setPropertyMutation(entityId, key, {
        operation: 'SET',
        value: prop.value,
        valueType: prop.type ?? PropertyValueType.String,
        unit: prop.unit,
      }, [psetName, prop.name]);
    }

    const mutation: Mutation = {
      id: generateMutationId(),
      type: 'CREATE_PROPERTY_SET',
      timestamp: Date.now(),
      modelId: this.modelId,
      entityId,
      psetName,
      newValue: properties as unknown as PropertyValue,
    };
    this.stampSetOverlay(mutation, before);

    this.mutationHistory.push(mutation);
    return mutation;
  }

  /**
   * Delete an entire property set
   */
  deletePropertySet(entityId: number, psetName: string): Mutation {
    this.refusePredefinedSet(entityId, psetName, 'delete');
    const before = this.captureSetOverlay('property', entityId, psetName);
    // Also remove from new psets if it was created in this session
    const entityPsets = this.newPsets.get(entityId);
    const inSessionPset = entityPsets?.get(psetName);
    if (entityPsets && inSessionPset) {
      entityPsets.delete(psetName);
      // An empty Map is still truthy, so leaving it in `newPsets` would keep
      // `collectModifiedEntityIds()` / `hasChanges(entityId)` reporting this
      // entity as modified with zero rows to show for it (maintainer finding
      // 2(b) on #1967 — the `newPsets` empty-map leak that also affects
      // `deleteProperty`).
      if (entityPsets.size === 0) {
        this.newPsets.delete(entityId);
      }
      // The individual SET mutations `createPropertySet` recorded for this
      // pset's properties have nothing to mask either — same argument as
      // `deleteProperty`'s in-session branch below, applied to every
      // property this in-session pset carried, so drop each entry outright
      // instead of leaving it orphaned in `propertyMutations`.
      for (const prop of inSessionPset.properties) {
        const key = propertyKey(entityId, psetName, prop.name);
        this.deletePropertyMutation(entityId, key);
      }
    }

    // A DELETE marker in `deletedPsets` only earns its keep when it is masking
    // a pset that genuinely exists in the base data — same argument as
    // `deleteProperty` one level down. A purely in-session pset (added via
    // `createPropertySet`, never in the base file) has nothing to mask, so
    // dropping it above already nets to nothing: recording a deletion here
    // told the export review a pset would go when the net change was zero.
    // EVERY same-named pset: `deletedPsets` masks by name so the panel hides
    // both, but the DELETE markers the exporter reads are per PROPERTY —
    // covering only the first left `getForEntity` and `getPropertyValue`
    // disagreeing on whether the second still exists.
    const existingPsets = this.getBasePropertiesForEntity(entityId);
    for (const pset of existingPsets) {
      if (pset.name !== psetName) continue;
      this.deletedPsets.add(`${entityId}:${psetName}`);
      for (const prop of pset.properties) {
        const key = propertyKey(entityId, psetName, prop.name);
        this.setPropertyMutation(entityId, key, { operation: 'DELETE' }, [psetName, prop.name]);
      }
    }

    const mutation: Mutation = {
      id: generateMutationId(),
      type: 'DELETE_PROPERTY_SET',
      timestamp: Date.now(),
      modelId: this.modelId,
      entityId,
      psetName,
    };
    this.stampSetOverlay(mutation, before);

    this.mutationHistory.push(mutation);
    return mutation;
  }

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

  /**
   * Get all quantity sets with mutations applied. The optional provider
   * reads an external base store without changing this live view. Native
   * exporters may opt into empty instances to retain a deleted last member
   * as an ownership removal; ordinary quantity displays omit them.
   */
  getQuantitiesForEntity(entityId: number, baseProvider?: (baseId: number) => QuantitySet[], includeEmptyInstances = false): QuantitySet[] {
    const result: QuantitySet[] = [];
    const seenQsets = new Set<string>();

    const baseQsets = baseProvider
      ? baseProvider(this.resolveBaseEntityId(entityId))
      : this.getBaseQuantitiesForEntity(entityId);
    // Same name-only key, and the same claiming rule, as the property path
    // above (`same-name-set-claims.ts`): an edit or a brand-new quantity
    // lands on exactly one same-named qset instance.
    const claims = computeSetClaims(baseQsets, qset => qset.quantities);

    for (const qset of baseQsets) {
      if (this.deletedQsets.has(`${entityId}:${qset.name}`)) continue;

      seenQsets.add(qset.name);

      const mutatedQuantities = mutatedMembersForInstance<QuantitySet, Quantity, QuantityMutation, Quantity>(
        entityId,
        qset,
        qset.quantities,
        claims,
        this.quantityMutations,
        this.quantityKeysByEntity.get(entityId),
        quantityKey,
        (q, mutation) => ({
          name: q.name,
          type: mutation.quantityType ?? q.type,
          value: mutation.value ?? q.value,
          unit: mutation.unitRemoved ? undefined : mutation.unit ?? q.unit,
          ...keptExplicitUnit(q, mutation),
        }),
        q => q,
        (name, mutation) => ({
          name,
          type: mutation.quantityType ?? QuantityType.Count,
          value: mutation.value ?? 0,
          unit: mutation.unit ?? undefined,
        }),
      );

      if (mutatedQuantities.length > 0 || includeEmptyInstances) {
        result.push({ name: qset.name, globalId: qset.globalId, quantities: mutatedQuantities });
      }
    }

    // Add new quantity sets that don't exist in base
    const newQsetsForEntity = this.newQsets.get(entityId);
    if (newQsetsForEntity) {
      for (const [qsetName, qset] of newQsetsForEntity) {
        if (!seenQsets.has(qsetName)) {
          result.push(qset);
        }
      }
    }

    return result;
  }

  /**
   * Create a new quantity set
   */
  createQuantitySet(
    entityId: number,
    qsetName: string,
    quantities: Array<{ name: string; value: number; quantityType: QuantityType; unit?: string }>
  ): Mutation {
    const before = this.captureSetOverlay('quantity', entityId, qsetName);
    let entityQsets = this.newQsets.get(entityId);
    if (!entityQsets) {
      entityQsets = new Map();
      this.newQsets.set(entityId, entityQsets);
    }

    const qset: QuantitySet = {
      name: qsetName,
      quantities: quantities.map(q => ({
        name: q.name,
        type: q.quantityType,
        value: q.value,
        unit: q.unit,
      })),
    };

    entityQsets.set(qsetName, qset);

    // Track individual quantity mutations
    for (const q of quantities) {
      const key = quantityKey(entityId, qsetName, q.name);
      this.setQuantityMutation(entityId, key, {
        operation: 'SET',
        value: q.value,
        quantityType: q.quantityType,
        unit: q.unit,
      }, [qsetName, q.name]);
    }

    const mutation: Mutation = {
      id: generateMutationId(),
      type: 'CREATE_QUANTITY',
      timestamp: Date.now(),
      modelId: this.modelId,
      entityId,
      psetName: qsetName,
      newValue: quantities as unknown as PropertyValue,
    };
    this.stampSetOverlay(mutation, before);

    this.mutationHistory.push(mutation);
    return mutation;
  }

  /**
   * Set a single quantity value (add to existing or new quantity set)
   */
  setQuantity(
    entityId: number,
    qsetName: string,
    quantName: string,
    value: number,
    qType: QuantityType = QuantityType.Count,
    unit?: string | null,
    skipHistory: boolean = false,
  ): Mutation {
    const key = quantityKey(entityId, qsetName, quantName);
    const baseQsets = this.getBaseQuantitiesForEntity(entityId);

    const before = quantityHistoryBefore(
      this.quantityMutations.get(key), baseQsets,
      this.newQsets.get(entityId)?.get(qsetName)?.quantities.find(q => q.name === quantName),
      qsetName, quantName,
    );

    const unitRemoved = unit === null || (unit === undefined && this.quantityMutations.get(key)?.unitRemoved === true);
    const effectiveUnit = unit === undefined ? before.oldUnit ?? undefined : unit ?? undefined;

    // Check if qset exists
    const qsetExistsInBase = baseQsets.some(q => q.name === qsetName);
    const qsetExistsInNew = this.newQsets.get(entityId)?.has(qsetName);

    if (!qsetExistsInBase && !qsetExistsInNew) {
      let entityQsets = this.newQsets.get(entityId);
      if (!entityQsets) {
        entityQsets = new Map();
        this.newQsets.set(entityId, entityQsets);
      }
      entityQsets.set(qsetName, {
        name: qsetName,
        quantities: [{ name: quantName, type: qType, value, unit: effectiveUnit }],
      });
    } else if (qsetExistsInNew) {
      const entityQsets = this.newQsets.get(entityId)!;
      const qset = entityQsets.get(qsetName)!;
      const idx = qset.quantities.findIndex(q => q.name === quantName);
      if (idx >= 0) {
        qset.quantities[idx] = { name: quantName, type: qType, value, unit: effectiveUnit };
      } else {
        qset.quantities.push({ name: quantName, type: qType, value, unit: effectiveUnit });
      }
    }

    this.setQuantityMutation(entityId, key, {
      operation: 'SET',
      value,
      quantityType: qType,
      unit: effectiveUnit,
      unitRemoved,
    }, [qsetName, quantName]);

    const mutation: Mutation = {
      id: generateMutationId(),
      type: before.isUpdate ? 'UPDATE_QUANTITY' : 'CREATE_QUANTITY',
      timestamp: Date.now(),
      modelId: this.modelId,
      entityId,
      psetName: qsetName,
      propName: quantName,
      oldValue: before.oldValue,
      oldQuantityType: before.oldQuantityType,
      oldUnit: before.oldUnit,
      newValue: value,
      quantityType: qType,
      unit: effectiveUnit,
      unitRemoved,
    };

    if (!skipHistory) {
      this.mutationHistory.push(mutation);
    }
    return mutation;
  }

  /** Delete one quantity while retaining the rest of its quantity set. */
  deleteQuantity(
    entityId: number,
    qsetName: string,
    quantName: string,
    skipHistory: boolean = false,
  ): Mutation | null {
    const before = this.captureSetOverlay('quantity', entityId, qsetName);
    return deleteQuantityMember({
      modelId: this.modelId, entityId, qsetName, quantName,
      baseQsets: this.getBaseQuantitiesForEntity(entityId), entityQsets: this.newQsets.get(entityId),
      setMutation: (key, mutation) => this.setQuantityMutation(entityId, key, mutation, [qsetName, quantName]),
      deleteMutation: key => { this.deleteQuantityMutation(entityId, key); },
      deleteEntityQsets: () => { this.newQsets.delete(entityId); },
      pushHistory: mutation => {
        this.stampSetOverlay(mutation, before);
        if (!skipHistory) this.mutationHistory.push(mutation);
      },
      mutationId: generateMutationId, key: () => quantityKey(entityId, qsetName, quantName),
    });
  }

  /**
   * Delete an entire quantity set - the inverse of `createQuantitySet`, and the
   * exact mirror of `deletePropertySet` one level up.
   *
   * It was missing until #2508's zone write-back needed it, which is why
   * `deletedQsets` existed but was only ever populated by the restore path.
   * Without it, a writer that REPLACES an entity's quantity set can shrink it
   * but never empty it: re-running with no quantities to write leaves the
   * previous run's numbers in place, so the file states volumes beside a
   * property saying the volume could not be computed.
   */
  deleteQuantitySet(entityId: number, qsetName: string): Mutation {
    const before = this.captureSetOverlay('quantity', entityId, qsetName);
    return deleteQuantitySetOverlay({
      modelId: this.modelId, entityId, qsetName, baseQsets: this.getBaseQuantitiesForEntity(entityId),
      entityQsets: this.newQsets.get(entityId), deleteEntityQsets: () => { this.newQsets.delete(entityId); },
      deleteMutation: name => { this.deleteQuantityMutation(entityId, quantityKey(entityId, qsetName, name)); },
      maskSet: () => { this.deletedQsets.add(`${entityId}:${qsetName}`); },
      setMutation: name => this.setQuantityMutation(entityId, quantityKey(entityId, qsetName, name), { operation: 'DELETE' }, [qsetName, name]),
      mutationId: generateMutationId,
      pushHistory: mutation => { this.stampSetOverlay(mutation, before); this.mutationHistory.push(mutation); },
    });
  }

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
   * Remove a quantity mutation (used by undo for newly created quantities)
   */
  removeQuantityMutation(entityId: number, qsetName: string, quantName?: string): void {
    this.markOverlayChanged(entityId);
    if (quantName) {
      const key = quantityKey(entityId, qsetName, quantName);
      this.deleteQuantityMutation(entityId, key);
      // Also remove from newQsets if present
      const entityQsets = this.newQsets.get(entityId);
      if (entityQsets) {
        const qset = entityQsets.get(qsetName);
        if (qset) {
          qset.quantities = qset.quantities.filter(q => q.name !== quantName);
          if (qset.quantities.length === 0) {
            entityQsets.delete(qsetName);
            // Same empty-Map trap as `deleteProperty`/`newPsets` (#1967
            // finding 2(b)) — an empty Map is still truthy, so leave no
            // trace of this entity in `newQsets` once its last qset is gone.
            if (entityQsets.size === 0) {
              this.newQsets.delete(entityId);
            }
          }
        }
      }
    } else {
      // Remove entire quantity set
      const entityQsets = this.newQsets.get(entityId);
      if (entityQsets) {
        entityQsets.delete(qsetName);
        if (entityQsets.size === 0) {
          this.newQsets.delete(entityId);
        }
      }
      // Remove all quantity mutations for this qset (only those for this entity).
      const bucket = this.quantityKeysByEntity.get(entityId);
      if (bucket) {
        const prefix = `${entityId}:${qsetName}:`;
        const toRemove: string[] = [];
        for (const key of bucket) {
          if (key.startsWith(prefix)) toRemove.push(key);
        }
        for (const key of toRemove) {
          this.deleteQuantityMutation(entityId, key);
        }
      }
    }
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
    return (
      this.propertyMutations.size > 0 ||
      this.quantityMutations.size > 0 ||
      this.attributeMutations.size > 0 ||
      this.positionalAttrMutations.size > 0 ||
      this.typeMutations.size > 0 ||
      this.newPsets.size > 0 ||
      this.newQsets.size > 0 ||
      this.deletedPsets.size > 0 ||
      this.deletedQsets.size > 0 ||
      this.newEntities.size > 0 ||
      this.tombstones.size > 0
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
}
