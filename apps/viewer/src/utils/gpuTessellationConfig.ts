/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getPerfFlagDefinition, readPerfFlag } from '../lib/perf/flags.js';
import { isPerfFlagOff, isPerfFlagOn } from './hugeGeometryConfig.js';

/**
 * WebGPU compute tessellation for standalone extrusions, swept disks, revolved
 * solids, and surface-curve sweeps (`IFGP` binary wire -> `@ifc-lite/renderer/gpu-tessellation`).
 *
 * Controlled by `PERF_FLAGS['gpuTessellation']`:
 *   ?perf.gpuTessellation=1 / 0   or   globalThis.__IFC_LITE_GPU_TESSELLATION = 1 / 0
 *
 * Automatically disables when WebGPU (`navigator.gpu`) is unavailable so CPU
 * tessellation stays the guaranteed fallback.
 */
export function isGpuTessellationEnabled(): boolean {
  const hasWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator && Boolean(navigator.gpu);
  if (!hasWebGpu) return false;
  const def = getPerfFlagDefinition('gpuTessellation');
  const raw = readPerfFlag('gpuTessellation');
  if (isPerfFlagOn(raw)) return true;
  if (isPerfFlagOff(raw)) return false;
  return def.default === true;
}
