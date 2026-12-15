/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Forward cached engine switches to an `IfcAPI` handle.
 *
 * The bridge caches each switch so a caller can set it before `init()` and
 * replays it on every freshly built handle. An older WASM bundle may predate a
 * binding; each switch then degrades to a logged no-op instead of throwing.
 */

import { createLogger } from '@ifc-lite/data';
import type { IfcAPI } from '@ifc-lite/wasm';
import type { TessellationQuality } from './types.js';

const log = createLogger('Geometry');

/** The engine switches, each possibly absent from an older WASM bundle. */
type EngineSwitches = Partial<
  Pick<IfcAPI, 'setMergeLayers' | 'setComputeGeometryHashes' | 'setTessellationQuality' | 'setSkipSmallCuts'>
>;

/**
 * Forward the `mergeLayers` flag. If the method is missing (older WASM
 * build), we log and continue — the safe default.
 */
export function applyMergeLayers(api: EngineSwitches, mergeLayers: boolean): void {
  if (typeof api.setMergeLayers !== 'function') {
    log.warn('setMergeLayers not present on WASM API — flag tracked but suppression is a no-op until WASM is rebuilt', {
      operation: 'setMergeLayers',
      data: { requested: mergeLayers },
    });
    return;
  }
  api.setMergeLayers(mergeLayers);
  log.debug(`mergeLayers=${mergeLayers}`, { operation: 'setMergeLayers' });
}

/**
 * Forward the geometry-hash tolerance. Guards against an older WASM build
 * that predates the binding (the artifact is rebuilt in CI) so the flag
 * degrades to a no-op rather than throwing — same defensive shape as
 * `applyMergeLayers`.
 */
export function applyComputeGeometryHashes(api: EngineSwitches, geometryHashTolerance: number | null): void {
  if (typeof api.setComputeGeometryHashes !== 'function') {
    if (geometryHashTolerance != null) {
      log.warn('setComputeGeometryHashes not present on WASM API — geometry diff hashes unavailable until WASM is rebuilt', {
        operation: 'setComputeGeometryHashes',
        data: { requested: geometryHashTolerance },
      });
    }
    return;
  }
  api.setComputeGeometryHashes(geometryHashTolerance);
  log.debug(`computeGeometryHashes=${geometryHashTolerance ?? 'off'}`, {
    operation: 'setComputeGeometryHashes',
  });
}

/**
 * Forward the tessellation quality. Guards against an older WASM build that
 * predates the binding so the level degrades to a no-op (default density)
 * rather than throwing — same defensive shape as `applyMergeLayers`.
 */
export function applyTessellationQuality(api: EngineSwitches, tessellationQuality: TessellationQuality | null): void {
  if (typeof api.setTessellationQuality !== 'function') {
    if (tessellationQuality != null) {
      log.warn('setTessellationQuality not present on WASM API — level ignored until WASM is rebuilt', {
        operation: 'setTessellationQuality',
        data: { requested: tessellationQuality },
      });
    }
    return;
  }
  api.setTessellationQuality(tessellationQuality);
  log.debug(`tessellationQuality=${tessellationQuality ?? 'default'}`, {
    operation: 'setTessellationQuality',
  });
}

/** Replay small-cut configuration, tolerating older WASM bundles. */
export function applySkipSmallCuts(api: EngineSwitches, skipSmallCuts: boolean): void {
  if (typeof api.setSkipSmallCuts !== 'function') {
    if (skipSmallCuts) {
      log.warn('setSkipSmallCuts not present on WASM API — flag ignored until WASM is rebuilt', {
        operation: 'setSkipSmallCuts',
        data: { requested: skipSmallCuts },
      });
    }
    return;
  }
  api.setSkipSmallCuts(skipSmallCuts);
  log.debug(`skipSmallCuts=${skipSmallCuts}`, { operation: 'setSkipSmallCuts' });
}
