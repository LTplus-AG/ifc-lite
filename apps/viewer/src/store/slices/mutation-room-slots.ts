/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { stepString } from '@ifc-lite/data';
import type { Mutation, MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { encodeRoomAttributeValue, normalizeStepRealAttribute, referencedExpressIds, withStepReferences } from '@/lib/collab/entity-reference-wire.js';
import { roomSlotFor } from '@/lib/collab/room-model-target.js';
import { attributeNamesForStore, referenceAttributeSlotsForStore } from '@/lib/collab/schema-attribute-names.js';
import { getModelForRef } from '@/sdk/adapters/model-compat';
import { ensureSourceRoomEntities } from '@/sdk/adapters/store-adapter-collab.js';
import { StoreEditor } from '@ifc-lite/mutations';
import type { ViewerState } from '../index.js';
import { isUnmirroredMutation, movedEntityOf } from './mutation-room-history.js';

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
  // A move publishes the element's placement itself (`publishMove`); local-only batches never mirror raw STEP records.
  if (type !== 'UPDATE_POSITIONAL_ATTRIBUTE' || created.size === 0 || movedEntityOf(mutation) !== undefined || isUnmirroredMutation(mutation)) return;
  // Someone who can no longer edit undoes and redoes here only, as `mirrorHistoryStep` has it.
  if (!roomSlotFor(state, modelId) || !state.canCollabEdit() || view.isDeleted(entityId)) return;
  const store = getModelForRef(state, modelId)?.ifcDataStore, index = Number(attributeName?.slice(1));
  const added = view.getNewEntity(entityId), record = added ?? store?.getEntity?.(entityId);
  if (!store || !record) return;
  const name = attributeNamesForStore(store, record.type)[index], mayRefer = referenceAttributeSlotsForStore(store, record.type)[index] ?? false;
  if (!name) return;
  const overrides = view.getPositionalMutationsForEntity(entityId);
  const raw = overrides?.has(index)
    ? overrides.get(index)
    : (added ? record.attributes[index] : (record.attributes[index] === '$' ? stepString('$') : withStepReferences(record.attributes[index], mayRefer)));
  const value = normalizeStepRealAttribute(record.type, name, raw) ?? null;
  shareRecords(state, modelId, store, view, [entityId, ...referencedExpressIds(value, mayRefer)]);
  if (state.mirrorAttributeEdit(modelId, entityId, `bsi::ifc::prop::${name}`, encodeRoomAttributeValue(store, value, mayRefer)) === false) {
    throw new Error(`the room did not take #${entityId}.${name}`);
  }
}
