/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worker half of out-of-core ingest (`?perf.ooc=1`): the per-load sparse
 * session a geometry worker meshes from instead of a full source copy.
 * See `out-of-core.ts` for the mechanism.
 */

import type { IfcAPI } from '@ifc-lite/wasm';
import { sharedSourceByteLength, type SharedSourceBacking } from './blocked-source-types.js';
import {
  batchRoots,
  buildVoidLookup,
  createSparseInstallScratch,
  ensureSparseClosure,
  findIndexRow,
  sabByteSource,
  type OutOfCoreByteSource,
  type OutOfCoreIndex,
  type SparseFetchStats,
} from './out-of-core.js';
import { isWasmRuntimeTrap } from './wasm-runtime-trap.js';

export interface GeometryWorkerSetSparseSourceMessage {
  type: 'set-sparse-source';
  sharedBuffer: SharedSourceBacking;
  /** HEADER plus the records every worker needs (pre-pass `sparse-facts`). */
  preamble: Uint8Array;
  inverseTargets: Uint32Array;
  inverseReferrers: Uint32Array;
  /** The shared entity index, ascending by id. Never copied into wasm. */
  indexIds: Uint32Array;
  indexStarts: Uint32Array;
  indexLengths: Uint32Array;
  /** Arena size past which the worker drops everything but the preamble. */
  budgetBytes: number;
}

/** Posted once per worker at stream end; the pool sums them for the report. */
export interface GeometryWorkerSparseStatsMessage {
  type: 'sparse-stats';
  stats: WorkerSparseStats;
}

export interface WorkerSparseStats extends SparseFetchStats {
  batches: number;
  /** Batches run again because a lookup missed a record the file holds. */
  retries: number;
  resets: number;
  peakArenaBytes: number;
  fetchMs: number;
}

/**
 * What every batch variant takes after its source (`processGeometryBatchSparse` takes exactly these),
 * as the worker builds them: typed arrays, never the `number[]` the glue also accepts.
 */
export type BatchCallArgs = TypedArrayArgs<Parameters<IfcAPI['processGeometryBatchSparse']>>;
type TypedArrayArgs<T extends unknown[]> = { [K in keyof T]: Exclude<T[K], number[]> };

/** The wasm surface a sparse session drives. */
export type SparseBatchApi = Pick<IfcAPI,
  | 'sparseBegin' | 'sparseSetInverseEdges' | 'sparseExpand' | 'sparseInstall' | 'sparseMarkAbsent'
  | 'sparseTakeMisses' | 'sparseStats' | 'sparseReset' | 'sparseInvalidateDerived'
  | 'processGeometryBatchSparse' | 'processGeometryBatchPartitionedSparse'>;

/**
 * How often one batch may be run again for records the forward walk could not
 * see. Each retry installs every miss the previous run recorded, so a batch
 * needs one retry per level of such hidden dependencies; none of the corpus
 * needed more than one.
 */
export const MAX_MISS_RETRIES = 4;

/** The largest arena reservation a wasm32 `Vec` can make. */
const MAX_RESERVE_BYTES = 0x7fff_0000;

/**
 * One arena reservation: the budget plus headroom for the batch that crosses it, never more than the arena can hold
 * (the preamble and every record of the source). Reserved once, the arena never reallocates; growing by doubling
 * instead held the old and new block at once, a measured 2-5x wasm heap high-water (`rust/core/src/sparse_source.rs`).
 */
export function sparseArenaReserveBytes(budgetBytes: number, preambleBytes: number, sourceBytes: number): number {
  return Math.min(MAX_RESERVE_BYTES, Math.ceil(budgetBytes * 1.25), preambleBytes + sourceBytes);
}

/**
 * The records a batch needs could not be read or completed. Skipping the element
 * would present an incomplete model as a finished one, so the worker fails the load.
 */
export class SparseSourceError extends Error {
  override readonly name = 'SparseSourceError';
}

export class WorkerSparseSession {
  private readonly source: OutOfCoreByteSource;
  private readonly index: OutOfCoreIndex;
  private readonly scratch = createSparseInstallScratch();
  private voidColumns: Uint32Array | null = null;
  private voids = new Map<number, Uint32Array>();
  readonly stats: WorkerSparseStats = {
    rounds: 0, reads: 0, bytesRead: 0, records: 0, readMs: 0,
    batches: 0, retries: 0, resets: 0, peakArenaBytes: 0, fetchMs: 0,
  };
  /** The largest arena growth one batch has caused so far (the headroom the next batch is assumed to need), and the arena after the last batch. */
  private maxBatchGrowth = 0;
  private arenaAfterBatch = 0;
  private arenaBaseline = 0; // the arena right after begin or a reset: nothing to free below it

  /**
   * `source` reads the backing. A block-compressed backing needs one from `byteSourceFromBacking`
   * (`blocked-source.ts`, which the worker loads only for such a load); a plain SAB defaults to reading it directly.
   */
  constructor(private readonly setup: GeometryWorkerSetSparseSourceMessage, source?: OutOfCoreByteSource) {
    const backing = setup.sharedBuffer;
    if (!source && !(backing instanceof SharedArrayBuffer)) throw new Error('a block-compressed sparse source needs its byte source');
    this.source = source ?? sabByteSource(backing as SharedArrayBuffer);
    this.index = { ids: setup.indexIds, starts: setup.indexStarts, lengths: setup.indexLengths };
  }

  /** Start (or, after a recovery re-init, restart) the wasm session. */
  applyTo(api: SparseBatchApi): void {
    // Reserve the arena once (see `sparseArenaReserveBytes`).
    const { preamble, sharedBuffer, budgetBytes } = this.setup;
    const reserve = sparseArenaReserveBytes(budgetBytes, preamble.byteLength, sharedSourceByteLength(sharedBuffer));
    try {
      api.sparseBegin(preamble, reserve);
    } catch (error) {
      // The pool shares one preamble among its workers: a runtime that refuses that view gets a copy.
      if (isWasmRuntimeTrap(error) || typeof SharedArrayBuffer === 'undefined' || !(preamble.buffer instanceof SharedArrayBuffer)) throw error;
      api.sparseBegin(preamble.slice(), reserve);
    }
    api.sparseSetInverseEdges(this.setup.inverseTargets, this.setup.inverseReferrers);
    this.arenaAfterBatch = this.arenaBaseline = api.sparseStats()[0] ?? 0;
  }

  private resetArena(api: SparseBatchApi): void {
    api.sparseReset();
    this.stats.resets++;
    this.arenaAfterBatch = this.arenaBaseline = api.sparseStats()[0] ?? 0;
  }

  /** Install `ids` and everything they reach. A trap stays a trap: the worker rebuilds its engine and tries again. */
  private fetchClosure(api: SparseBatchApi, ids: Uint32Array): void {
    const start = performance.now();
    try {
      ensureSparseClosure(api, this.source, this.index, ids, this.stats, undefined, this.scratch);
    } catch (error) {
      if (isWasmRuntimeTrap(error)) throw error;
      throw new SparseSourceError(`out-of-core read failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    this.stats.fetchMs += performance.now() - start;
  }

  private voidLookup(keys: Uint32Array, counts: Uint32Array, values: Uint32Array): Map<number, Uint32Array> {
    if (this.voidColumns !== keys) {
      this.voidColumns = keys;
      this.voids = buildVoidLookup(keys, counts, values);
    }
    return this.voids;
  }

  /**
   * Mesh one batch from the arena: the partitioned variant when `instancing`,
   * else the flat one. The caller owns (and frees) what comes back.
   */
  mesh(api: SparseBatchApi, args: BatchCallArgs, instancing: boolean): ReturnType<IfcAPI['processGeometryBatchSparse']> | ReturnType<IfcAPI['processGeometryBatchPartitionedSparse']> {
    const voids = { keys: args[6], counts: args[7], values: args[8] };
    return instancing
      ? this.runBatch(api, args[0], voids, () => api.processGeometryBatchPartitionedSparse(...args))
      : this.runBatch(api, args[0], voids, () => api.processGeometryBatchSparse(...args));
  }

  /**
   * Fetch what `jobs` needs, run `call`, and run it again if a lookup missed a
   * record the file does hold (a dependency the forward walk cannot see). An
   * output that is replaced is freed here.
   *
   * @throws when the batch still misses records after `MAX_MISS_RETRIES` runs:
   *   its output would not be the whole-file output, so it is not returned
   *   ({@link SparseSourceError}, as for a failed read).
   */
  runBatch<T extends { free(): void }>(
    api: SparseBatchApi,
    jobs: Uint32Array,
    voids: { keys: Uint32Array; counts: Uint32Array; values: Uint32Array },
    call: () => T,
  ): T {
    // Reset BEFORE a batch whose expected growth would cross the budget, so the arena peaks near the budget rather than one
    // batch's closure past it (an after-the-fact reset let 1 GB loads peak at 115-138 MiB on a 96 MiB budget).
    if (this.arenaAfterBatch > this.arenaBaseline && this.arenaAfterBatch + this.maxBatchGrowth > this.setup.budgetBytes) this.resetArena(api);
    this.fetchClosure(api, batchRoots(jobs, this.voidLookup(voids.keys, voids.counts, voids.values)));
    this.stats.batches++;
    // The output is a wasm handle this method owns until it returns it: every other way out frees it.
    let output: T | undefined = call();
    try {
      for (let attempt = 0; ; attempt++) {
        // A miss on an id the file does not hold is the whole-file answer too.
        const misses = api.sparseTakeMisses().filter((id) => findIndexRow(this.index.ids, id) >= 0);
        if (misses.length === 0) break;
        output.free();
        output = undefined;
        if (attempt === MAX_MISS_RETRIES) {
          throw new SparseSourceError(`out-of-core batch still misses ${misses.length} record(s) after ${MAX_MISS_RETRIES} retries (first #${misses[0]})`);
        }
        this.stats.retries++;
        this.fetchClosure(api, misses);
        api.sparseInvalidateDerived();
        output = call();
      }
      const arenaBytes = api.sparseStats()[0] ?? 0;
      if (arenaBytes > this.stats.peakArenaBytes) this.stats.peakArenaBytes = arenaBytes;
      // Decays, so one outsized batch does not reset the arena before every later one.
      this.maxBatchGrowth = Math.max(arenaBytes - this.arenaAfterBatch, this.maxBatchGrowth * 0.75);
      this.arenaAfterBatch = arenaBytes;
      if (arenaBytes > this.setup.budgetBytes) this.resetArena(api);
    } catch (error) {
      output?.free();
      try { this.arenaAfterBatch = api.sparseStats()[0] ?? 0; } catch { /* swallow-ok: the batch error below is the one to report */ }
      throw error;
    }
    return output;
  }
}
