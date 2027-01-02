/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { RefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer/core';
import type { MeshData } from '@ifc-lite/geometry';
import type { IfcDataStore } from '@ifc-lite/parser';
import { createPlacedEntityBoundsLookup, placedBoundsExcludingTypes } from '@/lib/model-placement/selection-bounds';
import { useViewerStore, resolveEntityRef } from '@/store';
import { isGeometryLoadStreaming } from '@/lib/pick-gating';
import { combineEntityBounds, fitAllBounds, hiddenModelIds, instancedPassDrawn, noModelShown } from '@/lib/visibility/visible-bounds';
import { opfsFlatEntityIds } from '@/services/opfs-cache/opfs-analysis-backing';
import { gaussianFitBox } from '@/hooks/ingest/gaussianAssets';
import { typeNameOfGlobalId, toGlobalIdFromModels } from '@/store/globalId';
import { expandToGeometryBearingIds } from '../../../utils/aggregation.js';
import { hasNoRenderableTarget } from '@/lib/presentation/resolvePresentationIds';
import type { BoundingBox3D } from '../../../utils/viewportUtils.js';
import { visibleDirectSnapshotFit } from '../sceneSnapshotOwnership.js';
import type { TypeHiddenIds } from '../type-hidden-index.js';

export interface ViewportBoundsContext {
  rendererRef: RefObject<Renderer | null>;
  geometryRef: RefObject<MeshData[] | null>;
  typeHiddenRef: RefObject<TypeHiddenIds | undefined>;
  geometryBoundsRef: RefObject<BoundingBox3D>;
  hiddenEntitiesRef: RefObject<Set<number>>;
  isolatedEntitiesRef: RefObject<Set<number> | null>;
  ifcDataStoreRef: RefObject<IfcDataStore | null>;
}

/**
 * The whole model for Home, the preset views and the Fit All fallback. A large
 * streamed model has no meshes, so nothing fills `geometryBoundsRef` for it:
 * its tile layer knows the box, drawn tiles included (#14545).
 */
export function wholeModelBounds(
  ctx: Pick<ViewportBoundsContext, 'rendererRef' | 'geometryBoundsRef'>,
): BoundingBox3D {
  const streamed = ctx.rendererRef.current?.getExternalTileLayer?.()?.getBounds?.();
  if (!streamed) return ctx.geometryBoundsRef.current;
  const { min, max } = streamed;
  return { min: { x: min[0], y: min[1], z: min[2] }, max: { x: max[0], y: max[1], z: max[2] } };
}

const BUILDING_EXTENT_EXCLUDED_TYPES = new Set(['IfcSite', 'IfcSpace']);

/**
 * Federation-safe relationship-graph lookup for aggregation resolution
 * (frameSelection, resolveHighlightIds): a federated model's `ifcDataStore`
 * is `IfcDataStore | null` (server-backed, mid-load), and silently falling
 * back to `state.ifcDataStore` would cross-wire models. The fallback is only
 * valid in legacy single-model mode (`models.size === 0`).
 */
export function relationshipsForModel(modelId: string) {
  const state = useViewerStore.getState();
  if (state.models.size === 0) return state.ifcDataStore?.relationships;
  return state.models.get(modelId)?.ifcDataStore?.relationships;
}

/**
 * World AABB of an id from the flat mesh list first and the renderer's
 * per-occurrence AABB second (GPU-instanced / GPU-tessellated occurrences are
 * not in `geometryResult.meshes`). Memoised per lookup instance.
 */
export function createRenderableBoundsLookup(
  ctx: Pick<ViewportBoundsContext, 'rendererRef' | 'geometryRef' | 'typeHiddenRef'>,
): (id: number) => BoundingBox3D | null {
  const meshBounds = createPlacedEntityBoundsLookup(ctx.geometryRef.current ?? null);
  const scene = ctx.rendererRef.current?.getScene();
  const cache = new Map<number, BoundingBox3D | null>();
  return (id: number): BoundingBox3D | null => {
    const hit = cache.get(id);
    if (hit !== undefined) return hit;
    const hidden = ctx.typeHiddenRef.current?.ids.has(id);
    const b = combineEntityBounds(
      hidden ? null : meshBounds(id),
      scene?.getInstancedEntityBounds(id),
      hidden ? null : scene?.getGpuTessellatedEntityBounds?.(id),
    ); // type-hidden reads as absent
    cache.set(id, b);
    return b;
  };
}

/**
 * Replace ids with no renderable geometry by their nearest aggregated parts
 * that do render, shared by `frameSelection` and `resolveHighlightIds`.
 */
export function resolveRenderableIds(
  ctx: Pick<ViewportBoundsContext, 'rendererRef' | 'geometryRef' | 'typeHiddenRef'>,
  ids: readonly number[],
  caller: 'resolveHighlightIds' | 'frameSelection',
  boundsOf: (id: number) => BoundingBox3D | null = createRenderableBoundsLookup(ctx),
): number[] {
  const geom = ctx.geometryRef.current;
  if (!geom) return [];
  const hasGeometry = (id: number) => boundsOf(id) !== null;
  const resolved = expandToGeometryBearingIds(ids, hasGeometry, {
    resolve: resolveEntityRef,
    relationshipsFor: relationshipsForModel,
    toGlobalId: (modelId, expressId) =>
      toGlobalIdFromModels(useViewerStore.getState().models, modelId, expressId),
  });
  const streaming = isGeometryLoadStreaming(useViewerStore.getState());
  if (hasNoRenderableTarget(ids, resolved, hasGeometry) && !streaming) {
    console.warn(`[Viewport] ${caller}: nothing renderable for`, ids);
  }
  return resolved;
}

/** Elements with a flat shape: those in memory and, of a reopened model, those in its stored copy. `boundsOf` knows both. */
function* flatCandidates(ctx: Pick<ViewportBoundsContext, 'geometryRef'>): IterableIterator<{ expressId: number; ifcType?: string }> {
  yield* ctx.geometryRef.current ?? [];
  const { models } = useViewerStore.getState();
  for (const { id: modelId, ifcDataStore: store } of models.values()) {
    if (!store) continue;
    for (const id of opfsFlatEntityIds(store)) yield { expressId: toGlobalIdFromModels(models, modelId, id), ifcType: store.entities.getTypeName(id) };
  }
}

/**
 * Fit All: visible elements of shown models.
 * Home (`elementVisibility` false): every element of shown models, untrimmed;
 * hidden models never, flat or instanced.
 */
export function computeSceneFitBounds(
  ctx: ViewportBoundsContext,
  renderer: Renderer,
  elementVisibility: boolean,
): BoundingBox3D | null {
  const directFit = visibleDirectSnapshotFit(renderer.getScene());
  return fitAllBounds({
    directSnapshotBounds: elementVisibility ? directFit?.fitBounds : directFit?.sceneBounds,
    // Without an isolation the snapshot's own box covers the stored shapes.
    meshes: elementVisibility && ctx.isolatedEntitiesRef.current ? flatCandidates(ctx) : ctx.geometryRef.current ?? [],
    wholeScene: wholeModelBounds(ctx),
    typeOf: (id) => typeNameOfGlobalId(useViewerStore.getState(), id, ctx.ifcDataStoreRef.current),
    instancedIds: ctx.rendererRef.current?.getScene().getInstancedEntityIds() ?? [],
    instancedDrawn: instancedPassDrawn(useViewerStore.getState()),
    gpuEntityIds: ctx.rendererRef.current?.getScene().getGpuTessellatedEntityIds?.() ?? [],
    boundsOf: createRenderableBoundsLookup(ctx),
    visibility: elementVisibility
      ? { hidden: ctx.hiddenEntitiesRef.current, isolated: ctx.isolatedEntitiesRef.current }
      : { hidden: new Set(), isolated: null },
    captures: gaussianFitBox(ctx.rendererRef.current?.gaussianSplats.getBounds() ?? null),
    inHiddenModel: hiddenModelIds(useViewerStore.getState().models.values()),
    untrimmed: !elementVisibility,
    noModelShown: noModelShown(useViewerStore.getState().models.values()),
  });
}

/** Guard against degenerate or corrupted bounds flinging the camera off-model. */
export function isValidFrameSpan(
  min: { x: number; y: number; z: number },
  max: { x: number; y: number; z: number },
): boolean {
  const finite = [min.x, min.y, min.z, max.x, max.y, max.z].every(Number.isFinite);
  const span = Math.max(max.x - min.x, max.y - min.y, max.z - min.z);
  return finite && span >= 0 && span < 1e5;
}

/**
 * Compute building-shell bounds (excluding IfcSite and IfcSpace) across flat,
 * instanced, and GPU-tessellated passes, filtering hidden models consistently
 * across all three passes (#13182).
 */
export function computeBuildingExtentBounds(
  ctx: ViewportBoundsContext,
  renderer: Renderer,
): BoundingBox3D | null {
  const state = useViewerStore.getState();
  if (noModelShown(state.models.values())) return null;
  const inHiddenModel = hiddenModelIds(state.models.values());
  const geom = ctx.geometryRef.current;
  const scene = ctx.rendererRef.current?.getScene();
  let bounds = placedBoundsExcludingTypes(geom, BUILDING_EXTENT_EXCLUDED_TYPES, ctx.typeHiddenRef.current?.ids, inHiddenModel);

  if (scene && instancedPassDrawn(state)) {
    const mergeEntityBounds = (ids: Iterable<number>, getBox: (id: number) => BoundingBox3D | null | undefined) => {
      for (const id of ids) {
        if (inHiddenModel?.(id)) continue;
        const type = typeNameOfGlobalId(state, id, ctx.ifcDataStoreRef.current);
        if (type && BUILDING_EXTENT_EXCLUDED_TYPES.has(type)) continue;
        const b = getBox(id);
        if (!b) continue;
        if (!bounds) {
          bounds = {
            min: { x: b.min.x, y: b.min.y, z: b.min.z },
            max: { x: b.max.x, y: b.max.y, z: b.max.z },
          };
        } else {
          bounds.min.x = Math.min(bounds.min.x, b.min.x);
          bounds.min.y = Math.min(bounds.min.y, b.min.y);
          bounds.min.z = Math.min(bounds.min.z, b.min.z);
          bounds.max.x = Math.max(bounds.max.x, b.max.x);
          bounds.max.y = Math.max(bounds.max.y, b.max.y);
          bounds.max.z = Math.max(bounds.max.z, b.max.z);
        }
      }
    };
    mergeEntityBounds(scene.getInstancedEntityIds(), (id) => scene.getInstancedEntityBounds(id));
    const gpuIds = scene.getGpuTessellatedEntityIds?.();
    if (gpuIds && scene.getGpuTessellatedEntityBounds) {
      mergeEntityBounds(gpuIds, (id) => scene.getGpuTessellatedEntityBounds?.(id));
    }
  }

  // When any model is hidden, never fall back to unfiltered whole-scene/GPU bounds; use shown-only scene fit (#13182).
  return bounds ?? (inHiddenModel
    ? computeSceneFitBounds(ctx, renderer, false)
    : (ctx.rendererRef.current?.getModelBounds() ?? wholeModelBounds(ctx)));
}
