/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { QuantitySet } from '@ifc-lite/data';
import type { QuantityOverlayContext } from './quantity-overlay-ops.js';
import type { EntityOverlayStateRefs } from './entity-overlay-ops.js';
import { stringAttributeValue } from './created-entity-attributes.js';
import { isBaseSetMasked, recordDeletedSetIds } from './deleted-set-records.js';
import { recordId } from './detached-sets.js';
import { overlayRowKey, overlayRowsOfSet } from './overlay-row-key.js';
import { attributeKey, generateMutationId, type Mutation, type QuantityMutation } from './types.js';

export interface QuantityMemberDeleteState {
  modelId: string;
  entityId: number;
  qsetName: string;
  quantName: string;
  baseQsets: QuantitySet[];
  entityQsets?: Map<string, QuantitySet>;
  /** Whether the session wrote this quantity as an edit: how a quantity added to a set of the file is held. */
  addedInSession(): boolean;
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
  if (!existsInBase && !existsInNew && !state.addedInSession()) return null;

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
  /** Already matched by current name, even if the extractor still reports the file name. */
  targets: QuantitySet[];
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
  if (state.targets.length) state.maskSet();
  for (const qset of state.targets) {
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
  // A file set hidden by a whole-set deletion holds nothing to remove: a member tombstone would
  // publish over the set's tombstone and bring its other members back.
  const baseQsets = ctx.getBaseQuantitiesForEntity(entityId)
    .filter(qset => !isBaseSetMasked(ctx.deletedQsets, ctx.deletedQsetRecords, entityId, qset));
  // Without a reader the file may hold this quantity too, unless the whole set is already masked (#14977).
  const mark = markDeleted || (!skipHistory && !ctx.hasQuantityBase() && !ctx.deletedQsets.has(`${entityId}:${qsetName}`));
  const deleted = deleteQuantityMember({
    modelId: ctx.modelId,
    entityId,
    qsetName,
    quantName,
    baseQsets,
    entityQsets: ctx.newQsets.get(entityId),
    // Only while a set of the file is still attached: a detached or deleted one holds nothing to remove.
    addedInSession: () => !ctx.deletedQsets.has(`${entityId}:${qsetName}`)
      && baseQsets.some(qset => qset.name === qsetName)
      && ctx.quantityMutations.get(overlayRowKey(entityId, qsetName, quantName))?.operation === 'SET',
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
  ctx: QuantityOverlayContext & Pick<EntityOverlayStateRefs, 'attributeMutations' | 'positionalAttrMutations'>,
  entityId: number,
  qsetName: string,
): Mutation {
  ctx.refuseParameterValues(entityId, qsetName, 'delete');
  const before = ctx.captureSetOverlay('quantity', entityId, qsetName);
  const visible = ctx.getBaseQuantitiesForEntity(entityId)
    .filter(qset => !isBaseSetMasked(ctx.deletedQsets, ctx.deletedQsetRecords, entityId, qset));
  const named = visible.filter(qset => qset.name === qsetName);
  // A file-only reader can still list a renamed sibling under the deleted name (#15076).
  // Keep the original objects since their native IDs can be non-enumerable.
  const current = named.filter(qset => {
    const id = recordId(qset);
    if (id === undefined) return true;
    const slots = ctx.positionalAttrMutations.get(id);
    const edit = slots?.has(2) ? slots.get(2) : ctx.attributeMutations.get(attributeKey(id, 'Name'))?.value;
    return edit === undefined || stringAttributeValue(edit) === qsetName;
  });
  // A file-only caller can delete by the old name when no set currently bears it (#14842).
  const liveBaseQsets = current.length ? current : named;
  const willBind = Boolean(ctx.deletedQsetRecords) && liveBaseQsets.length > 0 && liveBaseQsets.every(qset => recordId(qset) !== undefined);
  let bound = false;
  return deleteQuantitySetOverlay({
    modelId: ctx.modelId,
    entityId,
    qsetName,
    targets: liveBaseQsets,
    entityQsets: ctx.newQsets.get(entityId),
    deleteEntityQsets: () => { ctx.newQsets.delete(entityId); },
    deleteValues: () => {
      for (const key of overlayRowsOfSet(ctx.quantityKeysByEntity.get(entityId), entityId, qsetName)) {
        if (willBind || ctx.quantityMutations.get(key)?.operation === 'SET') ctx.deleteQuantityMutation(entityId, key);
      }
    },
    maskSet: () => {
      ctx.deletedQsets.add(`${entityId}:${qsetName}`);
      bound = recordDeletedSetIds(ctx.deletedQsetRecords, entityId, qsetName, liveBaseQsets);
    },
    setMutation: name => {
      if (!bound) ctx.setQuantityMutation(entityId, overlayRowKey(entityId, qsetName, name), { operation: 'DELETE' }, [qsetName, name]);
    },
    mutationId: generateMutationId,
    pushHistory: mutation => {
      ctx.stampSetOverlay(mutation, before);
      ctx.pushHistory(mutation);
    },
  });
}
