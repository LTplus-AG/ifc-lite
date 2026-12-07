/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { RendererRecoveryHost } from './device-recovery.js';
import { requantizeEarlyBatches } from './quantized-requantize.js';

/** Requested policy survives replacement; successful device admission does not.
 * #7655: the pipeline can finish before teardown but publish after a new init or
 * loss has already revoked its ownership. Keep that fence at the caller too. */
export async function enableRendererQuantizedBatches(host: RendererRecoveryHost): Promise<boolean> {
  host.recovery.quantizedBatchesRequested = true;
  const pipeline = host.pipeline;
  const generation = host.initGeneration;
  const lossSequence = host.deviceLossSequence;
  if (!pipeline || host.destroyed || host.deviceLost) return false;
  const live = (): boolean => host.pipeline === pipeline && host.initGeneration === generation
    && host.deviceLossSequence === lossSequence && !host.destroyed && !host.deviceLost;
  // Compact meshes wait for the outcome, applied before the hold is released (scene-compact.ts).
  const settle = host.scene.beginQuantizedProbe();
  try {
    const ok = await pipeline.ensureQuantizedPipelines();
    if (!live()) return false;
    if (ok) {
      host.scene.setQuantizedBatches(true);
      requantizeEarlyBatches(host.scene, () => host.device.getDevice(), pipeline, live);
    }
    return ok;
  } finally {
    settle();
    const dev = host.device?.getDevice();
    if (dev && live() && host.scene.flushProbeFragments(dev, pipeline)) host.requestRender?.();
  }
}
