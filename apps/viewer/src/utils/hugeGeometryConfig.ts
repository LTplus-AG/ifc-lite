/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getPerfFlagDefinition, readPerfFlag, resolvePerfFlag, type PerfFlagId } from '../lib/perf/flags.js';
import { recordAppliedPerfFlag } from '../lib/perf/flags-applied.js';

/** A boolean perf flag as globals, URL params and PostHog spell it. */
export function isPerfFlagOn(raw: unknown): boolean {
  return raw === true || raw === 1 || raw === '1' || raw === 'true';
}

/** An explicit off (a kill switch), as opposed to unset or an unrecognised value. */
export function isPerfFlagOff(raw: unknown): boolean {
  return raw === false || raw === 0 || raw === '0' || raw === 'false';
}

/**
 * Huge-geometry umbrella, OFF by default: `?perf.huge=1` or
 * `globalThis.__IFC_LITE_HUGE = 1` turns on the recommended render paths
 * together, the draw stream's shared arenas and far-field HLOD
 * (`drawStreamConfig.ts`) and GPU-driven instancing
 * (`gpuInstancingConfig.ts`). Read once at renderer init.
 *
 * Precedence for each path: its own global or URL param, then this
 * umbrella, then a PostHog value for ramp flags, then off. An explicit
 * `?perf.huge=1` therefore beats a ramp that is not (yet) on for this user,
 * and `?perf.huge=1&m6.hlod=0` or `&perf.gpuInstancing=0` turns one part off.
 */
export function isHugeGeometryEnabled(): boolean {
  return isPerfFlagOn(readPerfFlag('hugeGeometry'));
}

/**
 * A path flag with the umbrella's precedence: PostHog is consulted only for
 * ramp entries while the umbrella is off. `readFeatureFlag` is injectable for tests.
 */
export function readPathFlag(id: PerfFlagId, umbrellaOn: boolean, readFeatureFlag?: (key: string) => unknown): unknown {
  return resolvePerfFlag(getPerfFlagDefinition(id), umbrellaOn ? () => undefined : readFeatureFlag);
}

/**
 * The renderer that applied the read-once render paths is gone (Viewport
 * teardown): forget what it applied, so telemetry stops reporting a dead
 * session's arms. The next renderer records its own again.
 */
export function forgetAppliedRenderPaths(): void {
  recordAppliedPerfFlag('gpuInstancing', undefined);
  recordAppliedPerfFlag('rasterHdr', false); // no live renderer, so no HDR arm, whatever the URL says
}

/**
 * Renderer construction options for the viewport. `?perf.rasterHdr=1` routes
 * scene colour through the renderer's `rgba16float` target and resolve pass
 * (#12435), so the flag-qualify harness (`scripts/perf/flag-qualify.md`) can
 * qualify it on real models. OFF by default; read once, when the renderer is built.
 */
export function viewportRendererOptions(): { rasterHdr: boolean } {
  return { rasterHdr: isPerfFlagOn(readPerfFlag('rasterHdr')) };
}

/** Record the construction options as applied once `init()` succeeds, so a renderer that never initialised reports no arm. */
export function recordAppliedRendererOptions(options: ReturnType<typeof viewportRendererOptions>): void {
  recordAppliedPerfFlag('rasterHdr', options.rasterHdr);
}
