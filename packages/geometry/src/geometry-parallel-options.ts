/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { GeometryWorkerOptions } from './geometry-worker-options.js';
import type { TessellationQuality } from './types.js';
import type { BatchSizingConfig } from './batch-sizing.js';
import type { SharedSourceBacking } from './blocked-source-types.js';
import type { StallPhaseHandle } from './stall-phase.js';
import type { LoadTrace } from '@ifc-lite/load-trace';

export interface ProcessParallelOptions extends GeometryWorkerOptions {
  /** Fresh per-load fingerprint cell shared only with the matching parser. */
  sourceFingerprint?: SharedArrayBuffer;
  /**
   * Fires when the streaming pre-pass finishes building the entity index
   * (after styles), with Uint32Array columns shared where possible
   * and copied on hosts without shared memory. The parser worker uses this to skip its own
   * `scanEntitiesFastBytes` call (~10 s on 1 GB files under WASM
   * contention with the geometry workers).
   */
  onEntityIndex?: (
    ids: Uint32Array,
    starts: Uint32Array,
    lengths: Uint32Array, oversizedIdCount?: number, // #3395 refused records
    malformedRecordCount?: number, // #3790 scan stopped: 0 or 1
    typeIndices?: Uint16Array,
    typeStrings?: string[],
  ) => void;
  /**
   * Internal pool input for out-of-core ingest. Supply a browser `File` alongside
   * an empty `buffer`. Out-of-core File sharding requires an eligible file of
   * at least 10 MiB, shard scanning enabled, and two or more workers. Workers read
   * 16 MiB chunks directly from `file` and assemble 64 KiB blocks in a shared SAB.
   * Each block is raw LZ4 (`storedMask = 2`) or stored verbatim (`storedMask = 1`)
   * if compression does not shrink it. `onBlockedSource` fires before the sparse pre-pass.
   */
  file?: File;
  /**
   * Fires with the file's shared source: the compressed blocks file-backed shard scans assembled, and/or the
   * whole-file SAB a fallback (stitch miss, scan timeout, refused sparse pre-pass) read from `file`. A host's
   * parser reads the first it gets, never the file again.
   */
  onBlockedSource?: (source: SharedSourceBacking, placementIdentity: string | undefined) => void;
  /**
   * Issue #540 — "Merge Multilayer Walls" load-time toggle. When
   * `true`, the geometry workers' IfcAPI receive
   * `setMergeLayers(true)` before the first stream-chunk lands, so
   * Revit-style multilayer-wall part meshes are suppressed at the
   * Rust layer. Default `false` keeps existing behaviour.
   */
  mergeLayers?: boolean;
  /**
   * GPU-instancing partition toggle (default true). Set false for FEDERATED loads:
   * the instanced render path is primary-model only, so a federated model must keep
   * all geometry on the flat path or its opaque repeated occurrences are dropped.
   */
  enableInstancing?: boolean;
  /** Emit IFGP descriptors for all classes (`true`) or the selected IFGP kind bits. Default is false. */
  gpuParametric?: boolean;
  gpuParametricClassMask?: number;
  /**
   * Encode eligible flat meshes as compact GPU records in the workers, at this
   * cell size in metres (`COMPACT_CELL_METRES`; see compact-geometry.ts). Such a
   * mesh arrives with `MeshData.compact` set and decodes its arrays on demand.
   * Takes effect only after `loadCompactGeometry()` (`@ifc-lite/geometry/compact`)
   * has resolved; before that the workers send f32 meshes. Off by default. Only for a host whose renderer draws compact records, and
   * only where the ids it draws with are the worker's express ids.
   */
  compactCellSize?: number;
  /**
   * The global instance plan's flag for this load, as the host decided it (a staged rollout); unset, the explicit
   * global or URL param. Small files never plan (`globalInstancingApplies`). The pool decides once per load.
   */
  globalInstancing?: boolean;
  /** Hears whether the plan ran for this load (the host's telemetry arm): `false` at the start when it does not
   *  apply, or the outcome once the prepass columns reach the workers. Silent for a load with instancing off. */
  onGlobalInstancingDecision?: (applies: boolean) => void;
  /**
   * Host override for out-of-core ingest. The pool checks this option first, then
   * `globalThis.__IFC_LITE_OOC`, then `?perf.ooc`. With all three unset, contiguous
   * input defaults off and eligible `File` input defaults on. A global false
   * value opts a `File` out even when the URL parameter is absent.
   */
  outOfCore?: boolean;
  /** Hears whether this load's pool meshed out of core (the host's telemetry arm): `false` at the start when it does
   *  not, or the outcome once the pre-pass scan says whether the arena can serve the file. */
  onOutOfCoreDecision?: (ran: boolean) => void;
  /**
   * Issue #924 — per-entity geometry-hash tolerance in metres. When a
   * positive value is given, each geometry worker's IfcAPI receives
   * `setComputeGeometryHashes(tol)` before the first stream-chunk, so the
   * RTC-invariant `geometryHash` lands on every emitted mesh for the
   * model-diff / compare feature. `undefined`/`null` ⇒ off (zero overhead).
   */
  geometryHashTolerance?: number | null;
  /**
   * Issue #976 — tessellation detail level for curved geometry. When set,
   * each geometry worker's IfcAPI receives `setTessellationQuality(level)`
   * before the first stream-chunk. `undefined`/`null` ⇒ engine default
   * (`'medium'`, output identical to the pre-quality pipeline).
   */
  tessellationQuality?: TessellationQuality | null;
  /**
   * Issue #1286 — tier-independent small-cut skip. When true, each geometry
   * worker's IfcAPI receives `setSkipSmallCuts(true)` before the first
   * stream-chunk, dropping tiny `IfcBooleanResult` detail cuts while keeping the
   * tessellation tier. `undefined`/`false` ⇒ every cut runs (default).
   */
  skipSmallCuts?: boolean;
  /** Skip IfcRelVoidsElement cuts; keep authored booleans and filling meshes. */
  skipVoids?: boolean;
  /**
   * Explicit URL for the wasm-bindgen `.wasm` binary. When provided,
   * forwarded to the geometry workers' init messages so they call
   * `init(wasmUrl)` instead of relying on wasm-bindgen's default
   * `import.meta.url`-based resolution.
   *
   * Vite + webpack 5 consumers don't need to set this — the bundler
   * rewrites the `new URL('ifc-lite_bg.wasm', import.meta.url)` literal
   * inside the wasm-bindgen glue at build time. This option exists for
   * consumers whose bundler doesn't transform that pattern, or who
   * serve the wasm from a CDN at a different origin (e.g., self-hosted
   * deployments, Tauri custom protocols, embedded usage).
   */
  wasmUrls?: {
    wasm?: string;
  };
  /**
   * Issue #1097 — optional override for the worker's adaptive batch sizing
   * (the watchdog↔throughput knob). Takes precedence over the `globalThis`
   * tuning hook; omitted ⇒ `DEFAULT_BATCH_SIZING`. Forwarded to every worker
   * in its `stream-start` message and validated there.
   */
  batchSizing?: Partial<BatchSizingConfig>;
  /**
   * #1097 load-time visibility filter. `disabledTypes` (uppercase STEP keywords)
   * and `skipTypeGeometry` are forwarded to the prepass so the matching geometry
   * jobs are never produced — cutting decode + CSG + tessellation + upload for
   * hidden types (spaces/annotations/grids/type-library). Takes precedence over
   * the `globalThis.__IFC_LITE_VISIBILITY_FILTER` hook. Toggling a type back on
   * requires a reload.
   */
  visibilityFilter?: { disabledTypes?: string[]; skipTypeGeometry?: boolean };
  /**
   * Explicit geometry-worker count for A/B tuning (the viewer's
   * `?geomWorkers=N` knob). Overrides the cores-tier heuristic but stays
   * clamped to the memory budget — see the worker-count policy. `undefined`
   * ⇒ use the heuristic. Lets a user measure their host's true thermal optimum
   * (which is machine-specific). Geometry output is unaffected by the count
   * (workers process disjoint, deterministic element slices).
   */
  workerCountOverride?: number;
  /**
   * Issue #4884 — opt in to hung-call recovery with a silence budget (ms), e.g.
   * `DEFAULT_HUNG_JOB_TIMEOUT_MS`. A busy worker silent that long inside one
   * WASM call is replaced and the rest of its work replayed: a multi-job call is
   * re-run one job per call; a single-job call gets twice the budget and is then
   * skipped (reported on `complete.skippedHungElements`). Off when omitted or
   * `0`: a consumer that does not read `skippedHungElements` must never receive
   * a partial model it cannot tell from a complete one.
   */
  hungJobTimeoutMs?: number;
  /**
   * Issue #4884 — abort the stream: every worker is terminated immediately and
   * the generator returns. Consumers that abandon the stream (watchdog, cancel,
   * superseded load) should abort, because `return()` alone cannot reach the
   * generator's cleanup while it waits on a silent worker.
   */
  signal?: AbortSignal;
  /**
   * Issue #4902 — filled in synchronously (before the first `await`) with a
   * `getStallPhase()` reader over the pool's own pre-worker gate state
   * (`prepass` / `shard-scan` / `styles-gate` / `entity-index-gate` /
   * `workers`). Pass a fresh `{}` and read `.getStallPhase?.()` when your own
   * watchdog fires, so the reported phase is measured rather than guessed.
   * Once every worker starts processing chunks the phase is permanently
   * `'workers'` — a stall past that point is the in-worker hang #4888 already
   * covers, not this issue's pre-worker class.
   */
  stallPhaseHandle?: StallPhaseHandle;
  /**
   * Issue #6956 — the caller's load trace. The pool records `geometry.pool`,
   * `geometry.firstBatch`, the shard scan/stitch and pre-pass phases on it, and
   * asks its workers to post their own spans back. Omitted ⇒ nothing recorded.
   */
  trace?: LoadTrace;
}
