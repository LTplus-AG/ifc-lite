/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { RendererRecoveryHost } from './device-recovery.js';
import { requantizeEarlyBatches } from './quantized-requantize.js';

interface DeferredQuantizedProbe {
  release: () => void;
  promise: Promise<boolean>;
  resolve: (ok: boolean) => void;
}

interface ActiveQuantizedProbe {
  pipeline: NonNullable<RendererRecoveryHost['pipeline']>;
  generation: number;
  lossSequence: number;
  promise: Promise<boolean>;
}

const deferredProbes = new WeakMap<RendererRecoveryHost, DeferredQuantizedProbe>();
const activeProbes = new WeakMap<RendererRecoveryHost, ActiveQuantizedProbe>();

/** Release any pre-frame quantized hold (on teardown or direct probe takeover). */
export function cancelDeferredQuantizedProbe(host: RendererRecoveryHost): void {
  activeProbes.delete(host);
  const entry = deferredProbes.get(host);
  if (!entry) return;
  deferredProbes.delete(host);
  entry.release();
  entry.resolve(false);
}

/**
 * Hold compact batches (`quantizedBatchesPending = true`) until the first frame
 * paints or compact meshes queue, so quantized shader compilation never blocks
 * first visible geometry while still keeping compact pages + off-lattice tracking
 * intact from tick 0.
 */
export function deferRendererQuantizedBatches(host: RendererRecoveryHost): Promise<boolean> {
  host.recovery.quantizedBatchesRequested = true;
  if (!host.pipeline || host.destroyed || host.deviceLost) return Promise.resolve(false);
  const existing = deferredProbes.get(host);
  if (existing) return existing.promise;
  let resolve!: (ok: boolean) => void;
  const promise = new Promise<boolean>((r) => { resolve = r; });
  deferredProbes.set(host, { release: host.scene.beginQuantizedProbe(), promise, resolve });
  return promise;
}

/** Start the held quantized probe once frame 1 has drawn or queued compact meshes need it. */
export function flushDeferredQuantizedProbe(host: RendererRecoveryHost): void {
  const entry = deferredProbes.get(host);
  if (!entry) return;
  deferredProbes.delete(host);
  void enableRendererQuantizedBatches(host).then(
    (ok) => { entry.release(); entry.resolve(ok); },
    () => { entry.release(); entry.resolve(false); },
  );
}

/** Requested policy survives replacement; successful device admission does not.
 * #7655: the pipeline can finish before teardown but publish after a new init or
 * loss has already revoked its ownership. Keep that fence at the caller too. */
export function enableRendererQuantizedBatches(host: RendererRecoveryHost): Promise<boolean> {
  host.recovery.quantizedBatchesRequested = true;
  const pipeline = host.pipeline;
  const generation = host.initGeneration;
  const lossSequence = host.deviceLossSequence;
  if (!pipeline || host.destroyed || host.deviceLost) {
    cancelDeferredQuantizedProbe(host);
    return Promise.resolve(false);
  }
  const existing = activeProbes.get(host);
  if (existing && existing.pipeline === pipeline && existing.generation === generation && existing.lossSequence === lossSequence) {
    return existing.promise;
  }
  // Compact meshes wait for the outcome, applied before the hold is released (scene-compact.ts).
  const settle = host.scene.beginQuantizedProbe();
  // Hand off any pre-frame deferred hold seamlessly while our own hold is active.
  const deferred = deferredProbes.get(host);
  if (deferred) { deferredProbes.delete(host); deferred.release(); }
  let settled = false;
  let active = true;
  const finishDeferred = (ok: boolean) => { if (!settled) { settled = true; deferred?.resolve(ok); } };
  const entry: ActiveQuantizedProbe = { pipeline, generation, lossSequence, promise: Promise.resolve(false) };
  entry.promise = (async (): Promise<boolean> => {
    try {
      const ok = await pipeline.ensureQuantizedPipelines();
      if (host.pipeline !== pipeline || host.initGeneration !== generation
        || host.deviceLossSequence !== lossSequence || host.destroyed || host.deviceLost) {
        finishDeferred(false);
        return false;
      }
      if (ok) {
        host.scene.setQuantizedBatches(true);
        requantizeEarlyBatches(host.scene, () => host.device.getDevice(), pipeline,
          () => host.pipeline === pipeline && host.initGeneration === generation && !host.destroyed && !host.deviceLost);
      }
      finishDeferred(ok);
      return ok;
    } finally {
      active = false;
      if (activeProbes.get(host) === entry) activeProbes.delete(host);
      finishDeferred(false);
      settle();
    }
  })();
  if (active) activeProbes.set(host, entry);
  return entry.promise;
}
