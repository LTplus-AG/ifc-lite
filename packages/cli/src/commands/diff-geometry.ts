/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The `--geometry` half of `ifc-lite diff --by-content` (issue #4956).
 *
 * `diff-engine.ts` builds DATA-scope fingerprints only — the Node CLI has no
 * geometry pipeline of its own, so every geometry-backed tier of
 * `@ifc-lite/diff` (`renamed` on world geometry hash, `moved`/`reshaped`,
 * split/merge, successors) abstains under `scope: 'data'`. This module is the
 * missing pipeline: it loads `@ifc-lite/wasm` LAZILY (only when `--geometry` is
 * passed — most invocations of this command never touch wasm at all), runs the
 * same mesh pass the viewer's compare uses (`setComputeGeometryHashes` +
 * `buildPrePassOnce` + `processGeometryBatch`), and attaches `geometryHash`,
 * `aabb` and `volume` to fingerprints the caller already built.
 *
 * `scripts/xmatch/fingerprints.mjs` imports this module's compiled output
 * rather than re-implementing the pass — see that file's header.
 */

import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import type { DiffScope, EntityFingerprint } from '@ifc-lite/diff';
import type { IfcAPI as WasmIfcAPI } from '@ifc-lite/wasm';
import type { DiffRef } from './diff-engine.js';
import { geometryBatches, type ProjectUnitColumns } from './diff-geometry-units.js';

/** Quantization grid for the geometry hash, in metres — the wasm default
 *  (`DEFAULT_GEOM_HASH_TOLERANCE` in `@ifc-lite/geometry`), restated here so
 *  this module has no runtime dependency on that package. */
export const GEOMETRY_HASH_TOLERANCE = 1e-3;

/** Printed (CLI) or returned (adapters) when `--geometry` cannot run because
 *  the wasm runtime is not built on this host — the `.wasm` binary is
 *  gitignored and only present after a Rust-capable build. */
const WASM_RUNTIME_ABSENT_MESSAGE =
  '--geometry requires the @ifc-lite/wasm runtime, which is not built on this host ' +
  '(packages/wasm/pkg/ifc-lite_bg.wasm is missing). Run `pnpm build:wasm:fetch` to fetch ' +
  'a prebuilt binary, or `pnpm build:wasm` with the Rust toolchain installed.';

interface WasmRuntime {
  api: WasmIfcAPI;
}

type WasmRuntimeResult =
  | { ok: true; runtime: WasmRuntime }
  | { ok: false; message: string };

/**
 * Lazily load and initialize `@ifc-lite/wasm`, returning a ready `IfcAPI` with
 * geometry hashing switched on.
 *
 * Never throws: a missing `.wasm` binary, a missing package resolution, or an
 * init failure all come back as `{ ok: false, message }` so the caller can
 * report a clear, actionable message instead of a raw stack trace. Not
 * memoised — the caller owns the returned `IfcAPI` and must `.free()` it
 * (issue #4956, AGENTS.md "Geometry & WASM").
 */
async function loadWasmRuntime(): Promise<WasmRuntimeResult> {
  let wasmPath: string;
  try {
    wasmPath = createRequire(import.meta.url).resolve('@ifc-lite/wasm/ifc-lite_bg.wasm');
  } catch {
    return { ok: false, message: WASM_RUNTIME_ABSENT_MESSAGE };
  }

  let bytes: Buffer;
  try {
    bytes = await readFile(wasmPath);
  } catch {
    return { ok: false, message: WASM_RUNTIME_ABSENT_MESSAGE };
  }

  try {
    const wasmModule = await import('@ifc-lite/wasm');
    wasmModule.initSync({ module: bytes });
    // Constructed before the next call that can throw, so a failure past this
    // point has a handle to free rather than leaking it (AGENTS.md "Geometry
    // & WASM").
    const api = new wasmModule.IfcAPI();
    try {
      api.setComputeGeometryHashes(GEOMETRY_HASH_TOLERANCE);
    } catch (error) {
      api.free();
      throw error;
    }
    return { ok: true, runtime: { api } };
  } catch (error) {
    return {
      ok: false,
      message: `${WASM_RUNTIME_ABSENT_MESSAGE} (init failed: ${(error as Error).message})`,
    };
  }
}

/** Shape of `IfcAPI.buildPrePassOnce`'s return value (untyped `any` in the
 *  wasm bindings — this is the JS object the pass actually reads). */
interface PrePassResult {
  totalJobs?: number;
  jobs?: Uint32Array;
  unitScale?: number;
  rtcOffset?: ArrayLike<number>;
  needsShift?: boolean;
  voidKeys?: Uint32Array;
  voidCounts?: Uint32Array;
  voidValues?: Uint32Array;
  styleIds?: Uint32Array;
  styleColors?: Uint8Array;
  // Pre-pass tail (#4977 review): without these every chunk's fresh decoder
  // re-scans the file for IFCPROJECT / material colours.
  planeAngleToRadians?: number;
  /** Only from a file whose projects use different units (#14634). */
  projectUnits?: ProjectUnitColumns;
  materialElementIds?: Uint32Array;
  materialColorCounts?: Uint32Array;
  materialColors?: Uint8Array;
}

interface GeometryAabb {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

/** Per-entity world geometry hashes, boxes and volumes from one wasm mesh
 *  pass, keyed by express id. */
export interface GeometryPassResult {
  hashes: Map<DiffRef, bigint>;
  aabbs: Map<DiffRef, GeometryAabb>;
  volumes: Map<DiffRef, number>;
  /** The first project's length unit in metres. */
  unitScale: number;
  /** The frame the meshes were stored in. */
  frame: GeometryFrame;
}

/** The offset (IFC metres) a mesh pass subtracts before it stores 32-bit positions, and whether it subtracts one. */
export interface GeometryFrame {
  readonly rtcOffset: readonly [number, number, number];
  readonly needsShift: boolean;
}

/**
 * Number of jobs sent to one `processGeometryBatch` call.
 *
 * Matches `DEFAULT_BATCH_SIZING.maxJobs` in `@ifc-lite/geometry`'s
 * `batch-sizing.ts` — the cap the browser worker's adaptive sizer clamps every
 * call to, tuned on the largest real models so one call's meshes stay a
 * bounded slice of the file rather than the whole thing. Restated here
 * (rather than imported) because that module is internal to the geometry
 * worker's streaming path and not part of `@ifc-lite/geometry`'s public
 * surface; kept in sync by citing the source. This path has no adaptive
 * timing to resize it (a one-shot CLI pass, not a watchdog-bounded worker), so
 * it is a fixed cap rather than the worker's targetMs-driven adaptive size.
 */
const JOBS_PER_BATCH = 512;

/**
 * Run the wasm geometry pass over one file's bytes and collect per-entity
 * world hashes, boxes and volumes (issue #4956).
 *
 * Ported from `scripts/xmatch/fingerprints.mjs`'s `geometryPass` — see that
 * file's history for why each guard exists: a box with a non-finite
 * coordinate is dropped rather than passed on (a present box must be usable,
 * never a NaN the engine would classify as garbage), and a volume is kept
 * only when finite and positive (`NaN` is the wasm's "not proved closed"
 * sentinel).
 *
 * **Chunked, not one `processGeometryBatch` call over every job.** The naive
 * one-shot version materializes every mesh of the whole file into a single
 * `MeshCollection` before any hash is read, which OOMs on a large model
 * (issue #4956 review) — the same reason the browser worker path never does
 * this either (`@ifc-lite/geometry`'s `processStreamingBytes`, `batch-sizing.ts`).
 * Each `JOBS_PER_BATCH`-sized slice gets its own `MeshCollection`, is read and
 * freed, and only its extracted (hash, aabb, volume) triples survive into the
 * next iteration.
 *
 * The pre-pass call is inside the same `try` the cache-clear `finally`
 * guards: `buildPrePassOnce` can itself throw (a malformed file), and a throw
 * before the `try` would skip `clearPrePassCache()`, carrying whatever partial
 * state it left behind into the next file processed through this `api`.
 *
 * **Installs the source once, rather than passing `bytes` to every chunk's
 * `processGeometryBatch` call.** The legacy call takes `data` positionally and
 * copies it into wasm linear memory on every invocation — fine for one call,
 * but `JOBS_PER_BATCH`-chunking turns that into hundreds of copies of the
 * whole file for a large model (issue #4956 review). `setSourceBytes` +
 * `processGeometryBatchFromSource` is the same lever the browser worker's
 * cold-load path uses (`geometry.worker.ts`'s `applySourceBytesToApi` /
 * `batchFromSourceFn`): install the file ONCE, then every chunk reads it off
 * the wasm heap. Feature-detected — a wasm build that predates the `*FromSource`
 * pair falls back to the legacy per-call `bytes` argument.
 *
 * `sharedFrame` replaces the offset the pre-pass detects. Two files that are
 * compared need it, see {@link runGeometryPassPair}.
 */
export function runGeometryPass(api: WasmIfcAPI, bytes: Uint8Array, sharedFrame?: GeometryFrame): GeometryPassResult {
  const hashes = new Map<DiffRef, bigint>();
  const aabbs = new Map<DiffRef, GeometryAabb>();
  const volumes = new Map<DiffRef, number>();
  let unitScale = 1;
  let frame: GeometryFrame = sharedFrame ?? { rtcOffset: [0, 0, 0], needsShift: false };

  const useSource =
    typeof api.setSourceBytes === 'function' &&
    typeof api.processGeometryBatchFromSource === 'function';
  if (useSource) api.setSourceBytes(bytes);

  try {
    const pre = api.buildPrePassOnce(bytes) as PrePassResult | undefined;
    unitScale = pre?.unitScale ?? 1;
    if (!sharedFrame && pre?.rtcOffset) {
      const offset = pre.rtcOffset;
      frame = { rtcOffset: [offset[0], offset[1], offset[2]], needsShift: pre.needsShift ?? false };
    }
    const total = pre?.totalJobs ?? 0;
    if (!pre || !pre.jobs || total === 0) return { hashes, aabbs, volumes, unitScale, frame };

    const [rtcX, rtcY, rtcZ] = frame.rtcOffset;
    const voidKeys = pre.voidKeys ?? new Uint32Array(0);
    const voidCounts = pre.voidCounts ?? new Uint32Array(0);
    const voidValues = pre.voidValues ?? new Uint32Array(0);
    const styleIds = pre.styleIds ?? new Uint32Array(0);
    const styleColors = pre.styleColors ?? new Uint8Array(0);

    const source = { ...pre, jobs: pre.jobs, totalJobs: total, unitScale };
    for (const batch of geometryBatches(source, JOBS_PER_BATCH)) {
      const collection = useSource
        ? api.processGeometryBatchFromSource(
            batch.jobs,
            batch.unitScale,
            rtcX,
            rtcY,
            rtcZ,
            frame.needsShift,
            voidKeys,
            voidCounts,
            voidValues,
            styleIds,
            styleColors,
            batch.planeAngleToRadians,
            pre.materialElementIds,
            pre.materialColorCounts,
            pre.materialColors,
          )
        : api.processGeometryBatch(
            bytes,
            batch.jobs,
            batch.unitScale,
            rtcX,
            rtcY,
            rtcZ,
            frame.needsShift,
            voidKeys,
            voidCounts,
            voidValues,
            styleIds,
            styleColors,
            batch.planeAngleToRadians,
            pre.materialElementIds,
            pre.materialColorCounts,
            pre.materialColors,
          );
      try {
        const ids = collection.geometryHashIds;
        const values = collection.geometryHashValues;
        const boxes = collection.geometryAabbValues;
        // Optional getter (issue #4955): a wasm build that predates it
        // answers `undefined`, and volumes simply stay empty rather than
        // throwing.
        const volumeValues = collection.geometryVolumeValues;
        for (let i = 0; i < ids.length; i++) {
          hashes.set(ids[i], values[i]);
          const volume = volumeValues?.[i];
          if (volume !== undefined && Number.isFinite(volume) && volume > 0) {
            volumes.set(ids[i], volume);
          }
          // Same optional-getter rule as volumes: no boxes, keep the hashes.
          const box = boxes ? Array.from(boxes.slice(6 * i, 6 * i + 6)) : [];
          if (box.length === 6 && box.every((value) => Number.isFinite(value))) {
            aabbs.set(ids[i], {
              min: [box[0], box[1], box[2]],
              max: [box[3], box[4], box[5]],
            });
          }
        }
      } finally {
        // Freed before the next chunk's call, not batched up with the rest —
        // this is the whole point of chunking: at most one batch's meshes
        // are live in wasm memory at a time.
        collection.free();
      }
    }
  } finally {
    if (api.clearPrePassCache) api.clearPrePassCache();
    // `setSourceBytes` "REPLACES the previous file wholesale" (its own doc
    // comment) — there is no dedicated release call, so installing an empty
    // buffer is how this drops its reference to a possibly large file instead
    // of leaving it resident on the wasm heap for the rest of the process.
    if (useSource) api.setSourceBytes(new Uint8Array(0));
  }
  return { hashes, aabbs, volumes, unitScale, frame };
}

/**
 * The passes of two files that are compared, both in one frame.
 *
 * The engine takes a file's offset from its own elements (the median placement),
 * so one added element can move it. Positions are stored as 32-bit floats against
 * that offset, and a coordinate that ends on half a millimetre then lands on the
 * other side of the 1 mm hash grid: the element would read as changed although
 * nothing about it did. In one frame equal input is rounded equally.
 *
 * The base file's frame serves both. A base near the origin has none; when only
 * the head has one, the base is meshed again in it.
 */
export function runGeometryPassPair(
  api: WasmIfcAPI, baseBytes: Uint8Array, headBytes: Uint8Array,
): { base: GeometryPassResult; head: GeometryPassResult } {
  const base = runGeometryPass(api, baseBytes);
  const head = runGeometryPass(api, headBytes, base.frame.needsShift ? base.frame : undefined);
  if (base.frame.needsShift || !head.frame.needsShift) return { base, head };
  return { base: runGeometryPass(api, baseBytes, head.frame), head };
}

/**
 * Attach one file's geometry pass onto the fingerprints already built for it
 * (mutates in place — the fingerprints are freshly built per file, never
 * shared, so this is not a hazard).
 */
export function attachGeometryFingerprints(
  fingerprints: readonly EntityFingerprint<DiffRef>[],
  geometry: GeometryPassResult,
): void {
  for (const fingerprint of fingerprints) {
    const hash = geometry.hashes.get(fingerprint.ref);
    if (hash !== undefined) fingerprint.geometryHash = hash;
    const aabb = geometry.aabbs.get(fingerprint.ref);
    if (aabb !== undefined) fingerprint.aabb = aabb;
    const volume = geometry.volumes.get(fingerprint.ref);
    if (volume !== undefined) fingerprint.volume = volume;
  }
}

/**
 * The whole `--geometry` opt-in, as one call for `diff-content.ts`: lazily
 * load the runtime, run the pass over both files, attach it to both sets of
 * fingerprints, and report the resulting {@link DiffScope}. A missing runtime
 * is reported through `warn` (a stderr line, not a thrown error) and the
 * scope falls back to `'data'` — the rest of `--by-content` works fine
 * without geometry, exactly as it always has.
 *
 * Frees the `IfcAPI` handle in `finally`, even if a pass throws (AGENTS.md
 * "Geometry & WASM"). A pass that throws — a malformed or truncated model,
 * or an internal wasm panic surfaced as a JS error — degrades to `'data'`
 * scope with a warning rather than aborting the whole `--by-content` command
 * (issue #4956 review): `--geometry` is opt-in extra evidence, and the
 * data-only comparison underneath it is still a useful answer. Nothing is
 * attached unless the passes of both files finish.
 */
export async function resolveGeometryScope(
  enabled: boolean,
  baseBytes: Uint8Array,
  headBytes: Uint8Array,
  baseFingerprints: readonly EntityFingerprint<DiffRef>[],
  headFingerprints: readonly EntityFingerprint<DiffRef>[],
  warn: (message: string) => void,
): Promise<DiffScope> {
  if (!enabled) return 'data';
  const runtime = await loadWasmRuntime();
  if (!runtime.ok) {
    warn(runtime.message);
    return 'data';
  }
  try {
    const { base, head } = runGeometryPassPair(runtime.runtime.api, baseBytes, headBytes);
    attachGeometryFingerprints(baseFingerprints, base);
    attachGeometryFingerprints(headFingerprints, head);
    return 'both';
  } catch (error) {
    warn(`--geometry failed (${(error as Error).message}); continuing with data scope.`);
    return 'data';
  } finally {
    runtime.runtime.api.free();
  }
}
