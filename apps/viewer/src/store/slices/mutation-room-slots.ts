/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { stepString } from '@ifc-lite/data';
import type { Mutation, MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { encodeRoomAttributeValue, normalizeStepRealAttribute, referencedExpressIds, withStepReferences } from '@/lib/collab/entity-reference-wire.js';
import { referenceList, roomAttributeEdit } from '@/lib/collab/attribute-edit-wire.js';
import { pathForEntity } from '@/lib/collab/entity-paths.js';
import { rememberRoomAttributes } from '@/lib/collab/room-attribute-restore.js';
import { roomSlotFor } from '@/lib/collab/room-model-target.js';
import { attributeNamesForStore, referenceAttributeSlotsForStore } from '@/lib/collab/schema-attribute-names.js';
import { getModelForRef } from '@/sdk/adapters/model-compat';
import { ensureSourceRoomEntities } from '@/sdk/adapters/store-adapter-collab.js';
import { StoreEditor } from '@ifc-lite/mutations';
import type { ViewerState } from '../index.js';
import { isUnmirroredMutation, movedEntityOf, publishedInSession } from './mutation-room-history.js';

/** Give the room what it lacks of these records, and of all they refer to. Throws when it cannot take them. */
export function shareRecords(state: ViewerState, modelId: string, store: IfcDataStore, view: MutablePropertyView, ids: Iterable<number>): void {
  const editor = state.storeEditors.get(modelId) ?? new StoreEditor(store, view);
  if (!ensureSourceRoomEntities({ getState: () => state } as Parameters<typeof ensureSourceRoomEntities>[0], modelId, editor, ids, store)) {
    throw new Error('the room did not take it');
  }
}

/** A list of children that `prepareUnlinkReplay` publishes once the whole batch is through. */
const isChildList = ({ attributeName }: Mutation, type: string): boolean => attributeName === '@4' ? /^IFCRELCONTAINEDINSPATIALSTRUCTURE$/i.test(type)
  : attributeName === '@5' && /^IFCREL(AGGREGATES|NESTS)$/i.test(type);

/** Whether the step `mutation` belongs to is what deletes `id`: its undo brings both back, in some order. */
function deletedWith(state: ViewerState, modelId: string, mutation: Mutation, id: number): boolean {
  const tags = state.mutationBatchTags, tag = tags.get(mutation.id);
  return tag !== undefined && [state.undoStacks, state.redoStacks].some((stacks) => stacks.get(modelId)
    ?.some((each) => each.type === 'DELETE_ENTITY' && each.entityId === id && tags.get(each.id) === tag));
}

/** A reference or a list of them without records that someone else deleted meanwhile: the room cannot refer to those. */
function withoutGone(value: unknown, gone: (id: number) => boolean): unknown {
  const refersToGone = (item: unknown) => typeof item === 'string' && /^#[1-9]\d*$/.test(item) && gone(Number(item.slice(1)));
  if (Array.isArray(value)) return value.filter((item) => !refersToGone(item));
  return refersToGone(value) ? null : value;
}

/**
 * Publish the slot an undo or redo step wrote. The slots of a step that added records always go (#14700): its add
 * published those of the records it changed, such as the placement of a storey that had none, and otherwise the room
 * keeps a reference to a record that is gone. Those of another step go when this session published the edit (#14874).
 */
export function mirrorSlotStep(state: ViewerState, modelId: string, view: MutablePropertyView, mutation: Mutation, created: ReadonlySet<number> | null): void {
  const { type, entityId, attributeName } = mutation;
  // A move publishes the element's placement itself (`publishMove`); local-only batches never mirror raw STEP records.
  if (type !== 'UPDATE_POSITIONAL_ATTRIBUTE' || movedEntityOf(mutation) !== undefined || isUnmirroredMutation(mutation)) return;
  const adds = created !== null && created.size > 0;
  if (!adds && !(state.collabSession && publishedInSession(mutation, state.collabSession))) return;
  // Someone who can no longer edit undoes and redoes here only, as `mirrorHistoryStep` has it.
  if (!roomSlotFor(state, modelId) || !state.canCollabEdit() || view.isDeleted(entityId)) return;
  const store = getModelForRef(state, modelId)?.ifcDataStore, index = Number(attributeName?.slice(1));
  const added = view.getNewEntity(entityId), record = added ?? store?.getEntity?.(entityId);
  if (!store || !record || (!adds && state.mutationBatchTags.has(mutation.id) && isChildList(mutation, record.type))) return;
  const name = attributeNamesForStore(store, record.type)[index], mayRefer = referenceAttributeSlotsForStore(store, record.type)[index] ?? false;
  if (!name) return;
  const overrides = view.getPositionalMutationsForEntity(entityId);
  const raw = overrides?.has(index)
    ? overrides.get(index)
    : (added ? record.attributes[index] : (record.attributes[index] === '$' ? stepString('$') : withStepReferences(record.attributes[index], mayRefer)));
  const publish = (wire: unknown): void => {
    if (state.mirrorAttributeEdit(modelId, entityId, `bsi::ifc::prop::${name}`, wire) === false) throw new Error(`the room did not take #${entityId}.${name}`);
  };
  // Undo can bring back an edit by name that this one had replaced.
  const named = overrides?.has(index) ? undefined : view.getAttributeMutationsForEntity(entityId, true).find((edit) => edit.name === name);
  if (named) return publish(roomAttributeEdit(store, entityId, record.type, name, named.value).value);
  const normalized = normalizeStepRealAttribute(record.type, name, raw) ?? null;
  let ids = referencedExpressIds(normalized, mayRefer);
  let value: unknown = normalized;
  if (mayRefer && !adds) {
    const gone = (id: number) => view.isDeleted(id) && !deletedWith(state, modelId, mutation, id);
    if ([...ids].some(gone)) {
      value = withoutGone(normalized, gone);
      ids = referencedExpressIds(value, mayRefer);
    }
  }
  shareRecords(state, modelId, store, view, [entityId, ...ids]);
  publish(encodeRoomAttributeValue(store, value, mayRefer));
}

type Membership = 'RelatedObjects' | 'RelatedElements';

/** Refused text stays visible after Undo. Its predecessors are newest first (#15337). */
function replayMembers(
  view: MutablePropertyView, id: number, name: Membership, index: 4 | 5, source: unknown,
): unknown {
  const named = view.getAttributeMutationsForEntity(id, true).find(edit => edit.name === name);
  if (!named) {
    const positions = view.getPositionalMutationsForEntity(id);
    return withStepReferences(positions?.has(index) ? positions.get(index) : source, true);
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

/** #15350. Only the completed batch gives the final list. Moving a wall between
 * existing storeys can change both lists without ever emptying either. */
export function prepareUnlinkReplay(
  state: ViewerState, modelId: string, store: IfcDataStore, view: MutablePropertyView, targets: Iterable<Mutation>,
): ((current: ViewerState) => void) | undefined {
  const session = state.collabSession, slot = roomSlotFor(state, modelId);
  if (!session || !slot || !state.canCollabEdit()) return;
  const ids = new Map<number, Membership>();
  const local = { RelatedObjects: new Set<number>(), RelatedElements: new Set<number>() };
  for (const mutation of targets) {
    const { type, entityId, attributeName } = mutation;
    // Batches with additions already publish through mirrorSlotStep.
    if (type === 'CREATE_ENTITY') return;
    if (type === 'UPDATE_ATTRIBUTE' && (attributeName === 'RelatedObjects' || attributeName === 'RelatedElements')
      && isUnmirroredMutation(mutation)) local[attributeName].add(entityId);
    if (type !== 'UPDATE_POSITIONAL_ATTRIBUTE' || (attributeName !== '@4' && attributeName !== '@5')) continue;
    const name = attributeName === '@4' ? 'RelatedElements' : 'RelatedObjects';
    if (isUnmirroredMutation(mutation) || movedEntityOf(mutation) !== undefined) {
      local[name].add(entityId);
    } else if (publishedInSession(mutation, session)
      || (name === 'RelatedObjects' && Array.isArray(mutation.newValue) && mutation.newValue.length === 0)) {
      ids.set(entityId, name);
    }
  }
  if (!ids.size) return;
  return current => {
    if (current.collabSession !== session || roomSlotFor(current, modelId) !== slot || !current.canCollabEdit()
      || current.getMutationView(modelId) !== view || getModelForRef(current, modelId)?.ifcDataStore !== store) return;
    const restore: Array<() => void> = [];
    try {
      for (const [id, name] of ids) {
        if (local[name].has(id) || view.isDeleted(id)) continue;
        const record = view.getNewEntity(id) ?? store.getEntity?.(id);
        const index = name === 'RelatedElements' ? 4 : 5;
        if (!record) continue;
        const type = record.type.toUpperCase();
        const matches = name === 'RelatedElements' ? type === 'IFCRELCONTAINEDINSPATIALSTRUCTURE'
          : type === 'IFCRELAGGREGATES' || type === 'IFCRELNESTS';
        if (!matches || attributeNamesForStore(store, record.type)[index] !== name) continue;
        const value = replayMembers(view, id, name, index, record.attributes[index]);
        if (!Array.isArray(value)) throw new Error(`Invalid #${id}.${name}`);
        // Joined records already have room paths. Never send an unresolved local id to the STEP owner.
        const encoded = encodeRoomAttributeValue(store, value, true, child => {
          const path = pathForEntity(store, child);
          if (!path) throw new Error(`Missing room path for #${child}`);
          return path;
        });
        restore.push(rememberRoomAttributes(session, store, id));
        if (current.mirrorAttributeEdit(modelId, id, `bsi::ifc::prop::${name}`, encoded) === false) {
          throw new Error(`the room did not take #${id}.${name}`);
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
