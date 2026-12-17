/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { ExternalTileEncodeInput } from '../external-tile-layer.js';

/**
 * Load the native scene before drawing tiles. Only the multisampled colour
 * attachment can be discarded after resolve. Later passes still need depth
 * and, when the format carries it, stencil.
 */
export function beginUnboundedRenderPass(input: ExternalTileEncodeInput): GPURenderPassEncoder {
  return input.encoder.beginRenderPass({
    label: 'unbounded-tile-pass',
    colorAttachments: [{
      view: input.colorView,
      ...(input.resolveTarget ? { resolveTarget: input.resolveTarget } : {}),
      loadOp: 'load',
      storeOp: input.resolveTarget ? 'discard' : 'store',
    }],
    depthStencilAttachment: {
      view: input.depthView,
      depthLoadOp: 'load',
      depthStoreOp: 'store',
      ...(input.depthFormat.includes('stencil') ? { stencilLoadOp: 'load', stencilStoreOp: 'store' } : {}),
    },
  });
}

/** Even without visible tiles, the caller may rely on this pass to resolve MSAA. */
export function resolveEmptyTilePass(input: ExternalTileEncodeInput): void {
  if (input.resolveTarget) beginUnboundedRenderPass(input).end();
}
