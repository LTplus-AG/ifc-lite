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
import { loadRtcFrame } from '@/lib/remesh/render-frame';
import type { AnalysisEvidence } from '@/services/opfs-cache/opfs-analysis-evidence';

/** Compare uses the same CPU mesh hash on both sides, even when one model rendered the product on the GPU. */
export async function gpuMeshEvidenceForCompare(
  model: FederatedModel, store: IfcDataStore, signal?: AbortSignal,
): Promise<AnalysisEvidence['flat'] | undefined> {
  if (hasPendingGpuParametricBlobs(model.id)) throw new Error('GPU geometry is still loading. Run Compare once both models have settled.');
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
    // A deleted product is absent from the effective STEP source by design.
    if (local !== null && store.entityIndex.byId.has(local)) localIds.push(local);
  }
  if (localIds.length === 0) return undefined;
  const frame = loadRtcFrame(model);
  if (!frame || !store.source.byteLength) throw new Error('The model source frame is unavailable for comparing GPU geometry.');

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
    const { fingerprints } = await store.source.withMaterializedAsync((source) => worker.remesh({
      // RemeshClient transfers this copy. The parsed store still owns its source.
      buffer: source.slice(), targets: Uint32Array.from(localIds), frame, geometryEvidence: 'only',
      styleIds: new Uint32Array(), styleColors: new Uint8Array(),
    }));
    signal?.throwIfAborted();
    return localIds.map((expressId) => {
      const value = fingerprints?.get(expressId);
      if (!value) throw new Error(`The CPU mesher produced no geometry fingerprint for #${expressId}.`);
      return { expressId, geometryHash: value.hash, geometryAabb: value.aabb, geometryVolume: value.volume };
    });
  } finally {
    signal?.removeEventListener('abort', cancel);
    worker.dispose();
  }
}
