/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getPerfFlagDefinition, readPerfFlag } from '../lib/perf/flags.js';
import { isPerfFlagOff, isPerfFlagOn } from './hugeGeometryConfig.js';

const ALL_CLASSES = ['analytic-extrusion', 'arbitrary-extrusion', 'swept-disk', 'revolved', 'surface-sweep'] as const;
export type GpuTessellationClass = typeof ALL_CLASSES[number];

let disabledByHost = false;

export function setGpuTessellationHostDisabled(disabled: boolean): void {
  disabledByHost = disabled;
}

/**
 * WebGPU compute tessellation for standalone extrusions, swept disks, revolved
 * solids, and surface-curve sweeps (`IFGP` binary wire -> `@ifc-lite/renderer/gpu-tessellation`).
 *
 * Controlled by `PERF_FLAGS['gpuTessellation']`:
 * Use 1 for all classes, 0 to disable, or a comma-separated list of classes.
 *
 * Automatically disables when WebGPU (`navigator.gpu`) is unavailable so CPU
 * tessellation stays the guaranteed fallback.
 */
export function isGpuTessellationEnabled(): boolean {
  return getGpuTessellationClasses().length > 0;
}

export function getGpuTessellationAdmission(): boolean | number {
  const classes = getGpuTessellationClasses();
  if (classes.length === 0) return false;
  if (classes.length === ALL_CLASSES.length) return true;
  // The class order is the IFGP v1 kind discriminant used by the WASM writer.
  return classes.reduce((mask, solid) => mask | (1 << ALL_CLASSES.indexOf(solid)), 0);
}

export function getGpuTessellationClasses(): readonly GpuTessellationClass[] {
  const hasWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator && Boolean(navigator.gpu);
  if (disabledByHost || !hasWebGpu) return [];
  const raw = readPerfFlag('gpuTessellation');
  if (isPerfFlagOn(raw)) return ALL_CLASSES;
  if (isPerfFlagOff(raw)) return [];
  if (typeof raw === 'string') {
    const requested = raw.split(',').map((value) => value.trim());
    const classes = ALL_CLASSES.filter((value) => requested.includes(value));
    return requested.every((value) => classes.some((enabled) => enabled === value)) ? classes : [];
  }
  return getPerfFlagDefinition('gpuTessellation').default === true ? ALL_CLASSES : [];
}
