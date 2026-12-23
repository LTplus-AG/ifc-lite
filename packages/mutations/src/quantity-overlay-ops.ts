/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Quantity-set read, write, and undo-removal overlay operations for `MutablePropertyView`.
 */

import { attached, type DetachedSets } from './detached-sets.js';
import { QuantityType, type Quantity, type QuantitySet } from '@ifc-lite/data';
import { historyForEntity } from './indexed-mutation-history.js';
import { quantityHistoryBefore } from './quantity-history-before.js';
import { findQuantityInBaseSets } from './base-qset-lookup.js';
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
  /** Whether the view can read the quantities of the file. */
  readsQuantityBase: boolean;
  quantityMutations: Map<string, QuantityMutation>;
  mutationHistory: Mutation[];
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
 * Whether a quantity set or quantity of the element has a ":" in its name. A
 * row's key joins both names with ":", so such a row can belong to two sets:
 * `Q` with `Part:Net` and `Q:Part` with `Net`. These elements keep the
 * behaviour from before #14826 and #14827 until each row has its own key
 * (#14841). The journal counts too: an undo can bring back a row whose names
 * are gone.
 */
export function hasColonName(ctx: QuantityOverlayContext, entityId: number, ...names: string[]): boolean {
  const colon = (name: unknown): boolean => typeof name === 'string' && name.includes(':');
  const memberHasColon = (members: unknown): boolean => Array.isArray(members) && members.some((member: { name?: unknown } | null) => colon(member?.name));
  return names.some(colon)
    || ctx.getBaseQuantitiesForEntity(entityId).some(set => colon(set.name) || memberHasColon(set.quantities))
    || [...ctx.quantityKeysByEntity.get(entityId) ?? []].some(key => key.split(':').length > 3)
    || historyForEntity(ctx.mutationHistory, entityId).some(row => row.type.includes('QUANTITY')
      && (colon(row.psetName) || colon(row.propName) || memberHasColon(row.newValue)));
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
  const setMasked = ctx.deletedQsets.has(`${entityId}:${qsetName}`) && !hasColonName(ctx, entityId, qsetName, quantName);
  const baseQsets = setMasked ? [] : sourceQsets;
  const authored = ctx.newQsets.get(entityId)?.get(qsetName)?.quantities.find(q => q.name === quantName);
  const row = ctx.quantityMutations.get(key);
  // A replay without a reader for the file keeps a DELETE row. If the file has no such quantity, the write creates it, and its Undo removes it (#14826).
  const isLeftover = row?.operation === 'DELETE' && ctx.readsQuantityBase && !findQuantityInBaseSets(baseQsets, qsetName, quantName)
    && !hasColonName(ctx, entityId, qsetName, quantName);
  const existing = !authored && (setMasked || isLeftover) ? undefined : row;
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
  return deleteQuantityMember({
    modelId: ctx.modelId,
    entityId,
    qsetName,
    quantName,
    baseQsets: ctx.getBaseQuantitiesForEntity(entityId),
    entityQsets: ctx.newQsets.get(entityId),
    // The row of a deleted set is hidden: recording its deletion would replace the set's deletion in a published layer.
    addedInSession: () => !ctx.deletedQsets.has(`${entityId}:${qsetName}`)
      && ctx.quantityMutations.get(quantityKey(entityId, qsetName, quantName))?.operation === 'SET'
      && !hasColonName(ctx, entityId, qsetName, quantName),
    setMutation: (key, mutation) => ctx.setQuantityMutation(entityId, key, mutation, [qsetName, quantName]),
    deleteMutation: key => { ctx.deleteQuantityMutation(entityId, key); },
    deleteEntityQsets: () => { ctx.newQsets.delete(entityId); },
    pushHistory: mutation => {
      ctx.stampSetOverlay(mutation, before);
      if (!skipHistory) ctx.pushHistory(mutation);
    },
    mutationId: generateMutationId,
    key: () => quantityKey(entityId, qsetName, quantName),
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
  const baseQsets = ctx.getBaseQuantitiesForEntity(entityId);
  // Quantities added to the file's set go with it; the ones of the file get their DELETE rows below.
  const edited = [...ctx.quantityKeysByEntity.get(entityId) ?? []].filter(key => key.startsWith(`${entityId}:${qsetName}:`));
  if (edited.length > 0 && !hasColonName(ctx, entityId, qsetName)) for (const key of edited) ctx.deleteQuantityMutation(entityId, key);
  return runDeleteQuantitySetOverlay({
    modelId: ctx.modelId,
    entityId,
    qsetName,
    baseQsets,
    entityQsets: ctx.newQsets.get(entityId),
    deleteEntityQsets: () => { ctx.newQsets.delete(entityId); },
    deleteMutation: name => { ctx.deleteQuantityMutation(entityId, quantityKey(entityId, qsetName, name)); },
    maskSet: () => { ctx.deletedQsets.add(`${entityId}:${qsetName}`); },
    setMutation: name => ctx.setQuantityMutation(entityId, quantityKey(entityId, qsetName, name), { operation: 'DELETE' }, [qsetName, name]),
    mutationId: generateMutationId,
    pushHistory: mutation => {
      ctx.stampSetOverlay(mutation, before);
      ctx.pushHistory(mutation);
    },
  });
}
