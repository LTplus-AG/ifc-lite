/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The wall-resize and Split-tool actions of `mutationSlice`: the resize
 * commit, the read-only endpoint / projection / footprint readers the
 * overlays draw from, and the wall, linear and slab split commits.
 */

import { effectiveStoreyId } from '@/lib/effective-storey';
import {
  resolveWallEditChain,
  projectOntoWallAxis,
} from '@/lib/placement-edit.js';
import {
  resolveLinearElementChain,
  projectOntoLinearAxis,
} from '@/lib/linear-element-edit.js';
import { resolveSlabEditChain } from '@/lib/slab-edit.js';
import { readWallMetres, refreshWallMeshIn, resizeWallMetres } from './mutation-wall-resize.js';
import { resolveSplitTarget, splitUnavailableKey } from '@/lib/split-target.js';
import { splitLinear, splitWall } from './mutation-split.js';
import { splitSlab } from './mutation-split-slab.js';
import { mutationDenial, mutationDenialKey, mutationPermission } from '../mutation-permission.js';
import {
  alongAxis,
  getOrCreateStoreEditor,
  resolveEditReadContext,
  writeView,
  type MutationApi,
  type MutationGet,
  type MutationSet,
} from './mutationSlice.editor.js';
import type { MutationSlice } from './mutationSlice.types.js';

type SplitActions = Pick<MutationSlice,
  | 'resizeWall' | 'refreshWallMesh' | 'readSplitTarget' | 'readWallEndpoints' | 'readWallSplitProjection'
  | 'splitWallAtDistance' | 'readLinearElementSplitProjection' | 'splitLinearElementAtDistance'
  | 'readSlabFootprint' | 'splitSlabByLine'>;

export const createSplitActions = (set: MutationSet, get: MutationGet, api: MutationApi): SplitActions => ({
  resizeWall: (modelId, expressId, newStart, newEnd, batchId) => {
    const denial = mutationDenial(get(), modelId);
    if (denial) return { ok: false, reason: denial };
    const view = writeView(get, modelId);
    if (!view) return { ok: false, reason: 'Model has no editable mutation view yet' };
    const editor = getOrCreateStoreEditor(get, set, modelId);
    if (!editor) return { ok: false, reason: 'Failed to resolve store editor' };
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    if (!dataStore) return { ok: false, reason: `No model loaded for id "${modelId}"` };
    const result = resizeWallMetres(api, { dataStore, view, editor }, modelId, expressId, newStart, newEnd, batchId);
    // A drag rebuilds the mesh once, on release; a one-off resize right away.
    if (result.ok && batchId === undefined) get().refreshWallMesh(modelId, expressId);
    return result;
  },

  refreshWallMesh: (modelId, expressId) => refreshWallMeshIn(get, modelId, expressId),

  readSplitTarget: (modelId, expressId) => {
    const permission = mutationPermission(get(), modelId);
    if (!permission.allowed) return { ok: false, reasonKey: mutationDenialKey(permission.reason) };
    const ctx = resolveEditReadContext(get, set, modelId);
    if (!ctx) return { ok: false, reasonKey: mutationDenialKey('model-unavailable') };
    const target = resolveSplitTarget(ctx.dataStore, ctx.view, ctx.editor, expressId, ctx.scale);
    return target.ok ? { ok: true, kind: target.kind } : { ok: false, reasonKey: splitUnavailableKey(target.code) };
  },

  readWallEndpoints: (modelId, expressId) => {
    // Same lazy-create pattern as `readEntityRotation` /
    // `readEntityPosition` — handles need to surface on first
    // selection, not after an unrelated mutation has primed the
    // editor cache.
    const view = get().mutationViews.get(modelId);
    const editor = view ? getOrCreateStoreEditor(get, set, modelId) : null;
    const dataStore = get().models.get(modelId)?.ifcDataStore;
    const wall = view && editor && dataStore ? readWallMetres({ dataStore, view, editor }, expressId) : null;
    return wall ? { start: wall.start, end: wall.end, thickness: wall.thickness, height: wall.height } : null;
  },

  readWallSplitProjection: (modelId, expressId, cursorStoreyLocal) => {
    const ctx = resolveEditReadContext(get, set, modelId);
    const chain = ctx && resolveWallEditChain(ctx.dataStore, ctx.view, ctx.editor, expressId, ctx.scale);
    if (!chain) return null;
    const distance = projectOntoWallAxis(chain, cursorStoreyLocal);
    // Walls lie on a storey plane (refDirection.z === 0 by the builder's
    // contract), but whatever the IFC says is surfaced as-is.
    const [dx, dy, dz] = chain.refDirection;
    const cutPoint = alongAxis(chain.startCoordinates, chain.refDirection, distance);
    return { distance, length: chain.wallLength, cutPoint, axis: [dx, dy, dz] };
  },

  splitWallAtDistance: (modelId, expressId, distanceFromStart) =>
    splitWall(get, (id) => getOrCreateStoreEditor(get, set, id), modelId, expressId, distanceFromStart, api),

  readLinearElementSplitProjection: (modelId, expressId, cursorStoreyLocal) => {
    const ctx = resolveEditReadContext(get, set, modelId);
    const chain = ctx && resolveLinearElementChain(ctx.dataStore, ctx.view, ctx.editor, expressId, ctx.scale);
    if (!chain) return null;
    const distance = projectOntoLinearAxis(chain, cursorStoreyLocal);
    const cutPoint = alongAxis(chain.startCoordinates, chain.axisDirection, distance);
    return { distance, length: chain.depth, cutPoint, axis: chain.axisDirection, elementType: chain.elementType };
  },

  splitLinearElementAtDistance: (modelId, expressId, distanceFromStart) =>
    splitLinear(get, (id) => getOrCreateStoreEditor(get, set, id), modelId, expressId, distanceFromStart, api),

  readSlabFootprint: (modelId, expressId) => {
    const ctx = resolveEditReadContext(get, set, modelId);
    const chain = ctx && resolveSlabEditChain(ctx.dataStore, ctx.view, ctx.editor, expressId, ctx.scale);
    if (!ctx || !chain) return null;
    const { dataStore, view } = ctx;
    const storeyId = effectiveStoreyId(dataStore, view, expressId);
    const storeyElevation = (storeyId !== undefined ? dataStore.spatialHierarchy?.storeyElevations?.get(storeyId) : undefined) ?? 0;
    return { footprint: chain.footprint, elementType: chain.elementType, storeyElevation, thickness: chain.thickness };
  },

  splitSlabByLine: (modelId, expressId, cutA, cutB) =>
    splitSlab(get, (id) => getOrCreateStoreEditor(get, set, id), modelId, expressId, cutA, cutB, api),
});
