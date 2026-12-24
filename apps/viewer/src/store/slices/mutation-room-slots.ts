/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Mutation, MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { encodeRoomAttributeValue, referencedExpressIds, withStepReferences } from '@/lib/collab/entity-reference-wire.js';
import { roomSlotFor } from '@/lib/collab/room-model-target.js';
import { attributeNamesForStore, referenceAttributeSlotsForStore } from '@/lib/collab/schema-attribute-names.js';
import { getModelForRef } from '@/sdk/adapters/model-compat';
import { ensureSourceRoomEntities } from '@/sdk/adapters/store-adapter-collab.js';
import { StoreEditor } from '@ifc-lite/mutations';
import type { ViewerState } from '../index.js';
import { wasSent } from '@/lib/collab/sent-edits.js';
import { movedEntityOf } from './mutation-room-history.js';

/** Give the room what it lacks of these records, and of all they refer to. Throws when it cannot take them. */
export function shareRecords(state: ViewerState, modelId: string, store: IfcDataStore, view: MutablePropertyView, ids: Iterable<number>): void {
  const editor = state.storeEditors.get(modelId) ?? new StoreEditor(store, view);
  if (!ensureSourceRoomEntities({ getState: () => state } as Parameters<typeof ensureSourceRoomEntities>[0], modelId, editor, ids, store)) {
    throw new Error('the room did not take it');
  }
}

/**
 * Publish the slot an undo or redo step wrote, for a step that added records (#14700). Its add published the slots
 * of the records it changed, such as the placement of a storey that had none, so taking the add back must too:
 * otherwise the room keeps a reference to a record that is gone.
 */
export function mirrorSlotStep(state: ViewerState, modelId: string, view: MutablePropertyView, mutation: Mutation, created: ReadonlySet<number>): void {
  const { type, entityId, attributeName } = mutation;
  // A move publishes the element's placement itself (`publishMove`).
  if (type !== 'UPDATE_POSITIONAL_ATTRIBUTE' || created.size === 0 || movedEntityOf(mutation) !== undefined) return;
  if (!roomSlotFor(state, modelId) || view.isDeleted(entityId)) return;
  const store = getModelForRef(state, modelId)?.ifcDataStore, index = Number(attributeName?.slice(1));
  const added = view.getNewEntity(entityId), record = added ?? store?.getEntity?.(entityId);
  if (!store || !record) return;
  const name = attributeNamesForStore(store, record.type)[index], mayRefer = referenceAttributeSlotsForStore(store, record.type)[index] ?? false;
  if (!name) return;
  const overrides = view.getPositionalMutationsForEntity(entityId);
  const own = added ? record.attributes[index] : withStepReferences(record.attributes[index], mayRefer);
  const value = (overrides?.has(index) ? overrides.get(index) : own) ?? null;
  shareRecords(state, modelId, store, view, referencedExpressIds(value, mayRefer));
  state.mirrorAttributeEdit(modelId, entityId, `bsi::ifc::prop::${name}`, encodeRoomAttributeValue(store, value, mayRefer));
}

/** A direction or an axis: a turn writes these, and the room has it as the placement of the element that was turned. */
export const isTurnedRecord = (type: string): boolean => /^IFC(DIRECTION|AXIS[12]PLACEMENT(2D|3D)?)$/i.test(type);

/** Publish the slot an undo or redo step of an edit wrote that the room took, whatever else its step did (#14874).
 * Without it the room keeps the edit, and with the next rebuild so does the model it was undone in. */
export function mirrorSentSlot(state: ViewerState, modelId: string, view: MutablePropertyView, mutation: Mutation): void {
  if (mutation.type !== 'UPDATE_POSITIONAL_ATTRIBUTE' || !wasSent(view, mutation.id) || !roomSlotFor(state, modelId) || !state.canCollabEdit()) return;
  const store = getModelForRef(state, modelId)?.ifcDataStore, { entityId } = mutation;
  const type = view.getNewEntityType(entityId) ?? store?.getEntity?.(entityId)?.type;
  if (type && !isTurnedRecord(type)) mirrorSlotStep(state, modelId, view, mutation, new Set([entityId]));
}
