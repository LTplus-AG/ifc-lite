/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The id range of a primary that failed after it had drawn something (#14549).
 *
 * The finalizer registers a model's range, so a load that ends before it has none. What it drew
 * stays on screen with raw express ids, and the next model would take the same ones from offset 0.
 */

import { federationRegistry } from '@ifc-lite/renderer/core';
import { useViewerStore } from '@/store';
import { getRetainedGpuParametricBlobs } from '@/store/gpuParametricQueue';
import { extractIfgpLocalEntityIds } from '@/components/viewer/gpu-parametric-dispatch';
import { getMaxExpressId } from './viewerModelIngest.js';

/**
 * Register the ids `modelId` has on screen, unless it owns a range already or drew nothing. Call
 * before any waiting add may register: only then is the model's offset the 0 it was drawn with.
 *
 * Not for a streamed model (#14655). It never registers, however its load ends: nothing can be added
 * next to it, and its store lists no ids, so the range would end at 0 and shut out every element.
 */
export function claimDrawnIds(modelId: string): void {
  const { models, registerModelOffset, updateModel } = useViewerStore.getState();
  const model = models.get(modelId), geometry = model?.geometryResult;
  if (!model || !geometry || model.isUnboundedStreaming || federationRegistry.hasModel(modelId)) return;
  // Instances have no flat mesh, and without the data model only these maps know their ids.
  let maxExpressId = Math.max(
    getMaxExpressId(model.ifcDataStore, geometry.meshes, geometry.pointClouds, geometry.instancedGeometryAabbs),
    getMaxExpressId(null, [], [], geometry.instancedGeometryHashes),
  );
  // A GPU blob may be drawn after the load failed, so the queued and in-flight ones count too.
  for (const blob of getRetainedGpuParametricBlobs(modelId)) {
    for (const id of extractIfgpLocalEntityIds(blob)) maxExpressId = Math.max(maxExpressId, id);
  }
  try {
    registerModelOffset(modelId, maxExpressId);
    updateModel(modelId, { maxExpressId });
  } catch (error) { // an id beyond the registry's limit; the load has already failed and still has to end
    console.error(`[useIfc] the geometry left by a failed load has no id range:`, error);
  }
}
