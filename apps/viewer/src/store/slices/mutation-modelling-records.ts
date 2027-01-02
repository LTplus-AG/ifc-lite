/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createModelMutationView } from '@/utils/model-mutation-view';
/**
 * Type objects, materials and layer sets written as ordinary undo history
 * (charter #6232, M2.5).
 *
 * `bim.store`'s modelling methods (`createModellingStoreBackendWithoutStoreys`) validate
 * and write through the `@ifc-lite/create` builders, but the script adapter
 * clears the undo history after a relationship write, because it has no
 * command to hang one undo step on. The Model workspace has one: a
 * transaction. So here the same methods run against the model's live editor
 * inside `runAtomic` (all or nothing), and every overlay record they wrote
 * (a created type, a rewritten or removed `IfcRel*`) is appended to the undo
 * stack. The surrounding transaction tags the lot as one step.
 *
 * An `IfcRel*` created earlier this session that an assignment empties is
 * forgotten by the overlay; its record is stashed so undo can put it back.
 * In a shared room the overlay delta is published like the script path does.
 */

import type { StoreApi } from 'zustand';
import { MutablePropertyView, StoreEditor, type Mutation, type NewEntity } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { readRelatedLists, removeProductInStore, removeProductWithPartsInStore } from '@ifc-lite/create';
import { createModellingStoreBackendWithoutStoreys, resolveLiveOwnerHistoryId } from '@ifc-lite/sdk';
import { roomSlotFor } from '@/lib/collab/room-model-target';
import { collectRoomTreeMoves } from '@/lib/collab/room-tree-moves.js';
import { noteSentTogether, sentByUs } from '@/lib/collab/sent-edits';
import { mirrorStoreOverlayDelta, snapshotOverlay } from '@/sdk/adapters/store-adapter-cost';
import type { ViewerState } from '../index.js';
import { withSessionEdits } from '@/lib/effective-entity';
import { completeEntitiesRemoval, completeEntityRemoval, mayBeDrawn } from './mutation-mesh-stash.js';
import { markUnmirrored, rememberPublishedEdit, rememberTreeMoves } from './mutation-room-history.js';

// Without the storey methods (#9200): storey edits have their own history path
// (`store-adapter-storey`), and leaving them out keeps the storey planners off
// the boot path, since this module loads at startup.
export type ModellingMethods = ReturnType<typeof createModellingStoreBackendWithoutStoreys>;
export type ModellingStore = Pick<StoreApi<ViewerState>, 'getState' | 'setState' | 'subscribe'>;

export interface ModelEditTarget {
  readonly modelId: string;
  readonly dataStore: IfcDataStore;
  readonly view: MutablePropertyView;
  readonly editor: StoreEditor;
}

/** Read-only target for planners: cold inspection must not register live edit state (#8947). */
export function readModelEditTarget(state: ViewerState, modelId: string): ModelEditTarget | null {
  const dataStore = state.models.get(modelId)?.ifcDataStore;
  if (!dataStore) return null;
  const view = state.mutationViews.get(modelId) ?? createModelMutationView(dataStore, modelId);
  const editor = state.storeEditors.get(modelId) ?? new StoreEditor(dataStore, view);
  return { modelId, dataStore, view, editor };
}

/** A model's parsed data, its mutation view and the store's cached editor, created on first use. */
export function modelEditTarget(state: ViewerState, modelId: string): ModelEditTarget | null {
  const dataStore = state.models.get(modelId)?.ifcDataStore;
  if (!dataStore) return null;
  let view = state.mutationViews.get(modelId);
  if (!view) {
    view = createModelMutationView(dataStore, modelId);
    state.registerMutationView(modelId, view);
  }
  let editor = state.storeEditors.get(modelId);
  if (!editor) {
    editor = new StoreEditor(dataStore, view);
    // A non-reactive cache, shared with the mutation slice (see its getOrCreateStoreEditor).
    state.storeEditors.set(modelId, editor);
  }
  return { modelId, dataStore, view, editor };
}

/**
 * Run `edit` against `modelId`'s modelling methods and record what it wrote
 * as undo history. Throws (writing nothing) when the model is not loaded or
 * a method refuses its input. `batchId` tags the records with the caller's
 * undo batch (a modeling transaction's) instead of one of their own.
 */
export function recordModellingEdit<T>(
  store: ModellingStore,
  modelId: string,
  edit: (methods: ModellingMethods, draft: StoreEditor) => T,
  batchId?: string,
): T {
  return recordModellingCommit(store, modelId, (editor, dataStore) =>
    editor.runAtomic((draft) => edit(createModellingStoreBackendWithoutStoreys(() => ({
      modelId,
      store: dataStore,
      editor: draft,
      mutationView: draft.getMutationView(),
      ownerHistoryId: resolveLiveOwnerHistoryId(dataStore, draft, draft.getMutationView()),
      globalIdScopes: [...store.getState().models].filter(([id]) => id !== modelId).flatMap(([id, model]) => model.ifcDataStore ? [{ dataStore: model.ifcDataStore, view: store.getState().mutationViews.get(id) ?? null }] : []),
    })), draft)), batchId);
}

/** Record an edit that owns its atomic transaction, with the same history and
 * room delta bookkeeping. Post-commit renderer effects remain with the caller. */
export function recordModellingCommit<T>(
  store: ModellingStore,
  modelId: string,
  commit: (editor: StoreEditor, dataStore: IfcDataStore) => T,
  batchId?: string,
): T {
  const state = store.getState();
  const target = modelEditTarget(state, modelId);
  if (!target) throw new Error(`No model loaded for id "${modelId}"`);
  return recordResolvedModellingCommit(store, target, commit, batchId);
}

/** The same compound history for adapters that also resolve legacy models. */
export function recordResolvedModellingCommit<T>(
  store: ModellingStore,
  target: ModelEditTarget,
  commit: (editor: StoreEditor, dataStore: IfcDataStore) => T,
  batchId?: string,
  appendOnly = false,
  /** Publish creation metadata with the room graph while the local overlay is still a draft. */
  publishCreated?: (result: T, view: MutablePropertyView) => void,
  registerBeforeRewrite?: (capture: () => void) => void,
  /** False keeps the edit local: it is recorded for undo but nothing is published to the room. */
  mirror = true,
): T {
  const state = store.getState();
  const { modelId } = target;
  const { dataStore, view, editor } = target;
  const room = mirror && roomSlotFor(state, modelId) ? snapshotOverlay(view) : null;
  // Ordinary builders start append-only. Rewrites/deletions retain id-based
  // bookkeeping because forgetting a record can remove earlier journal rows.
  const cursor = appendOnly ? view.getMutationCount() : 0;
  let seen = appendOnly ? null : new Set(view.getMutations().map(m => m.id));
  let overlayBefore = appendOnly ? null : new Map(view.getNewEntities().map(e => [e.expressId, e]));
  // Implicit joins promote an append to a rewrite only while its draft is
  // still unpublished. Non-joining additions never snapshot the session.
  registerBeforeRewrite?.(() => {
    if (seen !== null) return;
    seen = new Set(view.getMutations().map(m => m.id));
    overlayBefore = new Map(view.getNewEntities().map(e => [e.expressId, e]));
  });
  const run = () => {
    const prepared = room ? view.prepareAtomic(draft => {
      const draftEditor = new StoreEditor(dataStore, draft);
      const result = commit(draftEditor, dataStore);
      if (publishCreated) {
        // Room encoding reads the same staged records as the builder, without
        // exposing them to live model readers before publication succeeds.
        const stagedStore = { ...store, getState: () => {
          const current = store.getState();
          return { ...current, getMutationView: (id: string) => id === modelId ? draft : current.getMutationView(id) };
        } };
        mirrorStoreOverlayDelta(stagedStore, modelId, draftEditor, dataStore, room, 'modelling', () => publishCreated(result, draft));
      }
      return result;
    }, 'edit') : null;
    const result = prepared ? prepared.result : commit(editor, dataStore);
    prepared?.commit();
    try {
      if (room && !publishCreated) mirrorStoreOverlayDelta(store, modelId, editor, dataStore, room, 'modelling');
    } catch (error) {
      prepared?.rollback();
      throw error;
    }
    return result;
  };
  // The room can get the edits before the view has them.
  const { result, moves } = collectRoomTreeMoves(() => noteSentTogether(run));
  const written = seen === null ? view.getMutations(cursor) : view.getMutations().filter(m => !seen!.has(m.id));
  // Record the slots the room accepted from this commit, so that undo and redo publish them too (#14874, #15350).
  // An earlier session's history must never publish into a new room.
  if (room && state.collabSession) {
    for (const mutation of written) {
      if (mutation.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && sentByUs(view, mutation.id)) rememberPublishedEdit(mutation, state.collabSession);
    }
    if (moves.length > 0) rememberTreeMoves(written, state.collabSession, moves);
  }
  if (!mirror) markUnmirrored(written);
  if (overlayBefore) stashForgottenRecords(store, modelId, written, overlayBefore);
  store.getState().recordMutationBatch(modelId, written, batchId);
  return result;
}

/**
 * Take `objectIds` out of whatever IfcRelDefinesByType types them ("No
 * type"). A relationship left with no object is removed, as an assignment
 * that moves its last object does (`relateOneToManyInStore`).
 */
export function detachFromType(draft: StoreEditor, dataStore: IfcDataStore, objectIds: readonly number[]): void {
  const leaving = new Set(objectIds);
  for (const rel of readRelatedLists(dataStore, 'IfcRelDefinesByType', draft.getMutationView())) {
    if (!rel.relatedIds.some((id) => leaving.has(id))) continue;
    const remaining = rel.relatedIds.filter((id) => !leaving.has(id));
    if (remaining.length === 0) draft.removeEntity(rel.relId);
    else draft.setPositionalAttribute(rel.relId, 4, remaining.map((id) => `#${id}`));
  }
}

/** Undo of a DELETE_ENTITY restores an overlay-created record from `removedNewEntities`. */
function stashForgottenRecords(
  store: ModellingStore,
  modelId: string,
  written: readonly Mutation[],
  overlayBefore: ReadonlyMap<number, NewEntity>,
): void {
  const forgotten = written
    .filter((m) => m.type === 'DELETE_ENTITY' && overlayBefore.has(m.entityId))
    .map((m) => [`${modelId}:${m.entityId}`, overlayBefore.get(m.entityId)!] as const);
  if (forgotten.length === 0) return;
  store.setState((s) => ({ removedNewEntities: new Map([...(s.removedNewEntities ?? []), ...forgotten]) }));
}

/**
 * Delete `expressId` and the records only it used (its shape, placement, an opening that voided it, a material
 * usage only it had), as one batch of undo history (#12372). False when the entity is not live. The features that go
 * with their host leave the scene and the tree here; `expressId` itself is left to the caller.
 */
export function removeProductWithHistory(store: ModellingStore, target: ModelEditTarget, expressId: number, mirror = true): boolean {
  const { modelId, dataStore, view } = target;
  const removed = recordResolvedModellingCommit(store, target, (editor, source) => removeProductInStore(source, editor, expressId), undefined, false, undefined, undefined, mirror);
  for (const id of removed) {
    if (id === expressId) continue;
    const record = store.getState().removedNewEntities.get(`${modelId}:${id}`);
    const source = record ? null : dataStore.getEntity(id);
    // Edits made to a session record after its creation are not in the stash, so only its class is known.
    const entity = record ? { type: record.type, attributes: [] } : source && withSessionEdits(dataStore, id, source, view);
    if (entity && mayBeDrawn(entity)) completeEntityRemoval(store.getState, store.setState, modelId, id, record);
  }
  return removed.length > 0;
}

/**
 * Plan (and when `!preview`, delete) `expressId` and its non-shared decomposed parts
 * (`IfcRelAggregates` / `IfcRelNests`) in ONE planning pass and ONE undo batch, updating
 * the 3D scene and spatial tree in one batch pass.
 */
export function removeProductWithPartsWithHistory(
  store: ModellingStore | null,
  dataStore: IfcDataStore,
  modelId: string,
  expressId: number,
  existingView: MutablePropertyView | null,
  getEditor: () => StoreEditor | null,
  preview: boolean,
  mirror = true,
) {
  let committedView: MutablePropertyView | null = existingView;
  const outcome = removeProductWithPartsInStore(dataStore, null, expressId, {
    preview,
    view: existingView,
    runCommit: preview ? undefined : (apply) => {
      if (!store) throw new Error('bim.store.removeWithParts: removal requires a writable viewer store');
      const editor = getEditor();
      if (!editor) throw new Error(`bim.store.removeWithParts: no mutation view for model id "${modelId}"`);
      const view = editor.getMutationView();
      committedView = view;
      return recordResolvedModellingCommit(
        store,
        { modelId, editor, dataStore, view },
        (draft) => draft.runAtomic(apply),
        undefined,
        false,
        undefined,
        undefined,
        mirror,
      );
    },
  });
  if (preview || !store || !committedView || outcome.deletedIds.length === 0) return outcome;
  const elementSet = new Set(outcome.removed);
  const stashedNew = store.getState().removedNewEntities;
  const items: Array<{ expressId: number; record: NewEntity | null | undefined; mayBeDrawn: boolean }> = [];
  for (const id of outcome.deletedIds) {
    const record = stashedNew.get(`${modelId}:${id}`);
    const source = record ? null : dataStore.getEntity(id);
    const entity = record ? { type: record.type, attributes: [] } : source && withSessionEdits(dataStore, id, source, committedView);
    const drawn = Boolean(entity && mayBeDrawn(entity));
    if (drawn || elementSet.has(id)) items.push({ expressId: id, record, mayBeDrawn: drawn });
  }
  completeEntitiesRemoval(store.getState, store.setState, modelId, items);
  return outcome;
}
