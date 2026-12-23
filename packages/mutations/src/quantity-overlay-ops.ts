/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Quantity-set read, write, and undo-removal overlay operations for `MutablePropertyView`.
 */

import { attached, type DetachedSets } from './detached-sets.js';
import { QuantityType, type Quantity, type QuantitySet } from '@ifc-lite/data';
import { quantityHistoryBefore } from './quantity-history-before.js';
import { computeSetClaims, mutatedMembersForInstance } from './same-name-set-claims.js';
import { keptExplicitUnit } from './quantity-explicit-unit.js';
import { deleteQuantityMember, deleteQuantitySetOverlay as runDeleteQuantitySetOverlay } from './quantity-member-delete.js';
import { historyRows, type QuantityRow } from './set-history-rows.js';
import {
  generateMutationId, quantityKey,
  type Mutation, type QuantityMutation, type SetOverlaySnapshot,
} from './types.js';

export interface QuantityOverlayContext {
  detachedSets: DetachedSets;
  originalQuantitySets(id: number): QuantitySet[];
  modelId: string;
  quantityMutations: Map<string, QuantityMutation>;
  quantityKeysByEntity: Map<number, Set<string>>;
  deletedQsets: Set<string>;
  newQsets: Map<number, Map<string, QuantitySet>>;
  refuseParameterValues: (entityId: number, name: string, action: string) => void;
  resolveBaseEntityId: (entityId: number) => number;
  getBaseQuantitiesForEntity: (entityId: number) => QuantitySet[];
  setQuantityMutation: (entityId: number, key: string, mutation: QuantityMutation, target: readonly [string, string]) => void;
  deleteQuantityMutation: (entityId: number, key: string) => void;
  markOverlayChanged: (entityId?: number) => void;
  captureSetOverlay: (kind: 'quantity', entityId: number, setName: string) => SetOverlaySnapshot;
  stampSetOverlay: (mutation: Mutation, before: SetOverlaySnapshot) => void;
  pushHistory: (mutation: Mutation) => void;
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
  const claims = computeSetClaims(baseQsets, qset => qset.quantities);

  for (const qset of baseQsets) {
    if (ctx.deletedQsets.has(`${entityId}:${qset.name}`)) continue;
    seenQsets.add(qset.name);

    const mutatedQuantities = mutatedMembersForInstance<QuantitySet, Quantity, QuantityMutation, Quantity>(
      entityId,
      qset,
      qset.quantities,
      claims,
      ctx.quantityMutations,
      ctx.quantityKeysByEntity.get(entityId),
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

  const newQsetsForEntity = ctx.newQsets.get(entityId);
  if (newQsetsForEntity) {
    for (const [qsetName, qset] of newQsetsForEntity) {
      if (!seenQsets.has(qsetName)) result.push(qset);
    }
  }

  return result;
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
    ctx.setQuantityMutation(entityId, quantityKey(entityId, qsetName, q.name), {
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

/**
 * Whether the row `key` can only be one of `qsetName`. A key joins set and
 * member name with ":", so with the sets `Q` and `Q:Part` the row of `Part:Net`
 * in the first is also the row of `Net` in the second (#14841).
 */
function belongsOnlyTo(ctx: QuantityOverlayContext, entityId: number, key: string, qsetName: string, baseQsets: readonly QuantitySet[]): boolean {
  if (!key.startsWith(`${entityId}:${qsetName}:`)) return false;
  const named = [...baseQsets.map(set => set.name), ...(ctx.newQsets.get(entityId)?.keys() ?? [])];
  return named.every(name => name === qsetName || !key.startsWith(`${entityId}:${name}:`));
}

/**
 * Remove the row `key` because its quantity in `qsetName` is deleted. Both
 * deletes go through here (#14826). A row that another set may own stays. The
 * exception is a member the session's own set lists (`listed`), whose row always
 * went with it; but not in a deleted set of the file that a write started again,
 * because the row of such a write always stayed (#14827).
 */
function removeDeletedRow(ctx: QuantityOverlayContext, entityId: number, key: string, qsetName: string, baseQsets: readonly QuantitySet[], listed: boolean): void {
  const startedAgain = ctx.deletedQsets.has(`${entityId}:${qsetName}`);
  if ((listed && !startedAgain) || belongsOnlyTo(ctx, entityId, key, qsetName, baseQsets)) ctx.deleteQuantityMutation(entityId, key);
}

/** Set a single quantity value (creating its quantity set if absent). */
export function writeQuantityOverlay(
  ctx: QuantityOverlayContext,
  entityId: number,
  qsetName: string,
  quantName: string,
  value: number,
  qType: QuantityType,
  unit: string | null | undefined,
  skipHistory: boolean,
): Mutation {
  ctx.refuseParameterValues(entityId, qsetName, 'edit');
  const key = quantityKey(entityId, qsetName, quantName);
  // Nothing of a deleted set comes back, neither its members nor their units: the write starts a new set (#14827).
  const sourceQsets = ctx.getBaseQuantitiesForEntity(entityId);
  const setMasked = ctx.deletedQsets.has(`${entityId}:${qsetName}`) && belongsOnlyTo(ctx, entityId, key, qsetName, sourceQsets);
  const baseQsets = setMasked ? [] : sourceQsets;
  const authored = ctx.newQsets.get(entityId)?.get(qsetName)?.quantities.find(q => q.name === quantName);
  const existing = setMasked && !authored ? undefined : ctx.quantityMutations.get(key);
  const before = quantityHistoryBefore(existing, baseQsets, authored, qsetName, quantName);

  const unitRemoved = unit === null || (unit === undefined && existing?.unitRemoved === true);
  const effectiveUnit = unit === undefined ? before.oldUnit ?? undefined : unit ?? undefined;

  const qsetExistsInBase = baseQsets.some(q => q.name === qsetName);
  const qsetExistsInNew = ctx.newQsets.get(entityId)?.has(qsetName);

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
  } else if (qsetExistsInNew) {
    const qset = ctx.newQsets.get(entityId)!.get(qsetName)!;
    const idx = qset.quantities.findIndex(q => q.name === quantName);
    if (idx >= 0) qset.quantities[idx] = { name: quantName, type: qType, value, unit: effectiveUnit };
    else qset.quantities.push({ name: quantName, type: qType, value, unit: effectiveUnit });
  }

  ctx.setQuantityMutation(entityId, key, {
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
    modelId: ctx.modelId,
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
  ctx.markOverlayChanged(entityId);
  if (quantName) {
    ctx.deleteQuantityMutation(entityId, quantityKey(entityId, qsetName, quantName));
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
  const bucket = ctx.quantityKeysByEntity.get(entityId);
  if (bucket) {
    const prefix = `${entityId}:${qsetName}:`;
    const toRemove: string[] = [];
    for (const key of bucket) {
      if (key.startsWith(prefix)) toRemove.push(key);
    }
    for (const key of toRemove) ctx.deleteQuantityMutation(entityId, key);
  }
}

/** Delete one quantity while retaining the rest of its quantity set. */
export function deleteQuantityOverlay(
  ctx: QuantityOverlayContext,
  entityId: number,
  qsetName: string,
  quantName: string,
  skipHistory: boolean,
): Mutation | null {
  ctx.refuseParameterValues(entityId, qsetName, 'delete from');
  const before = ctx.captureSetOverlay('quantity', entityId, qsetName);
  const baseQsets = ctx.getBaseQuantitiesForEntity(entityId), key = quantityKey(entityId, qsetName, quantName);
  return deleteQuantityMember({
    modelId: ctx.modelId,
    entityId,
    qsetName,
    quantName,
    baseQsets,
    entityQsets: ctx.newQsets.get(entityId),
    addedToBaseSet: !ctx.deletedQsets.has(`${entityId}:${qsetName}`) && baseQsets.some(set => set.name === qsetName)
      && ctx.quantityMutations.get(key)?.operation === 'SET' && belongsOnlyTo(ctx, entityId, key, qsetName, baseQsets),
    setMutation: (key, mutation) => ctx.setQuantityMutation(entityId, key, mutation, [qsetName, quantName]),
    deleteMutation: key => { removeDeletedRow(ctx, entityId, key, qsetName, baseQsets, true); },
    deleteEntityQsets: () => { ctx.newQsets.delete(entityId); },
    pushHistory: mutation => {
      ctx.stampSetOverlay(mutation, before);
      if (!skipHistory) ctx.pushHistory(mutation);
    },
    mutationId: generateMutationId,
    key: () => key,
  });
}

/** Delete an entire quantity set from in-session newQsets and mask any base occurrences. */
export function deleteQuantitySetOverlayOp(
  ctx: QuantityOverlayContext,
  entityId: number,
  qsetName: string,
): Mutation {
  ctx.refuseParameterValues(entityId, qsetName, 'delete');
  const before = ctx.captureSetOverlay('quantity', entityId, qsetName);
  // Quantities added to the file's set go with it; the base ones get their DELETE rows below.
  const baseQsets = ctx.getBaseQuantitiesForEntity(entityId);
  for (const key of ctx.quantityKeysByEntity.get(entityId) ?? []) removeDeletedRow(ctx, entityId, key, qsetName, baseQsets, false);
  return runDeleteQuantitySetOverlay({
    modelId: ctx.modelId,
    entityId,
    qsetName,
    baseQsets,
    entityQsets: ctx.newQsets.get(entityId),
    deleteEntityQsets: () => { ctx.newQsets.delete(entityId); },
    deleteMutation: name => { removeDeletedRow(ctx, entityId, quantityKey(entityId, qsetName, name), qsetName, baseQsets, true); },
    maskSet: () => { ctx.deletedQsets.add(`${entityId}:${qsetName}`); },
    setMutation: name => ctx.setQuantityMutation(entityId, quantityKey(entityId, qsetName, name), { operation: 'DELETE' }, [qsetName, name]),
    mutationId: generateMutationId,
    pushHistory: mutation => {
      ctx.stampSetOverlay(mutation, before);
      ctx.pushHistory(mutation);
    },
  });
}
