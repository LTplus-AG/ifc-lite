/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { perfCount, perfCounters } from '@ifc-lite/load-trace';
import { WebGPUDevice } from './device.js';
import { acquireStreamingRecoveryLease, restoredGpuRollback } from './scene-streaming-recovery.js';
import type { SceneRecoveryHost } from './scene-device-recovery.js';
import type { RenderPipeline } from './pipeline.js';
import type { PointCloudRenderOptions, PointCloudRenderer } from './pointcloud/point-cloud-renderer.js';
import type { Scene } from './scene.js';
import type { ReleasedSceneRebuild } from './released-scene-recovery.js';

/** GPU-only content that cannot be reconstructed after a device loss. */
export type DeviceRecoveryOmission =
  | 'point-clouds'
  | 'reference-images'
  | 'line-overlays'
  | 'symbolic-overlays'
  | 'section-2d-overlay'
  | 'gpu-tessellated-batches'
  | 'external-tile-layer';

/** Stable failure categories returned by {@link Renderer.recoverDevice}. */
export type DeviceRecoveryFailureReason =
  | 'not-lost'
  | 'cpu-geometry-released'
  | 'scene-not-settled'
  | 'unsupported-authored-meshes'
  | 'cold-restore-failed'
  | 'device-init-failed'
  | 'scene-restore-failed'
  | 'renderer-destroyed';

/** Result of rebuilding a lost renderer in place. */
export type DeviceRecoveryResult =
  | { ok: true; omissions: readonly DeviceRecoveryOmission[] }
  | { ok: false; reason: DeviceRecoveryFailureReason; superseded?: true; error?: unknown };

/** Internal friend surface used to keep the recovery lifecycle out of Renderer. */
export interface RendererRecoveryHost {
  device: WebGPUDevice;
  pipeline: RenderPipeline | null;
  scene: Scene;
  overlays: { recoveryOmissions(): DeviceRecoveryOmission[] };
  pointCloudRenderer: Pick<PointCloudRenderer, 'hasAssets' | 'getOptions' | 'setOptions'> | null;
  getExternalTileLayer(): unknown | null;
  setPointCloudOptions?(opts: import('./pointcloud/point-cloud-renderer.js').PointCloudRenderOptions): void;
  recovery: {
    inFlight: Promise<DeviceRecoveryResult> | null;
    lostReferenceImages: boolean;
    quantizedBatchesRequested: boolean;
    omissions: Set<DeviceRecoveryOmission>;
    /** Point-cloud presentation captured before the first attempt tore the renderer down. */
    pointCloudOptions: PointCloudRenderOptions | null;
    /** The latest `device.lost` settlement while already latched: the replacement's own loss. */
    replacementLostInfo: { message: string; reason: string } | null;
    /** The host's rebuild for a released scene (#10264); without it such a scene is refused. */
    releasedRebuild: ReleasedSceneRebuild | null;
    /** The init generation whose `initOnce` last began building (a recovery's own uses its generation). */
    initStartedGeneration: number;
  };
  deviceLost: boolean;
  destroyed: boolean;
  ready: boolean;
  initGeneration: number;
  deviceLostGeneration: number | null;
  initChain: Promise<void>;
  deviceLossSequence: number;
  deviceLostInfo: { message: string; reason: string } | null;
  rejectReadyWaiters(error: Error): void;
  teardown(clearScene?: boolean): void;
  initOnce(
    generation: number,
    options?: { clearDeviceLost?: boolean; publishReady?: boolean },
  ): Promise<void>;
  markReady(generation: number): void;
  refreshPlacementBounds(): void;
  requestRender(): void;
}

/**
 * The reason `whenReady()` rejects when the renderer is destroyed.
 *
 * A plain `Error` carrying a stable `name` rather than an exported subclass:
 * consumers can discriminate it with `err.name === 'RendererDestroyedError'`
 * without this package growing a new export (and without `instanceof` breaking
 * across duplicated copies of the package).
 */
export function rendererDestroyedError(): Error {
  const error = new Error('Renderer was destroyed before it became ready');
  error.name = 'RendererDestroyedError';
  return error;
}

/** Internal stable error used by readiness and recovery. */
export function rendererDeviceLostError(): Error {
  const error = new Error('GPU device was lost before the renderer became ready');
  error.name = 'RendererDeviceLostError';
  return error;
}

/**
 * The error for a replacement device that was lost before recovery finished.
 * It carries the replacement's own `device.lost` text: the browser reports why
 * it handed back a dead device only there, and without it every such failure
 * reads the same in telemetry.
 */
function replacementLostError(host: RendererRecoveryHost, during: string): Error {
  const info = host.recovery.replacementLostInfo;
  const suffix = info ? ` (${info.reason}): ${info.message}` : '';
  return new Error(`Replacement GPU device was lost during ${during}${suffix}`);
}

/** Coalesce and serialize recovery with the renderer's ordinary init lifecycle. */
export function recoverRendererDevice(host: RendererRecoveryHost): Promise<DeviceRecoveryResult> {
  if (host.recovery.inFlight) return host.recovery.inFlight;
  if (!host.deviceLost) return Promise.resolve({ ok: false, reason: 'not-lost' });
  if (host.destroyed) return Promise.resolve({ ok: false, reason: 'renderer-destroyed' });

  const generation = ++host.initGeneration;
  host.ready = false;
  host.deviceLostGeneration = generation;
  host.rejectReadyWaiters(rendererDeviceLostError());
  perfCount('gpu.recovery.attempts');
  const run = host.initChain.then(
    () => recoverRendererDeviceOnce(host, generation),
    () => recoverRendererDeviceOnce(host, generation),
  );
  host.initChain = run.then(() => undefined, () => undefined);
  host.recovery.inFlight = run;
  const reportOutcome = (outcome: DeviceRecoveryFailureReason | 'superseded' | 'restored' | 'rejected') => {
    perfCount(`gpu.recovery.outcome.${outcome}`);
    // The load root can already be closed. Preserve the bounded typed category
    // in opt-in console diagnostics too, never as a timing/completion fallback.
    if (perfCounters.enabled) console.info('[Renderer] Device recovery outcome:', outcome);
  };
  void run.then(result => reportOutcome(result.ok ? 'restored' : result.superseded ? 'superseded' : result.reason), () => reportOutcome('rejected'));
  const clearInFlight = () => {
    if (host.recovery.inFlight === run) host.recovery.inFlight = null;
  };
  void run.then(clearInFlight, clearInFlight);
  return run;
}

/**
 * Whether a recovery begun for `generation` still owns the renderer's lifecycle: no newer init has
 * started building its own. A newer one tears its predecessor down itself; a stale recovery's teardown
 * would destroy what it just built. Every recovery teardown asks this first.
 */
export function ownsLifecycle(host: { recovery: Pick<RendererRecoveryHost['recovery'], 'initStartedGeneration'> }, generation: number): boolean {
  return host.recovery.initStartedGeneration <= generation;
}

/** Preserve the published reason union; supersession is additive metadata. */
function invalidatedRecovery(host: RendererRecoveryHost): DeviceRecoveryResult {
  if (host.destroyed) return { ok: false, reason: 'renderer-destroyed' };
  return { ok: false, reason: 'renderer-destroyed', superseded: true };
}

async function recoverRendererDeviceOnce(
  host: RendererRecoveryHost,
  generation: number,
): Promise<DeviceRecoveryResult> {
  const lossSequence = host.deviceLossSequence;
  host.recovery.replacementLostInfo = null;
  if (generation !== host.initGeneration || host.destroyed) {
    return invalidatedRecovery(host);
  }
  // A direct snapshot has no flat CPU backing for the released-scene callback to replay.
  // Retain its ownership until the host clears or reloads the scene, including across retries.
  if (host.scene.hasDirectSnapshot()) return { ok: false, reason: 'cpu-geometry-released' };
  let prepared: ReturnType<Scene['prepareDeviceRecovery']>;
  try {
    prepared = host.scene.prepareDeviceRecovery();
  } catch (error) {
    console.error('[Renderer] Failed to prepare the CPU scene for device recovery:', error);
    return { ok: false, reason: 'cold-restore-failed', error };
  }
  if (!prepared.ok) {
    const rebuild = host.recovery.releasedRebuild;
    if (prepared.reason !== 'cpu-geometry-released' || !rebuild) return prepared;
    // Loaded on first use (released scenes only). A clear() while it loads replaces the released content
    // (its templates destroyed, new content keeps CPU geometry), so the verdict above is re-taken. A flat
    // clear or reshape keeps the released templates: the released rebuild below still owns that scene.
    const scene = host.scene, clearedAt = (scene as unknown as { clearEpoch: number }).clearEpoch;
    const { recoverReleasedScene } = await import('./released-scene-recovery.js');
    if (generation !== host.initGeneration || host.destroyed || host.deviceLossSequence !== lossSequence) return invalidatedRecovery(host);
    if (host.scene !== scene || (scene as unknown as { clearEpoch: number }).clearEpoch !== clearedAt) return recoverRendererDeviceOnce(host, generation);
    return recoverReleasedScene(host, generation, rebuild, { WebGPUDevice, ownsLifecycle });
  }
  if (generation !== host.initGeneration || host.destroyed) {
    return invalidatedRecovery(host);
  }
  const scene = host.scene;
  const sceneHost = scene as unknown as SceneRecoveryHost;
  const lease = acquireStreamingRecoveryLease(sceneHost);
  let rollbackRestoredGpu: (() => void) | null = null;
  const sourceValid = () => host.scene === scene && (!lease || lease.valid());
  const sourceRefused = (): DeviceRecoveryResult => {
    if (!ownsLifecycle(host, generation)) return invalidatedRecovery(host);
    host.deviceLost = true; host.ready = false;
    rollbackRestoredGpu?.();
    // Do not clear CPU state belonging to a newer load. Replacement pipelines
    // remain private until commit; normal frame/stream consumers see no device.
    host.teardown(false);
    return { ok: false, reason: 'scene-not-settled' };
  };

  for (const omission of host.overlays.recoveryOmissions()) host.recovery.omissions.add(omission);
  if (host.recovery.lostReferenceImages) host.recovery.omissions.add('reference-images');
  if (host.pointCloudRenderer?.hasAssets()) host.recovery.omissions.add('point-clouds');
  if (host.scene.hasGpuTessellatedBatches()) host.recovery.omissions.add('gpu-tessellated-batches');
  if (host.getExternalTileLayer()) host.recovery.omissions.add('external-tile-layer');
  // Assets are GPU-only and intentionally omitted, but their presentation is
  // durable UI state. The replacement renderer must receive the old options
  // before the viewer re-uploads its CPU-backed IFCx point clouds; its sync
  // effect depends on preference values and will not rerun merely because the
  // renderer instance changed. A failed attempt tears the old renderer down,
  // so the snapshot lives in recovery state until an attempt succeeds.
  const pointCloudOptions = host.pointCloudRenderer?.getOptions() ?? host.recovery.pointCloudOptions;
  host.recovery.pointCloudOptions = pointCloudOptions ?? null;

  let phase: 'device' | 'scene' = 'scene';
  try {
    if (!sourceValid()) return sourceRefused();
    scene.discardGpuResourcesForRecovery();
    if (lease && !lease.discarded()) return sourceRefused();
    host.teardown(false);
    host.device = new WebGPUDevice();
    // #6993: the re-upload path, counted where it happens. Recovery builds a
    // new WebGPUDevice wrapper, so no per-wrapper or session device count can
    // tell it from a second live renderer. No-op unless ?perfTrace=1.
    perfCount('gpu.deviceReplacements');
    phase = 'device';
    await host.initOnce(generation, { clearDeviceLost: false, publishReady: false });
    if (generation !== host.initGeneration || host.destroyed) {
      // A newer public init/destroy owns the next lifecycle. Recovery already
      // discarded the old scene's GPU handles, and teardown(false) would also
      // null the replacement pipeline; the queued init would then skip its
      // normal scene-clearing teardown and inherit stale CPU buckets. Give the
      // superseding ordinary lifecycle the same empty-scene starting point it
      // gets when it replaces any completed init.
      if (ownsLifecycle(host, generation)) host.teardown(true);
      return invalidatedRecovery(host);
    }
    if (host.deviceLossSequence !== lossSequence) {
      throw replacementLostError(host, 'initialization');
    }
    if (!sourceValid()) return sourceRefused();
    const restoredPointCloudOptions = host.recovery.pointCloudOptions;
    if (restoredPointCloudOptions) {
      if (host.pointCloudRenderer) host.pointCloudRenderer.setOptions(restoredPointCloudOptions);
      else host.setPointCloudOptions?.(restoredPointCloudOptions);
    }
    const initializedPreparation = host.scene.prepareDeviceRecovery();
    if (!initializedPreparation.ok) {
      host.deviceLost = true;
      host.ready = false;
      host.teardown(false);
      return initializedPreparation;
    }
    if (host.recovery.quantizedBatchesRequested && host.pipeline) {
      const pipeline = host.pipeline;
      // Requeued compact pages wait for the outcome instead of decoding to buckets (scene-compact.ts).
      const settle = host.scene.beginQuantizedProbe();
      try {
        const quantized = await pipeline.ensureQuantizedPipelines();
        // #7655: init/destroy can supersede this recovery while validation yields.
        // Recheck before admitting a layout OR allocating restored scene buffers.
        if (generation !== host.initGeneration || host.destroyed || host.pipeline !== pipeline) {
          if (ownsLifecycle(host, generation)) host.teardown(true);
          return invalidatedRecovery(host);
        }
        if (host.deviceLossSequence !== lossSequence) {
          throw replacementLostError(host, 'quantized pipeline validation');
        }
        if (!sourceValid()) return sourceRefused();
        host.scene.setQuantizedBatches(quantized);
      } finally {
        settle();
      }
    }
    phase = 'scene';
    if (!host.pipeline) throw new Error('Replacement render pipeline was not initialized');
    if (!sourceValid()) return sourceRefused();
    host.scene.restoreGpuResourcesAfterRecovery(host.device.getDevice(), host.pipeline);
    rollbackRestoredGpu = restoredGpuRollback(sceneHost);
    if (lease && !lease.restored()) return sourceRefused();
    // A loss which settles during the synchronous restore cannot run its
    // device.lost callback until this continuation yields. Let it latch before
    // readiness is published, then revalidate because the yield also permits a
    // caller to mutate the scene.
    await Promise.resolve();
    if (generation !== host.initGeneration || host.destroyed) {
      if (ownsLifecycle(host, generation)) host.teardown(true);
      return invalidatedRecovery(host);
    }
    if (host.deviceLossSequence !== lossSequence) {
      throw replacementLostError(host, 'scene restore');
    }
    if (!sourceValid()) return sourceRefused();
    const restoredPreparation = host.scene.prepareDeviceRecovery();
    if (!restoredPreparation.ok) {
      host.deviceLost = true;
      host.ready = false;
      rollbackRestoredGpu?.();
      host.teardown(false);
      return restoredPreparation;
    }
    // teardown(false) deliberately drops GPU-only point clouds and overlays.
    // Rebuild the authoritative bounds from the restored IFC scene before
    // readiness is observable, so fit-to-view and sections cannot retain the
    // vanished layers' extents.
    host.refreshPlacementBounds();
    if (!sourceValid()) return sourceRefused();
    host.deviceLost = false;
    host.deviceLostInfo = null;
    host.recovery.lostReferenceImages = false;
    host.recovery.pointCloudOptions = null;
    const omissions = [...host.recovery.omissions];
    host.recovery.omissions.clear();
    host.markReady(generation);
    host.requestRender();
    return { ok: true, omissions };
  } catch (error) {
    // A newer init already started building: this failure is not this lifecycle's to latch or tear down.
    if (!ownsLifecycle(host, generation)) return invalidatedRecovery(host);
    console.error(`[Renderer] Device recovery failed during ${phase} restore:`, error);
    host.deviceLost = true;
    host.ready = false;
    try {
      rollbackRestoredGpu?.();
      host.teardown(false);
    } catch (teardownError) {
      console.warn('[Renderer] Failed to dispose a partial recovery attempt:', teardownError);
    }
    return {
      ok: false,
      reason: phase === 'device' ? 'device-init-failed' : 'scene-restore-failed',
      error,
    };
  }
}
