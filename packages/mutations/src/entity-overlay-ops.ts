/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Positional edits, IFC retyping, change detection, restoring deleted creations,
 * and clearing the overlay for MutablePropertyView. */

import { copyOrder } from './list-edit-order.js';
import { beforeChoice, clearClassChoice, recordClass, supersededSlot } from './predefined-type.js';
import type { DetachedSets } from './detached-sets.js';
import { restoreStashedDeletedSetRecords, stashDeletedSetRecords, type DeletedSetRecords } from './deleted-set-records.js';
import type { PropertySet, QuantitySet } from '@ifc-lite/data';
import { readEntitySnapshot } from './entity-read-barrier.js';
import { bumpHistoryRewrites, entityHistoryAnchors, historyRewriteCount, purgeEntityHistory, restoreEntityHistory } from './indexed-mutation-history.js';
import type { ForgottenEntityOverlay } from './mutable-overlay-state.js';
import type { NewEntityMap } from './new-entity-map.js';
import type { ShapelessEdit } from './overlay-revisions.js';
import { snapshotAttributeValue } from './snapshot-attribute-value.js';
import {
  attributeKey, generateMutationId, type AttributeMutation, type EntityTypeMutation, type IfcAttributeValue,
  type Mutation, type NewEntity, type PropertyMutation, type PropertyValue, type QuantityMutation,
} from './types.js';

export interface EntityOverlayStateRefs {
  modelId: string;
  propertyTargets: Map<string, readonly [string, string]>;
  quantityTargets: Map<string, readonly [string, string]>;
  propertyMutations: Map<string, PropertyMutation>;
  quantityMutations: Map<string, QuantityMutation>;
  propertyKeysByEntity: Map<number, Set<string>>;
  quantityKeysByEntity: Map<number, Set<string>>;
  attributeKeysByEntity: Map<number, Set<string>>;
  detachedSets: DetachedSets;
  deletedPsets: Set<string>; deletedPsetRecords?: DeletedSetRecords;
  blindPropertyEntities: Set<number>;
  deletedQsets: Set<string>; deletedQsetRecords?: DeletedSetRecords;
  newPsets: Map<number, Map<string, PropertySet>>;
  newQsets: Map<number, Map<string, QuantitySet>>;
  attributeMutations: Map<string, AttributeMutation>;
  positionalAttrMutations: Map<number, Map<number, IfcAttributeValue>>;
  typeMutations: Map<number, EntityTypeMutation>;
  newEntities: NewEntityMap;
  creationPositions: Map<number, number>;
  overriddenEntities: NewEntityMap;
  overriddenSourceIds: Set<number>;
  tombstones: Set<number>;
  forgottenCreatedEntities: Set<number>;
  forgottenEntityOverlay: Map<number, ForgottenEntityOverlay>;
  entityAliases: Map<number, number>;
  priorSetNames: Map<number, Set<string>>;
  nextAllocatedId: number;
  mutationHistory: Mutation[];
  setPropertyMutation: (entityId: number, key: string, mutation: PropertyMutation) => void;
  deletePropertyMutation: (entityId: number, key: string) => void;
  setQuantityMutation: (entityId: number, key: string, mutation: QuantityMutation) => void;
  deleteQuantityMutation: (entityId: number, key: string) => void;
  setAttributeMutation: (entityId: number, key: string, mutation: AttributeMutation) => void;
  deleteAttributeMutation: (entityId: number, key: string) => void;
  markOverlayChanged: (entityId?: number, shapeless?: ShapelessEdit) => void;
  markAttributeChanged: (entityId: number, attribute: string | number) => void;
  indexAttributeOverride: (entityId: number) => void;
  replaceHistory: (next: Mutation[]) => void;
  resetExpressIdAllocator: () => void;
  /** Use up one express id as a place after every record the overlay ever had. */
  allocateCreationPosition: () => number;
}

/** Set a positional STEP argument override on an entity by zero-based index. */
export function writePositionalAttributeOverlay(
  ctx: EntityOverlayStateRefs,
  entityId: number,
  index: number,
  value: IfcAttributeValue,
  skipHistory: boolean, name?: string,
): Mutation {
  if (!Number.isInteger(index) || index < 0) {
    throw new Error(`setPositionalAttribute: index must be a non-negative integer, got ${index}`);
  }
  const displaced = name === undefined ? undefined : ctx.attributeMutations.get(attributeKey(entityId, name));
  if (name !== undefined && displaced) ctx.deleteAttributeMutation(entityId, attributeKey(entityId, name));
  const before = name === 'PredefinedType' && ctx.typeMutations.get(entityId)?.predefinedType ? beforeChoice(ctx, entityId) : undefined;
  if (before) clearClassChoice(ctx, entityId);
  const entityMap = ctx.positionalAttrMutations.get(entityId) ?? new Map();
  ctx.positionalAttrMutations.set(entityId, entityMap);
  const stored = snapshotAttributeValue(value);
  const oldValue = entityMap.has(index) ? entityMap.get(index)! : null;
  const wasCleared = oldValue === null && entityMap.has(index);
  entityMap.set(index, stored);
  ctx.indexAttributeOverride(entityId);
  ctx.markAttributeChanged(entityId, index);

  const id = generateMutationId();
  const timestamp = Date.now();
  // Each caller gets its own snapshots so the returned mutation and the journal entry never alias.
  const record = (): Mutation => ({
    id, type: 'UPDATE_POSITIONAL_ATTRIBUTE', timestamp,
    modelId: ctx.modelId, entityId, attributeName: `@${index}`,
    oldValue: snapshotAttributeValue(oldValue) as PropertyValue,
    newValue: snapshotAttributeValue(stored) as PropertyValue,
    ...(wasCleared ? { oldValueCleared: true as const } : {}),
    ...copyOrder(displaced),
    ...(before && { predefinedBefore: snapshotAttributeValue(before) }),
    ...(name !== undefined && displaced ? { displacedAttribute: {
      name, value: snapshotAttributeValue(displaced.value),
      ...(displaced.oldValue !== undefined ? { oldValue: displaced.oldValue } : {}),
    } } : {}),
  });
  if (!skipHistory) ctx.mutationHistory.push(record());
  return record();
}

/** Validate and record an in-place IFC class retype mutation for an entity. */
export function writeEntityTypeOverlay(
  ctx: EntityOverlayStateRefs & { attributeLayout?: (id: number, type?: string | null) => readonly string[] | undefined },
  entityId: number,
  newType: string,
  predefinedType: string | null | undefined,
  oldType: string | undefined,
  skipHistory: boolean,
  positionalSlot?: number,
): Mutation {
  if (!newType || typeof newType !== 'string') {
    throw new Error('setEntityType: newType is required');
  }
  const trimmed = newType.trim();
  if (trimmed.length === 0) {
    throw new Error('setEntityType: newType cannot be empty');
  }
  if (!/^[Ii][Ff][Cc][A-Za-z][A-Za-z0-9_]*$/.test(trimmed)) {
    throw new Error(
      `setEntityType: "${newType}" is not a recognizable IFC entity name (expected e.g. "IfcColumn")`,
    );
  }

  // Only an absent or zero-length string omits the choice. Whitespace is an
  // explicit clear after enum normalization and displaces a bound edit (#15380).
  const choice = predefinedType || null;
  const slot = positionalSlot ?? (ctx.positionalAttrMutations.has(entityId)
    ? supersededSlot(ctx.attributeLayout?.(entityId), choice ? null : ctx.attributeLayout?.(entityId, trimmed)) : undefined);
  const mutation = recordClass(ctx, entityId, trimmed, choice, oldType, skipHistory, slot);
  // The caller may edit the result, including the nested undo state (#15380, #15403).
  return skipHistory ? mutation : snapshotAttributeValue(mutation);
}

/** Stash and purge all live overlay entries for a created-then-deleted entity. */
function stashAndPurgeEntityOverlay(ctx: EntityOverlayStateRefs, expressId: number, createdEntity?: NewEntity): void {
  const stash: ForgottenEntityOverlay = {
    ...(createdEntity && { createdEntity }),
    propertyEntries: [],
    quantityEntries: [],
    attributeEntries: [],
    positionalAttrs: null,
    typeMutation: null,
    newPsets: null,
    newQsets: null,
    detachedSets: ctx.detachedSets.get(expressId),
    deletedPsetKeys: [], deletedPsetRecords: ctx.deletedPsetRecords && stashDeletedSetRecords(ctx.deletedPsetRecords, expressId),
    deletedQsetKeys: [], deletedQsetRecords: ctx.deletedQsetRecords && stashDeletedSetRecords(ctx.deletedQsetRecords, expressId),
    historyEntries: [],
  };

  for (const key of Array.from(ctx.propertyKeysByEntity.get(expressId) ?? [])) {
    const mutation = ctx.propertyMutations.get(key);
    if (mutation) stash.propertyEntries.push([key, mutation]);
    ctx.deletePropertyMutation(expressId, key);
  }
  for (const key of Array.from(ctx.quantityKeysByEntity.get(expressId) ?? [])) {
    const mutation = ctx.quantityMutations.get(key);
    if (mutation) stash.quantityEntries.push([key, mutation]);
    ctx.deleteQuantityMutation(expressId, key);
  }
  for (const key of Array.from(ctx.attributeKeysByEntity.get(expressId) ?? [])) {
    const mutation = ctx.attributeMutations.get(key);
    if (mutation) stash.attributeEntries.push([key, mutation]);
    ctx.deleteAttributeMutation(expressId, key);
  }

  const positional = ctx.positionalAttrMutations.get(expressId);
  if (positional) {
    stash.positionalAttrs = new Map(positional);
    ctx.positionalAttrMutations.delete(expressId);
  }
  const typeMutation = ctx.typeMutations.get(expressId);
  if (typeMutation) {
    stash.typeMutation = typeMutation;
    ctx.typeMutations.delete(expressId);
  }
  const psets = ctx.newPsets.get(expressId);
  if (psets) {
    stash.newPsets = new Map(psets);
    ctx.newPsets.delete(expressId);
  }
  const qsets = ctx.newQsets.get(expressId);
  if (qsets) {
    stash.newQsets = new Map(qsets);
    ctx.newQsets.delete(expressId);
  }

  ctx.detachedSets.delete(expressId);
  const psetPrefix = `${expressId}:`;
  for (const key of Array.from(ctx.deletedPsets)) {
    if (!key.startsWith(psetPrefix)) continue;
    stash.deletedPsetKeys.push(key);
    ctx.deletedPsets.delete(key);
  }
  for (const key of Array.from(ctx.deletedQsets)) {
    if (!key.startsWith(psetPrefix)) continue;
    stash.deletedQsetKeys.push(key);
    ctx.deletedQsets.delete(key);
  }

  stash.historyAnchors = entityHistoryAnchors(ctx.mutationHistory, expressId);
  stash.historyEntries = purgeEntityHistory(ctx.mutationHistory, expressId);
  bumpHistoryRewrites(ctx.mutationHistory, historyRewriteCount(ctx.mutationHistory) + 1);
  ctx.forgottenEntityOverlay.set(expressId, stash);
  ctx.indexAttributeOverride(expressId);
}

/** Put an added record into the overlay. One that this overlay deleted returns to its
 * old position with its edits (#14449); any other record goes to the end. */
export function restoreEntityRecord(ctx: EntityOverlayStateRefs, entity: NewEntity): void {
  const { expressId } = entity;
  if (!ctx.newEntities.has(expressId) && !ctx.forgottenCreatedEntities.has(expressId) && !isAfterEveryRecord(ctx, expressId)) {
    ctx.creationPositions.set(expressId, ctx.allocateCreationPosition());
  }
  ctx.newEntities.set(expressId, entity, ctx.creationPositions.get(expressId) ?? expressId);
  ctx.tombstones.delete(expressId);
  ctx.forgottenCreatedEntities.delete(expressId);
  unstashEntityOverlay(ctx, expressId);
}

/** Whether the express id of a record new to the view already places it last, also after deleted records that may return. */
function isAfterEveryRecord(ctx: EntityOverlayStateRefs, expressId: number): boolean {
  return expressId > ctx.nextAllocatedId
    || (ctx.forgottenCreatedEntities.size === 0 && expressId > ctx.newEntities.creationOrderEnd());
}

/** Restore stashed overlay entries when undoing deletion of a created entity. */
function unstashEntityOverlay(ctx: EntityOverlayStateRefs, expressId: number): void {
  const stash = ctx.forgottenEntityOverlay.get(expressId);
  if (!stash) return;
  ctx.forgottenEntityOverlay.delete(expressId);

  for (const [key, mutation] of stash.propertyEntries) ctx.setPropertyMutation(expressId, key, mutation);
  for (const [key, mutation] of stash.quantityEntries) ctx.setQuantityMutation(expressId, key, mutation);
  for (const [key, mutation] of stash.attributeEntries) ctx.setAttributeMutation(expressId, key, mutation);
  if (stash.positionalAttrs) ctx.positionalAttrMutations.set(expressId, stash.positionalAttrs);
  if (stash.typeMutation) ctx.typeMutations.set(expressId, stash.typeMutation);
  if (stash.detachedSets) ctx.detachedSets.set(expressId, stash.detachedSets);
  if (stash.newPsets) ctx.newPsets.set(expressId, stash.newPsets);
  if (stash.newQsets) ctx.newQsets.set(expressId, stash.newQsets);
  for (const key of stash.deletedPsetKeys) ctx.deletedPsets.add(key); if (ctx.deletedPsetRecords) restoreStashedDeletedSetRecords(ctx.deletedPsetRecords, expressId, stash.deletedPsetRecords);
  for (const key of stash.deletedQsetKeys) ctx.deletedQsets.add(key); if (ctx.deletedQsetRecords) restoreStashedDeletedSetRecords(ctx.deletedQsetRecords, expressId, stash.deletedQsetRecords);

  const link = stash.createdEntity?.type.toUpperCase() === 'IFCRELDEFINESBYPROPERTIES';
  restoreEntityHistory(ctx.mutationHistory, expressId, stash.historyEntries, link ? stash.historyAnchors : undefined);
  bumpHistoryRewrites(ctx.mutationHistory, historyRewriteCount(ctx.mutationHistory) + 1);
}

/** Check whether a specific entity currently carries any live overlay change. */
export function hasEntityOverlayChanges(ctx: EntityOverlayStateRefs, entityId: number): boolean {
  if (ctx.forgottenCreatedEntities.has(entityId)) return false;
  if (ctx.propertyKeysByEntity.has(entityId)) return true;
  if (ctx.quantityKeysByEntity.has(entityId)) return true;
  if (ctx.positionalAttrMutations.has(entityId)) return true;
  if (ctx.typeMutations.has(entityId)) return true;
  if (ctx.detachedSets.has(entityId) || ctx.deletedPsetRecords?.has(entityId) || ctx.deletedQsetRecords?.has(entityId)) return true;
  if (ctx.newPsets.has(entityId)) return true;
  if (ctx.newQsets.has(entityId)) return true;
  if (ctx.newEntities.has(entityId)) return true;
  if (ctx.tombstones.has(entityId)) return true;
  const attrPrefix = `${entityId}:attr:`;
  for (const key of ctx.attributeMutations.keys()) {
    if (key.startsWith(attrPrefix)) return true;
  }
  const setPrefix = `${entityId}:`;
  for (const key of ctx.deletedPsets) {
    if (key.startsWith(setPrefix)) return true;
  }
  for (const key of ctx.deletedQsets) {
    if (key.startsWith(setPrefix)) return true;
  }
  return false;
}

/** Clear all overlay maps and history while preserving the external ID watermark floor. */
export function clearAllOverlayState(ctx: EntityOverlayStateRefs): void {
  ctx.markOverlayChanged();
  ctx.propertyTargets.clear();
  ctx.quantityTargets.clear();
  ctx.propertyMutations.clear();
  ctx.quantityMutations.clear();
  ctx.propertyKeysByEntity.clear();
  ctx.quantityKeysByEntity.clear();
  ctx.attributeMutations.clear();
  ctx.attributeKeysByEntity.clear();
  ctx.detachedSets.clear();
  ctx.deletedPsets.clear(); ctx.deletedPsetRecords?.clear(); ctx.blindPropertyEntities.clear();
  ctx.deletedQsets.clear(); ctx.deletedQsetRecords?.clear();
  ctx.newPsets.clear();
  ctx.newQsets.clear();
  ctx.positionalAttrMutations.clear();
  ctx.typeMutations.clear();
  ctx.newEntities.clear();
  ctx.creationPositions.clear();
  ctx.overriddenEntities.clear();
  ctx.overriddenSourceIds.clear();
  ctx.tombstones.clear();
  ctx.forgottenCreatedEntities.clear();
  ctx.forgottenEntityOverlay.clear();
  ctx.entityAliases.clear();
  ctx.priorSetNames.clear();
  ctx.replaceHistory([]);
  ctx.resetExpressIdAllocator(); // last: observers see the cleared history
}

/** Delete/tombstone a source or overlay-created entity. */
export function deleteEntityOverlay(ctx: EntityOverlayStateRefs, expressId: number): boolean {
  if (ctx.newEntities.has(expressId)) {
    const raw = ctx.newEntities.peek(expressId);
    const created = raw ? readEntitySnapshot(raw) : undefined;
    ctx.newEntities.delete(expressId);
    ctx.markOverlayChanged(expressId);
    ctx.tombstones.add(expressId);
    ctx.forgottenCreatedEntities.add(expressId);
    stashAndPurgeEntityOverlay(ctx, expressId, created);
    ctx.mutationHistory.push({
      id: generateMutationId(),
      type: 'DELETE_ENTITY',
      timestamp: Date.now(),
      modelId: ctx.modelId,
      entityId: expressId,
      undone: true, // Nothing is left to delete, and its number may be given again (#14640).
    });
    return true;
  }
  if (ctx.tombstones.has(expressId)) return false;
  ctx.tombstones.add(expressId);
  ctx.markOverlayChanged(expressId);
  ctx.mutationHistory.push({
    id: generateMutationId(),
    type: 'DELETE_ENTITY',
    timestamp: Date.now(),
    modelId: ctx.modelId,
    entityId: expressId,
  });
  return true;
}

export function readAttributeMutationsForEntity(
  ctx: Pick<EntityOverlayStateRefs, 'attributeKeysByEntity' | 'attributeMutations'>,
  entityId: number, includeEarlier = false,
) {
  const result: Array<{ name: string; value: string; earlierLists?: (IfcAttributeValue[] | string | null)[] }> = [];
  for (const key of ctx.attributeKeysByEntity.get(entityId) ?? []) {
    const mutation = ctx.attributeMutations.get(key);
    if (mutation) result.push({ name: mutation.attribute, value: mutation.value, ...(includeEarlier && copyOrder(mutation)) });
  }
  return result;
}

/** Read current attribute overrides grouped by entityId. */
export function readAttributeMutationsByEntity(
  ctx: Pick<EntityOverlayStateRefs, 'attributeKeysByEntity' | 'attributeMutations'>,
): Map<number, Map<string, string>> {
  const result = new Map<number, Map<string, string>>();
  for (const entityId of ctx.attributeKeysByEntity.keys()) {
    const attrs = new Map<string, string>();
    for (const { name, value } of readAttributeMutationsForEntity(ctx, entityId)) attrs.set(name, value);
    if (attrs.size > 0) result.set(entityId, attrs);
  }
  return result;
}

/** Compute lowest/highest expressId allocated by this overlay (live or forgotten). */
export function computeCreatedExpressIdBounds(
  newEntities: NewEntityMap,
  forgottenCreatedEntities: ReadonlySet<number>,
): { lowest: number; highest: number } {
  let lowest = Infinity;
  let highest = 0;
  for (const ids of [newEntities.keys(), forgottenCreatedEntities]) {
    for (const id of ids) {
      lowest = Math.min(lowest, id);
      highest = Math.max(highest, id);
    }
  }
  return { lowest: lowest === Infinity ? 0 : lowest, highest };
}
