/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore, type FederatedModel } from '@/store';
import { localIdInParseRange } from '@/store/globalId';
import {
  getGpuParametricEntityIds, getGpuParametricCpuReplacedEntityIds, getGpuParametricFailedEntityIds,
  hasPendingGpuParametricBlobs,
} from '@/store/gpuParametricQueue';
import { featureRefusal } from '@/lib/feature-refusals';
import { terrainRefusalError } from '@/lib/terrain-refusals';
import { RefusalError } from '@/lib/refusal';
import { loadRtcFrame, toRenderFrame } from '@/lib/remesh/render-frame';
import type { AnalysisEvidence } from '@/services/opfs-cache/opfs-analysis-evidence';

/** Compare uses the same CPU mesh hash on both sides, even when one model rendered the product on the GPU. */
export async function gpuMeshEvidenceForCompare(
  model: FederatedModel, store: IfcDataStore, signal?: AbortSignal,
): Promise<AnalysisEvidence['flat'] | undefined> {
  if (hasPendingGpuParametricBlobs(model.id)) throw new RefusalError(featureRefusal('compareRun.gpuPending'));
  const gpuIds = getGpuParametricEntityIds(model.id);
  const cpuIds = getGpuParametricCpuReplacedEntityIds(model.id);
  const unresolvedIds = getGpuParametricFailedEntityIds(model.id);
  if (!gpuIds?.size && !cpuIds?.size && !unresolvedIds?.size) return undefined;
  const targets = new Set([...(gpuIds ?? []), ...(cpuIds ?? []), ...(unresolvedIds ?? [])]);
  for (const mesh of model.geometryResult?.meshes ?? []) {
    if (mesh.geometryHash !== undefined) targets.delete(mesh.expressId);
  }
  const localIds: number[] = [];
  for (const id of targets) {
    const local = localIdInParseRange(model, id);
    // @raw-entity-enumeration-ok Compare uses the effective STEP snapshot, with session deletions already applied.
    if (local !== null && store.entityIndex.byId.has(local)) localIds.push(local);
  }
  if (localIds.length === 0) return undefined;
  const frame = loadRtcFrame(model);
  if (!frame || !store.source.byteLength) throw new RefusalError(featureRefusal('compareRun.noFrame'));

  const { RemeshClient } = await import('@ifc-lite/geometry/remesh');
  signal?.throwIfAborted();
  const worker = await RemeshClient.create({
    mergeLayers: useViewerStore.getState().mergeLayers,
    tessellationQuality: model.tessellationTier ?? null,
    skipSmallCuts: model.skipSmallCuts ?? false,
    rectParamFastPath: true,
  });
  const cancel = () => worker.dispose();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    signal?.throwIfAborted();
    const aligned = model.federationAlignmentStatus === 'same-crs' || model.federationAlignmentStatus === 'reprojected';
    const { fingerprints, meshes } = await store.source.withMaterializedAsync((source) => worker.remesh({
      // RemeshClient transfers this copy. The parsed store still owns its source.
      buffer: source.slice(), targets: Uint32Array.from(localIds), frame, geometryEvidence: aligned ? 'source-meshes' : 'only',
      styleIds: new Uint32Array(), styleColors: new Uint8Array(),
    }));
    signal?.throwIfAborted();
    if (aligned && meshes.length > 0) {
      // Re-measure the tight bounds from aligned CPU vertices, like the eager load.
      const framed = await toRenderFrame(meshes, model, store, useViewerStore.getState().georefMutations.get(model.id));
      signal?.throwIfAborted();
      if (!framed.ok) throw terrainRefusalError('compare.alignmentUnavailable');
      return framed.meshes.flatMap(({ expressId, geometryHash, geometryAabb, geometryVolume }) => {
        const localId = localIdInParseRange(model, expressId);
        return localId === null ? [] : [{ expressId: localId, geometryHash, geometryAabb, geometryVolume }];
      });
    }
    // A completed CPU pass may yield no geometry for a product, just like an eager CPU load.
    return Array.from(fingerprints ?? [], ([expressId, value]) => ({
      expressId, geometryHash: value.hash, geometryAabb: value.aabb, geometryVolume: value.volume,
    }));
  } finally {
    signal?.removeEventListener('abort', cancel);
    worker.dispose();
  }
}
