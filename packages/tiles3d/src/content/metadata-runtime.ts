/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { MetadataDecoder, MetadataOptions, StructuralMetadataResult } from './structural-metadata.js';

type ContextRuntime = typeof import('../metadata-wasm/ifc_lite_context.js');

let runtime: Promise<ContextRuntime> | undefined;
/** Shared lazy Rust context runtime; metadata, coverage, and site-context analyses reuse one WASM instance. */
export function loadContextRuntime(options: MetadataOptions['metadataWasm'] = {}): Promise<typeof import('../metadata-wasm/ifc_lite_context.js')> {
  if (!runtime) {
    const attempt = import('../metadata-wasm/ifc_lite_context.js').then(async module => {
      if (options.bytes) await module.default({ module_or_path: options.bytes });
      else if (options.url) await module.default({ module_or_path: options.url });
      else if (new URL('../metadata-wasm/ifc_lite_context_bg.wasm', import.meta.url).protocol === 'file:') {
        // Node fetch cannot load file: URLs. Dynamic import keeps node:fs off the browser path.
        const fsName = 'node:fs/promises';
        const fs = await import(/* @vite-ignore */ fsName) as { readFile(path: URL): Promise<Uint8Array> };
        await module.default({ module_or_path: await fs.readFile(new URL('../metadata-wasm/ifc_lite_context_bg.wasm', import.meta.url)) });
      } else await module.default();
      return module;
    }).catch(error => {
      if (runtime === attempt) runtime = undefined;
      throw error;
    });
    runtime = attempt;
  }
  return runtime;
}
/**
 * Call the Rust context core. The core refuses a request by throwing a plain string, which has
 * no `message`, so callers get an Error that carries it. Anything else is rethrown unchanged.
 */
async function callContextCore(call: (core: ContextRuntime) => string, options?: MetadataOptions['metadataWasm']): Promise<string> {
  const core = await loadContextRuntime(options);
  try {
    return call(core);
  } catch (error) {
    throw typeof error === 'string' ? new Error(error) : error;
  }
}
/** Lazy standalone decoder. Missing build artifacts explicitly reduce metadata completeness. */
export function defaultMetadataDecoder(options: MetadataOptions['metadataWasm'] = {}): MetadataDecoder {
  return async request => {
    const json = await callContextCore(core => core.decode_context_metadata(request.extensionJson, request.bytes, request.spansJson), options);
    return JSON.parse(json) as StructuralMetadataResult;
  };
}
/** Transport for the bounded Rust received-coverage planner. Returns its JSON result.
 * The first metadata/coverage call configures the shared WASM instance.
 * Missing runtime or invalid evidence rejects; callers must retain baseline coverage.
 */
export async function resolveContextCoverage(requestJson: string, options: MetadataOptions['metadataWasm'] = {}): Promise<string> {
  if (requestJson.length > 128 * 1024) throw new RangeError('coverage request exceeds 128 KiB');
  return callContextCore(core => core.plan_context_coverage(requestJson), options);
}

/** Subtract actual received terrain footprints in the shared Rust geometry core. */
export async function clipContextTerrain(requestJson: string): Promise<string> {
  if (requestJson.length > 64 * 1024 * 1024) throw new RangeError('terrain clipping request exceeds 64 MiB');
  return callContextCore(core => core.clip_context_terrain(requestJson));
}

/** Plan a bounded corridor across qualified frames in the shared Rust context core. */
export async function planContextCorridor(requestJson: string): Promise<string> {
  if (requestJson.length > 4 * 1024 * 1024) throw new RangeError('corridor plan request exceeds 4 MiB');
  return callContextCore(core => core.plan_context_corridor(requestJson));
}

/** Extrude footprint rings into 3D massing prisms in the shared Rust context core. */
export async function extrudeContextMassing(requestJson: string): Promise<string> {
  if (requestJson.length > 32 * 1024 * 1024) throw new RangeError('massing request exceeds 32 MiB');
  return callContextCore(core => core.extrude_context_massing(requestJson));
}

/** Compute exact analytical cut/fill volumes, graded TIN mesh, and LandXML in Rust. */
export async function computeContextEarthworks(requestJson: string): Promise<string> {
  if (requestJson.length > 32 * 1024 * 1024) throw new RangeError('earthworks request exceeds 32 MiB');
  return callContextCore(core => core.compute_context_earthworks(requestJson));
}

/** Run per-object AABB-accelerated ray-triangle neighborhood solar/shadow occlusion analysis in Rust. */
export async function analyzeContextShadows(requestJson: string): Promise<string> {
  if (requestJson.length > 32 * 1024 * 1024) throw new RangeError('solar shadow request exceeds 32 MiB');
  return callContextCore(core => core.analyze_context_shadows(requestJson));
}

/** Decode, SHA-256 verify, and bilinearly evaluate a binary IFCG geoid/datum shift grid in Rust. */
export async function evaluateGeoidGridPoints(
  gridBytes: Uint8Array,
  expectedSha256: string | undefined,
  pointsJson: string,
): Promise<string> {
  if (gridBytes.byteLength > 32 * 1024 * 1024) throw new RangeError('geoid grid exceeds 32 MiB');
  if (pointsJson.length > 8 * 1024 * 1024) throw new RangeError('geoid points request exceeds 8 MiB');
  return callContextCore(core => core.evaluate_geoid_grid_points(gridBytes, expectedSha256, pointsJson));
}

/** Certify survey control-point residuals and emit a deterministic SHA-256 placement receipt in Rust. */
export async function certifyGeodeticControls(requestJson: string): Promise<string> {
  if (requestJson.length > 4 * 1024 * 1024) throw new RangeError('control certification request exceeds 4 MiB');
  return callContextCore(core => core.certify_geodetic_controls(requestJson));
}
