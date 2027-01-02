/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Quantity-set read, write, and undo-removal overlay operations for `MutablePropertyView`.
 */

import type { ShapelessEdit } from './overlay-revisions.js';
import { attached, withSetRecordId, type DetachedSets } from './detached-sets.js';
import { quantityOwners } from './set-rename-ownership.js';
import { readOverrideName, type SetRenameContext } from './set-rename-edits.js';
import { isBaseSetMasked, type DeletedSetRecords } from './deleted-set-records.js';
import { QuantityType, type Quantity, type QuantitySet } from '@ifc-lite/data';
import { quantityHistoryBefore } from './quantity-history-before.js';
import { findQuantityInBaseSets, rememberQuantitySource } from './base-qset-lookup.js';
import { computeSetClaims, mutatedMembersForInstance } from './same-name-set-claims.js';
import { inheritedFileUnit, keptExplicitUnit, resolveRecordedQuantityUnit, settlePendingQuantityUnits } from './quantity-explicit-unit.js';
export { settlePendingQuantityUnits };
import { ownUnitSize, type RecordedUnit } from './quantity-unit-size.js';
export { deleteQuantityOverlay, deleteQuantitySetOverlayOp } from './quantity-member-delete.js';
import { findNamedMember, upsertNamedMember } from './overlay-member-index.js';
import { overlayRowKey, overlayRowsOfSet } from './overlay-row-key.js';
import { dropReplacedQuantities } from './replaced-set-members.js';
import { historyRows, type QuantityRow } from './set-history-rows.js';
import {
  generateMutationId,
  type Mutation, type QuantityMutation, type SetOverlaySnapshot,
} from './types.js';

const MISSING_MEASUREMENT_SYMBOL = Symbol.for('ifc-lite.quantity.missingMeasurement');

function copyMissingMeasurement<T extends object>(source: object, target: T): T {
  if (Reflect.get(source, MISSING_MEASUREMENT_SYMBOL) === true) {
    Object.defineProperty(target, MISSING_MEASUREMENT_SYMBOL, {
      value: true,
      enumerable: false,
      configurable: true,
    });
  }
  return target;
}

export interface QuantityOverlayContext extends Pick<SetRenameContext, 'attributeMutations' | 'positionalAttrMutations' | 'newEntities'> {
  detachedSets: DetachedSets;
  originalQuantitySets(id: number): QuantitySet[];
  modelId: string;
  quantityMutations: Map<string, QuantityMutation>;
  quantityKeysByEntity: Map<number, Set<string>>;
  quantityTargets: Map<string, readonly [string, string]>;
  deletedQsets: Set<string>;
  deletedQsetRecords?: DeletedSetRecords;
  newQsets: Map<number, Map<string, QuantitySet>>;
  refuseParameterValues: (entityId: number, name: string, action: string) => void;
  resolveBaseEntityId: (entityId: number) => number;
  getBaseQuantitiesForEntity: (entityId: number) => QuantitySet[];
  hasQuantityBase: () => boolean;
  setQuantityMutation: (entityId: number, key: string, mutation: QuantityMutation, target: readonly [string, string]) => void;
  deleteQuantityMutation: (entityId: number, key: string) => void;
  markOverlayChanged: (entityId?: number, shapeless?: ShapelessEdit) => void;
  captureSetOverlay: (kind: 'quantity', entityId: number, setName: string) => SetOverlaySnapshot;
  stampSetOverlay: (mutation: Mutation, before: SetOverlaySnapshot) => void;
  pushHistory: (mutation: Mutation) => void;
}

/** Give each file record its own edits before applying member claims.
 * A redirect to #17 RQ.W must never replace a direct edit to #16 RQ.W.
 * Fresh names absent from the file are still listed by newQsets. */
function quantityRowsForRead(ctx: QuantityOverlayContext, id: number, sets: QuantitySet[]) {
  const keys = ctx.quantityKeysByEntity.get(id);
  if (!keys?.size || sets.length < 2 || (!ctx.attributeMutations.size && !ctx.positionalAttrMutations.size)) return;
  const eligible = sets.filter(set => !isBaseSetMasked(ctx.deletedQsets, ctx.deletedQsetRecords, id, set));
  const owners = quantityOwners(eligible, setId => readOverrideName(ctx, setId));
  if (!owners.stale) return;
  const byRecord = new Map<QuantitySet, Map<string, QuantityMutation>>();
  for (const key of keys) {
    const edit = ctx.quantityMutations.get(key);
    const target = ctx.quantityTargets.get(key);
    if (!edit || !target || !owners.file.has(target[0])) continue;
    const owner = owners.owner(target[0], target[1], edit.retainedSetId);
    if (!owner) continue;
    let rows = byRecord.get(owner);
    if (!rows) byRecord.set(owner, rows = new Map());
    const address = overlayRowKey(id, owner.name, target[1]);
    // A later write through the live name supersedes this record's retained row.
    if (edit.retainedSetId === undefined || !rows.has(address)) rows.set(address, edit);
  }
  return byRecord;
}

/** Merge base quantity sets with overlay mutations and newly created quantity sets. */
export function readQuantitiesForEntity(
  ctx: QuantityOverlayContext,
  entityId: number,
  baseProvider?: (baseId: number) => QuantitySet[],
  includeEmptyInstances = false,
): QuantitySet[] {
  const result: QuantitySet[] = [];
  const seenQsets = new Set<string>();

  const baseQsets = baseProvider
    ? attached(ctx.detachedSets, entityId, 'quantity', baseProvider(ctx.resolveBaseEntityId(entityId)),
      () => ctx.originalQuantitySets(entityId))
    : ctx.getBaseQuantitiesForEntity(entityId);
  const byRecord = quantityRowsForRead(ctx, entityId, baseQsets);
  const claims = byRecord ? undefined : computeSetClaims(
    baseQsets,
    qset => qset.quantities,
    qset => !isBaseSetMasked(ctx.deletedQsets, ctx.deletedQsetRecords, entityId, qset),
  );

  const checkPending = baseProvider !== undefined || ctx.hasQuantityBase();
  const resolvePendingRow = (qsetName: string, quantName: string, qType: QuantityType, mutation: QuantityMutation, own: Quantity | undefined): QuantityMutation => {
    if (!checkPending || !mutation.pendingUnit) return mutation;
    const resolved = resolveRecordedQuantityUnit(entityId, qsetName, quantName, qType, mutation.pendingUnit, own, true);
    return { ...mutation, unit: resolved.fromFile ? undefined : resolved.unit ?? undefined, unitRemoved: resolved.unit === null };
  };

  for (const qset of baseQsets) {
    if (isBaseSetMasked(ctx.deletedQsets, ctx.deletedQsetRecords, entityId, qset)) continue;
    seenQsets.add(qset.name);

    const rows = byRecord ? byRecord.get(qset) ?? new Map<string, QuantityMutation>() : ctx.quantityMutations;
    const mutatedQuantities = mutatedMembersForInstance<QuantitySet, Quantity, QuantityMutation, Quantity>(
      entityId,
      qset,
      qset.quantities,
      claims ?? computeSetClaims([qset], set => set.quantities),
      rows,
      byRecord ? new Set(rows.keys()) : ctx.quantityKeysByEntity.get(entityId),
      (q, mutation) => {
        const effective = resolvePendingRow(qset.name, q.name, (mutation.quantityType ?? q.type) as QuantityType, mutation, q);
        const next: Quantity = {
          name: q.name,
          type: effective.quantityType ?? q.type,
          value: effective.value ?? q.value,
          unit: effective.unitRemoved ? undefined : effective.unit ?? q.unit,
          ...keptExplicitUnit(q, effective),
        };
        return effective.value === undefined ? copyMissingMeasurement(q, next) : next;
      },
      q => q,
      (name, mutation) => {
        const effective = resolvePendingRow(qset.name, name, (mutation.quantityType ?? QuantityType.Count) as QuantityType, mutation, undefined);
        return {
          name,
          type: effective.quantityType ?? QuantityType.Count,
          value: effective.value ?? 0,
          unit: effective.unit ?? undefined,
        };
      },
    );

    if (mutatedQuantities.length > 0 || includeEmptyInstances) {
      result.push(withSetRecordId(qset, { name: qset.name, globalId: qset.globalId, quantities: mutatedQuantities }));
    }
  }

  const newQsetsForEntity = ctx.newQsets.get(entityId);
  if (newQsetsForEntity) {
    for (const [qsetName, qset] of newQsetsForEntity) {
      if (seenQsets.has(qsetName)) continue;
      if (checkPending) {
        for (const q of qset.quantities) {
          const row = ctx.quantityMutations.get(overlayRowKey(entityId, qsetName, q.name));
          if (row?.operation === 'SET' && row.pendingUnit) {
            resolveRecordedQuantityUnit(entityId, qsetName, q.name, (row.quantityType ?? q.type) as QuantityType, row.pendingUnit, undefined, true);
          }
        }
      }
      result.push({ ...qset, quantities: qset.quantities.map(q => copyMissingMeasurement(q, { ...q })) });
    }
  }

  if (baseQsets.length && ctx.quantityKeysByEntity.has(entityId)) {
    // A deleted member can still regain its file unit. A deleted set cannot.
    rememberQuantitySource(result, ctx.deletedQsets.size || ctx.deletedQsetRecords?.has(entityId)
      ? baseQsets.filter(set => !isBaseSetMasked(ctx.deletedQsets, ctx.deletedQsetRecords, entityId, set))
      : baseQsets);
  }
  return result;
}

/** One quantity as {@link readQuantitiesForEntity} shows it, without building the others of its set. */
export function readQuantity(ctx: QuantityOverlayContext, entityId: number, qsetName: string, name: string): Quantity | undefined {
  const key = overlayRowKey(entityId, qsetName, name);
  const sets = ctx.getBaseQuantitiesForEntity(entityId).filter(set => set.name === qsetName)
    .map(set => ({ ...set, quantities: set.quantities.filter(quantity => quantity.name === name) }));
  const only = {
    ...ctx, getBaseQuantitiesForEntity: () => sets,
    quantityKeysByEntity: new Map(ctx.quantityMutations.has(key) ? [[entityId, new Set([key])]] : []),
  };
  return findQuantityInBaseSets(readQuantitiesForEntity(only, entityId), qsetName, name);
}

/** Create a new quantity set in the overlay and stamp before/after snapshots for undo. */
export function createQuantitySetOverlay(
  ctx: QuantityOverlayContext,
  entityId: number,
  qsetName: string,
  quantities: QuantityRow[],
): Mutation {
  ctx.refuseParameterValues(entityId, qsetName, 'replace');
  const before = ctx.captureSetOverlay('quantity', entityId, qsetName);
  dropReplacedQuantities(ctx, entityId, qsetName);
  let entityQsets = ctx.newQsets.get(entityId);
  if (!entityQsets) {
    entityQsets = new Map();
    ctx.newQsets.set(entityId, entityQsets);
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

  for (const q of quantities) {
    ctx.setQuantityMutation(entityId, overlayRowKey(entityId, qsetName, q.name), {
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
    modelId: ctx.modelId,
    entityId,
    psetName: qsetName,
    newValue: historyRows(quantities),
  };
  ctx.stampSetOverlay(mutation, before);
  ctx.pushHistory(mutation);
  return mutation;
}

/** Set a single quantity value (creating its quantity set if absent). A {@link RecordedUnit} asks for the unit of a record, whatever an edit named since. */
export function writeQuantityOverlay(
  ctx: QuantityOverlayContext,
  entityId: number,
  qsetName: string,
  quantName: string,
  value: number,
  qType: QuantityType,
  requested: string | null | undefined | RecordedUnit,
  skipHistory: boolean,
): Mutation {
  ctx.refuseParameterValues(entityId, qsetName, 'edit');
  const key = overlayRowKey(entityId, qsetName, quantName);
  const baseQsets = ctx.getBaseQuantitiesForEntity(entityId);

  const liveBaseQsets = baseQsets.filter(q => !isBaseSetMasked(ctx.deletedQsets, ctx.deletedQsetRecords, entityId, q));
  const qsetExistsInBase = liveBaseQsets.some(q => q.name === qsetName);
  const setMasked = !qsetExistsInBase && ctx.deletedQsets.has(`${entityId}:${qsetName}`);
  const own = setMasked ? undefined : findQuantityInBaseSets(liveBaseQsets, qsetName, quantName);
  const existing = ctx.quantityMutations.get(key);
  const hasSource = ctx.hasQuantityBase();
  let effectiveRecorded = typeof requested === 'object' && requested !== null ? requested : undefined;
  if (!effectiveRecorded && !hasSource && requested === undefined && existing?.pendingUnit) {
    if (existing.quantityType === qType) effectiveRecorded = existing.pendingUnit;
    else if (!existing.pendingUnit.named) effectiveRecorded = { symbol: undefined };
  }
  const resolved = effectiveRecorded
    ? resolveRecordedQuantityUnit(entityId, qsetName, quantName, qType, effectiveRecorded, own, hasSource)
    : undefined;
  const fromFile = resolved?.fromFile ?? false;
  const unit = resolved ? resolved.unit : (requested as string | null | undefined);

  const existingNewQset = ctx.newQsets.get(entityId)?.get(qsetName);
  const before = quantityHistoryBefore(
    existing,
    setMasked ? [] : liveBaseQsets, // A new set takes nothing from the deleted one, no unit either (#14827).
    findNamedMember(existingNewQset?.quantities, quantName),
    qsetName,
    quantName,
    own,
  );

  const unitRemoved = unit === null || (!fromFile && unit === undefined && existing?.unitRemoved === true);
  const effectiveUnit = fromFile ? undefined : unit === undefined ? before.namedUnit : unit ?? undefined;
  const inherited = inheritedFileUnit(own, qType, effectiveUnit, unitRemoved) ?? (fromFile ? { fromFile: true as const } : undefined);
  const pendingUnit: RecordedUnit | undefined = !hasSource && effectiveRecorded
    ? { symbol: effectiveRecorded.symbol, ...(effectiveRecorded.siScale !== undefined ? { siScale: effectiveRecorded.siScale } : {}), ...(effectiveRecorded.named ? { named: true } : {}) }
    : undefined;
  const carriedScale = requested === undefined && !unitRemoved && existing?.quantityType === qType && effectiveUnit !== undefined && effectiveUnit === existing.unit
    ? existing.unitSiScale : undefined;
  const recordedScale = effectiveUnit !== undefined && effectiveUnit === effectiveRecorded?.symbol
    ? effectiveRecorded.siScale : carriedScale;
  const rowSiScale = effectiveUnit !== undefined && ownUnitSize(own, qType, effectiveUnit) === undefined
    ? recordedScale : undefined;

  // `qsetExistsInBase` resolved above against unmasked base sets.
  const qsetExistsInNew = existingNewQset !== undefined;

  if (!qsetExistsInBase && !qsetExistsInNew) {
    let entityQsets = ctx.newQsets.get(entityId);
    if (!entityQsets) {
      entityQsets = new Map();
      ctx.newQsets.set(entityId, entityQsets);
    }
    entityQsets.set(qsetName, {
      name: qsetName,
      quantities: [{ name: quantName, type: qType, value, unit: effectiveUnit }],
    });
  } else if (existingNewQset) {
    upsertNamedMember(existingNewQset.quantities, { name: quantName, type: qType, value, unit: effectiveUnit });
  }

  ctx.setQuantityMutation(entityId, key, {
    operation: 'SET',
    value,
    quantityType: qType,
    unit: effectiveUnit,
    unitRemoved,
    ...(rowSiScale !== undefined ? { unitSiScale: rowSiScale } : {}),
    ...(pendingUnit ? { pendingUnit } : {}),
  }, [qsetName, quantName]);

  const recordedUnit = effectiveUnit ?? inherited?.symbol;
  const unitSiScale = ownUnitSize(own, qType, recordedUnit)
    ?? (recordedUnit !== undefined && recordedUnit === effectiveUnit ? recordedScale : undefined);
  const mutation: Mutation = {
    id: generateMutationId(),
    type: before.isUpdate ? 'UPDATE_QUANTITY' : 'CREATE_QUANTITY',
    timestamp: Date.now(),
    modelId: ctx.modelId,
    entityId,
    psetName: qsetName,
    propName: quantName,
    oldValue: before.oldValue,
    ...(before.oldFromFile ? { oldFromFile: true as const } : {}),
    oldQuantityType: before.oldQuantityType,
    oldUnit: before.oldUnit,
    ...(before.oldUnitFromFile ? { oldUnitFromFile: before.oldUnitFromFile } : {}),
    ...(before.oldUnitSiScale !== undefined ? { oldUnitSiScale: before.oldUnitSiScale } : {}),
    ...(before.oldUnitRemoved ? { oldUnitRemoved: true } : {}),
    ...(before.deleted ? { oldDeleted: true as const } : {}),
    newValue: value,
    quantityType: qType,
    unit: recordedUnit,
    ...(inherited ? { unitFromFile: inherited.fromFile } : {}),
    ...(unitSiScale !== undefined ? { unitSiScale } : {}),
    unitRemoved,
  };

  if (!skipHistory) ctx.pushHistory(mutation);
  return mutation;
}

/** Remove one quantity mutation or an entire quantity set from the overlay (used by undo). */
export function removeQuantityMutationOverlay(
  ctx: QuantityOverlayContext,
  entityId: number,
  qsetName: string,
  quantName?: string,
): void {
  ctx.markOverlayChanged(entityId, 'quantity');
  if (quantName) {
    ctx.deleteQuantityMutation(entityId, overlayRowKey(entityId, qsetName, quantName));
    const entityQsets = ctx.newQsets.get(entityId);
    const qset = entityQsets?.get(qsetName);
    if (entityQsets && qset) {
      qset.quantities = qset.quantities.filter(q => q.name !== quantName);
      if (qset.quantities.length === 0) {
        entityQsets.delete(qsetName);
        if (entityQsets.size === 0) ctx.newQsets.delete(entityId);
      }
    }
    return;
  }

  const entityQsets = ctx.newQsets.get(entityId);
  if (entityQsets) {
    entityQsets.delete(qsetName);
    if (entityQsets.size === 0) ctx.newQsets.delete(entityId);
  }
  for (const key of overlayRowsOfSet(ctx.quantityKeysByEntity.get(entityId), entityId, qsetName)) ctx.deleteQuantityMutation(entityId, key);
}
