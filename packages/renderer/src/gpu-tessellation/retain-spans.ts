/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { withGpuErrorScopes } from './gpu-dispatch-helpers.js';
import type { GpuTessellationResult } from './types.js';

/** Remove all index ranges for rejected entities. Successful vertices stay in their original GPU buffer. */
export async function retainGpuTessellatedSpans(
  device: GPUDevice, result: GpuTessellationResult, rejected: ReadonlySet<number>,
): Promise<GpuTessellationResult | null> {
  const kept = result.spans.filter((span) => !rejected.has(span.entityId));
  if (kept.length === 0) return null;
  if (kept.length === result.spans.length) return result;

  let indexCount = 0;
  const spans = kept.map((span) => {
    const indexOffset = indexCount;
    indexCount += span.indexCount;
    return { ...span, indexOffset };
  });
  const { value: indexBuffer, ready } = withGpuErrorScopes(device, () => {
    const buffer = device.createBuffer({
      label: 'gpu-tess-surviving-indices', size: Math.max(16, indexCount * 4),
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    try {
      const encoder = device.createCommandEncoder();
      for (let i = 0; i < spans.length; i++) {
        encoder.copyBufferToBuffer(result.indexBuffer, kept[i]!.indexOffset * 4, buffer, spans[i]!.indexOffset * 4, spans[i]!.indexCount * 4);
      }
      device.queue.submit([encoder.finish()]);
      return buffer;
    } catch (error) {
      buffer.destroy();
      throw error;
    }
  });
  const error = await ready;
  if (error) {
    indexBuffer.destroy();
    throw new Error(error.message);
  }
  result.indexBuffer.destroy();
  return { ...result, indexBuffer, indexCount, spans, destroy: () => { indexBuffer.destroy(); result.destroy(); } };
}
