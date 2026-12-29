/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { QuantitySet } from '@ifc-lite/data';
import type { QuantityOverlayContext } from './quantity-overlay-ops.js';
import { overlayRowKey, overlayRowsOfSet } from './overlay-row-key.js';
import { generateMutationId, type Mutation, type QuantityMutation } from './types.js';

export interface QuantityMemberDeleteState {
  modelId: string;
  entityId: number;
  qsetName: string;
  quantName: string;
  baseQsets: QuantitySet[];
  entityQsets?: Map<string, QuantitySet>;
  setMutation(key: string, mutation: QuantityMutation): void;
  deleteMutation(key: string): void;
  deleteEntityQsets(): void;
  pushHistory(mutation: Mutation): void;
  mutationId(): string;
  key(): string;
}

/** Build and apply a member tombstone without deleting sibling quantities. */
export function deleteQuantityMember(state: QuantityMemberDeleteState): Mutation | null {
  const { entityId, qsetName, quantName, baseQsets, entityQsets } = state;
  const existsInBase = baseQsets.some(
    qset => qset.name === qsetName && qset.quantities.some(quantity => quantity.name === quantName),
  );
  const newQset = entityQsets?.get(qsetName);
  const existsInNew = newQset?.quantities.some(quantity => quantity.name === quantName) ?? false;
  if (!existsInBase && !existsInNew) return null;

  if (existsInBase) state.setMutation(state.key(), { operation: 'DELETE' });
  else state.deleteMutation(state.key());
  if (entityQsets && newQset) {
    newQset.quantities = newQset.quantities.filter(quantity => quantity.name !== quantName);
    if (newQset.quantities.length === 0) entityQsets.delete(qsetName);
    if (entityQsets.size === 0) state.deleteEntityQsets();
  }

  const mutation: Mutation = {
    id: state.mutationId(), type: 'DELETE_QUANTITY', timestamp: Date.now(),
    modelId: state.modelId, entityId, psetName: qsetName, propName: quantName,
  };
  state.pushHistory(mutation);
  return mutation;
}

export interface QuantitySetDeleteState {
  modelId: string;
  entityId: number;
  qsetName: string;
  baseQsets: QuantitySet[];
  entityQsets?: Map<string, QuantitySet>;
  deleteEntityQsets(): void;
  /** Removes the values written in the set, also of members that the session added to a set of the file.
   * Marks of deleted members stay: a reader that comes later still needs them. */
  deleteValues(): void;
  maskSet(): void;
  setMutation(name: string): void;
  mutationId(): string;
  pushHistory(mutation: Mutation): void;
}

/** Delete a complete quantity set from both base and in-session overlays. */
export function deleteQuantitySetOverlay(state: QuantitySetDeleteState): Mutation {
  const { entityId, qsetName, entityQsets } = state;
  state.deleteValues();
  if (entityQsets?.delete(qsetName) && entityQsets.size === 0) state.deleteEntityQsets();
  for (const qset of state.baseQsets) {
    if (qset.name !== qsetName) continue;
    state.maskSet();
    for (const quantity of qset.quantities) state.setMutation(quantity.name);
  }
  const mutation: Mutation = {
    id: state.mutationId(), type: 'DELETE_QUANTITY_SET', timestamp: Date.now(),
    modelId: state.modelId, entityId, psetName: qsetName,
  };
  state.pushHistory(mutation);
  return mutation;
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
  // Without a reader the file may hold this quantity too, unless the whole set is already masked (#14977).
  const mark = markDeleted || (!skipHistory && !ctx.hasQuantityBase() && !ctx.deletedQsets.has(`${entityId}:${qsetName}`));
  const deleted = deleteQuantityMember({
    modelId: ctx.modelId,
    entityId,
    qsetName,
    quantName,
    baseQsets: ctx.getBaseQuantitiesForEntity(entityId),
    entityQsets: ctx.newQsets.get(entityId),
    setMutation: (key, mutation) => ctx.setQuantityMutation(entityId, key, mutation, [qsetName, quantName]),
    deleteMutation: key => {
      if (mark) ctx.setQuantityMutation(entityId, key, { operation: 'DELETE' }, [qsetName, quantName]);
      else ctx.deleteQuantityMutation(entityId, key);
    },
    deleteEntityQsets: () => { ctx.newQsets.delete(entityId); },
    pushHistory: mutation => {
      ctx.stampSetOverlay(mutation, before);
      if (!skipHistory) ctx.pushHistory(mutation);
    },
    mutationId: generateMutationId,
    key: () => overlayRowKey(entityId, qsetName, quantName),
  });
  if (!deleted && markDeleted) ctx.setQuantityMutation(entityId, overlayRowKey(entityId, qsetName, quantName), { operation: 'DELETE' }, [qsetName, quantName]);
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
  return deleteQuantitySetOverlay({
    modelId: ctx.modelId,
    entityId,
    qsetName,
    baseQsets: ctx.getBaseQuantitiesForEntity(entityId),
    entityQsets: ctx.newQsets.get(entityId),
    deleteEntityQsets: () => { ctx.newQsets.delete(entityId); },
    deleteValues: () => {
      for (const key of overlayRowsOfSet(ctx.quantityKeysByEntity.get(entityId), entityId, qsetName)) {
        if (ctx.quantityMutations.get(key)?.operation === 'SET') ctx.deleteQuantityMutation(entityId, key);
      }
    },
    maskSet: () => { ctx.deletedQsets.add(`${entityId}:${qsetName}`); },
    setMutation: name => ctx.setQuantityMutation(entityId, overlayRowKey(entityId, qsetName, name), { operation: 'DELETE' }, [qsetName, name]),
    mutationId: generateMutationId,
    pushHistory: mutation => {
      ctx.stampSetOverlay(mutation, before);
      ctx.pushHistory(mutation);
    },
  });
}
