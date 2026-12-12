/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { GEOMETRY_PERF_FLAG_BINDINGS, type GeometryProcessor } from '@ifc-lite/geometry';
import type { Renderer, SceneContents } from '@ifc-lite/renderer';
import { readPerfFlagRaw } from '@ifc-lite/data';
import { getPerfFlagDefinition, resolvePerfFlag } from '../lib/perf/flags.js';
import { recordAppliedPerfFlag } from '../lib/perf/flags-applied.js';
import { isHugeGeometryEnabled, isPerfFlagOff, isPerfFlagOn, readPathFlag } from './hugeGeometryConfig.js';

/**
 * GPU-driven instancing (`@ifc-lite/renderer` gpu-instance-pool.ts), OFF by
 * default: occurrence tables, a compute cull and indirect draws instead of
 * per-template CPU culls and repacks. Read once at renderer init, before
 * instanced shards stream in:
 *   ?perf.gpuInstancing=1   or   globalThis.__IFC_LITE_GPU_INSTANCING = 1
 * When unset, the huge-geometry umbrella (`hugeGeometryConfig.ts`) decides.
 */
export function isGpuInstancingEnabled(readFeatureFlag?: (key: string) => unknown): boolean {
  const huge = isHugeGeometryEnabled();
  const raw = readPathFlag('gpuInstancing', huge, readFeatureFlag);
  if (isPerfFlagOn(raw)) return true;
  return isPerfFlagOff(raw) ? false : huge; // unrecognised values do not override
}

const GPU_INSTANCING_MIN_OCCURRENCES = 16_384;

/** Hand the flag to a fresh renderer before instanced shards stream in; a no-op when off. */
export function configureGpuInstancing(renderer: Pick<Renderer, 'setGpuInstancing'>): boolean {
  const on = isGpuInstancingEnabled() && renderer.setGpuInstancing(true, GPU_INSTANCING_MIN_OCCURRENCES);
  recordAppliedPerfFlag('gpuInstancing', on); // the telemetry arm is what ran
  if (on) console.log('[Viewport] GPU-driven instancing on');
  return on;
}

/**
 * The scene joins keyed instanced records (global instance plan) by default, on every upload path, so a reopen
 * draws like its cold load. An explicit `?perf.globalInstancing=0` is the kill switch for the join as well: a reopen
 * of a snapshot cached with the plan then draws one template per record, as before the plan. The global-instancing
 * kill switch does not switch the join off. Read once at init.
 */
export function configureKeyedInstancing(scene: Pick<SceneContents, 'keyedInstancing'>): boolean {
  if (!scene.keyedInstancing) return false;
  // Explicit only: a user outside the PostHog ramp reads `false` there, and must still join a plan's cached records.
  scene.keyedInstancing.enabled = !isPerfFlagOff(readPerfFlagRaw(GEOMETRY_PERF_FLAG_BINDINGS.globalInstancing));
  return scene.keyedInstancing.enabled;
}

/** Resolve the viewer's global instance plan flag (global or URL param; otherwise off). */
export function isGlobalInstancingEnabled(readFeatureFlag?: (key: string) => unknown): boolean {
  return isPerfFlagOn(resolvePerfFlag(getPerfFlagDefinition('globalInstancing'), readFeatureFlag));
}

/**
 * The global instance plan for one exact load's processor: its flag resolved here (global or URL param; otherwise
 * off), so the opt-in reaches only the viewer's own loads, never exports or other processors. A primary load
 * (`recordArm`) records whether the plan ran as the telemetry arm; a federated add
 * plans too but leaves the arm to its primary. {@link resetGlobalInstancingArm} starts every primary load from the
 * default, so a small file, a cache reopen or a server load reports it. `onDecision` hears the pool's decision too
 * (the loader's own view of whether the plan runs).
 */
export function configureGlobalInstancing(
  processor: Pick<GeometryProcessor, 'globalInstancing' | 'onGlobalInstancingDecision'>,
  { recordArm, onDecision }: { recordArm: boolean; onDecision?: (ran: boolean) => void },
  readFeatureFlag?: (key: string) => unknown,
): void {
  processor.globalInstancing = isGlobalInstancingEnabled(readFeatureFlag);
  processor.onGlobalInstancingDecision = recordArm || onDecision ? (ran) => {
    if (recordArm) recordAppliedPerfFlag('globalInstancing', ran);
    onDecision?.(ran);
  } : undefined;
}

/** A primary load starts from the default arm until its pool reports. */
export function resetGlobalInstancingArm(): void {
  recordAppliedPerfFlag('globalInstancing', false);
}
