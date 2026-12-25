/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What an alignment does to a model's repeated parts (#14862). Only aligning a second model asks, so both callers load
 * this on demand: the renderer modules it needs would otherwise be fetched at every start of the viewer
 * (`scripts/check-instance-measure-lazy.mjs`).
 */

import { decodeInstancedShard } from '@ifc-lite/geometry';
import { emptyInstanceExtent, measureShardInstances, type InstanceExtent, type InstancePointMap } from '@ifc-lite/renderer/core';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { localIdInParseRange } from '@/store/globalId';
import { pendingInstancedShardBytes } from '@/store/instancedShardQueue';
import { peekViewerStore } from '@/store/viewerStoreHandle';
import { INSTANCE_ALIGNMENT_TOLERANCE_M, withoutLifts } from './instance-alignment';

/** Occurrences of shards that are not queued yet. Unreadable ones are left out here and reported by the drain. */
export function measureShardBytes(shards: readonly ArrayBuffer[], map: InstancePointMap, extent = emptyInstanceExtent()): InstanceExtent {
  for (const bytes of shards) {
    let shard;
    try { shard = decodeInstancedShard(new Uint8Array(bytes)); } catch (error) {
      console.warn('[ifc-lite] Alignment skipped an unreadable instanced shard:', error);
      continue;
    }
    measureShardInstances(extent, shard, map, INSTANCE_ALIGNMENT_TOLERANCE_M);
  }
  return extent;
}

/** Occurrences of a loaded model: those the renderer holds and those still queued for it. */
export function measureLoadedInstances(modelId: string, map: InstancePointMap): InstanceExtent {
  const models = peekViewerStore()?.getState().models, model = models?.get(modelId);
  const scene = getGlobalRenderer()?.getScene(), index = models && modelIndices(models).get(modelId);
  // At their loaded heights, as the ordinary meshes are measured (`atLoadedHeight`), or the model box would keep an Exploded lift.
  const measure = () => (index !== undefined && scene?.measureModelInstances?.(index, map, INSTANCE_ALIGNMENT_TOLERANCE_M)) || emptyInstanceExtent();
  const extent = scene && model ? withoutLifts(scene, model, measure) : measure();
  const oversized = [...extent.oversized].flatMap((id) => (model && localIdInParseRange(model, id)) ?? []);
  return measureShardBytes(pendingInstancedShardBytes(modelId), map, { ...extent, oversized: new Set(oversized) });
}
