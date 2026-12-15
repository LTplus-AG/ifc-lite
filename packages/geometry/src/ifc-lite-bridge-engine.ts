/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The engine half of `IfcLiteBridge`: owns the `IfcAPI` handle, its
 * single-flight init and deterministic disposal, trap recovery (#1898), and
 * the cached engine switches replayed onto every freshly built handle.
 * `IfcLiteBridge` adds the parse and export operations on top.
 */

import { applySkipVoids } from './skip-voids.js';
import { createLogger } from '@ifc-lite/data';
import type { TessellationQuality } from './types.js';
import { readNodeWasmBytes } from './node-wasm-bytes.js';
import { initMainThreadEngine } from './main-engine-init.js';
import { createLifetime, type LifetimeAttempt } from '@ifc-lite/wasm-lifecycle';
import {
  isWasmRuntimeTrap,
  notifyWasmRuntimeUnrecoverable,
  wasmRuntimeUnrecoverableError,
} from './wasm-runtime-trap.js';
import { initWasmWithRetry } from './wasm-init-retry.js';
import { ensureWasmExtras } from './wasm-extras.js';
import {
  applyComputeGeometryHashes,
  applyMergeLayers,
  applySkipSmallCuts,
  applyTessellationQuality,
} from './engine-config-replay.js';
import init, { IfcAPI } from '@ifc-lite/wasm';

const log = createLogger('Geometry');

/**
 * Keys the handle with a module-private symbol, so no consumer subclass member
 * can clobber it and leak the WASM handle. Unlike a `#private` field it needs
 * no brand on the receiver, so a bridge behind a forwarding `Proxy` still frees it.
 */
const HANDLE: unique symbol = Symbol('IfcLiteBridgeEngine.handle');

export abstract class IfcLiteBridgeEngine {
  private [HANDLE]: IfcAPI | null = null;
  /** The live handle, or `null` before `init()`, after `dispose()` and after a trap. */
  protected get ifcApi(): IfcAPI | null {
    return this[HANDLE];
  }
  /** Single-flight, generation-checked init (audit P6; contract on `createLifetime`). */
  private readonly lifetime = createLifetime<void>({
    start: (attempt) => this.startEngine(attempt),
    supersededError: () => new Error('IfcLiteBridge.init() was superseded by dispose() before it finished'),
  });
  /**
   * When true, the WASM mesh emitters drop `IfcBuildingElementPart`
   * meshes whose parent wall is sliceable (Revit-style multilayer
   * walls). Layer colour info is preserved on the parent solid. The
   * flag is forwarded to the underlying IfcAPI on `init` and on every
   * `setMergeLayers` call; consumers can still read it back via the
   * getter for telemetry / UI badges.
   */
  private mergeLayers: boolean = false;
  /**
   * Per-entity geometry-hash tolerance in metres, or `null` when
   * fingerprinting is off (the default — zero overhead). When set, the
   * WASM mesh pass emits an RTC-invariant `geometryHashValues` array used
   * by the model-diff / compare feature (issue #924). Cached here and
   * forwarded to the IfcAPI on `init` + every `setComputeGeometryHashes`
   * call, mirroring the `mergeLayers` replay pattern.
   */
  private geometryHashTolerance: number | null = null;
  /**
   * Tessellation detail level (issue #976), or `null` for the engine
   * default (`'medium'`, byte-for-byte identical to the pre-quality
   * pipeline). Cached here and forwarded to the IfcAPI on `init` + every
   * `setTessellationQuality` call, mirroring the `mergeLayers` replay
   * pattern.
   */
  private tessellationQuality: TessellationQuality | null = null;
  /**
   * Tier-independent small-cut skip (#1286). When true, the WASM mesh pass drops
   * tiny `IfcBooleanResult` detail cuts (steel copes/notches) WITHOUT lowering
   * the tessellation tier, so curves keep full density. Cached here and forwarded
   * to the IfcAPI on `init` + every `setSkipSmallCuts` call, mirroring the
   * `mergeLayers` replay pattern. Default false ⇒ every cut runs.
   */
  private skipSmallCuts: boolean = false;
  private skipVoids = false;
  private extrasRequested = false;
  private explicitlyDisposed = false;

  protected isWasmRuntimeError(error: unknown): boolean {
    return isWasmRuntimeTrap(error);
  }

  /** After a runtime trap, drop this bridge's potentially wedged IfcAPI and
   * its per-load caches behind mutexes (#1898). The caller still gets the
   * original error; a later init() builds a fresh handle. Do not latch a
   * realm-wide failure: that previously bricked unrelated consumers even
   * while their already-initialized bridges continued working. */
  protected recordWasmRuntimeTrap(): void {
    this.disposeBestEffort();
  }

  /**
   * Free the WASM handle if one exists, best-effort, then drop the JS-side
   * reference either way. `free()` runs Rust code — if the runtime just
   * trapped (or is what's trapping), `free()` itself can throw or trap
   * again. The reference is reset in either case. This never throws: callers
   * rely on that so a secondary `free()` failure can never replace/mask
   * whatever error the caller is already unwinding with.
   */
  private disposeBestEffort(): void {
    try {
      this.releaseEngine();
    } catch (error) {
      // A throwing logger must not mask the original WASM error.
      try {
        log.error('Secondary failure while disposing WASM handle', error, {
          operation: 'disposeBestEffort',
        });
      } catch {
        // swallow-ok: throwing logger must not escape best-effort dispose
      }
    }
  }

  /**
   * Initialize IFC-Lite WASM
   * The WASM binary is automatically resolved from the same location as the JS module
   */
  init(): Promise<void> {
    // Concurrent callers share one attempt; one overtaken by dispose() rejects.
    this.explicitlyDisposed = false;
    return this.lifetime.init();
  }

  private async startEngine(attempt: LifetimeAttempt): Promise<void> {
    try {
      // Node reads bytes from the installed package; browsers join the shared main-thread init (#7036).
      const coreInit = async () => {
        const wasmInitArg = await readNodeWasmBytes('@ifc-lite/wasm/ifc-lite_bg.wasm');
        if (wasmInitArg) await initWasmWithRetry(() => init({ module_or_path: wasmInitArg }), { label: 'ifc-lite-bridge' });
        else await initMainThreadEngine();
      };
      if (this.extrasRequested) await Promise.all([coreInit(), ensureWasmExtras()]);
      else await coreInit();

      // The WASM bundle has no in-WASM thread pool; rayon `par_iter()`
      // (e.g. FacetedBrep preprocessing) runs sequentially on the main
      // thread. Cross-worker parallelism is provided at a higher level by
      // the N-worker pool in `geometry-parallel.ts`.
      log.debug('Geometry processing: single-threaded WASM (N-worker pool handles parallelism)');

      // dispose() landed while the engine loaded: build no handle; the lifetime
      // rejects this attempt as superseded instead of resurrecting the bridge.
      if (!attempt.isCurrent()) return;
      const api = new IfcAPI();
      this[HANDLE] = api;
      // Replay every cached switch so a setter called BEFORE `init()`
      // (or before a trap rebuilt the handle) takes effect on this IfcAPI.
      applyMergeLayers(api, this.mergeLayers);
      applyComputeGeometryHashes(api, this.geometryHashTolerance);
      applyTessellationQuality(api, this.tessellationQuality);
      applySkipSmallCuts(api, this.skipSmallCuts);
      applySkipVoids(api, this.skipVoids);
      log.info('WASM geometry engine initialized');
    } catch (error) {
      log.error('Failed to initialize WASM geometry engine', error, {
        operation: 'init',
      });
      // A stale attempt (overtaken by dispose()) never built a handle; its
      // cleanup must not free or supersede the attempt that replaced it.
      if (!attempt.isCurrent()) throw error;
      // An `apply*` replay after `new IfcAPI()` can throw or trap: free the
      // handle built here (a nulled one no `dispose()` can reach would leak
      // for the life of the document). Best-effort and never throws, so it
      // cannot mask the error below, including the fatal trap branch, which
      // follows the same "free the handle, propagate the trap" contract as
      // `recordWasmRuntimeTrap`.
      this.disposeBestEffort();
      if (this.isWasmRuntimeError(error)) {
        // The engine trapped while standing itself up: report it freshly
        // constructed (stack = this throw site, trap as `cause`) and tell the
        // host, which offers a reload. Advisory, not a latch: a later `init()`
        // still tries, so no unrelated consumer is disabled by it. (#1898)
        const fatal = wasmRuntimeUnrecoverableError(error, 'init');
        notifyWasmRuntimeUnrecoverable(fatal);
        throw fatal;
      }
      throw error;
    }
  }

  /**
   * Reset the JS wrapper state.
   * This does not reload wasm-bindgen's module singleton after a fatal WASM panic.
   */
  reset(): void {
    this.lifetime.reset();
    this[HANDLE] = null;
  }

  /** Lazily load `@ifc-lite/wasm/extras`, even before `init()`. No-op after `dispose()`. */
  ensureExtras(): Promise<void> {
    if (this.explicitlyDisposed) return Promise.resolve();
    this.extrasRequested = true;
    return ensureWasmExtras();
  }

  /**
   * Free the underlying WASM `IfcAPI` handle deterministically (AGENTS.md
   * "Free every WASM handle deterministically"). `clearPrePassCache` only
   * drops the per-load caches held *inside* the handle; the handle itself
   * (and everything still cached on it — see the poisoned-mutex recovery
   * note in `IfcAPI`) is only released here, via wasm-bindgen's generated
   * `free()`, when the whole bridge is being torn down.
   *
   * Idempotent (the reference is nulled right after freeing, so no
   * double-free) and safe before `init()` or after a trap nulled the handle.
   * An `init()` still in flight rejects instead of resurrecting the bridge;
   * a later `init()` builds a fresh handle (audit P6).
   */
  dispose(): void {
    this.explicitlyDisposed = true;
    this.extrasRequested = false;
    this.releaseEngine();
  }

  private releaseEngine(): void {
    this.lifetime.dispose();
    // reset() even if free() throws, so the next init() rebuilds.
    try { this[HANDLE]?.free(); } finally { this.reset(); }
  }

  /**
   * `using bridge = new IfcLiteBridge()` support (TS 5.2+ / ES2022 target):
   * frees the WASM handle deterministically at scope exit.
   */
  [Symbol.dispose](): void {
    this.dispose();
  }

  /**
   * Get IFC-Lite API instance
   */
  getApi(): IfcAPI {
    if (!this[HANDLE]) {
      throw new Error('IFC-Lite not initialized. Call init() first.');
    }
    return this[HANDLE];
  }

  /**
   * Check if initialized
   */
  isInitialized(): boolean {
    return this.lifetime.state.kind === 'ready';
  }

  /**
   * Get version
   */
  getVersion(): string {
    return this[HANDLE]?.version ?? 'unknown';
  }

  /**
   * Enable / disable Revit-style multilayer-wall merging (issue #540).
   * Safe to call before `init()` — the value is cached and re-applied
   * on the freshly-constructed IfcAPI.
   */
  setMergeLayers(enabled: boolean): void {
    this.mergeLayers = enabled;
    if (!this[HANDLE]) return; // init() will apply on the new IfcAPI
    applyMergeLayers(this[HANDLE], this.mergeLayers);
  }

  /** Read back the merge-layers flag for UI surfaces. */
  getMergeLayers(): boolean {
    return this.mergeLayers;
  }

  /**
   * Enable / disable per-entity geometry fingerprinting (issue #924).
   * Pass a positive tolerance in metres to enable; `null` disables.
   * Safe to call before `init()` — the value is cached and re-applied on
   * the freshly-constructed IfcAPI.
   */
  setComputeGeometryHashes(tolerance: number | null): void {
    this.geometryHashTolerance = tolerance != null && tolerance > 0 ? tolerance : null;
    if (!this[HANDLE]) return; // init() will apply on the new IfcAPI
    applyComputeGeometryHashes(this[HANDLE], this.geometryHashTolerance);
  }

  /** Read back the active geometry-hash tolerance (null = disabled). */
  getComputeGeometryHashes(): number | null {
    return this.geometryHashTolerance;
  }

  /**
   * Select the tessellation detail level for curved geometry (issue #976).
   * `null` restores the engine default (`'medium'` — output identical to the
   * pre-quality pipeline). Safe to call before `init()` — the value is cached
   * and re-applied on the freshly-constructed IfcAPI. Applies to meshes
   * produced AFTER the call; already-emitted geometry is not regenerated.
   */
  setTessellationQuality(level: TessellationQuality | null): void {
    this.tessellationQuality = level;
    if (!this[HANDLE]) return; // init() will apply on the new IfcAPI
    applyTessellationQuality(this[HANDLE], this.tessellationQuality);
  }

  /** Read back the active tessellation quality (null = engine default). */
  getTessellationQuality(): TessellationQuality | null {
    return this.tessellationQuality;
  }

  /** Skip only relationship-based host cuts (#8875). Applied again after engine recovery. */
  setSkipVoids(on: boolean): void {
    this.skipVoids = on;
    if (this[HANDLE]) applySkipVoids(this[HANDLE], on);
  }

  /**
   * Toggle the tier-independent small-cut skip (issue #1286). Safe to call
   * before `init()` — the value is cached and re-applied on the freshly
   * constructed IfcAPI. Applies to meshes produced AFTER the call.
   */
  setSkipSmallCuts(on: boolean): void {
    this.skipSmallCuts = on;
    if (!this[HANDLE]) return; // init() will apply on the new IfcAPI
    applySkipSmallCuts(this[HANDLE], this.skipSmallCuts);
  }

  /** Read back the active small-cut skip flag. */
  getSkipSmallCuts(): boolean {
    return this.skipSmallCuts;
  }
}
