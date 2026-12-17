// SPDX-License-Identifier: MPL-2.0

import type { IfcAPI } from '@ifc-lite/wasm';
import type { ByteStreamingPrePassResult } from './byte-streaming-prepass-result.js';
import { forgetAppliedFinishes } from './style-finishes.js';

/**
 * Structured-cloneable output of IfcAPI.buildPrePassOnce for a custom worker
 * pool. Each job is a triple [expressId, startByte, endByte]. Use only with
 * the identical source bytes, engine version and meshing settings.
 */
export type GeometryPrePass = ByteStreamingPrePassResult;

/**
 * Run the scan once on a dedicated producer API. The returned columns are JS
 * values, independent of the producer's caches and safe to post to many workers
 * without a transfer list. The caller retains ownership of the API.
 */
export function buildGeometryPrePass(
  api: Pick<IfcAPI, 'buildPrePassOnce' | 'clearPrePassCache'>,
  source: Uint8Array,
): GeometryPrePass {
  forgetAppliedFinishes(api);
  try {
    return api.buildPrePassOnce(source) as GeometryPrePass;
  } finally {
    api.clearPrePassCache();
  }
}
