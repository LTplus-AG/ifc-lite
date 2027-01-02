/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Whether the drawn models have GPU-instanced geometry, independent of their
 * flat mesh list (#10264): a model can be instanced only, so an empty flat
 * list is not "no geometry". Instanced shards are queued by the loader and
 * drained into the scene once a renderer with a device exists; while any are
 * still queued the drawing would miss them, so it waits (renderer present)
 * or refuses (no renderer) instead of publishing a partial drawing.
 */

import { useEffect, useState } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import type { ViewerState } from '@/store';
import { anyInstancedShards, hasInstancedShards } from '@/store/instancedShardModels';
import { hasPendingInstancedShards, subscribeInstancedShards } from '@/store/instancedShardQueue';
import {
  hasFailedGpuParametricEntities, hasPendingGpuParametricBlobs, hasRetainedGpuParametricBlobs, subscribeGpuParametricBlobs,
} from '@/store/gpuParametricQueue';
import { subscribeGlobalRenderer } from '@/hooks/useBCF';
import { GeometryUnavailableError } from '@/lib/geometry-backing/geometry-readback';
import { drawsStoredMeshes } from '@/lib/geometry-backing/stored-flat-meshes';

/** Instanced shards of the drawn models are queued but not yet in the scene; a drain retriggers the drawing. */
export class DrawingGeometryPendingError extends Error {
  constructor(message = 'Instanced geometry is still being uploaded') {
    super(message);
    this.name = 'DrawingGeometryPendingError';
  }
}

type PresenceState = Pick<ViewerState, 'models'>;

interface InstancedPresence { queued: boolean; present: boolean }

function presence(state: PresenceState, renderer: Pick<Renderer, 'getScene'> | null): InstancedPresence {
  const contents = renderer?.getScene();
  const scene = Boolean(contents && (contents.getInstancedEntityCount() > 0 || contents.hasGpuTessellatedBatches?.()));
  // Legacy single-model mode registers no model: any queued or uploaded shard is its own.
  if (state.models.size === 0) {
    const queued = hasPendingInstancedShards() || hasPendingGpuParametricBlobs();
    return { queued, present: queued || scene || hasRetainedGpuParametricBlobs() };
  }
  const visible = [...state.models].filter(([, model]) => model.visible).map(([id]) => id);
  const queued = visible.some((id) => hasPendingInstancedShards(id) || hasPendingGpuParametricBlobs(id));
  return { queued, present: queued || scene || visible.some((id) => hasInstancedShards(id) || hasRetainedGpuParametricBlobs(id)) };
}

/** Flat meshes, stored OPFS flat meshes, or instanced geometry: anything a drawing of these models could cut. */
export function drawingHasGeometry(flatCount: number, state: PresenceState, renderer: Pick<Renderer, 'getScene'> | null): boolean {
  if (flatCount > 0 || presence(state, renderer).present) return true;
  for (const model of state.models.values()) if (drawsStoredMeshes(model)) return true;
  return false;
}

/**
 * Throws when the drawing cannot yet see every instanced occurrence: no
 * renderer, or shards still queued. A model that recorded shards is NOT
 * required to own a scene occurrence: only opaque occurrences are uploaded,
 * and real models (AC20-FZK-Haus, duplex) record shards with none, so that
 * test refused their drawings on a real GPU. The drawing mirrors the scene.
 */
export function assertInstancedReady(state: PresenceState, renderer: Pick<Renderer, 'getScene'> | null, sinceEpoch?: number): void {
  const { queued, present } = presence(state, renderer);
  // Legacy single-model wiring cannot ask by model id: shards that already drained leave no queue entry, so without
  // a renderer to list them any shard ever handed over refuses (fail closed) rather than drawing flat meshes only.
  const legacyHadShards = state.models.size === 0 && anyInstancedShards();
  if (!renderer && (present || legacyHadShards)) throw new GeometryUnavailableError('Instanced geometry cannot be drawn before the viewport renderer exists');
  // Queued, or enqueued AND drained since the cut began (`sinceEpoch`): the cut may have missed it.
  if (queued || (sinceEpoch !== undefined && instancedEpoch() !== sinceEpoch)) throw new DrawingGeometryPendingError();
  const failedGpu = state.models.size === 0 ? hasFailedGpuParametricEntities()
    : [...state.models].some(([id, model]) => model.visible && hasFailedGpuParametricEntities(id));
  if (failedGpu) throw new GeometryUnavailableError('Some GPU-tessellated entities have no geometry available for this drawing');
}

/** How long a waiting drawing tolerates shards still queued with no shard activity at all. */
export const instancedStall = { ms: 15_000 };

/**
 * After a `DrawingGeometryPendingError`, resolves when the drawing should be cut again: a drain,
 * drop or discard, a renderer change, an already empty queue, or a superseding request. A queue
 * that stops moving with shards still queued (the drain gave up after its retries, or the device
 * never came back) emits nothing, so after `instancedStall.ms` with no activity it rejects instead
 * of leaving the drawing 'generating'.
 */
export function instancedDrainSettled(isCurrent: () => boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const poll = Math.min(100, instancedStall.ms / 4);
    let seen = instancedEpoch(), quiet = 0;
    const stop = () => { clearInterval(timer); stopShards(); stopTessellation(); stopRenderer(); };
    const done = () => { stop(); resolve(); };
    const stopShards = subscribeInstancedShards((event) => { if (event.kind !== 'enqueued') done(); });
    const stopTessellation = subscribeGpuParametricBlobs((event) => { if (event.kind !== 'enqueued') done(); });
    const stopRenderer = subscribeGlobalRenderer(done);
    const timer = setInterval(() => {
      if (!isCurrent() || (!hasPendingInstancedShards() && !hasPendingGpuParametricBlobs())) return done();
      if (instancedEpoch() !== seen) { seen = instancedEpoch(); quiet = 0; return; }
      if ((quiet += poll) < instancedStall.ms) return;
      stop(); reject(new GeometryUnavailableError('Instanced geometry did not reach the scene; regenerate to retry'));
    }, poll);
  });
}

let epoch = 0;
let watching = false;
/** Counts every shard enqueue, drain or discard and renderer change, for the page's lifetime. */
export function instancedEpoch(): number {
  if (!watching) {
    watching = true;
    subscribeInstancedShards(() => { epoch++; });
    subscribeGpuParametricBlobs(() => { epoch++; });
    subscribeGlobalRenderer(() => { epoch++; });
  }
  return epoch;
}

/** Bumps whenever instanced shards reach (or leave) the scene, or the renderer changes: a drawing input. */
export function useInstancedDrawingRevision(): number {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const bump = () => setRevision((value) => value + 1);
    const stopShards = subscribeInstancedShards((event) => { if (event.kind !== 'enqueued') bump(); });
    const stopTessellation = subscribeGpuParametricBlobs((event) => { if (event.kind !== 'enqueued') bump(); });
    const stopRenderer = subscribeGlobalRenderer(bump);
    return () => { stopShards(); stopTessellation(); stopRenderer(); };
  }, []);
  return revision;
}
