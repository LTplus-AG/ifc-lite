/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Post-stream queue-drain and batch-finalization runner for `useGeometryStreaming`.
 */

import type { MutableRefObject } from 'react';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { activeLoadTrace, tracePhaseOnce } from '@/lib/perf/activeLoadTrace';
import { runGpuUpload } from './gpu-upload-guard';
import type { Bounds, RobustFitBoundsAccumulator } from './robustFitBoundsAccumulator.js';
import type { CameraFitSnapshot } from './streamingBounds.js';
import { refitCompletedStreamBounds } from './streamingCompletionBounds.js';
import { fitInstanceOnlyBounds, instanceOnlyLoadPossible } from './streamingInstancedBounds.js';
import { notifyLinearFitHint } from './streamingCameraFit.js';
import { traceGeometrySync } from './streamingSceneTransitions.js';

export interface PendingFinalizeState {
  renderer: Renderer;
  geometry: MeshData[] | null;
  replacement: number;
  scene: ReturnType<Renderer['getScene']>;
  trace: ReturnType<typeof activeLoadTrace>;
  running: boolean;
  attempts: number;
}

export interface ScheduleStreamingFinalizeArgs {
  pending: PendingFinalizeState;
  pendingFinalizeRef: MutableRefObject<PendingFinalizeState | null>;
  rendererRef: MutableRefObject<Renderer | null>;
  geometryKernel: 'exact' | 'retained';
  gpuRecoveryEpoch: number;
  appearanceSourceGeometry: readonly MeshData[] | undefined;
  lastGeometryRef: MutableRefObject<MeshData[] | null>;
  fitExcludedIdsRef: MutableRefObject<ReadonlySet<number> | null | undefined>;
  cameraFittedRef: MutableRefObject<boolean>;
  finalBoundsRefittedRef: MutableRefObject<boolean>;
  robustFitAccRef: MutableRefObject<RobustFitBoundsAccumulator>;
  cameraSnapshotRef: MutableRefObject<CameraFitSnapshot | null>;
  lastFitPolicyKindRef: MutableRefObject<'compact' | 'linear' | null>;
  geometryBoundsRef: MutableRefObject<Bounds>;
  releaseGeometryAfterFinalize: boolean;
  onGeometryReleased: (() => void) | undefined;
  wakeAfterFailure: (epoch: number) => void;
}

/**
 * Wait for the queued streaming meshes to drain, then refit completed stream
 * bounds and finalize ephemeral or async consolidated GPU batches.
 */
export function scheduleStreamingFinalize(args: ScheduleStreamingFinalizeArgs): () => void {
  const {
    pending,
    pendingFinalizeRef,
    rendererRef,
    geometryKernel,
    gpuRecoveryEpoch,
    appearanceSourceGeometry,
    lastGeometryRef,
    fitExcludedIdsRef,
    cameraFittedRef,
    finalBoundsRefittedRef,
    robustFitAccRef,
    cameraSnapshotRef,
    lastFitPolicyKindRef,
    geometryBoundsRef,
    releaseGeometryAfterFinalize,
    onGeometryReleased,
    wakeAfterFailure,
  } = args;

  const capturedGeometry = pending.geometry;
  const trace = pending.trace; // #6979: bind the original load owner.
  const drainStart = performance.now();
  let timeoutId: ReturnType<typeof globalThis.setTimeout> | null = null;
  let rafId: number | null = null;

  const startFinalize = () => {
    timeoutId = globalThis.setTimeout(() => {
      const r = rendererRef.current;
      if (!r || pending.renderer !== r || pendingFinalizeRef.current !== pending || r.getScene() !== pending.scene) return;

      tracePhaseOnce(trace, 'stream.queueDrain').record('stream.queueDrain', drainStart, performance.now());
      console.log('[GeomStream] Streaming ended — starting finalize');
      traceGeometrySync(
        `finalize start geometryLength=${capturedGeometry?.length ?? 0} releaseAfterFinalize=${releaseGeometryAfterFinalize}`,
      );

      if (
        instanceOnlyLoadPossible(geometryKernel, r.getScene())
        && capturedGeometry?.length === 0
        && lastGeometryRef.current?.length === 0
        && !appearanceSourceGeometry?.length
      ) {
        fitInstanceOnlyBounds({
          renderer: r,
          cameraFittedRef,
          cameraSnapshotRef,
          geometryBoundsRef,
          finalBoundsRefittedRef,
          lastFitPolicyKindRef,
          complete: true,
          initialAtCompletion: geometryKernel !== 'retained',
        });
      }
      refitCompletedStreamBounds({
        renderer: r,
        geometryKernel,
        capturedGeometry,
        fitExcludedIds: fitExcludedIdsRef.current,
        cameraFittedRef,
        finalBoundsRefittedRef,
        robustFitAccRef,
        cameraSnapshotRef,
        lastFitPolicyKindRef,
        geometryBoundsRef,
        trace,
        notifyLinearFit: notifyLinearFitHint,
      });

      // Time-sliced finalize: rebuild proper batches in ~8ms chunks
      if (releaseGeometryAfterFinalize) {
        const finished = runGpuUpload('finishEphemeralStreaming:stream-end', () => {
          tracePhaseOnce(trace, 'scene.finalize').span('scene.finalize', () => r.getScene().finishEphemeralStreaming(), { ephemeral: true });
          return true;
        });
        if (!finished) return;
        if (pendingFinalizeRef.current === pending) pendingFinalizeRef.current = null;
        onGeometryReleased?.();
        r.clearCaches();
        r.requestRender();
        traceGeometrySync(`ephemeral finalize complete batches=${r.getScene().getBatchedMeshes().length}`);
        return;
      }

      const dev = r.getGPUDevice();
      const pipe = r.getPipeline();
      if (dev && pipe) {
        const t0 = performance.now();
        pending.running = true;
        // Preserve failure; later attempts record their own outcome.
        const attemptTrace = pending.attempts++ === 0 ? tracePhaseOnce(trace, 'scene.finalize') : trace;
        const completion = runGpuUpload('finalizeStreamingAsync:stream-end', () =>
          r.getScene().finalizeStreamingAsync(dev, pipe, undefined, attemptTrace));
        if (!completion) { pending.running = false; return; }
        void completion.then(() => {
          if (pendingFinalizeRef.current !== pending || rendererRef.current !== r || r.getScene() !== pending.scene) return;
          pendingFinalizeRef.current = null;
          const batchCount = r.getScene().getBatchedMeshes().length;
          let totalIdx = 0;
          for (const b of r.getScene().getBatchedMeshes()) totalIdx += b.indexCount;
          console.log(`[GeomStream] finalizeStreamingAsync complete: ${(performance.now() - t0).toFixed(0)}ms → ${batchCount} consolidated batches, ${(totalIdx / 3 / 1e6).toFixed(1)}M triangles`);
          traceGeometrySync(
            `finalize complete elapsed=${(performance.now() - t0).toFixed(0)}ms batches=${batchCount} queued=${r.getScene().hasQueuedMeshes()}`,
          );
          r.clearCaches();
          r.requestRender();
        }, (error: unknown) => {
          pending.running = false;
          if (pendingFinalizeRef.current === pending && rendererRef.current === r && r.getScene() === pending.scene) wakeAfterFailure(gpuRecoveryEpoch);
          console.warn('[GeomStream] Finalization failed; retaining same-load retry:', error);
        });
      }
    }, 0);
  };

  const waitForQueueDrain = () => {
    const currentRenderer = rendererRef.current;
    if (!currentRenderer || pending.renderer !== currentRenderer || pendingFinalizeRef.current !== pending || currentRenderer.getScene() !== pending.scene) return;
    if (!currentRenderer.getScene().hasQueuedMeshes()) {
      startFinalize();
      return;
    }
    currentRenderer.requestRender();
    rafId = requestAnimationFrame(waitForQueueDrain);
  };

  waitForQueueDrain();

  return () => {
    if (timeoutId !== null) globalThis.clearTimeout(timeoutId);
    if (rafId !== null) cancelAnimationFrame(rafId);
  };
}
