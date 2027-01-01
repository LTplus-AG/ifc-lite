/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Core lifecycle, configuration, and synchronous processing base class for
 * `GeometryProcessor`. Streaming/parallel orchestration and query/export
 * methods layer on top without altering the public `GeometryProcessor` API.
 */

import { createLifetime } from '@ifc-lite/wasm-lifecycle';
import { warnGeometryRoute } from './geometry-route-warning.js';
import { BufferBuilder } from './buffer-builder.js';
import { CoordinateHandler } from './coordinate-handler.js';
import { DEFAULT_GEOM_HASH_TOLERANCE } from './geometry-processor-events.js';
import type { GeometryProcessorOptions } from './geometry-processor-options.js';
import { collectMeshesViaPrePass, collectMeshesViaPrePassAsync } from './geometry-wasm-streaming.js';
import type { GeometryWorkerOptions } from './geometry-worker-options.js';
import { IfcLiteBridge } from './ifc-lite-bridge.js';
import type { GeometryMeshingSettings } from './meshing-settings.js';
import {
  createPlatformBridge,
  isTauri,
  type GeometryStats as PlatformGeometryStats,
  type IPlatformBridge,
} from './platform-bridge.js';
import type { CoordinateInfo, GeometryResult, MeshData, TessellationQuality } from './types.js';
import { notifyIfWasmAssetUnavailable } from './wasm-asset-error.js';
import { assertNoWasmStreamOn } from './wasm-streaming-guard.js';

export abstract class GeometryProcessorCore {
  protected bridge: IfcLiteBridge | null = null;
  protected platformBridge: IPlatformBridge | null = null;
  /** Native path: one platform bridge per processor, single-flight, released by `dispose()` (F5). */
  private readonly nativeLifetime = createLifetime<IPlatformBridge>({
    start: async () => {
      const bridge = await createPlatformBridge();
      try {
        await bridge.init();
      } catch (error) {
        bridge.dispose?.();
        throw error;
      }
      return bridge;
    },
    release: (bridge) => bridge.dispose?.(),
    supersededError: () => new Error('GeometryProcessor.init() was superseded by dispose() before it finished'),
  });
  private bufferBuilder: BufferBuilder;
  protected isNative: boolean = false;
  protected lastNativeStats: PlatformGeometryStats | null = null;
  private mergeLayers: boolean;
  private enableInstancing: boolean;
  private tessellationQuality: TessellationQuality | null;
  private skipSmallCuts: boolean;
  private skipVoids: boolean;
  protected deferMainThreadInit: boolean;
  outOfCore?: boolean;
  onOutOfCoreDecision?: (ran: boolean) => void; // out-of-core ingest as the host decided it (unset = explicit global/URL) and whether each pool load ran it (`ProcessParallelOptions`)
  compactCellSize?: number; // worker-pool compact GPU records at this cell size, after `loadCompactGeometry()` (`ProcessParallelOptions.compactCellSize`); unset = off
  globalInstancing?: boolean;
  onGlobalInstancingDecision?: (applies: boolean) => void;
  gpuParametric?: boolean;
  protected readonly warnRoute: (bytes: number, route: 'main' | 'pool') => void;
  protected readonly workerOptions: GeometryWorkerOptions;
  protected readonly gpuParametricClassMask?: number;

  constructor(options: GeometryProcessorOptions = {}) {
    this.bufferBuilder = new BufferBuilder();
    this.isNative = options.preferNative !== false && isTauri();
    this.mergeLayers = options.mergeLayers === true;
    this.enableInstancing = options.enableInstancing !== false;
    this.tessellationQuality = options.tessellationQuality ?? null;
    this.skipSmallCuts = options.skipSmallCuts === true;
    this.skipVoids = options.skipVoids === true;
    this.gpuParametric = options.gpuParametric ?? Boolean(options.gpuParametricClassMask);
    this.gpuParametricClassMask = options.gpuParametricClassMask;
    // Internal host hint. Keep it off the published GeometryProcessorOptions.
    this.warnRoute = 'reportsGeometryRoute' in options && options.reportsGeometryRoute === true ? () => {}
      : (bytes, route) => warnGeometryRoute(bytes, route, !!this.workerOptions.workerFactory);
    this.workerOptions = { workerFactory: options.workerFactory, workerWasm: options.workerWasm };
    this.deferMainThreadInit = options.deferMainThreadInit ?? (options.workerWasm !== undefined);
    if (this.isNative && this.skipVoids) {
      throw new Error("skipVoids requires preferNative: false; the third-party native bridge has no gross-geometry contract.");
    }

    if (!this.isNative) {
      this.bridge = new IfcLiteBridge();
      // Cache the merge-layers flag on the bridge eagerly — if init() hasn't
      // run yet the bridge stores the value and replays it on the freshly-
      // built IfcAPI. Call sites opt in via { mergeLayers: true }.
      this.bridge.setMergeLayers(this.mergeLayers);
      // Same eager cache-and-replay for the tessellation level (#976).
      this.bridge.setTessellationQuality(this.tessellationQuality);
      // …and the tier-independent small-cut skip (#1286).
      this.bridge.setSkipSmallCuts(this.skipSmallCuts);
      this.bridge.setSkipVoids(this.skipVoids);
    }
  }

  /**
   * Initialize the geometry processor
   * In Tauri: Creates platform bridge for native Rust processing
   * In browser: Loads WASM
   */
  async init(): Promise<void> {
    if (this.isNative) {
      // Concurrent and repeated calls share one platform bridge.
      this.platformBridge = await this.nativeLifetime.init();
    } else if (this.bridge) {
      try {
        await this.bridge.init();
      } catch (err) {
        // A rotated/missing engine binary after a redeploy (#1363) can't be
        // recovered by retrying the same hashed URL — signal the host to
        // reload onto the current deployment. No-op for any other failure.
        notifyIfWasmAssetUnavailable(err);
        throw err;
      }
    }
  }

  /** Load `@ifc-lite/wasm/extras` before calling exporter/analysis methods. */
  ensureExtras(): Promise<void> {
    return this.bridge ? this.bridge.ensureExtras() : Promise.resolve();
  }

  /**
   * Process IFC file and extract geometry (synchronous, use processStreaming for large files)
   * @param buffer IFC file buffer
   * @param entityIndex Optional entity index for priority-based loading
   */
  async process(buffer: Uint8Array, entityIndex?: ReadonlyMap<number, unknown>): Promise<GeometryResult> {
    void entityIndex;

    // Every load has its own coordinate state, so none can change another's frame (#15632).
    const coordinates = new CoordinateHandler();
    let meshes: MeshData[];

    if (this.isNative && this.platformBridge) {
      // NATIVE PATH - Use Tauri commands
      console.time('[GeometryProcessor] native-processing');
      const result = await this.platformBridge.processGeometry(buffer);
      meshes = result.meshes;
      console.timeEnd('[GeometryProcessor] native-processing');
    } else {
      // WASM PATH - Synchronous processing on main thread
      // For large files, use processStreaming() instead
      if (!this.bridge?.isInitialized()) {
        await this.init();
      }
      this.warnRoute(buffer.length, 'main');
      const mainThreadResult = await this.collectMeshesMainThread(buffer, coordinates);
      meshes = mainThreadResult.meshes;
      // Merge building rotation from WASM into coordinate info
      const coordinateInfoFromHandler = coordinates.processMeshes(meshes);
      const buildingRotation = mainThreadResult.buildingRotation;
      const coordinateInfo: CoordinateInfo = {
        ...coordinateInfoFromHandler,
        buildingRotation,
      };
      // Build GPU-ready buffers
      const bufferResult = this.bufferBuilder.processMeshes(meshes);

      // Combine results
      return {
        meshes: bufferResult.meshes,
        totalTriangles: bufferResult.totalTriangles,
        totalVertices: bufferResult.totalVertices,
        coordinateInfo,
      };
    }

    // Handle large coordinates by shifting to origin
    const coordinateInfo = coordinates.processMeshes(meshes);

    // Build GPU-ready buffers
    const bufferResult = this.bufferBuilder.processMeshes(meshes);

    // Combine results
    const result: GeometryResult = {
      meshes: bufferResult.meshes,
      totalTriangles: bufferResult.totalTriangles,
      totalVertices: bufferResult.totalVertices,
      coordinateInfo,
    };

    return result;
  }

  /**
   * Process IFC geometry directly from a filesystem path in native desktop
   * hosts. This avoids copying IFC content through JS when the host already
   * has the file path.
   */
  async processPath(path: string): Promise<GeometryResult> {
    if (!this.isNative) {
      throw new Error('Path-based geometry processing is only available in native desktop builds');
    }
    if (!this.platformBridge) {
      await this.init();
    }
    if (!this.platformBridge?.processGeometryPath) {
      throw new Error('Native platform bridge does not support file-path geometry processing');
    }

    const result = await this.platformBridge.processGeometryPath(path);
    const coordinateInfo = new CoordinateHandler().processMeshes(result.meshes);

    return {
      meshes: result.meshes,
      totalTriangles: result.totalTriangles,
      totalVertices: result.totalVertices,
      coordinateInfo,
    };
  }

  /**
   * Collect ALL meshes for a buffer via the Family-A pre-pass + job-batch
   * path — see `./geometry-wasm-streaming.ts`. Throws while a stream runs on this
   * processor: both would use the same engine.
   */
  protected collectMeshesViaPrePass(
    buffer: Uint8Array,
    coordinates: CoordinateHandler,
    sharedRtcOffset?: { x: number; y: number; z: number },
  ): { meshes: MeshData[]; buildingRotation?: number; omittedTypeRecords?: number } {
    assertNoWasmStreamOn(this.bridge, 'synchronous load');
    return collectMeshesViaPrePass(this.bridge, coordinates, buffer, sharedRtcOffset);
  }

  protected async collectMeshesViaPrePassAsync(
    buffer: Uint8Array,
    coordinates: CoordinateHandler,
    sharedRtcOffset?: { x: number; y: number; z: number },
  ): ReturnType<typeof collectMeshesViaPrePassAsync> {
    if (this.collectMeshesViaPrePass !== GeometryProcessorCore.prototype.collectMeshesViaPrePass) {
      return this.collectMeshesViaPrePass(buffer, coordinates, sharedRtcOffset);
    }
    assertNoWasmStreamOn(this.bridge, 'synchronous load');
    return collectMeshesViaPrePassAsync(this.bridge, coordinates, buffer, sharedRtcOffset);
  }

  /**
   * Collect meshes on main thread using IFC-Lite WASM.
   */
  private async collectMeshesMainThread(
    buffer: Uint8Array,
    coordinates: CoordinateHandler,
  ): Promise<{ meshes: MeshData[]; buildingRotation?: number }> {
    return this.collectMeshesViaPrePassAsync(buffer, coordinates);
  }

  /** The settings this processor meshes with; see meshing-settings.ts. */
  meshingSettings(): GeometryMeshingSettings {
    return {
      mergeLayers: this.mergeLayers,
      enableInstancing: this.enableInstancing,
      tessellationQuality: this.tessellationQuality,
      skipSmallCuts: this.skipSmallCuts,
      skipVoids: this.skipVoids,
      geometryHashTolerance: this.bridge?.getComputeGeometryHashes() ?? null,
      gpuParametric: this.gpuParametric,
      ...(this.gpuParametric && this.gpuParametricClassMask !== undefined ? { gpuParametricClassMask: this.gpuParametricClassMask } : {}),
    };
  }

  /**
   * Enable per-entity geometry fingerprinting on the WASM mesh pass
   * (issue #924). Once on, every `processGeometryBatch` populates
   * `MeshCollection.geometryHashValues`, which `convertMeshCollectionToBatch`
   * attaches to each `MeshData.geometryHash`. RTC-invariant + tolerance-
   * quantized; default tolerance is {@link DEFAULT_GEOM_HASH_TOLERANCE} (1 mm).
   *
   * The same switch also populates `MeshCollection.geometryAabbValues`, which
   * lands on `MeshData.geometryAabb` (#1891) — the absolute world box that lets
   * a consumer tell a move from a reshape instead of reading one changed-hash
   * bit — and `MeshCollection.geometryVolumeValues`, which lands on
   * `MeshData.geometryVolume` (#1993), the proved enclosed volume the diff
   * engine's split/merge detector weighs one element against several. Nothing
   * is computed while this is off.
   *
   * Safe to call before `init()` — the bridge caches the value and replays
   * it on the freshly-built IfcAPI. No-op on the native/desktop path (the
   * Tauri pipeline does not emit hashes yet). Pass `null` to disable.
   */
  enableGeometryHashes(tolerance: number | null = DEFAULT_GEOM_HASH_TOLERANCE): void {
    this.bridge?.setComputeGeometryHashes(tolerance);
  }

  /**
   * Select the tessellation detail level for curved geometry (issue #976).
   * Equivalent to the `tessellationQuality` constructor option; `null`
   * restores the engine default (`'medium'` — output identical to the
   * pre-quality pipeline). Applies to geometry processed AFTER the call
   * (set before `process*` — already-emitted meshes are not regenerated).
   *
   * Safe to call before `init()` — the bridge caches the value and replays
   * it on the freshly-built IfcAPI. No-op on the native/desktop path (the
   * Tauri pipeline does not consume the level yet).
   */
  setTessellationQuality(level: TessellationQuality | null): void {
    this.tessellationQuality = level;
    this.bridge?.setTessellationQuality(level);
  }

  /** Read back the active tessellation quality (null = engine default). */
  getTessellationQuality(): TessellationQuality | null {
    return this.tessellationQuality;
  }

  /**
   * Get the WASM API instance for advanced operations (e.g., entity scanning)
   */
  getApi() {
    if (!this.bridge || !this.bridge.isInitialized()) {
      return null;
    }
    return this.bridge.getApi();
  }

  getLastNativeStats(): PlatformGeometryStats | null {
    return this.lastNativeStats;
  }

  /**
   * Cleanup resources: frees the underlying WASM `IfcAPI` handle
   * deterministically (AGENTS.md "Free every WASM handle deterministically").
   * `IfcLiteBridge.dispose()` also frees whatever the pre-pass / batch caches
   * were still holding on the handle (see the poisoned-mutex recovery note
   * on the Rust `IfcAPI` struct) — meshes and pre-pass results are already
   * freed as they're extracted (`.free()` right after copying into JS
   * arrays plus `clearPrePassCache()` in every load path's `finally`), so
   * this only needs to release the long-lived `IfcAPI` handle itself.
   *
   * The native (Tauri) path has no WASM handle; its platform bridge is
   * disposed, and an `init()` still in flight rejects instead of installing it.
   *
   * Idempotent: `IfcLiteBridge.dispose()` nulls its handle after freeing,
   * so calling this more than once (e.g. an explicit call after a `using`
   * declaration already ran `[Symbol.dispose]()`) is a no-op, not a
   * double-free. On the WASM path an `init()` still in flight rejects
   * instead of rebuilding the handle; a later `init()` rebuilds it.
   */
  dispose(): void {
    this.bridge?.dispose();
    this.nativeLifetime.dispose();
    this.platformBridge = null;
  }

  /**
   * `using processor = new GeometryProcessor(...)` support (TS 5.2+ /
   * ES2022 target): frees the WASM handle deterministically at scope exit.
   */
  [Symbol.dispose](): void {
    this.dispose();
  }
}
