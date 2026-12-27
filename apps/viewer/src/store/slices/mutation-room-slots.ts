/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { stepString } from '@ifc-lite/data';
import type { Mutation, MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { encodeRoomAttributeValue, normalizeStepRealAttribute, referencedExpressIds, withStepReferences } from '@/lib/collab/entity-reference-wire.js';
import { referenceList } from '@/lib/collab/attribute-edit-wire.js';
import { pathForEntity } from '@/lib/collab/entity-paths.js';
import { rememberRoomAttributes } from '@/lib/collab/room-attribute-restore.js';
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

/** Refused text stays visible after Undo. Its predecessors are newest first (#15337). */
function replayRelatedObjects(view: MutablePropertyView, id: number, source: unknown): unknown {
  const named = view.getAttributeMutationsForEntity(id, true).find(edit => edit.name === 'RelatedObjects');
  if (!named) {
    const positions = view.getPositionalMutationsForEntity(id);
    return withStepReferences(positions?.has(5) ? positions.get(5) : source, true);
  }
  for (const candidate of [named.value, ...(named.earlierLists ?? [])]) {
    if (typeof candidate === 'string') {
      const refs = referenceList(candidate.trim());
      if (refs) return refs;
    } else if (Array.isArray(candidate)) {
      // A positional [] is a room unlink even though named "()" is refused.
      const refs = withStepReferences(candidate, true);
      if (Array.isArray(refs) && refs.every(ref => typeof ref === 'string' && /^#[1-9]\d*$/.test(ref))) return refs;
    }
  }
  return withStepReferences(source, true);
}

/** #15350. An empty write identifies the relationship, but only the completed batch gives its value. */
export function prepareUnlinkReplay(
  state: ViewerState, modelId: string, store: IfcDataStore, view: MutablePropertyView, targets: Iterable<Mutation>,
): ((current: ViewerState) => void) | undefined {
  const session = state.collabSession, slot = roomSlotFor(state, modelId);
  if (!session || !slot || !state.canCollabEdit()) return;
  const ids = new Set<number>(), local = new Set<number>();
  for (const mutation of targets) {
    // Batches with additions already publish through mirrorSlotStep.
    if (mutation.type === 'CREATE_ENTITY') return;
    if (mutation.type === 'UPDATE_ATTRIBUTE' && mutation.attributeName === 'RelatedObjects'
      && isUnmirroredMutation(mutation)) local.add(mutation.entityId);
    if (mutation.type !== 'UPDATE_POSITIONAL_ATTRIBUTE' || mutation.attributeName !== '@5') continue;
    if (isUnmirroredMutation(mutation) || movedEntityOf(mutation) !== undefined) local.add(mutation.entityId);
    else if (Array.isArray(mutation.newValue) && mutation.newValue.length === 0) ids.add(mutation.entityId);
  }
  if (!ids.size) return;
  return current => {
    if (current.collabSession !== session || roomSlotFor(current, modelId) !== slot || !current.canCollabEdit()
      || current.getMutationView(modelId) !== view || getModelForRef(current, modelId)?.ifcDataStore !== store) return;
    const restore: Array<() => void> = [];
    try {
      for (const id of ids) {
        if (local.has(id) || view.isDeleted(id)) continue;
        const record = view.getNewEntity(id) ?? store.getEntity?.(id);
        if (!record || !/^(IFCRELAGGREGATES|IFCRELNESTS)$/i.test(record.type)
          || attributeNamesForStore(store, record.type)[5] !== 'RelatedObjects') continue;
        const value = replayRelatedObjects(view, id, record.attributes[5]);
        if (!Array.isArray(value)) throw new Error(`Invalid #${id}.RelatedObjects`);
        // Joined records already have room paths. Never send an unresolved local id to the STEP owner.
        const encoded = encodeRoomAttributeValue(store, value, true, child => {
          const path = pathForEntity(store, child);
          if (!path) throw new Error(`Missing room path for #${child}`);
          return path;
        });
        restore.push(rememberRoomAttributes(session, store, id));
        if (current.mirrorAttributeEdit(modelId, id, 'bsi::ifc::prop::RelatedObjects', encoded) === false) {
          throw new Error(`the room did not take #${id}.RelatedObjects`);
        }
      }
    } catch (error) {
      for (const putBack of restore.reverse()) {
        try { putBack(); }
        catch (restoreError) { console.error('could not restore room attributes', restoreError); }
      }
      throw error;
    }
  };
}
