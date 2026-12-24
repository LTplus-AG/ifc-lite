/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Mutable overlay over immutable or on-demand properties; changes apply on reads. */

import { attached, deletesByName, detachSet, liveJournal, selectsReadOnly, type PropertySetDeletion } from './detached-sets.js';
import { batchOverlayChanges, registerOverlayOrigin, trackEntityChanges, type EntityChangeTracker } from './overlay-change-tracker.js';
import { historyForEntity } from './indexed-mutation-history.js';
import { recordIfRenamed } from './compound-recording.js';
import { journalToExport, markRestored, replayRecorded, type Replaying, restoreSetRecorded, writeUnrecorded, type JournalScope } from './settled-journal.js';
import { renamePropertyOnOwners } from './rename-owners.js';
import { resolvePropertyPath } from './rename-property.js';
import { restorePropertyRow } from './property-replay.js';
import { runSparseAtomic } from './sparse-atomic.js';
import { readEntitySnapshot } from './entity-read-barrier.js';
import { registerCooperativeOverlay } from './cooperative-overlay-access.js';
import { PropertyValueType, QuantityType, type PropertyTable, type PropertySet, type QuantitySet } from '@ifc-lite/data';
import { normalizeExtractedSets, predefinedSetRefusal, type PropertyExtractor, type QuantityExtractor, type QuantityBaseRevision } from './base-property-sets.js';
import { PARAMETER_VALUES_SET, refuseDerivedParameterValues } from './parameter-values-set.js';
import { encodeNonFiniteNumbers, decodeNonFiniteNumbers } from './nonfinite-json.js';
import type { IfcAttributeValue, PropertyValue, PropertyMutation, PropertyPath, EntityTypeMutation, Mutation, NewEntity, EffectiveChange, SetOverlaySnapshot } from './types.js';
import { propertyKey, quantityKey, attributeKey, generateMutationId } from './types.js';
import { changesForEntity, editedIds } from './effective-entity-changes.js';
import { collectEffectiveChanges, type AttributeExtractor } from './effective-changes.js';
import { applyMutationsBatch } from './apply-mutations.js';
import { MutableOverlayState } from './mutable-overlay-state.js';
import type { ShapelessEdit } from './overlay-revisions.js';
import {
  createPropertySetOverlay, deletePropertySetOverlay, readPropertiesForEntity,
  readPropertyMutation, readPropertyValue, removePropertyOverlay, writePropertyOverlay, type OverlayPropertySet, type PropertyOverlayContext,
} from './property-overlay-ops.js';
import {
  createQuantitySetOverlay, deleteQuantityOverlay, deleteQuantitySetOverlayOp,
  readQuantitiesForEntity, removeQuantityMutationOverlay, settlePendingQuantityUnits, writeQuantityOverlay, type QuantityOverlayContext,
} from './quantity-overlay-ops.js';
import {
  clearAllOverlayState, computeCreatedExpressIdBounds, deleteEntityOverlay,
  hasEntityOverlayChanges, readAttributeMutationsByEntity, readAttributeMutationsForEntity,
  restoreEntityRecord, writeEntityTypeOverlay, writePositionalAttributeOverlay,
  type EntityOverlayStateRefs,
} from './entity-overlay-ops.js';
import { removePositionalAttributeOverlay, writeAttributeOverlay } from './attribute-overlay-ops.js';
import {
  checkMergeSetRenames, clearRenameWarnings, drainRenameUiWarnings,
  getRenameWarnings, guardSetRename, registerMergeRenameChecker, snapshotRenameWarnings, validateBatchSetRenames,
} from './renamed-set-guard.js';
import { snapshotAttributeValue } from './snapshot-attribute-value.js';
import { draftExpressIdLimit, giveExpressId, type DraftPurpose } from './express-id-watermark.js';
import type { RecordedUnit } from './quantity-unit-size.js';
const mayRename = (scope: JournalScope): boolean => scope[0] === 'attribute' && (scope[1] === 'Name' || scope[1] === '@2');

export type { AttributeExtractor } from './effective-changes.js';
export type { PropertyExtractor, QuantityExtractor, QuantityBaseRevision } from './base-property-sets.js';

export class MutablePropertyView extends MutableOverlayState {
  trackEntityChanges(): EntityChangeTracker { return trackEntityChanges(this); }
  private onDemandExtractor: PropertyExtractor | null = null;
  private quantityExtractor: QuantityExtractor | null = null;
  private setEditRevision = 0; private ownerResetRevision = 0; private inAttributeChange = false; private dirtyTracked = false;
  private dirtySetEntities: Set<number> | null = new Set();
  private quantityBaseRevisions: ((view: MutablePropertyView) => Iterable<QuantityBaseRevision>) | null = null;
  private attributeExtractor: AttributeExtractor | null = null;
  private predefinedSetNames: ((baseId: number, entityId: number, current: MutablePropertyView) => readonly string[]) | undefined;
  protected override hasGlobalId(id: number): boolean { return Boolean(this.attributeExtractor?.(id, 'GlobalId')); }
  protected override markAttributeChanged(entityId: number, attribute: string | number): void {
    this.inAttributeChange = true; try { super.markAttributeChanged(entityId, attribute); } finally { this.inAttributeChange = false; }
  }
  protected override markOverlayChanged(entityId?: number, shapeless?: ShapelessEdit): void {
    if (!this.inAttributeChange) { if (entityId !== undefined && shapeless !== undefined) { this.dirtySetEntities?.add(entityId); this.dirtyTracked = true; } else this.dirtySetEntities = null; }
    super.markOverlayChanged(entityId, shapeless);
  }
  protected override countEdit(shapeless?: ShapelessEdit): void {
    const fromLabel = this.inAttributeChange && shapeless === 'label';
    this.inAttributeChange = false;
    if (!fromLabel) { this.setEditRevision++; if (!this.dirtyTracked || shapeless === undefined) this.dirtySetEntities = null; if (shapeless === undefined) this.ownerResetRevision++; this.dirtyTracked = false; }
    super.countEdit(shapeless);
  }
  private hasPendingSetEdits(): boolean { return this.propertyKeysByEntity.size > 0 || this.quantityKeysByEntity.size > 0 || this.newPsets.size > 0 || this.newQsets.size > 0 || this.deletedPsets.size > 0 || this.deletedQsets.size > 0; }
  private renameOwnerState() { return { reset: this.ownerResetRevision, edits: this.setEditRevision, dirty: this.dirtySetEntities, clearDirty: () => { this.dirtySetEntities = new Set(); } }; }

  constructor(private readonly baseTable: PropertyTable | null, private readonly modelId: string) {
    super();
    registerCooperativeOverlay(this, {
      modelId,
      transact: (edit, record) => runSparseAtomic(this, edit, record),
      capture: () => this.overlayState(),
      hasGlobalId: id => this.hasGlobalId(id),
      rebuild: snapshot => {
        const draft = this.detachedReadView(snapshot);
        draft.configureExpressIdAllocator(() => this.expressIdFloor(), undefined, draftExpressIdLimit(this.expressIdLimit, 'trial'));
        for (const id of draft.getAttributeOverrideEntityIds()) draft.indexAttributeOverride(id);
        return draft.overlayState();
      },
      reindex: ids => { for (const id of ids) this.indexAttributeOverride(id); },
      matches: snapshot => this.matchesOverlayState(snapshot),
      publish: (snapshot, changedIds, shapeless) => this.restoreOverlayState(snapshot, undefined, changedIds, shapeless),
      draft: (snapshot, purpose, minNextExpressId = 1) => {
        const draft = this.detachedReadView(snapshot);
        draft.configureExpressIdAllocator(() => Math.max(minNextExpressId, this.expressIdFloor()), undefined, draftExpressIdLimit(this.expressIdLimit, purpose));
        registerOverlayOrigin(draft, this);
        return draft;
      },
    });
    registerMergeRenameChecker(this, snaps => checkMergeSetRenames(snaps, s => this.detachedReadView(s).overlayContext()));
  }

  /** Copy the effective overlay and its read configuration for inspection of this revision. */
  snapshotForInspection(): MutablePropertyView { return this.detachedReadView(this.copyOverlayState()); }

  private detachedReadView(state: ReturnType<MutableOverlayState['copyOverlayState']>): MutablePropertyView {
    const snapshot = new MutablePropertyView(this.baseTable, this.modelId);
    snapshot.onDemandExtractor = this.onDemandExtractor;
    snapshot.quantityExtractor = this.quantityExtractor;
    snapshot.quantityBaseRevisions = this.quantityBaseRevisions;
    snapshot.attributeExtractor = this.attributeExtractor;
    snapshot.predefinedSetNames = this.predefinedSetNames;
    snapshot.restoreOverlayState(state, this);
    return snapshot;
  }

  /** Stage synchronous overlay edits and publish them together (#4243). A `trial` has to end by throwing. */
  runAtomic<T>(edit: (draft: MutablePropertyView) => T, purpose: DraftPurpose = 'edit'): T {
    let used: MutablePropertyView | undefined;
    const result = runSparseAtomic(this, draft => { used = draft; return edit(draft); }, false, purpose).result;
    if (used) snapshotRenameWarnings(used, true).commit(this); return result;
  }

  /** Prepare an overlay publication without changing live IFC state (#4243). For most callers it is a `trial`. */
  prepareAtomic<T>(edit: (draft: MutablePropertyView) => T, purpose: DraftPurpose = 'trial'): { result: T; validate(): void; commit(): void; rollback(): void } {
    const original = this.copyOverlayState();
    const draft = this.snapshotForInspection();
    draft.configureExpressIdAllocator(() => this.expressIdFloor(), undefined, draftExpressIdLimit(this.expressIdLimit, purpose));
    const result = edit(draft);
    if (result !== null && (typeof result === 'object' || typeof result === 'function')
      && 'then' in result && typeof result.then === 'function') {
      void Promise.resolve(result).catch(error => console.error('Discarded asynchronous overlay transaction failed', error));
      throw new TypeError('Overlay transactions must be synchronous; prepare asynchronous work before editing');
    }
    const prepared = draft.copyOverlayState(), publication = draft.copyOverlayState(), draftWarnings = snapshotRenameWarnings(draft, true);
    let committed = false, rolledBack = false, undoWarnings: (() => void) | undefined;
    const validate = () => {
      if (rolledBack) throw new Error('The prepared IFC transaction was rolled back.');
      if (!committed && !this.matchesOverlayState(original)) throw new Error('The IFC overlay changed during a prepared transaction.');
    };
    validate();
    return {
      result,
      validate,
      commit: () => {
        if (rolledBack) throw new Error('The prepared IFC transaction was rolled back.');
        if (committed) return;
        validate();
        this.restoreOverlayState(publication); undoWarnings = draftWarnings.commit(this);
        committed = true;
      },
      rollback: () => {
        if (!committed || rolledBack) return;
        if (!this.matchesOverlayState(prepared)) throw new Error('The IFC overlay changed after the prepared transaction committed.');
        this.restoreOverlayState(original); undoWarnings?.(); undoWarnings = undefined;
        rolledBack = true;
      },
    };
  }
  peekNextExpressId(): number { return this.nextAllocatedId + 1; }
  setPredefinedSetNames(lookup: ((baseId: number, entityId: number, current: MutablePropertyView) => readonly string[]) | null): void { this.predefinedSetNames = lookup ?? undefined; }
  setOnDemandExtractor(extractor: PropertyExtractor): void { this.onDemandExtractor = extractor; this.ownerResetRevision++; this.dirtySetEntities = null; }
  setQuantityExtractor(extractor: QuantityExtractor): void { settlePendingQuantityUnits(this.overlayContext(), this.mutationHistory, id => this.getBaseQuantitiesForEntity(id, extractor)); this.quantityExtractor = extractor; this.ownerResetRevision++; this.dirtySetEntities = null; }
  setQuantityBaseRevisions(provider: ((view: MutablePropertyView) => Iterable<QuantityBaseRevision>) | null): void { this.quantityBaseRevisions = provider; }
  getQuantityBaseRevisions(): Iterable<QuantityBaseRevision> { return this.quantityBaseRevisions?.(this) ?? []; }
  hasPropertyBase(): boolean { return this.onDemandExtractor !== null || this.baseTable !== null; }
  hasQuantityBase(): boolean { return this.quantityExtractor !== null; }
  setAttributeExtractor(extractor: AttributeExtractor): void { this.attributeExtractor = extractor; }
  getBasePropertiesForEntity(entityId: number): PropertySet[] {
    return attached(this.detachedSets, entityId, 'property', this.sourcePropertySets(entityId),
      () => this.sourcePropertySets(entityId, new MutablePropertyView(this.baseTable, this.modelId)));
  }
  private sourcePropertySets(entityId: number, view: MutablePropertyView = this): PropertySet[] {
    const baseId = this.resolveBaseEntityId(entityId);
    return this.onDemandExtractor ? normalizeExtractedSets(this.onDemandExtractor(baseId, view, entityId))
      : this.baseTable?.getForEntity(baseId) ?? [];
  }
  getForEntity(entityId: number, baseProvider?: (baseId: number) => PropertySet[]): OverlayPropertySet[] { return readPropertiesForEntity(this.overlayContext(), entityId, baseProvider); }
  getPropertyValue(entityId: number, psetName: string, propName: string): PropertyValue | null { return readPropertyValue(this.overlayContext(), entityId, psetName, propName) ?? null; }
  /** Check an effective rename source, including empty sets and null-valued members. */
  propertyPathStatus(entityId: number, path: PropertyPath): 'present' | 'missing-property-set' | 'missing-property' { return resolvePropertyPath(this.overlayContext(), entityId, path).status; }
  /** Rename sets or rename/move members on all selected owners as one undo operation. */
  renameProperty(entityIds: Iterable<number>, from: PropertyPath, to: PropertyPath): void { renamePropertyOnOwners(this, entityIds, from, to, draft => draft.overlayContext()); }
  private readonly replaying: Replaying = { id: null, revision: () => this.getMutationRevision() };
  /** Undo or redo one record with the unrecorded writes of `write`: this record is marked, without comparing values (#14640).
   * Naming another record inside `write` throws. When `write` writes nothing or throws, nothing is marked; what it
   * wrote before it threw stays, so a host that can fail halfway runs this inside `runAtomic`. */
  replayRecord<T>(record: Mutation, direction: 'undo' | 'redo', write: () => T): T { return replayRecorded(() => this.mutationHistory, () => this.overlayContext(), record, direction, write, this.replaying); }
  /** Every edit passes here: one that is not recorded may undo or redo a recorded one (#14640). */
  private write<T>(unrecorded: boolean, entityId: number, scope: JournalScope, edit: () => T, special?: 'forgets', pending?: unknown): T {
    const run = mayRename(scope) && this.hasPendingSetEdits() ? () => guardSetRename(this, () => this.overlayContext(), this.renameOwnerState(), entityId, scope, edit, !unrecorded && this.replaying.id === null, pending) : edit;
    return unrecorded && this.replaying.id === null ? writeUnrecorded(() => this.overlayContext(), entityId, scope, run, special) : run();
  }
  validateSetRenames(updates: ReadonlyArray<{ entityId: number; attr: 'Name' | '@2'; value: unknown }>): void { if (this.hasPendingSetEdits()) validateBatchSetRenames(this, this.overlayContext(), this.renameOwnerState(), updates); }
  getRenameWarnings(): readonly string[] { return getRenameWarnings(this, () => this.overlayContext()); }
  drainRenameWarnings(): Array<{ text: string; conflict: { recordId: number; entityId: number; before: string; after: string; members: readonly string[]; reason: string } }> { return drainRenameUiWarnings(this); }
  override restoreSetOverlay(snapshot: SetOverlaySnapshot): void {
    restoreSetRecorded(() => this.mutationHistory, () => this.overlayContext(), snapshot, () => super.restoreSetOverlay(snapshot), this.replaying);
  }
  setProperty(
    entityId: number, psetName: string, propName: string, value: PropertyValue,
    valueType: PropertyValueType = PropertyValueType.String, unit?: string | null, skipHistory: boolean = false, dataType?: string,
  ): Mutation {
    return this.write(skipHistory, entityId, ['property', psetName, propName], () => recordIfRenamed(this, entityId, psetName, propName, skipHistory,
      view => writePropertyOverlay(view.overlayContext(), entityId, psetName, propName, value, valueType, unit, skipHistory, dataType)));
  }
  deleteProperty(entityId: number, psetName: string, propName: string, skipHistory: boolean = false): Mutation | null {
    return this.write(skipHistory, entityId, ['property', psetName, propName], () => recordIfRenamed(this, entityId, psetName, propName, skipHistory,
      view => removePropertyOverlay(view.overlayContext(), entityId, psetName, propName, skipHistory)));
  }
  /** Drop the edit or deletion of a property, not recorded, so that the file's own shows again (#14668). */
  removePropertyMutation(entityId: number, psetName: string, propName: string): void { if (this.getPropertyMutation(entityId, psetName, propName)) this.write(true, entityId, ['property', psetName, propName], () => this.deletePropertyMutation(entityId, propertyKey(entityId, psetName, propName))); }
  /** Undo or redo one record that keeps its rows, not recorded (#14640). */
  restoreRenamedRow(mutation: Mutation, side: 'before' | 'after'): void { this.write(true, mutation.entityId, ['property', mutation.psetName ?? '', mutation.propName], () => restorePropertyRow(this.overlayContext(), mutation, side)); }
  createPropertySet(entityId: number, psetName: string, properties: Array<{ name: string; value: PropertyValue; type?: PropertyValueType; unit?: string; dataType?: string }>, besidePredefined = false): Mutation { return createPropertySetOverlay(this.overlayContext(), entityId, psetName, properties, undefined, besidePredefined); }
  deletePropertySet(entityId: number, psetName: string, options?: PropertySetDeletion): Mutation { return deletesByName(options) ? deletePropertySetOverlay(this.overlayContext(), entityId, psetName, options?.besidePredefined) : detachSet(this.overlayContext(), entityId, 'property', psetName, options?.globalId); }
  private getBaseQuantitiesForEntity(entityId: number, extractor = this.quantityExtractor): QuantitySet[] { return attached(this.detachedSets, entityId, 'quantity', this.sourceQuantitySets(entityId, this, extractor), () => this.sourceQuantitySets(entityId, new MutablePropertyView(this.baseTable, this.modelId), extractor)); }
  protected override sourceQuantitySets(id: number, view: MutablePropertyView = this, extractor = this.quantityExtractor): QuantitySet[] { return extractor?.(this.resolveBaseEntityId(id), view, id) ?? []; }
  getQuantitiesForEntity(entityId: number, baseProvider?: (baseId: number) => QuantitySet[], includeEmptyInstances = false): QuantitySet[] { return readQuantitiesForEntity(this.overlayContext(), entityId, baseProvider, includeEmptyInstances); }
  createQuantitySet(entityId: number, qsetName: string, quantities: Array<{ name: string; value: number; quantityType: QuantityType; unit?: string }>): Mutation { return createQuantitySetOverlay(this.overlayContext(), entityId, qsetName, quantities); }
  setQuantity(entityId: number, qsetName: string, quantName: string, value: number, qType: QuantityType = QuantityType.Count, unit?: string | null, skipHistory: boolean = false): Mutation { return this.write(skipHistory, entityId, ['quantity', qsetName, quantName], () => writeQuantityOverlay(this.overlayContext(), entityId, qsetName, quantName, value, qType, unit, skipHistory)); }
  /** Set a value in the unit the file states, whatever an edit named or removed. `unit.symbol` is that unit's: `null` if it cannot be read, `undefined` if this kind does not use it. In a file with another unit there, the symbol is written; `null`, or a symbol that would not have the size `unit.siScale`, throws (#14755). */
  setQuantityInFileUnit(entityId: number, qsetName: string, quantName: string, value: number, qType: QuantityType, unit: RecordedUnit, skipHistory: boolean = false): Mutation { return this.write(skipHistory, entityId, ['quantity', qsetName, quantName], () => writeQuantityOverlay(this.overlayContext(), entityId, qsetName, quantName, value, qType, unit, skipHistory)); }
  deleteQuantity(entityId: number, qsetName: string, quantName: string, skipHistory: boolean = false): Mutation | null { return this.write(skipHistory, entityId, ['quantity', qsetName, quantName], () => deleteQuantityOverlay(this.overlayContext(), entityId, qsetName, quantName, skipHistory)); }
  deleteQuantitySet(entityId: number, qsetName: string, options?: { globalId?: string }): Mutation { return options === undefined ? deleteQuantitySetOverlayOp(this.overlayContext(), entityId, qsetName) : detachSet(this.overlayContext(), entityId, 'quantity', qsetName, options.globalId); }
  removeQuantityMutation(entityId: number, qsetName: string, quantName?: string): void { this.write(true, entityId, ['quantity', qsetName, quantName], () => removeQuantityMutationOverlay(this.overlayContext(), entityId, qsetName, quantName), quantName ? undefined : 'forgets'); }
  // --- Attributes, Positional & Retype ---
  setAttribute(entityId: number, attrName: string, value: string, oldValue?: string, skipHistory: boolean = false): Mutation { return this.write(skipHistory, entityId, ['attribute', attrName], () => writeAttributeOverlay(this.overlayContext(), entityId, attrName, value, oldValue, skipHistory), undefined, value); }
  setPositionalAttribute(entityId: number, index: number, value: IfcAttributeValue, skipHistory: boolean = false): Mutation { return this.write(skipHistory, entityId, ['attribute', `@${index}`], () => writePositionalAttributeOverlay(this.overlayContext(), entityId, index, value, skipHistory), undefined, value); }
  getPositionalMutationsForEntity(entityId: number): Map<number, IfcAttributeValue> | null { return this.positionalAttrMutations.get(entityId) ?? null; }
  removePositionalMutation(entityId: number, index: number): void { this.write(true, entityId, ['attribute', `@${index}`], () => removePositionalAttributeOverlay(this.overlayContext(), entityId, index)); }
  setEntityType(entityId: number, newType: string, predefinedType?: string | null, oldType?: string, skipHistory: boolean = false): Mutation { return this.write(skipHistory, entityId, ['type', ''], () => writeEntityTypeOverlay(this.overlayContext(), entityId, newType, predefinedType, oldType, skipHistory)); }
  getEntityTypeMutation(entityId: number): EntityTypeMutation | null { return this.typeMutations.get(entityId) ?? null; }
  getTypeMutations(): Map<number, EntityTypeMutation> { return new Map(this.typeMutations); }
  removeTypeMutation(entityId: number): void {
    this.write(true, entityId, ['type', ''], () => { if (this.typeMutations.delete(entityId)) this.markOverlayChanged(entityId); });
    this.indexAttributeOverride(entityId);
  }
  createEntity(type: string, attributes: IfcAttributeValue[]): NewEntity {
    if (!type || typeof type !== 'string') throw new Error('createEntity: type is required');
    if (!Array.isArray(attributes)) throw new TypeError(`createEntity: attributes must be an array, got ${attributes === null ? 'null' : typeof attributes}`);
    return this.withDeferredAllocatorNotification(() => {
      const expressId = this.nextAllocatedId = giveExpressId(this.nextAllocatedId, this.expressIdLimit);
      const creationId = generateMutationId();
      const entity: NewEntity = { expressId, type: type.trim(), attributes: snapshotAttributeValue(attributes), creationId };
      this.newEntities.set(expressId, entity, expressId);
      this.indexAttributeOverride(expressId);
      this.markOverlayChanged(expressId);
      this.mutationHistory.push({ id: creationId, type: 'CREATE_ENTITY', timestamp: Date.now(), modelId: this.modelId, entityId: expressId, attributeName: entity.type });
      return entity;
    });
  }
  deleteEntity(expressId: number): boolean { return deleteEntityOverlay(this.overlayContext(), expressId); }
  getNewEntities(): NewEntity[] { return Array.from(this.newEntities.values()); }
  getNewEntitiesOfType(type: string): IterableIterator<NewEntity> { return this.newEntities.ofType(type); }
  *getNewEntitiesReferencing(id: number): IterableIterator<NewEntity> { for (const row of this.newEntities.peekReferencing(id)) yield readEntitySnapshot(row); }
  readNewEntity(id: number): NewEntity | null { const row = this.newEntities.peek(id); return row ? readEntitySnapshot(row) : null; }
  getNewEntityType(id: number): string | null { return this.newEntities.peek(id)?.type ?? null; }
  readNewEntities(): NewEntity[] { return Array.from(this.newEntities.peekValues(), readEntitySnapshot); }
  *readNewEntitiesOfType(type: string): IterableIterator<NewEntity> { for (const row of this.newEntities.peekOfType(type)) yield readEntitySnapshot(row); }
  *readNewEntityKinds(type?: string): IterableIterator<{ expressId: number; type: string }> {
    for (const row of type === undefined ? this.newEntities.peekValues() : this.newEntities.peekOfType(type)) yield { expressId: row.expressId, type: row.type };
  }
  getCreatedExpressIdBounds(): { lowest: number; highest: number } { return computeCreatedExpressIdBounds(this.newEntities, this.forgottenCreatedEntities); }
  hasNewEntity(id: number): boolean { return this.newEntities.has(id); }
  getNewEntityCount(): number { return this.newEntities.size; }
  getNewEntityCreationOrder(id: number): number | null { if (!this.newEntities.has(id)) return null; const order = this.newEntities.positionOf(id); return Number.isFinite(order) ? order : null; }
  getNewEntityReferenceSlotIds(type: string, slot: number, target: number | null): number[] { return [...this.newEntities.referenceSlotIds(type, slot, target)]; }
  getNewEntity(expressId: number): NewEntity | null { return this.newEntities.get(expressId) ?? null; }
  isDeleted(expressId: number): boolean { return this.tombstones.has(expressId); }
  restoreFromTombstone(expressId: number): boolean {
    if (!this.tombstones.delete(expressId)) return false;
    markRestored(this.mutationHistory, expressId);
    this.markOverlayChanged(expressId);
    return true;
  }
  setEntityAlias(overlayId: number, sourceId: number | null): void {
    if (sourceId === null) { if (this.entityAliases.delete(overlayId)) this.markOverlayChanged(overlayId); return; }
    if (sourceId === overlayId) return;
    this.entityAliases.set(overlayId, sourceId);
    this.markOverlayChanged(overlayId);
  }
  getEntityAlias(overlayId: number): number | null { return this.entityAliases.get(overlayId) ?? null; }
  resolveBaseEntityId(entityId: number): number { return this.entityAliases.get(entityId) ?? entityId; }
  /** Undo of `deleteEntity` on an added record: it returns to its old position. A record new to this view is appended. */
  restoreNewEntity(entity: NewEntity): void {
    this.withDeferredAllocatorNotification(() => batchOverlayChanges(this, () => {
      restoreEntityRecord(this.overlayContext(), entity);
      if (entity.expressId > this.nextAllocatedId) this.nextAllocatedId = entity.expressId;
      this.indexAttributeOverride(entity.expressId);
      this.markOverlayChanged(entity.expressId); // listeners run once, after the entity is whole
    }));
  }
  getTombstones(): Set<number> { return new Set(this.tombstones); }
  getAttributeMutationsForEntity(entityId: number): Array<{ name: string; value: string }> { return readAttributeMutationsForEntity(this.overlayState(), entityId); }
  getAttributeMutationsByEntity(): Map<number, Map<string, string>> { return readAttributeMutationsByEntity(this.overlayState()); }
  removeAttributeMutation(entityId: number, attrName: string): void { this.write(true, entityId, ['attribute', attrName], () => this.deleteAttributeMutation(entityId, attributeKey(entityId, attrName))); }
  getMutations(since = 0): Mutation[] { return liveJournal(this.mutationHistory.slice(since), this.detachedSets); }
  getMutationCount(): number { return this.mutationHistory.length; }
  getMutationsForEntity(entityId: number): Mutation[] { return liveJournal(historyForEntity(this.mutationHistory, entityId), this.detachedSets); }
  getPropertyMutation(entityId: number, psetName: string, propName: string): Readonly<PropertyMutation> | undefined { return readPropertyMutation(this.propertyMutations, this.propertyTargets, entityId, psetName, propName); }
  hasChanges(entityId?: number): boolean { return entityId === undefined ? this.hasPendingChanges() : hasEntityOverlayChanges(this.overlayContext(), entityId); }
  hasPendingChanges(): boolean { return this.getPendingWriteGroupCount() > 0; }
  getPendingWriteGroupCount(): number {
    return this.propertyMutations.size + this.quantityMutations.size + this.attributeMutations.size
      + this.positionalAttrMutations.size + this.typeMutations.size
      + this.newPsets.size + this.newQsets.size + this.deletedPsets.size + this.deletedQsets.size + this.detachedSets.size
      + this.newEntities.size + this.tombstones.size;
  }
  getModifiedEntityCount(): number { return new Set(this.getEffectiveChanges().map(change => change.entityId)).size; }
  getEditedEntityIds(): Set<number> { return editedIds(this.overlayState()); }
  getEffectiveChanges(entityId?: number): EffectiveChange[] {
    const state = this.overlayState();
    return collectEffectiveChanges(entityId === undefined ? state : changesForEntity(state, entityId, this.attributeKeysByEntity.get(entityId) ?? []), {
      attributeExtractor: this.attributeExtractor,
      resolveBaseEntityId: id => this.resolveBaseEntityId(id),
      getBasePropertiesForEntity: id => this.getBasePropertiesForEntity(id),
      getBaseQuantitiesForEntity: id => this.getBaseQuantitiesForEntity(id),
      detachesNothing: (id, row) => row.kind === 'property' && selectsReadOnly(row, this.sourcePropertySets(id)),
    });
  }
  clear(): void { clearRenameWarnings(this); clearAllOverlayState(this.overlayContext()); }
  applyMutations(mutations: Mutation[]): void {
    this.runAtomic(draft => { // A rejected rename leaves no earlier record applied.
      draft.replaying.id = ''; // It restores recorded sets, which undoes nothing.
      for (const mutation of mutations) draft.markOverlayChanged(mutation.entityId);
      applyMutationsBatch(draft, mutations,
        entityId => draft.newEntities.has(entityId),
        (entityId, qsetName) => draft.deletedQsets.add(`${entityId}:${qsetName}`),
        (mutation, qsetName, quantName, retainHistory) => {
          const record: Mutation = { ...mutation }, before = draft.captureSetOverlay('quantity', mutation.entityId, qsetName);
          draft.setQuantityMutation(mutation.entityId, quantityKey(mutation.entityId, qsetName, quantName), { operation: 'DELETE' }, [qsetName, quantName]);
          if (retainHistory) { draft.stampSetOverlay(record, before); draft.mutationHistory.push(record); } // undo needs this view's set, not the sender's
        },
        // A read-only set stays visible whatever a selector names; refusing it would drop the whole journal (#14584).
        (id, kind, name, guid, record) => detachSet({ ...draft.overlayContext(), refusePredefinedSet: () => {} }, id, kind, name, guid, record, true),
      );
      draft.drainRenameWarnings(); // Journal replay warns via getRenameWarnings()/export, never queued as a late UI toast.
    });
  }
  exportMutations(): string {
    return JSON.stringify({ modelId: this.modelId, mutations: journalToExport(this.getMutations(), this.overlayContext()), exportedAt: Date.now() }, encodeNonFiniteNumbers, 2);
  }
  importMutations(json: string): void {
    const data = JSON.parse(json, decodeNonFiniteNumbers);
    if (data.mutations && Array.isArray(data.mutations)) this.applyMutations(data.mutations);
  }
  private refusePredefinedSet(entityId: number, psetName: string, action: string, propName?: string, preferOrdinary = false): void {
    const baseSets = this.getBasePropertiesForEntity(entityId);
    refuseDerivedParameterValues(psetName, action, baseSets);
    const predefinedNames = this.predefinedSetNames?.(this.resolveBaseEntityId(entityId), entityId, this);
    if (!baseSets.some(set => set.predefined && set.name === psetName)
      && !predefinedNames?.includes(psetName)
      && !this.newPsets.get(entityId)?.get(psetName)?.predefined) return;
    const refusal = predefinedSetRefusal(
      this.getForEntity(entityId, () => baseSets), psetName, action, propName,
      baseSets, name => this.deletedPsets.has(`${entityId}:${name}`), predefinedNames, preferOrdinary,
    );
    if (refusal) throw new Error(refusal);
  }

  private overlayContext(): { sourcePropertySets(id: number): PropertySet[]; sourceQuantitySets(id: number): QuantitySet[] } & PropertyOverlayContext & QuantityOverlayContext & EntityOverlayStateRefs {
    return {
      ...this.overlayState(),
      modelId: this.modelId,
      resolveBaseEntityId: id => this.resolveBaseEntityId(id),
      getBasePropertiesForEntity: id => this.getBasePropertiesForEntity(id),
      getBaseQuantitiesForEntity: id => this.getBaseQuantitiesForEntity(id),
      sourceQuantitySets: id => this.sourceQuantitySets(id), hasQuantityBase: () => this.quantityExtractor !== null,
      refuseParameterValues: (id, name, action) => refuseDerivedParameterValues(name, action,
        name === PARAMETER_VALUES_SET ? this.getBasePropertiesForEntity(id) : []),
      sourcePropertySets: id => this.sourcePropertySets(id),
      originalPropertySets: id => this.sourcePropertySets(id, new MutablePropertyView(this.baseTable, this.modelId)),
      originalQuantitySets: id => this.sourceQuantitySets(id, new MutablePropertyView(this.baseTable, this.modelId)),
      refusePredefinedSet: (id, p, a, prop, pref) => this.refusePredefinedSet(id, p, a, prop, pref),
      setPropertyMutation: (id, k, m, t?: readonly [string, string]) => this.setPropertyMutation(id, k, m, t),
      deletePropertyMutation: (id, k) => this.deletePropertyMutation(id, k),
      setQuantityMutation: (id, k, m, t?: readonly [string, string]) => this.setQuantityMutation(id, k, m, t),
      deleteQuantityMutation: (id, k) => this.deleteQuantityMutation(id, k),
      setAttributeMutation: (id, k, m) => this.setAttributeMutation(id, k, m),
      deleteAttributeMutation: (id, k) => this.deleteAttributeMutation(id, k),
      markOverlayChanged: (id, shapeless) => this.markOverlayChanged(id, shapeless), markAttributeChanged: (id, attribute) => this.markAttributeChanged(id, attribute),
      indexAttributeOverride: id => this.indexAttributeOverride(id),
      captureSetOverlay: (kind, id, name) => this.captureSetOverlay(kind, id, name),
      stampSetOverlay: (m, b) => this.stampSetOverlay(m, b),
      pushHistory: m => this.mutationHistory.push(m),
      replaceHistory: next => { this.mutationHistory = next; },
      resetExpressIdAllocator: () => this.resetExpressIdAllocator(), allocateCreationPosition: () => ++this.nextAllocatedId,
    };
  }
}
