/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { CollabSession } from '@ifc-lite/collab';
import type { Mutation } from '@ifc-lite/mutations';
import type { StoreApi } from 'zustand';
import { entityForPath, pathForEntity } from '@/lib/collab/entity-paths';
import { hostedHistory } from '@/lib/collab/room-hosted';
import type { ViewerState } from '../index.js';
import { bottomGapLike, clearGap, gapOver } from './mutation-history-gap.js';
import { fileLike, moveChangeSetEntries } from './mutation-history-record.js';
import { modelEditTarget } from './mutation-modelling-records.js';

interface HeldBatch {
  modelId: string;
  tag: string;
  records: { step: Mutation; path: string; row: unknown }[];
}

// Only the author has these steps. Keep them off Undo while the graph is
// invisible. A peer deleting and recreating a path creates a different Y.Map.
const suspended = new WeakMap<CollabSession, Set<HeldBatch>>();

export function holdHostedCreation(state: ViewerState, session: CollabSession, modelId: string, id: number): void {
  const store = state.models.get(modelId)?.ifcDataStore;
  if (!store?.sharedFile) return;
  const stack = state.undoStacks.get(modelId) ?? [];
  const creation = stack.find(step => step.type === 'CREATE_ENTITY' && step.entityId === id);
  const tag = creation && state.mutationBatchTags.get(creation.id);
  if (!tag) return;
  const batch = stack.filter(step => state.mutationBatchTags.get(step.id) === tag);
  if (hostedHistory(store, session, batch, false).length !== batch.length) return;
  const entities = session.doc.getMap('entities');
  const records: HeldBatch['records'] = [];
  for (const step of batch) {
    const path = pathForEntity(store, step.entityId);
    if (!path || !entities.has(path)) return;
    records.push({ step, path, row: entities.get(path) });
  }
  const held = suspended.get(session) ?? new Set<HeldBatch>();
  suspended.set(session, held.add({ modelId, tag, records }));
}

// A peer can edit a held row in place. Its Y.Map identity stays the same,
// but Undo must no longer remove any part of its creation (#14700, #14903).
export function invalidateHeldCreation(session: CollabSession, path: string): void {
  const held = suspended.get(session);
  if (!held) return;
  for (const batch of held) {
    if (batch.records.some(record => record.path === path)) held.delete(batch);
  }
}

/** Rebind only whole creations to the rebuilt model's numbers (#14903). */
export function restoreHeldCreations(api: StoreApi<ViewerState>, modelId: string): void {
  const state = api.getState(), session = state.collabSession;
  const held = session && suspended.get(session), store = state.models.get(modelId)?.ifcDataStore;
  if (!session || !held?.size || !store?.sharedFile) return;
  const entities = session.doc.getMap('entities');
  const original = state.undoStacks.get(modelId) ?? [];
  const stack = bottomGapLike([...original], original);
  const resumed: Mutation[] = [], tags = new Map(state.mutationBatchTags);
  for (const batch of held) {
    if (batch.modelId !== modelId) continue;
    if (batch.records.some(({ path, row }) => entities.get(path) !== row)) {
      held.delete(batch);
      continue;
    }
    const steps = batch.records.flatMap(({ step, path }) => {
      const entityId = entityForPath(store, path);
      return entityId === null ? [] : [{ ...step, entityId }];
    });
    if (steps.length !== batch.records.length) continue;
    held.delete(batch);
    if (hostedHistory(store, session, steps, false).length !== steps.length) continue;
    steps.forEach((step, i) => {
      fileLike(step, batch.records[i].step);
      tags.set(step.id, batch.tag);
    });
    // Insert the whole action before newer edits without reordering the
    // existing stack, whose records may have been recreated by the rebuild.
    let index = stack.findIndex(step => step.timestamp > steps.at(-1)!.timestamp);
    if (index < 0) index = stack.length;
    const next = stack[index] && tags.get(stack[index].id);
    while (next && index > 0 && tags.get(stack[index - 1].id) === next) index--;
    const resumedIds = new Set(batch.records.map(({ step }) => step.id));
    const beneath: Mutation | readonly Mutation[] = index > 0 ? stack[index - 1] : stack;
    const gap = gapOver(beneath);
    if (gap?.reason === 'changed' && gap.command && resumedIds.has(gap.command.id)) clearGap(beneath);
    stack.splice(index, 0, ...steps);
    resumed.push(...steps);
  }
  if (!resumed.length || !modelEditTarget(state, modelId)) return;
  api.setState(now => ({
    undoStacks: new Map(now.undoStacks).set(modelId, stack), mutationBatchTags: tags,
    dirtyModels: new Set(now.dirtyModels).add(modelId), mutationVersion: now.mutationVersion + 1,
    ...moveChangeSetEntries(now, resumed, 'redo'),
  }));
}
