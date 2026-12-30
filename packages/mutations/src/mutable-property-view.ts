/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { attached, deletesByName, detachSet, liveJournal, type DetachContext, type DetachedSets, type PropertySetDeletion } from './detached-sets.js';
import { batchOverlayChanges, registerOverlayOrigin, trackEntityChanges, type EntityChangeTracker } from './overlay-change-tracker.js';
import { historyForEntity } from './indexed-mutation-history.js';
import { recordCompoundMutation, recordIfRenamed } from './compound-recording.js';
import { keepDeletion, markDeleted, refuseBlindEdits } from './blind-property-edits.js';
import { createdWithMember, journalToExport, markRestored, replayRecorded, type Replaying, restoreSetRecorded, writeUnrecorded, type JournalScope } from './settled-journal.js';
import { renamePropertyOnOwners } from './rename-owners.js';
import { resolvePropertyPath } from './rename-property.js';
import { hasRenamedSource, replayFileUnitPropertyOverlay, restorePropertyRow, validatePropertyUnitMarks, validateRestoredCreatedSets } from './property-replay.js';
import { countOverlayRestores, overlayRestoreCount, returnToOverlayRestoreCount } from './overlay-restores.js';
import { assertSynchronousEdit } from './synchronous-edit.js'; import { markLaterDeletion, settleLaterSets, withLaterSets, withoutCoveredRows } from './later-sets.js';
import { forgetPropertyRow } from './created-set-members.js';
import { runSparseAtomic } from './sparse-atomic.js';
import { readEntitySnapshot } from './entity-read-barrier.js';
import { registerCooperativeOverlay } from './cooperative-overlay-access.js';
import { PropertyValueType, QuantityType, type PropertyTable, type PropertySet, type QuantitySet } from '@ifc-lite/data';
import { normalizeExtractedSets, refusePredefinedEdit, type NamedPropertyExtractor, type PropertyExtractor, type QuantityExtractor, type QuantityBaseRevision } from './base-property-sets.js';
import { PARAMETER_VALUES_SET, refuseDerivedParameterValues } from './parameter-values-set.js';
import { encodeNonFiniteNumbers, decodeNonFiniteNumbers } from './nonfinite-json.js';
import { attributeKey, generateMutationId, type IfcAttributeValue, type PropertyValue, type PropertyMutation, type PropertyPath, type EntityTypeMutation, type Mutation, type NewEntity, type EffectiveChange, type SetOverlaySnapshot, type MutationStoreShape } from './types.js';
import { EffectiveDetaches, predefinedNames, withPredefined, type ListedSets, type PredefinedSetLookup } from './effective-detaches.js';
import { changesForEntity, editedIds, writeGroupsWithoutDetaches } from './effective-entity-changes.js';
import { collectEffectiveChanges, type AttributeExtractor } from './effective-changes.js';
import { replayOverlayMutations } from './apply-mutations.js';
import { retainedDeletion } from './retained-journal-rows.js';
import type { Overlay } from './settled-journal-slots.js';
import { MutableOverlayState } from './mutable-overlay-state.js';
import { createPropertySetOverlay, deletePropertySetOverlay, readPropertiesForEntity, readPropertyMutation, readPropertyValue, removePropertyOverlay, writePropertyOverlay, type OverlayPropertySet } from './property-overlay-ops.js';
import { createQuantitySetOverlay, deleteQuantityOverlay, deleteQuantitySetOverlayOp, readQuantitiesForEntity, removeQuantityMutationOverlay, settlePendingQuantityUnits, writeQuantityOverlay } from './quantity-overlay-ops.js';
import { currentSetJournal } from './current-set-journal.js';
import { namedSetValue, withSetNameChange } from './set-rename-edits.js';
import { clearAllOverlayState, computeCreatedExpressIdBounds, deleteEntityOverlay,
  hasEntityOverlayChanges, readAttributeMutationsByEntity, readAttributeMutationsForEntity,
  restoreEntityRecord, writeEntityTypeOverlay, writePositionalAttributeOverlay } from './entity-overlay-ops.js';
import { attributeLayout, holdsOtherSpelling, removePositionalAttributeOverlay, writeAttributeOverlay } from './attribute-overlay-ops.js';
import { ownListValues, ownPropertyRow, snapshotAttributeValue } from './snapshot-attribute-value.js';
import { draftExpressIdLimit, giveExpressId, type DraftPurpose } from './express-id-watermark.js';
import type { RecordedUnit } from './quantity-unit-size.js';
import { isUnlistedProperty, isUnlistedQuantity } from './unlisted-rows.js';

export type { AttributeExtractor } from './effective-changes.js';
export type { NamedPropertyExtractor, PropertyExtractor, QuantityExtractor, QuantityBaseRevision } from './base-property-sets.js';
export class MutablePropertyView extends MutableOverlayState {
  trackEntityChanges(): EntityChangeTracker { return trackEntityChanges(this); }
  private onDemandExtractor: PropertyExtractor | null = null; /** The same one, if it reads by name. */ private namedExtractor: NamedPropertyExtractor | null = null;
  private quantityExtractor: QuantityExtractor | null = null;
  private quantityBaseRevisions: ((view: MutablePropertyView) => Iterable<QuantityBaseRevision>) | null = null;
  /** Bind external reader settings to an async export's private copy before its first read. */
  onExportSnapshot?: (snapshot: MutablePropertyView) => void;
  private attributeExtractor: AttributeExtractor | null = null;
  private attributeSource: MutationStoreShape | undefined;
  private predefinedSetNames: PredefinedSetLookup | undefined;
  private readonly detaches = new EffectiveDetaches(); /** See `settledForFile`. */ private finalMasks = false;
  protected override hasGlobalId(id: number): boolean { return this.createdHasGlobalId(id) ?? Boolean(this.attributeExtractor?.(id, 'GlobalId')); }
  constructor(private readonly baseTable: PropertyTable | null, private readonly modelId: string) {
    super();
    registerCooperativeOverlay(this, {
      modelId,
      transact: (edit, record) => runSparseAtomic(this, edit, record),
      capture: () => this.overlayState(),
      hasGlobalId: id => this.hasGlobalId(id),
      attributeLayout: (id, type) => attributeLayout(this.attributeSource, id, type),
      rebuild: snapshot => {
        const draft = this.detachedReadView(snapshot);
        validateRestoredCreatedSets(draft.overlayContext());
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
  }
  /** Copy the effective overlay and its read configuration for inspection of this revision. */
  snapshotForInspection(): MutablePropertyView { return this.detachedReadView(this.copyOverlayState()); } /** File writers keep their own view (possibly partial) unless a later attachment needs a settled copy (#15377, #13362). `read` gives the file's sets to a view without a reader. */ settledForFile(read?: (entityId: number) => PropertySet[]): MutablePropertyView | undefined { return settleLaterSets(this.overlayContext(), read, () => { const view = this.snapshotForInspection(); view.finalMasks = true; return { view, ctx: view.overlayContext() }; }); }
  private detachedReadView(state: ReturnType<MutableOverlayState['copyOverlayState']>): MutablePropertyView {
    const snapshot = new MutablePropertyView(this.baseTable, this.modelId);
    snapshot.onDemandExtractor = this.onDemandExtractor; snapshot.namedExtractor = this.namedExtractor;
    snapshot.quantityExtractor = this.quantityExtractor;
    snapshot.quantityBaseRevisions = this.quantityBaseRevisions;
    snapshot.onExportSnapshot = this.onExportSnapshot;
    snapshot.attributeExtractor = this.attributeExtractor;
    snapshot.attributeSource = this.attributeSource;
    snapshot.predefinedSetNames = this.predefinedSetNames; snapshot.finalMasks = this.finalMasks;
    snapshot.restoreOverlayState(state, this);
    return snapshot;
  }
  /** Stage synchronous overlay edits and publish them together (#4243). A `trial` has to end by throwing. */
  runAtomic<T>(edit: (draft: MutablePropertyView) => T, purpose: DraftPurpose = 'edit'): T { return runSparseAtomic(this, edit, false, purpose).result; }
  /** Prepare an overlay publication without changing live IFC state (#4243). For most callers it is a `trial`. */
  prepareAtomic<T>(edit: (draft: MutablePropertyView) => T, purpose: DraftPurpose = 'trial'): { result: T; validate(): void; commit(): void; rollback(): void } {
    const original = this.copyOverlayState(), restoresBefore = overlayRestoreCount(this);
    const draft = this.snapshotForInspection();
    draft.configureExpressIdAllocator(() => this.expressIdFloor(), undefined, draftExpressIdLimit(this.expressIdLimit, purpose));
    const result = edit(draft);
    assertSynchronousEdit(result);
    const restored = overlayRestoreCount(draft);
    const prepared = draft.copyOverlayState(), publication = draft.copyOverlayState();
    let committed = false, rolledBack = false, restoresAfter = restoresBefore;
    const validate = () => {
      if (rolledBack) throw new Error('The prepared IFC transaction was rolled back.');
      if (!committed && (!this.matchesOverlayState(original) || overlayRestoreCount(this) !== restoresBefore)) throw new Error('The IFC overlay changed during a prepared transaction.');
    };
    validate();
    return {
      result,
      validate,
      commit: () => {
        if (rolledBack) throw new Error('The prepared IFC transaction was rolled back.');
        if (committed) return;
        validate();
        countOverlayRestores(this, restored);
        restoresAfter = overlayRestoreCount(this);
        this.restoreOverlayState(publication);
        committed = true;
      },
      rollback: () => {
        if (!committed || rolledBack) return;
        if (!this.matchesOverlayState(prepared) || overlayRestoreCount(this) !== restoresAfter) throw new Error('The IFC overlay changed after the prepared transaction committed.');
        returnToOverlayRestoreCount(this, restoresBefore);
        this.restoreOverlayState(original);
        rolledBack = true;
      },
    };
  }
  peekNextExpressId(): number { return this.nextAllocatedId + 1; }
  setPredefinedSetNames(lookup: PredefinedSetLookup | null): void { this.predefinedSetNames = lookup ?? undefined; }
  /** With `readsByName`, the extractor also gets the test that `getForEntity` was called with. */ setOnDemandExtractor(extractor: NamedPropertyExtractor, options: { readsByName: true }): void; setOnDemandExtractor(extractor: PropertyExtractor): void;
  setOnDemandExtractor(extractor: NamedPropertyExtractor, options?: { readsByName: true }): void { this.onDemandExtractor = extractor; this.namedExtractor = options?.readsByName ? extractor : null; }
  setQuantityExtractor(extractor: QuantityExtractor): void { settlePendingQuantityUnits(this.overlayContext(), this.mutationHistory, id => this.getBaseQuantitiesForEntity(id, extractor)); this.quantityExtractor = extractor; }
  setQuantityBaseRevisions(provider: ((view: MutablePropertyView) => Iterable<QuantityBaseRevision>) | null): void { this.quantityBaseRevisions = provider; }
  getQuantityBaseRevisions(): Iterable<QuantityBaseRevision> { return this.quantityBaseRevisions?.(this) ?? []; }
  hasPropertyBase(): boolean { return this.onDemandExtractor !== null || (this.baseTable !== null && this.baseTable.count !== 0); } // The parser leaves its table empty and reads on demand.
  hasQuantityBase(): boolean { return this.quantityExtractor !== null; }
  /** Refuse edits made without a reader when the file's sets show they cannot be exported faithfully (#14977). */
  refuseBlindEdits(entityId: number, base?: readonly PropertySet[] | (() => readonly PropertySet[]),
    predefined?: Iterable<string> | (() => Iterable<string>)): void {
    refuseBlindEdits(this.overlayState(), entityId, base ?? (() => this.sourcePropertySets(entityId)),
      predefined ?? (() => predefinedNames(this.predefinedSetNames?.(this.resolveBaseEntityId(entityId), entityId, this)) ?? []));
  }
  setAttributeExtractor(extractor: AttributeExtractor): void { this.attributeExtractor = extractor; }
  getBasePropertiesForEntity(entityId: number): PropertySet[] { return this.baseSets(entityId); }
  /** Telling a detached set from the others takes all of them. */ private baseSets(entityId: number, asked?: (setName: string) => boolean): PropertySet[] { return attached(this.detachedSets, entityId, 'property', this.sourcePropertySets(entityId, this, this.detachedSets.has(entityId) ? undefined : asked), () => this.listedSets(entityId, true)); }
  private sourcePropertySets(entityId: number, view: MutablePropertyView = this, asked?: (setName: string) => boolean): PropertySet[] {
    const baseId = this.resolveBaseEntityId(entityId);
    return this.onDemandExtractor ? normalizeExtractedSets(asked && this.namedExtractor ? this.namedExtractor(baseId, view, entityId, { asked }) : this.onDemandExtractor(baseId, view, entityId)) : this.baseTable?.getForEntity(baseId) ?? [];
  }
  /** The detached sets without those that a selector names but cannot hide (#14736). */
  private effectiveDetaches(only?: number): DetachedSets {
    return this.detaches.read(this.detachedSets, [this.getMutationRevision(), this.onDemandExtractor, this.predefinedSetNames],
      (id, inFile) => this.listedSets(id, inFile), record => this.typeMutations.has(record) && !this.isDeleted(record), only);
  }
  /** The sets of an element, each predefined one with its record number if the lookup gives it. */ private listedSets(id: number, inFile: boolean): ListedSets {
    const view = inFile ? new MutablePropertyView(this.baseTable, this.modelId) : this;
    return withPredefined(this.sourcePropertySets(id, view), this.predefinedSetNames?.(this.resolveBaseEntityId(id), id, view));
  }
  /** The element's sets, edits applied. With `options.asked`, only those whose name it accepts; the others need not be decoded. */ getForEntity(entityId: number, baseProvider?: (baseId: number) => PropertySet[], options?: { asked?: (setName: string) => boolean }): OverlayPropertySet[] { return ownListValues(readPropertiesForEntity(this.overlayContext(), entityId, baseProvider, false, options?.asked)); }
  getPropertyValue(entityId: number, psetName: string, propName: string): PropertyValue | null { return isUnlistedProperty({ propertyMutations: this.propertyMutations, newPsets: this.newPsets }, () => this.overlayContext(), entityId, psetName, propName, this.hasPropertyBase()) ? null : snapshotAttributeValue(readPropertyValue(this.overlayContext(), entityId, psetName, propName) ?? null); }
  /** Check an effective rename source, including empty sets and null-valued members. */
  propertyPathStatus(entityId: number, path: PropertyPath): 'present' | 'missing-property-set' | 'missing-property' { return resolvePropertyPath(this.overlayContext(), entityId, path).status; }
  /** Rename sets or rename/move members on all selected owners as one undo operation. */
  renameProperty(entityIds: Iterable<number>, from: PropertyPath, to: PropertyPath): void { renamePropertyOnOwners(this, entityIds, from, to, draft => draft.overlayContext()); }
  private readonly replaying: Replaying = { id: null, revision: () => this.getMutationRevision(),
    hasPropertyBase: () => this.hasPropertyBase(), attributeLayout: id => this.getAttributeSlotNames(id) };
  /** Undo or redo one record with the unrecorded writes of `write`: this record is marked, without comparing values (#14640).
   * Naming another record inside `write` throws. When `write` writes nothing or throws, nothing is marked; what it
   * wrote before it threw stays, so a host that can fail halfway runs this inside `runAtomic`. */
  replayRecord<T>(record: Mutation, direction: 'undo' | 'redo', write: (known?: boolean) => T): T { return replayRecorded(() => this.mutationHistory, () => this.overlayContext(), record, direction, write, this.replaying); }
  /** Every edit passes here: one that is not recorded may undo or redo a recorded one (#14640). */
  private write<T>(unrecorded: boolean, entityId: number, scope: JournalScope, edit: () => T, special?: 'forgets' | 'explicit-retype'): T { return unrecorded && this.replaying.id === null ? writeUnrecorded(() => this.overlayContext(), entityId, scope, edit, special) : edit(); }
  override restoreSetOverlay(snapshot: SetOverlaySnapshot): void { restoreSetRecorded(() => this.mutationHistory, () => this.overlayContext(), snapshot, () => super.restoreSetOverlay(snapshot), this.replaying); }
  setProperty(entityId: number, psetName: string, propName: string, value: PropertyValue,
    valueType: PropertyValueType = PropertyValueType.String, unit?: string | null, skipHistory: boolean = false, dataType?: string,
  ): Mutation {
    return this.write(skipHistory, entityId, ['property', psetName, propName], () => recordIfRenamed(this, entityId, psetName, propName, skipHistory,
      view => writePropertyOverlay(view.overlayContext(), entityId, psetName, propName, snapshotAttributeValue(value), valueType, unit, skipHistory, dataType)));
  }
  deleteProperty(entityId: number, psetName: string, propName: string, skipHistory: boolean = false): Mutation | null {
    const deletion = this.write(skipHistory, entityId, ['property', psetName, propName], () => recordIfRenamed(this, entityId, psetName, propName, skipHistory,
      view => removePropertyOverlay(view.overlayContext(), entityId, psetName, propName, skipHistory)));
    const redo = this.replaying.redoDelete;
    if (redo && redo.entityId === entityId && redo.psetName === psetName && redo.propName === propName) { const ctx = this.overlayContext(); if (!markDeleted(ctx, redo)) markLaterDeletion(ctx, redo); }
    if (skipHistory && this.replaying.id === null && !this.hasPropertyBase()) keepDeletion(this.mutationHistory, () => this.overlayContext(), { entityId, psetName, propName });
    return deletion;
  }
  /** A reset normally reveals the file (#14668). Record removal of a member the set creation or rename replays (#15349), unless `skipHistory`. */
  removePropertyMutation(entityId: number, psetName: string, propName: string, skipHistory = false): void {
    const row = this.getPropertyMutation(entityId, psetName, propName);
    if (!skipHistory && this.replaying.id === null && row?.operation === 'SET' && createdWithMember(withLaterSets(this.overlayContext(), entityId, psetName), entityId, psetName, propName, row.renameDestination)) {
      this.deleteProperty(entityId, psetName, propName);
    } else if (row) this.write(true, entityId, ['property', psetName, propName], () => forgetPropertyRow({ newPsets: this.newPsets, hasPropertyBase: () => this.hasPropertyBase(), deletePropertyMutation: (id, key) => { if (this.isPropertySetDeleted(id, psetName)) withLaterSets(this.overlayContext(), id, psetName).deletePropertyMutation(id, key); else this.deletePropertyMutation(id, key); } }, entityId, psetName, propName, row.operation === 'SET'));
  }
  /** Undo or redo one record that keeps its rows, not recorded (#14640). */
  restoreRenamedRow(mutation: Mutation, side: 'before' | 'after'): void { this.write(true, mutation.entityId, ['property', mutation.psetName ?? '', mutation.propName], () => restorePropertyRow(this.overlayContext(), mutation, side)); }
  replayFileUnitProperty(mutation: Mutation, skipHistory = false): boolean {
    validatePropertyUnitMarks(mutation);
    const { entityId, psetName, propName } = mutation;
    if (!psetName || !propName || !hasRenamedSource(readPropertyMutation(this.propertyMutations, entityId, psetName, propName), this.mutationHistory, mutation)) return false;
    const replay = (view: MutablePropertyView) => replayFileUnitPropertyOverlay(view.overlayContext(), view.mutationHistory, mutation, skipHistory);
    return this.write(skipHistory, entityId, ['property', psetName, propName], () => skipHistory ? replay(this) : recordCompoundMutation(this, replay));
  }
  createPropertySet(entityId: number, psetName: string,
    properties: Array<{ name: string; value: PropertyValue; type?: PropertyValueType; unit?: string; dataType?: string }>, besidePredefined = false,
  ): Mutation { return createPropertySetOverlay(this.overlayContext(), entityId, psetName, properties.map(row => ({ ...row, value: snapshotAttributeValue(row.value) })), undefined, besidePredefined); }
  deletePropertySet(entityId: number, psetName: string, options?: PropertySetDeletion): Mutation {
    return deletesByName(options) ? deletePropertySetOverlay(this.overlayContext(), entityId, psetName, options?.besidePredefined)
      : detachSet(this.overlayContext(), entityId, 'property', psetName, options?.globalId);
  }
  private getBaseQuantitiesForEntity(entityId: number, extractor = this.quantityExtractor): QuantitySet[] {
    return attached(this.detachedSets, entityId, 'quantity', this.sourceQuantitySets(entityId, this, extractor), () => this.sourceQuantitySets(entityId, new MutablePropertyView(this.baseTable, this.modelId), extractor));
  }
  private sourceQuantitySets(id: number, view: MutablePropertyView = this, extractor = this.quantityExtractor): QuantitySet[] { return extractor?.(this.resolveBaseEntityId(id), view, id) ?? []; }
  getQuantitiesForEntity(entityId: number, baseProvider?: (baseId: number) => QuantitySet[], includeEmptyInstances = false): QuantitySet[] {
    return readQuantitiesForEntity(this.overlayContext(), entityId, baseProvider, includeEmptyInstances);
  }
  createQuantitySet(entityId: number, qsetName: string, quantities: Array<{ name: string; value: number; quantityType: QuantityType; unit?: string }>): Mutation {
    return createQuantitySetOverlay(this.overlayContext(), entityId, qsetName, quantities);
  }
  setQuantity(entityId: number, qsetName: string, quantName: string, value: number, qType: QuantityType = QuantityType.Count, unit?: string | null, skipHistory: boolean = false): Mutation {
    return this.write(skipHistory, entityId, ['quantity', qsetName, quantName], () => writeQuantityOverlay(this.overlayContext(), entityId, qsetName, quantName, value, qType, unit, skipHistory));
  }
  /** Set a value in the unit the file states, whatever an edit named or removed. `unit.symbol` is that unit's: `null` if it cannot be read, `undefined` if this kind does not use it. In a file with another unit there, the symbol is written; `null`, or a symbol that would not have the size `unit.siScale`, throws (#14755). */
  setQuantityInFileUnit(entityId: number, qsetName: string, quantName: string, value: number, qType: QuantityType, unit: RecordedUnit, skipHistory: boolean = false): Mutation { return this.write(skipHistory, entityId, ['quantity', qsetName, quantName], () => writeQuantityOverlay(this.overlayContext(), entityId, qsetName, quantName, value, qType, unit, skipHistory)); }
  deleteQuantity(entityId: number, qsetName: string, quantName: string, skipHistory: boolean = false, markDeleted = false): Mutation | null { return this.write(skipHistory, entityId, ['quantity', qsetName, quantName], () => deleteQuantityOverlay(this.overlayContext(), entityId, qsetName, quantName, skipHistory, markDeleted)); }
  deleteQuantitySet(entityId: number, qsetName: string, options?: { globalId?: string }): Mutation {
    return options === undefined ? deleteQuantitySetOverlayOp(this.overlayContext(), entityId, qsetName)
      : detachSet(this.overlayContext(), entityId, 'quantity', qsetName, options.globalId);
  }
  removeQuantityMutation(entityId: number, qsetName: string, quantName?: string): void { this.write(true, entityId, ['quantity', qsetName, quantName], () => removeQuantityMutationOverlay(this.overlayContext(), entityId, qsetName, quantName), quantName ? undefined : 'forgets'); }
  /** Bind the source schema and entity index before editing attributes by both name and slot. */
  setAttributeSource(store: MutationStoreShape): void { this.attributeSource = store; }
  /** EXPRESS attribute names in argument order for the entity’s current class. */
  getAttributeSlotNames(id: number): readonly string[] | undefined { return attributeLayout(this.attributeSource, id, this.typeMutations.get(id)?.newType ?? this.getNewEntityType(id)); }
  setAttribute(entityId: number, attrName: string, value: string, oldValue?: string, skipHistory: boolean = false): Mutation {
    const index = this.positionalAttrMutations.has(entityId) ? this.getAttributeSlotNames(entityId)?.indexOf(attrName) ?? -1 : -1;
    return this.write(skipHistory, entityId, ['attribute', attrName], () => batchOverlayChanges(this, () => withSetNameChange(this, this.overlayState(), () => this.overlayContext(), entityId, attrName === 'Name', skipHistory || this.replaying.id !== null, namedSetValue(value), () => writeAttributeOverlay(this.overlayContext(), entityId, attrName, value, oldValue, skipHistory, index < 0 ? undefined : index, this.replaying.undo))));
  }
  setPositionalAttribute(entityId: number, index: number, value: IfcAttributeValue, skipHistory: boolean = false): Mutation {
    const name = this.attributeKeysByEntity.has(entityId) || this.typeMutations.get(entityId)?.predefinedType ? this.getAttributeSlotNames(entityId)?.[index] : undefined;
    return this.write(skipHistory, entityId, ['attribute', `@${index}`], () => batchOverlayChanges(this, () => withSetNameChange(this, this.overlayState(), () => this.overlayContext(), entityId, index === 2, skipHistory || this.replaying.id !== null, typeof value === 'string' ? value : '', () => writePositionalAttributeOverlay(this.overlayContext(), entityId, index, value, skipHistory, name))));
  }
  getPositionalMutationsForEntity(entityId: number): Map<number, IfcAttributeValue> | null { return this.positionalAttrMutations.get(entityId) ?? null; }
  removePositionalMutation(entityId: number, index: number): void { if (!holdsOtherSpelling(this.overlayContext(), entityId, index, this.getAttributeSlotNames(entityId))) this.write(true, entityId, ['attribute', `@${index}`], () => withSetNameChange(this, this.overlayState(), () => this.overlayContext(), entityId, index === 2, true, undefined, () => removePositionalAttributeOverlay(this.overlayContext(), entityId, index))); }
  setEntityType(entityId: number, newType: string, predefinedType?: string | null, oldType?: string, skipHistory: boolean = false): Mutation {
    return this.write(skipHistory, entityId, ['type', ''], () => writeEntityTypeOverlay(this.overlayContext(), entityId, newType, predefinedType, oldType, skipHistory), predefinedType ? 'explicit-retype' : undefined);
  }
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
  /** Include earlier list candidates only when a writer must resolve a refused override. */
  getAttributeMutationsForEntity(entityId: number, includeEarlier = false) { return readAttributeMutationsForEntity(this.overlayState(), entityId, includeEarlier); }
  getAttributeMutationsByEntity(): Map<number, Map<string, string>> { return readAttributeMutationsByEntity(this.overlayState()); }
  removeAttributeMutation(entityId: number, attrName: string): void { if (attrName !== 'PredefinedType' || !holdsOtherSpelling(this.overlayContext(), entityId, undefined, this.getAttributeSlotNames(entityId))) this.write(true, entityId, ['attribute', attrName], () => withSetNameChange(this, this.overlayState(), () => this.overlayContext(), entityId, attrName === 'Name', true, undefined, () => this.deleteAttributeMutation(entityId, attributeKey(entityId, attrName)))); }
  getMutations(since = 0): Mutation[] { return liveJournal(this.mutationHistory.slice(since), this.detachedSets); }
  /** Read edits by current set name for export and metadata, never for replay. */
  getMutationsForCurrentSets(id?: number): Mutation[] { return currentSetJournal(this.overlayState(), id === undefined ? this.getMutations() : this.getMutationsForEntity(id), id); }
  getMutationCount(): number { return this.mutationHistory.length; }
  getMutationsForEntity(entityId: number): Mutation[] { return liveJournal(historyForEntity(this.mutationHistory, entityId), this.detachedSets); }
  /** The edit of a property, if the list shows it. Without a reader, and while a record is replayed, the row as stored: an export with the file's own sets needs it (#14735). */ getPropertyMutation(entityId: number, psetName: string, propName: string, options?: { includeReplaced?: boolean }): Readonly<PropertyMutation> | undefined { const row = !options?.includeReplaced && this.replaying.id === null && this.hasPropertyBase() && isUnlistedProperty({ propertyMutations: this.propertyMutations, newPsets: this.newPsets }, () => this.overlayContext(), entityId, psetName, propName, true) ? undefined : readPropertyMutation(this.propertyMutations, entityId, psetName, propName); return row && (options?.includeReplaced || this.replaying.id !== null || withoutCoveredRows([[propName, row]], () => this.overlayContext(), entityId, psetName).length) ? ownPropertyRow(row) : undefined; } override getPropertyMutationsForSet(entityId: number, psetName: string): ReturnType<MutableOverlayState['getPropertyMutationsForSet']> { return withoutCoveredRows(super.getPropertyMutationsForSet(entityId, psetName), () => this.overlayContext(), entityId, psetName); }
  /** The edit of a quantity, if the list shows it. A caller that reads the sets of the file itself asks with `includeReplaced`: a view without a reader cannot tell that the file has a set created again (#14735). */ override getQuantityMutation(entityId: number, qsetName: string, quantityName: string, options?: { includeReplaced?: boolean }): ReturnType<MutableOverlayState['getQuantityMutation']> { return !options?.includeReplaced && isUnlistedQuantity({ quantityMutations: this.quantityMutations, newQsets: this.newQsets }, () => this.overlayContext(), entityId, qsetName, quantityName, this.quantityExtractor !== null) ? undefined : super.getQuantityMutation(entityId, qsetName, quantityName); }
  hasChanges(entityId?: number): boolean {
    return entityId === undefined ? this.hasPendingChanges() : hasEntityOverlayChanges({ ...this.overlayContext(), detachedSets: this.effectiveDetaches(entityId) }, entityId);
  }
  hasPendingChanges(): boolean { return writeGroupsWithoutDetaches(this.overlayState()) > 0 || this.effectiveDetaches().size > 0; }
  getPendingWriteGroupCount(): number { return writeGroupsWithoutDetaches(this.overlayState()) + this.effectiveDetaches().size; }
  getModifiedEntityCount(): number { return new Set(this.getEffectiveChanges().map(change => change.entityId)).size; }
  getEditedEntityIds(): Set<number> { return editedIds(this.overlayState()); }
  getEffectiveChanges(entityId?: number): EffectiveChange[] {
    const state = { ...this.overlayState(), detachedSets: this.effectiveDetaches(entityId) };
    return collectEffectiveChanges(entityId === undefined ? state : changesForEntity(state, entityId, this.attributeKeysByEntity.get(entityId) ?? []), {
      attributeExtractor: this.attributeExtractor, hasPropertyBase: () => this.hasPropertyBase(), hasQuantityBase: () => this.quantityExtractor !== null,
      resolveBaseEntityId: id => this.resolveBaseEntityId(id), laterSets: (id, base) => base.some(set => this.isPropertySetDeleted(id, set.name)) ? withLaterSets(this.overlayContext(), id, undefined, base) : undefined,
      getBasePropertiesForEntity: id => this.getBasePropertiesForEntity(id),
      getBaseQuantitiesForEntity: id => this.getBaseQuantitiesForEntity(id),
    });
  }
  clear(): void { clearAllOverlayState(this.overlayContext()); }
  applyMutations(mutations: Mutation[]): void {
    this.runAtomic(draft => {
      draft.replaying.id = ''; // Restore recorded edits without undo inference.
      const localDeletion = (row: Mutation) => retainedDeletion(draft.mutationHistory, row, draft.modelId);
      replayOverlayMutations(draft, () => draft.overlayContext(), mutations,
        (row, set, name, retain) => draft.replayQuantityDeletion(retain ? localDeletion(row) : row, set, name, retain),
        row => { if (markDeleted(draft.overlayContext(), row) || markLaterDeletion(draft.overlayContext(), row)) draft.mutationHistory.push(localDeletion(row)); },
      );
    });
  }
  exportMutations(): string {
    return JSON.stringify({ modelId: this.modelId, mutations: journalToExport(this.getMutations(), this.overlayContext()), exportedAt: Date.now() }, encodeNonFiniteNumbers, 2);
  }
  importMutations(json: string): void {
    const data = JSON.parse(json, decodeNonFiniteNumbers);
    if (data.mutations && Array.isArray(data.mutations)) this.applyMutations(data.mutations);
  }
  private refusePredefinedSet(entityId: number, psetName: string, action: string, propName?: string, preferOrdinary = false, preloadedBaseSets?: PropertySet[]): void {
    const baseSets = preloadedBaseSets ?? (this.getBasePropertiesForEntity === readBaseSets ? this.baseSets(entityId, name => name === psetName) : this.getBasePropertiesForEntity(entityId));
    refuseDerivedParameterValues(psetName, action, baseSets);
    refusePredefinedEdit({ entityId, psetName, action, propName, preferOrdinary }, baseSets,
      predefinedNames(this.predefinedSetNames?.(this.resolveBaseEntityId(entityId), entityId, this)), () => this.getForEntity(entityId, () => baseSets), { newPsets: this.newPsets, deletedPsets: this.deletedPsets });
  }
  private overlayContext(): Pick<DetachContext, 'sourcePropertySets' | 'sourceQuantitySets'> & Overlay {
    return {
      ...this.overlayState(),
      modelId: this.modelId, finalMasks: this.finalMasks, attributeSource: this.attributeSource, attributeLayout: (id: number, type?: string | null) => attributeLayout(this.attributeSource, id, (type === undefined ? this.typeMutations.get(id)?.newType : type) ?? this.getNewEntityType(id)),
      resolveBaseEntityId: id => this.resolveBaseEntityId(id),
      getBasePropertiesForEntity: (id, asked) => asked && this.getBasePropertiesForEntity === readBaseSets ? this.baseSets(id, asked) : this.getBasePropertiesForEntity(id),
      getBaseQuantitiesForEntity: id => this.getBaseQuantitiesForEntity(id),
      sourceQuantitySets: id => this.sourceQuantitySets(id), hasPropertyBase: () => this.hasPropertyBase(), hasQuantityBase: () => this.quantityExtractor !== null, markBlindEntity: id => { this.blindPropertyEntities.add(id); },
      refuseParameterValues: (id, name, action) => refuseDerivedParameterValues(name, action,
        name === PARAMETER_VALUES_SET ? this.getBasePropertiesForEntity(id) : []),
      sourcePropertySets: id => this.sourcePropertySets(id), listedInFile: id => this.listedSets(id, true),
      originalPropertySets: id => this.sourcePropertySets(id, new MutablePropertyView(this.baseTable, this.modelId)),
      originalQuantitySets: id => this.sourceQuantitySets(id, new MutablePropertyView(this.baseTable, this.modelId)),
      refusePredefinedSet: (id, p, a, prop, pref, base) => this.refusePredefinedSet(id, p, a, prop, pref, base),
      setPropertyMutation: (id, k, m, t?: readonly [string, string]) => this.setPropertyMutation(id, k, m, t),
      deletePropertyMutation: (id, k) => this.deletePropertyMutation(id, k),
      setQuantityMutation: (id, k, m, t?: readonly [string, string]) => this.setQuantityMutation(id, k, m, t),
      deleteQuantityMutation: (id, k) => this.deleteQuantityMutation(id, k),
      setAttributeMutation: (id, k, m) => this.setAttributeMutation(id, k, m), deleteAttributeMutation: (id, k) => this.deleteAttributeMutation(id, k),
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
/** A subclass or host can put its own reader in this place, which does not know a name test. */ const readBaseSets = MutablePropertyView.prototype.getBasePropertiesForEntity;
