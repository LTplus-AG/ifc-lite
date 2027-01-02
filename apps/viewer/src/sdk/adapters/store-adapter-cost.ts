/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MutablePropertyView, NewEntity, StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { createCostStoreBackend, EntityRef } from '@ifc-lite/sdk';
import { attributeNamesForStore, referenceAttributeSlotsForStore } from '@/lib/collab/schema-attribute-names.js';
import { encodeRoomAttributeValue, normalizeStepRealAttribute, referencedExpressIds } from '@/lib/collab/entity-reference-wire.js';
import { pathForEntity } from '@/lib/collab/entity-paths.js';
import { rollbackRoomEntries, type SavedRoomEntry } from '@/lib/collab/quantity-set-send.js';
import { rememberRoomAttributes } from '@/lib/collab/room-attribute-restore.js';
import { roomSlotFor } from '@/lib/collab/room-model-target.js';
import { mirrorTreeMoves } from '@/lib/collab/room-tree-moves.js';
import { isTreeRelation, treeBefore } from '@/lib/collab/tree-relations.js';
import { getMutationViewForModel, normalizeMutationModelId } from './mutation-view.js';
import { ensureSourceRoomEntities } from './store-adapter-collab.js';
import { collectOverlayMetadataDelta, mirrorOverlayMetadataDelta } from './store-adapter-metadata.js';
import type { StoreApi } from './types.js';
import { mutationDenial } from '../../store/mutation-permission.js';

type CostMethods = ReturnType<typeof createCostStoreBackend>;

export interface OverlaySnapshot {
  created: ReadonlySet<number>;
  deleted: ReadonlySet<number>;
  positional: ReadonlyMap<number, string>;
  /** The added records that place elements in the tree: an edit can leave nothing of one. */
  relations: ReadonlyMap<number, NewEntity>;
  seenMutations: ReadonlySet<string>;
}

export function snapshotOverlay(view: MutablePropertyView | null): OverlaySnapshot {
  if (!view) return { created: new Set(), deleted: new Set(), positional: new Map(), relations: new Map(), seenMutations: new Set() };
  const positional = new Map<number, string>(), added = view.getNewEntities(), mutations = view.getMutations();
  const ids = new Set([
    ...added.map(entity => entity.expressId),
    ...mutations.map(mutation => mutation.entityId),
  ]);
  for (const id of ids) {
    const entries = [...(view.getPositionalMutationsForEntity(id) ?? [])];
    if (entries.length > 0) positional.set(id, JSON.stringify(entries));
  }
  return {
    created: new Set(added.map(entity => entity.expressId)),
    deleted: new Set(view.getTombstones()),
    positional,
    relations: new Map(added.filter(({ type }) => isTreeRelation(type)).map(entity => [entity.expressId, entity])),
    seenMutations: new Set(mutations.map(mutation => mutation.id)),
  };
}

/**
 * Publish what one cost-authoring call changed in the overlay into a shared
 * room, through the same primitives `bim.store.addEntity` /
 * `setPositionalAttribute` / `removeEntity` use (#5008): new records
 * (schedule, item, value, quantity, and the `IfcRel*` rows the builders
 * author) are materialized with their references, tombstones are mirrored as
 * removals, and rewritten reference slots on existing records are mirrored
 * as attribute edits carrying room paths, never local express ids.
 */
export function mirrorStoreOverlayDelta(
  store: StoreApi,
  modelId: string,
  editor: StoreEditor,
  dataStore: IfcDataStore,
  before: OverlaySnapshot,
  /** Names the surface in the publish failure, e.g. 'cost' or 'structural'. */
  label: string,
  afterCreate?: () => void,
): void {
  const state = store.getState();
  const view = getMutationViewForModel(store, modelId);
  if (!view) return;
  const created = view.getNewEntities().map(entity => entity.expressId).filter(id => !before.created.has(id));
  const isNew = new Set(created);
  const removed = [...view.getTombstones()].filter(id => !before.deleted.has(id));
  const edits: Array<{ id: number; name: string; value: unknown; mayRefer: boolean }> = [];
  const roots = new Set<number>(created);
  for (const id of new Set(view.getMutations().map(mutation => mutation.entityId))) {
    if (isNew.has(id) || view.isDeleted(id)) continue;
    const positions = view.getPositionalMutationsForEntity(id), previous = before.positional.get(id);
    if (!positions || JSON.stringify([...positions]) === previous) continue;
    const type = (view.getNewEntity(id) ?? dataStore.getEntity?.(id))?.type ?? dataStore.entities.getTypeName(id);
    const names = attributeNamesForStore(dataStore, type);
    const referenceSlots = referenceAttributeSlotsForStore(dataStore, type);
    roots.add(id);
    for (const [index, value] of positions) {
      const mayRefer = referenceSlots[index] ?? false;
      for (const refId of referencedExpressIds(value, mayRefer)) roots.add(refId);
      if (names[index]) {
        edits.push({
          id,
          name: `bsi::ifc::prop::${names[index]}`,
          value: normalizeStepRealAttribute(type, names[index], value) ?? null,
          mayRefer,
        });
      }
    }
  }
  const metadata = collectOverlayMetadataDelta(view, before.seenMutations, dataStore);
  for (const id of metadata.entityIds) roots.add(id);
  if (created.length + removed.length + edits.length === 0 && metadata.entityIds.size === 0) return;
  const editedIds = [...new Set(edits.map(edit => edit.id))];
  const alreadyMaterialized = new Set(editedIds.filter(id => pathForEntity(dataStore, id) !== null));
  const tree = treeBefore(dataStore, {
    isDeleted: id => before.deleted.has(id),
    getNewEntity: id => before.relations.get(id),
    getPositionalMutationsForEntity: id => new Map<number, unknown>(JSON.parse(before.positional.get(id) ?? '[]')),
  }, [...created, ...editedIds, ...removed]);
  // One room transaction: what was sent before a refusal is taken back before anyone sees it (#14700).
  let failure: unknown;
  const published = ensureSourceRoomEntities(store, modelId, editor, roots, dataStore, undefined, () => {
    // What the room held, not what the file says: that can name records the room never got.
    const restore = [...alreadyMaterialized].map(id => rememberRoomAttributes(state.collabSession, dataStore, id));
    let takeBackMoves = () => {}, tried = 0;
    const savedMetadata: SavedRoomEntry[] = [];
    try {
      if (created.length > 0) afterCreate?.();
      for (const id of editedIds) {
        if (!pathForEntity(dataStore, id)) {
          throw new Error(`bim.store: the ${label} edit on #${id} could not be published to the room`);
        }
      }
      for (const { id, name, value, mayRefer } of edits) {
        if (!alreadyMaterialized.has(id)) continue;
        if (state.mirrorAttributeEdit(modelId, id, name, encodeRoomAttributeValue(dataStore, value, mayRefer)) === false) {
          throw new Error(`bim.store: the ${label} edit on #${id}.${name} could not be published to the room`);
        }
      }
      mirrorOverlayMetadataDelta(store, modelId, dataStore, view, metadata, label, savedMetadata);
      // Before the removals: a storey takes the places of all it still holds with it.
      takeBackMoves = mirrorTreeMoves(state, modelId, dataStore, view, tree);
      for (const id of removed) {
        tried += 1;
        state.mirrorEntityRemove(modelId, id);
      }
    } catch (error) {
      failure = error;
      // First what is gone, for the rest to go back to. The one that failed too: it can have left the room before it did.
      for (const id of removed.slice(0, tried).reverse()) {
        try { state.mirrorEntityRestore(modelId, id); }
        catch (restoreError) { console.error(`could not bring back #${id}`, restoreError); }
      }
      try { takeBackMoves(); }
      catch (restoreError) { console.error('could not take back where the moved elements belong', restoreError); }
      if (state.collabSession) rollbackRoomEntries(state.collabSession.doc, savedMetadata);
      for (const putBack of restore) putBack();
      throw error;
    }
  });
  if (published) return;
  if (created.length === 0 && failure) throw failure;
  throw new Error(created.length > 0
    ? `bim.store: the new ${label} entities could not be published to the room`
    : `bim.store: the ${label} edits could not be published to the room`);
}

/**
 * Wrap every cost-authoring method so the viewer's undo history, dirty flag
 * and collaboration room observe it. The four CREATE calls push the same
 * undo/redo/dirty/version-bump tail `addColumn`/etc. push
 * (`pushCreateEntityUndo`, mutation-cost-undo.ts). The other five rewrite or
 * remove EXISTING relationships rather than creating one entity; the backend
 * marks dirty and clears the undo/redo stacks (`markCostRelationshipMutation`)
 * only when a call actually changed the overlay.
 */
/**
 * The collab gate + shared-room mirroring every factory-backed `bim.store`
 * authoring surface needs. Cost (#4857) and structural (#5167) both spread a
 * shared SDK factory into the adapter, which bypasses the `assertCanEdit` and
 * room-publication path the hand-written element methods get — so the wrapper
 * lives here once rather than being re-derived per surface.
 */
export function createStoreMutationTracker(
  store: StoreApi,
  resolve: (modelId: string) => { editor: StoreEditor; dataStore: IfcDataStore } | null,
  label: string,
) {
  // Collab role gate BEFORE the local commit, once here so no method can be
  // added later without it.
  const assertCanEdit = (modelId: string): void => {
    const denial = mutationDenial(store.getState(), modelId);
    if (denial) throw new Error(denial);
  };
  const isSharedRoomModel = (modelId: string): boolean => {
    const state = store.getState();
    return roomSlotFor(state, normalizeMutationModelId(state, modelId)) !== null;
  };
  const tracked = <A extends [string, ...unknown[]], R>(
    fn: (...args: A) => R,
    after: (modelId: string, result: R) => void,
  ) => (...args: A): R => {
    const modelId = args[0];
    assertCanEdit(modelId);
    const before = isSharedRoomModel(modelId) ? snapshotOverlay(getMutationViewForModel(store, modelId)) : null;
    const result = fn(...args);
    after(modelId, result);
    if (before) {
      const target = resolve(modelId);
      if (target) mirrorStoreOverlayDelta(store, modelId, target.editor, target.dataStore, before, label);
    }
    return result;
  };
  const create = <A extends [string, ...unknown[]]>(ifcType: string | ((ref: EntityRef) => string), fn: (...args: A) => EntityRef) =>
    tracked(fn, (_modelId, ref: EntityRef) => store.getState().pushCreateEntityUndo(ref.modelId, ref.expressId, typeof ifcType === 'function' ? ifcType(ref) : ifcType));
  // The backend itself reports a relationship rewrite only when the overlay
  // actually changed; the wrapper only mirrors.
  const relationship = <A extends [string, ...unknown[]], R>(fn: (...args: A) => R) => tracked(fn, () => {});
  return { create, relationship };
}

export function withCostMutationTracking(
  methods: CostMethods,
  store: StoreApi,
  resolve: (modelId: string) => { editor: StoreEditor; dataStore: IfcDataStore } | null,
): CostMethods {
  const { create, relationship } = createStoreMutationTracker(store, resolve, 'cost');
  return {
    ...methods,
    addCostSchedule: create('IFCCOSTSCHEDULE', methods.addCostSchedule),
    addCostItem: create('IFCCOSTITEM', methods.addCostItem),
    addCostValue: create('IFCCOSTVALUE', methods.addCostValue),
    addCostQuantity: create('IFCPHYSICALSIMPLEQUANTITY', methods.addCostQuantity),
    nestCostItems: relationship(methods.nestCostItems),
    assignCostItemsToSchedule: relationship(methods.assignCostItemsToSchedule),
    assignToCostItem: relationship(methods.assignToCostItem),
    setCostItemValues: relationship(methods.setCostItemValues),
    removeCostEntity: relationship(methods.removeCostEntity),
  };
}
