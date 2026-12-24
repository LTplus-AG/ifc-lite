/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Quantity-set read, write, and undo-removal overlay operations for `MutablePropertyView`.
 */

import type { ShapelessEdit } from './overlay-revisions.js';
import { attached, type DetachedSets } from './detached-sets.js';
import { QuantityType, type Quantity, type QuantitySet } from '@ifc-lite/data';
import { quantityHistoryBefore } from './quantity-history-before.js';
import { findQuantityInBaseSets } from './base-qset-lookup.js';
import { computeSetClaims, mutatedMembersForInstance } from './same-name-set-claims.js';
import { inheritedFileUnit, isRecordedFileUnit, keptExplicitUnit } from './quantity-explicit-unit.js';
import { ownUnitSize, symbolKeepsSize, type RecordedUnit } from './quantity-unit-size.js';
import { deleteQuantityMember, deleteQuantitySetOverlay as runDeleteQuantitySetOverlay } from './quantity-member-delete.js';
import { canShareRow, rowsOfOtherSets } from './other-set-rows.js';
import { dropReplacedQuantities } from './replaced-set-members.js';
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
  quantityTargets: Map<string, readonly [string, string]>;
  deletedQsets: Set<string>;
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

/** The sets of the file, unless this session deleted the one of this name: an edit then starts a new set. */
function shownBaseSets(ctx: QuantityOverlayContext, entityId: number, qsetName: string): QuantitySet[] {
  return ctx.deletedQsets.has(`${entityId}:${qsetName}`) ? [] : ctx.getBaseQuantitiesForEntity(entityId);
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
  const key = quantityKey(entityId, qsetName, quantName);
  const baseQsets = shownBaseSets(ctx, entityId, qsetName);

  const own = findQuantityInBaseSets(baseQsets, qsetName, quantName);
  const recorded = typeof requested === 'object' && requested !== null ? requested : undefined;
  // Before the source is connected, a unit without a symbol cannot be checked; it is left to the file.
  const fromFile = recorded !== undefined && !recorded.named && (isRecordedFileUnit(own, qType, recorded) || (recorded.symbol === null && !ctx.hasQuantityBase()));
  if (recorded?.symbol === null && !fromFile) {
    throw new Error(`Cannot restore the unit of quantity "${qsetName}.${quantName}" on #${entityId}: the record has no symbol for it, and this file does not state such a unit there.`);
  }
  if (recorded && !fromFile && !symbolKeepsSize(own, qType, recorded, ctx.hasQuantityBase())) {
    throw new Error(`Cannot restore the unit of quantity "${qsetName}.${quantName}" on #${entityId}: the recorded "${recorded.symbol}" is ${recorded.siScale} in SI units, and it would have another size in this file.`);
  }
  // In a file that states another unit there, or none, the recorded symbol is written like one an edit names.
  const unit = fromFile ? undefined : typeof requested === 'object' ? requested?.symbol ?? null : requested;

  const before = quantityHistoryBefore(
    ctx.quantityMutations.get(key),
    baseQsets,
    ctx.newQsets.get(entityId)?.get(qsetName)?.quantities.find(q => q.name === quantName),
    qsetName,
    quantName,
    own,
  );

  const unitRemoved = unit === null || (!fromFile && unit === undefined && ctx.quantityMutations.get(key)?.unitRemoved === true);
  const effectiveUnit = fromFile ? undefined : unit === undefined ? before.namedUnit : unit ?? undefined;
  const inherited = inheritedFileUnit(own, qType, effectiveUnit, unitRemoved) ?? (fromFile ? { fromFile: true as const } : undefined);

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

  const recordedUnit = effectiveUnit ?? inherited?.symbol, unitSiScale = ownUnitSize(own, qType, recordedUnit);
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
    ...(before.oldUnitFromFile ? { oldUnitFromFile: before.oldUnitFromFile } : {}),
    ...(before.oldUnitSiScale !== undefined ? { oldUnitSiScale: before.oldUnitSiScale } : {}),
    ...(before.oldUnitRemoved ? { oldUnitRemoved: true } : {}),
    ...(before.deleted && { oldDeleted: true as const }),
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

  // The rows of `Q:Extra` start like those of `Q`, and stay.
  const others = rowsOfOtherSets(ctx, { kind: 'quantity', entityId, setName: qsetName }, () => ctx.getBaseQuantitiesForEntity(entityId));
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
      if (key.startsWith(prefix) && !others.has(key)) toRemove.push(key);
    }
    for (const key of toRemove) ctx.deleteQuantityMutation(entityId, key);
  }
}

/** Delete one quantity while retaining the rest of its quantity set. `markDeleted` leaves the mark of a
 * deletion also where no file shows the quantity, as undoing an edit of a deleted one has to. */
export function deleteQuantityOverlay(
  ctx: QuantityOverlayContext,
  entityId: number,
  qsetName: string,
  quantName: string,
  skipHistory: boolean,
  markDeleted = false,
): Mutation | null {
  ctx.refuseParameterValues(entityId, qsetName, 'delete from');
  const before = ctx.captureSetOverlay('quantity', entityId, qsetName);
  const deleted = deleteQuantityMember({
    modelId: ctx.modelId,
    entityId,
    qsetName,
    quantName,
    baseQsets: shownBaseSets(ctx, entityId, qsetName),
    entityQsets: ctx.newQsets.get(entityId),
    setMutation: (key, mutation) => ctx.setQuantityMutation(entityId, key, mutation, [qsetName, quantName]),
    deleteMutation: key => {
      // As `deleteQuantitySet` left it: a member of the file's deleted set stays deleted.
      const inFile = markDeleted || ctx.getBaseQuantitiesForEntity(entityId).some(set => set.name === qsetName && set.quantities.some(q => q.name === quantName));
      if (inFile) ctx.setQuantityMutation(entityId, key, { operation: 'DELETE' }, [qsetName, quantName]);
      else ctx.deleteQuantityMutation(entityId, key);
    },
    deleteEntityQsets: () => { ctx.newQsets.delete(entityId); },
    pushHistory: mutation => {
      ctx.stampSetOverlay(mutation, before);
      if (!skipHistory) ctx.pushHistory(mutation);
    },
    mutationId: generateMutationId,
    key: () => quantityKey(entityId, qsetName, quantName),
  });
  if (!deleted && markDeleted) ctx.setQuantityMutation(entityId, quantityKey(entityId, qsetName, quantName), { operation: 'DELETE' }, [qsetName, quantName]);
  return deleted;
}

/** Delete an entire quantity set from in-session newQsets and mask any base occurrences. */
export function deleteQuantitySetOverlayOp(
  ctx: QuantityOverlayContext,
  entityId: number,
  qsetName: string,
): Mutation {
  ctx.refuseParameterValues(entityId, qsetName, 'delete');
  const before = ctx.captureSetOverlay('quantity', entityId, qsetName);
  // Also the quantities that this session added to a set of the file, as for properties. One that
  // another set may own stays (#14841).
  for (const key of [...ctx.quantityKeysByEntity.get(entityId) ?? []]) {
    const [set, member = ''] = ctx.quantityTargets.get(key) ?? [];
    if (set === qsetName && !canShareRow(set, member)) ctx.deleteQuantityMutation(entityId, key);
  }
  return runDeleteQuantitySetOverlay({
    modelId: ctx.modelId,
    entityId,
    qsetName,
    baseQsets: ctx.getBaseQuantitiesForEntity(entityId),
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
