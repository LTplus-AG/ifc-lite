/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * @ifc-lite/geometry - Geometry processing bridge
 * Now powered by IFC-Lite native Rust WASM (exact-arithmetic CSG kernel)
 */

// IFC-Lite components (recommended - faster)
export { IfcLiteBridge, type SymbolicRepresentationCollection, type SymbolicPolyline, type SymbolicCircle, type ProfileCollection, type ProfileEntryJs } from './ifc-lite-bridge.js';
export { ensureWasmExtras } from './wasm-extras.js';
export { freeWasmInstanceQuietly } from './wasm-instance-free.js';
export type { ExtrusionDefinitions, SweptDiskDescriptions } from './analytic-descriptions.js';
export { exportRhinoScene, RHINO_SCENE_DEFAULTS, RHINO_UNITS, RHINO_COORDINATES, RHINO_LAYER_SCHEMES, RHINO_PROPERTIES, type RhinoSceneBuffers, type RhinoSceneExportOptions } from './rhino-export.js';

// Platform bridge abstraction (auto-selects WASM or native based on environment)
export {
  createPlatformBridge,
  isTauri,
  type IPlatformBridge,
  type GeometryProcessingResult,
  type GeometryStats as PlatformGeometryStats,
  type StreamingOptions,
  type StreamingProgress,
  type GeometryBatch,
  type MetadataBootstrapPayload,
  type MetadataBootstrapEntitySummary,
  type MetadataBootstrapSpatialNode,
} from './platform-bridge.js';

// Public CSG / opening diagnostics contract (surfaced on the streaming `complete`
// event and the native ProcessingStats).
export type { GeometryDiagnostics } from './diagnostics.js';
export { mergeGeometryDiagnostics } from './diagnostics.js';
export type { HbjsonStats } from './hbjson-stats.js'; // consumed by the CLI + viewer energy-export UI

// Typed export-failure contract (fail-closed empty exports, mirrors Rust ExportError).
export { NO_RENDER_GEOMETRY, isNoRenderGeometryError, TERRAIN_REFUSED, terrainRefusalReason } from './export-errors.js';
export { exportCityJson, CITYJSON_REFUSED, cityJsonRefusalReason, exportGeoParquet, type CityJsonExport, type CityJsonExportOptions, type GeoParquetExport } from './payload-exports.js';
export type { LandXmlTerrainExport, LandXmlTerrainExportOptions, LandXmlTerrainSurface } from './landxml-terrain-export.js';

// The index-parallel layouts the geometry-hash pass emits — six values per id
// for the world box (#1891), one for the proved volume (#1993) — shared with
// consumers that read the instanced-only side-channel off the streaming `batch`
// event rather than off a `MeshData`. Both resolve the absent `NaN` sentinel to
// `undefined`, which is the only place that conversion is allowed to happen.
export { geometryAabbAt, geometryVolumeAt } from './geometry-fingerprints.js';

// Support components
export { BufferBuilder } from './buffer-builder.js';
export { CoordinateHandler, NORMAL_COORD_THRESHOLD_M } from './coordinate-handler.js';
export type { RtcFrame } from './rtc-frame.js';
export { canRunWorkerPool, computeWorkerCount, pickWorkerCount, planLoadWorkerCount, type WorkerCountInputs, type WorkerCountResult } from './worker-count.js';
export { getGeometryStreamWatchdogMs, type WatchdogInputs } from './watchdog.js';
export { DEFAULT_HUNG_JOB_TIMEOUT_MS, type SkippedHungElements } from './hung-job-recovery.js';
// #4902: which pre-worker pipeline phase a consumer's own stream watchdog
// should attribute a stall to, derived from the pool's own gate state.
export { type StallPhase, type StallPhaseHandle } from './stall-phase.js';
// Cold-start prewarm: start the shared wasm fetch+compile before a file is
// opened so the download overlaps think time instead of blocking first
// geometry. The host app decides when (idle / intent) and affordability.
export { prewarmSharedWasmModule, compileSharedWasmModule } from './wasm-shared-module.js';
export type { GeometryMeshingSettings } from './meshing-settings.js';
// `__IFC_LITE_*` flag bindings the host reads; the viewer registry spreads these (#6962).
export { GEOMETRY_PERF_FLAG_BINDINGS, GLOBAL_INSTANCING_MIN_BYTES, globalInstancingApplies, inSmallFileTier, readGlobalInstancingFlag, readOutOfCoreBudgetBytes } from './perf-flags.js';
export type { BlockedSourceTransfer, SharedSourceBacking } from './blocked-source-types.js';
// Stale-deployment WASM-asset detection (#1363). The host app subscribes to
// WASM_ASSET_UNAVAILABLE_EVENT and uses `isWasmAssetUnavailableError` to
// reload onto the deployment; `notifyIfWasmAssetUnavailable` stays internal.
export {
  isWasmAssetUnavailableError, isWorkerScriptSkewMessage,
  WASM_ASSET_UNAVAILABLE_EVENT,
} from './wasm-asset-error.js';
// WebAssembly runtime-trap contract (#1898). A trap taken by an operation
// drops only the engine handle that took it and propagates unchanged, so the
// host can report it; a trap taken while INITIALIZING cannot be recovered in
// this document and is reported as `WASM_RUNTIME_UNRECOVERABLE` + the event,
// which the host answers by offering a reload (never automatically — a crash
// mid-session would discard the user's work).
export {
  isWasmRuntimeTrap,
  isWasmRuntimeUnrecoverableError,
  WASM_RUNTIME_UNRECOVERABLE_CODE,
  WASM_RUNTIME_UNRECOVERABLE_EVENT,
} from './wasm-runtime-trap.js';
export {
  // The magic/version/layout constants are intentionally NOT re-exported: no consumer outside the codec and
  // its tests; `DecodedInstancedShard.carriesItemIds` is the stride answer. (#1238, #2985)
  decodeInstancedShard,
  type DecodedInstancedShard,
  type DecodedInstancedTemplate,
  type DecodedInstance,
} from './packed-instanced-decoder.js';
export { encodeInstancedShard, type InstancedShardTemplateInput, type InstancedShardInstanceInput } from './packed-instanced-encoder.js';

export * from './types.js';
export * from './spatial-reference.js';
export { DEFAULT_GEOM_HASH_TOLERANCE, type DynamicBatchConfig, type StreamingGeometryEvent } from './geometry-processor-events.js';
export { buildGeometryPrePass, type GeometryPrePass } from './geometry-prepass.js';
export type { GeometryWorkerOptions } from './geometry-worker-options.js';
export type { GeometryProcessorOptions } from './geometry-processor-options.js';
export { GeometryProcessor } from './geometry-processor.js';
