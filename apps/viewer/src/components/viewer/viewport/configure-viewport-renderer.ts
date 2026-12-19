/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { usesCityBatching } from '../../../utils/cityBatching.js';
import type { RefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer/core';
import { getSpatialChunkingConfig } from '../../../utils/spatialChunkConfig.js';
import { getGpuResidencyBudgetBytes, getHostResidencyBudgetBytes } from '../../../utils/gpuBudgetConfig.js';
import { getLodScreenPx } from '../../../utils/lodConfig.js';
import { isQuantizedEnabled } from '../../../utils/quantizedConfig.js';
import { configureDrawStream } from '../../../utils/drawStreamConfig.js';
import { configureGpuInstancing, configureKeyedInstancing } from '../../../utils/gpuInstancingConfig.js';
import { markGlobalRendererConfigured } from '@/lib/renderer-ref';
import { installViewportDebugHooks } from '@/lib/viewport-debug-hooks';

export interface ConfigureViewportRendererContext {
  hiddenEntitiesRef: RefObject<Set<number>>;
  isolatedEntitiesRef: RefObject<Set<number> | null>;
  annotationLineVertexCountRef: RefObject<number>;
}

/**
 * Apply post-init renderer configuration (draw stream, GPU/keyed instancing,
 * spatial chunking, residency budgets, LOD1, quantized batch probe) and wire
 * global readiness/debug hooks.
 */
export function configureInitializedRenderer(
  renderer: Renderer,
  context: ConfigureViewportRendererContext,
): void {
  configureDrawStream(renderer); // draw stream tuning (m6.* debug params, perf.huge); the stream itself is always on
  configureGpuInstancing(renderer);
  configureKeyedInstancing(renderer.getScene()); // GPU-driven instancing OFF by default; keyed joins ON

  // Spatial chunk bucketing (issue #1682 phase 2) — must be configured
  // before any geometry streams into the scene. ON by default since the
  // flip sweep; kill switch __IFC_LITE_CHUNKS = 0.
  const chunking = getSpatialChunkingConfig();
  if (chunking) {
    renderer.getScene().setSpatialChunking(chunking);
    console.log(`[Viewport] spatial chunk bucketing on (cellSize=${chunking.cellSize}m)`);
  }

  // GPU residency budget (issue #1682 phase 3a) — ON by default (2048MB
  // target; kill switch = 0). Evicts least-recently-drawn chunk batches
  // over the budget; the animation loop pumps the on-demand rebuilds.
  const gpuBudget = getGpuResidencyBudgetBytes();
  if (gpuBudget !== null) {
    renderer.getScene().setGpuResidencyBudget(gpuBudget);
    console.log(`[Viewport] GPU residency budget on (${(gpuBudget / 1048576).toFixed(0)}MB)`);
  }
  const hostBudget = getHostResidencyBudgetBytes();
  if (hostBudget !== null) {
    renderer.getScene().setHostResidencyBudget(hostBudget);
    console.log(`[Viewport] host residency budget on (${(hostBudget / 1048576).toFixed(0)}MB)`);
  }
  const lodPx = getLodScreenPx();
  if (lodPx !== null) {
    renderer.getScene().setLodBuildsEnabled(true);
    console.log(`[Viewport] LOD1 on (below ${lodPx}px projected)`);
  }

  // 12-byte quantized batch vertices (issue #1682 phase 6): hold compact pages from
  // tick 0 while deferring shader compilation until right after the first frame paints.
  if (isQuantizedEnabled()) {
    void renderer.enableQuantizedBatches({ deferUntilFirstFrame: true }).then((on) => {
      const scene = renderer.getScene();
      if (usesCityBatching(scene)) { scene.setQuantizedBatches(false); return; }
      console.log(`[Viewport] quantized vertices ${on ? 'on (12B lattice)' : 'UNAVAILABLE (pipeline probe failed)'}`);
    }, (err: unknown) => {
      console.warn('[Viewport] quantized pipeline probe failed:', err);
    });
  }

  // A snapshot may need to start the quantized probe before it can draw its first frame.
  markGlobalRendererConfigured(renderer);
  // Read-only debug/e2e hooks, cleared on viewport teardown.
  installViewportDebugHooks(
    renderer,
    () => ({
      hiddenIds: context.hiddenEntitiesRef.current,
      isolatedIds: context.isolatedEntitiesRef.current,
    }),
    () => context.annotationLineVertexCountRef.current,
  );
}
