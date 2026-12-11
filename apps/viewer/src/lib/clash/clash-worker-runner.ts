/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Multi-worker chunked WASM clash runner for 1 GB+ models.
 *
 * - Runs paged broad phase (`ClashChunkWorker.broadInit/broadNextPage`) off-thread.
 * - Partitions, packs, and reduces findings time-sliced (<= 2 ms/slice via
 *   zero-clamp MessageChannel yields) so the viewport stays locked at 60 FPS
 *   and mid-run Cancel settles in < 100 ms.
 * - Interns `ClashElementRef` per catalog index, uses direct O(1) page-pair
 *   lookups, numeric `seen` keys when pairKeys are unique, and lazy `elementTypes`
 *   to keep peak OS RAM delta strictly under 512 MiB on 1 GB+ models.
 */

import type { CompactDecodeArena } from '@ifc-lite/geometry/compact-shell';
import {
  DEFAULT_CLASH_SETTINGS, NonFiniteToleranceError, summarizeClashes,
  type Clash, type ClashDistanceKind, type ClashElementRef, type ClashProgress,
  type ClashResult, type ClashRule, type ClashRuleCoverage, type ClashStatus,
} from '@ifc-lite/clash';
import { buildClashCatalog, yieldSlice } from './clash-catalog';
import { createCompactRuleCoverage, type SharedCoverageTable } from './clash-catalog-geom';
import { ChunkBufferPool, packChunkBuffers, packPrototypes, partitionPageIntoChunks, type ChunkBufferPools } from './clash-chunk-pack';
import { catalogPairKeysUnique, createLazyElementTypesBuilder, reducePageFindings, resolveCatalogRuleGroups, withoutMembership, type RawFinding } from './clash-page-reduce';
import { ClashWorkerPool, WORKER_RECYCLE_BYTES, type ClashWorkerHandle } from './clash-worker-pool';
import type { ClashFederationIdentity } from './federation-identity';
import type { CompactStepExclusions } from './clash-compact-exclusions';

const STATUS_MAP: readonly ClashStatus[] = ['hard', 'clearance', 'touch'];
const DIST_KIND_MAP: readonly ClashDistanceKind[] = ['mesh', 'estimate'];
const U32_MAX = 0xffff_ffff;
const BROAD_PAGE_PAIRS = 32_768;
const PROGRESS_MIN_INTERVAL_MS = 60;

export interface WorkerClashRunOutput {
  readonly result: ClashResult;
  readonly federationIdentity: ClashFederationIdentity;
  readonly exclusions: CompactStepExclusions;
  readonly rules: readonly ClashRule[];
  readonly buildElementTypes: () => Array<{ model: string; key: string; tag: string }>;
}

/**
 * Run clash detection end-to-end across the multi-worker Rust/WASM pool.
 * Releases all workers and catalog arrays before returning (even on cancel/error).
 */
export async function runClashWithWorkers(opts: {
  rulesOrBuild: ClashRule[] | ((elements: ReadonlyArray<{ model: string; key: string; ref: number; tag: string }>) => ClashRule[]);
  tolerance: number;
  excludeVoidsAndHosts?: boolean;
  maxCandidatePairs?: number;
  signal?: AbortSignal;
  onProgress?: (p: ClashProgress) => void;
}): Promise<WorkerClashRunOutput | null> {
  const { rulesOrBuild, tolerance, signal, onProgress } = opts;
  if (!Number.isFinite(tolerance)) {
    throw new NonFiniteToleranceError('settings.tolerance', tolerance);
  }
  const excludeVoidsAndHosts = opts.excludeVoidsAndHosts ?? DEFAULT_CLASH_SETTINGS.excludeVoidsAndHosts;
  const maxPairsGlobal = opts.maxCandidatePairs ?? Infinity;

  const tRunStart = performance.now();
  const catalog = await buildClashCatalog(signal);
  const catalogMs = +(performance.now() - tRunStart).toFixed(1);
  if (catalog.count === 0) return null;

  const tRulesStart = performance.now();
  const { rules, ruleGroups } = await resolveCatalogRuleGroups(catalog, rulesOrBuild, signal);
  const useNumericDedup = rules.length <= 64
    && new Set(rules.map((r) => r.id)).size === rules.length
    && await catalogPairKeysUnique(catalog, signal);
  const rulesMs = +(performance.now() - tRulesStart).toFixed(1);

  const pool = new ClashWorkerPool();
  const onAbort = () => pool.dispose();
  signal?.addEventListener('abort', onAbort, { once: true });

  const sharedTable: SharedCoverageTable = {
    modelIds: catalog.modelIds, modelIdx: catalog.modelIdx, keys: catalog.keys, refs: catalog.refs,
  };
  const tagsSnapshot = catalog.tags;
  const countSnapshot = catalog.count;

  const clashes: Clash[] = [];
  const seen = new Map<string | number, number>();
  const refCache = new Array<ClashElementRef | undefined>(catalog.count);
  const ruleCoverage: ClashRuleCoverage[] = [];
  let remainingGlobal = maxPairsGlobal;
  let droppedPairs = 0;
  let poolInitMs = 0, broadMs = 0, partitionMs = 0, packMs = 0, reduceMs = 0, chunkTotal = 0;

  const chunkArena: CompactDecodeArena = { positions: new Float32Array(0), posLen: 0, indices: new Uint32Array(0), idxLen: 0 };
  const bufferPools: ChunkBufferPools = {
    pos: new ChunkBufferPool(pool.workerCount + 2),
    idx: new ChunkBufferPool(pool.workerCount + 2),
  };
  let broadCatalogOwner: ClashWorkerHandle | null = null;

  try {
    const tPool = performance.now();
    await pool.init(signal);
    const packedProtos = packPrototypes(catalog);
    await Promise.all(
      Array.from({ length: pool.workerCount }, (_, i) => pool.getWorker(i).ensurePrototypes(packedProtos)),
    );
    poolInitMs = +(performance.now() - tPool).toFixed(1);

    for (let ruleIdx = 0; ruleIdx < rules.length; ruleIdx += 1) {
      if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
      const rule = rules[ruleIdx];
      const ruleTolerance = rule.tolerance ?? tolerance;
      if (!Number.isFinite(ruleTolerance)) throw new NonFiniteToleranceError(`rule "${rule.id}".tolerance`, ruleTolerance);

      const { groupA, groupB, fromA, fromB } = ruleGroups[ruleIdx];
      const coverageEntry = createCompactRuleCoverage(rule.id, sharedTable, groupA, groupB, fromA, fromB, 0);
      ruleCoverage.push(coverageEntry);
      onProgress?.({ phase: 'broad', rule: rule.id, done: 0, total: 0 });
      if (groupA.length === 0 || (groupB && groupB.length === 0)) continue;

      const isClearance = rule.mode === 'clearance';
      const clearance = rule.clearance ?? 0;
      if (isClearance && !Number.isFinite(clearance)) throw new NonFiniteToleranceError(`rule "${rule.id}".clearance`, clearance);
      const mode = isClearance ? 1 : 0;
      const reportTouch = rule.reportTouch ?? false;
      const margin = Math.max(ruleTolerance, isClearance ? clearance : 0);
      const isSelfRule = groupB === null;
      const maxPairsU32 = remainingGlobal === Infinity
        ? U32_MAX
        : Number.isFinite(remainingGlobal) ? Math.min(U32_MAX - 1, Math.max(0, Math.floor(remainingGlobal))) : 0;

      const broadWorker = pool.getWorker(0);
      const tBInit = performance.now();
      if (broadCatalogOwner !== broadWorker) {
        const aabbsCopy = new Float64Array(catalog.aabbs);
        const objIdsCopy = new Uint32Array(catalog.objectIds);
        await broadWorker.send({ type: 'broadSetCatalog', id: 0, aabbsF64: aabbsCopy, objectIds: objIdsCopy }, [aabbsCopy.buffer, objIdsCopy.buffer]);
        broadCatalogOwner = broadWorker;
      }
      const gACopy = new Uint32Array(groupA);
      const gBCopy = groupB ? new Uint32Array(groupB) : undefined;
      const broadTransfers: Transferable[] = gBCopy ? [gACopy.buffer, gBCopy.buffer] : [gACopy.buffer];
      await broadWorker.send({ type: 'broadInit', id: 0, groupA: gACopy, groupB: gBCopy, margin, maxPairs: maxPairsU32 }, broadTransfers);
      broadMs += performance.now() - tBInit;

      let ruleExamined = 0;
      let totalSeenBroad = 0;
      let totalDoneNarrow = 0;
      let lastProgressAt = 0;
      let cursorDone = false;
      let broadWorkerDeferredRecycle = false;
      const ruleStride = ruleIdx * catalog.count * catalog.count;

      while (!cursorDone) {
        if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
        const tBPage = performance.now();
        const pageRes = await broadWorker.send({ type: 'broadNextPage', id: 0, pageLimit: BROAD_PAGE_PAIRS });
        broadMs += performance.now() - tBPage;
        if (pageRes.type !== 'broadPage') throw new Error('Unexpected broad phase response');
        cursorDone = pageRes.done;
        droppedPairs += pageRes.dropped;
        totalSeenBroad += pageRes.accepted;

        const tPart = performance.now();
        const { chunks, excludedExactExamined } = await partitionPageIntoChunks(
          catalog, pageRes.pairs, excludeVoidsAndHosts, catalog.exclusions, isSelfRule, margin, signal,
        );
        partitionMs += performance.now() - tPart;
        ruleExamined += excludedExactExamined;
        if (chunks.length === 0) continue;
        chunkTotal += chunks.length;

        const pagePairs = pageRes.pairs;
        const pageFindings: RawFinding[] = [];
        let nextChunkIdx = 0;
        let inFlight = 0;
        let oversizedInFlight = false;
        let packBusy = false;
        const idleWorkers: number[] = Array.from({ length: pool.workerCount }, (_, i) => i);

        await new Promise<void>((resolvePage, rejectPage) => {
          let settled = false;
          const fail = (err: unknown) => {
            if (settled) return;
            settled = true;
            rejectPage(err instanceof Error ? err : new Error(String(err)));
          };

          const pump = async () => {
            if (packBusy) return;
            packBusy = true;
            try {
              while (!settled && nextChunkIdx < chunks.length && idleWorkers.length > 0) {
                if (signal?.aborted || pool.isDisposed()) {
                  fail(new DOMException('Clash run aborted', 'AbortError'));
                  return;
                }
                const spec = chunks[nextChunkIdx];
                if (oversizedInFlight || (spec.oversized && inFlight > 0)) break;
                if (!pool.canAdmit(spec.estimatedBytes)) break;

                let pickPos = 0;
                if (spec.oversized && !cursorDone && idleWorkers.length > 1) {
                  const nonZero = idleWorkers.findIndex((idx) => idx !== 0);
                  if (nonZero >= 0) pickPos = nonZero;
                }
                const wIdx = idleWorkers.splice(pickPos, 1)[0];
                nextChunkIdx += 1;
                inFlight += 1;
                if (spec.oversized) oversizedInFlight = true;
                pool.reserve(spec.estimatedBytes);

                const tPack = performance.now();
                const packed = await packChunkBuffers(catalog, spec, chunkArena, signal, bufferPools);
                packMs += performance.now() - tPack;
                if (signal?.aborted || pool.isDisposed() || settled) {
                  bufferPools.pos.release(packed.flatPositions.buffer);
                  bufferPools.idx.release(packed.flatIndices.buffer);
                  pool.release(spec.estimatedBytes);
                  inFlight -= 1;
                  if (spec.oversized) oversizedInFlight = false;
                  idleWorkers.push(wIdx);
                  fail(new DOMException('Clash run aborted', 'AbortError'));
                  return;
                }

                (async () => {
                  try {
                    const w = pool.getWorker(wIdx);
                    await w.ensurePrototypes(packedProtos);
                    const reply = await w.send(
                      {
                        type: 'runChunk', id: 0,
                        ...packed, isSelfRule, mode, tolerance: ruleTolerance, clearance, reportTouch,
                      },
                      [
                        packed.flatPositions.buffer, packed.flatPosRanges.buffer,
                        packed.flatIndices.buffer, packed.flatIdxRanges.buffer,
                        packed.instProtoIds.buffer, packed.instMat3.buffer, packed.instOrigins.buffer,
                        packed.elemSlots.buffer, packed.pairA.buffer, packed.pairB.buffer, packed.origPairIdx.buffer,
                      ],
                    );
                    if (reply.type !== 'chunkResult') throw new Error('Unexpected chunk result');
                    bufferPools.pos.release(reply.recycledPos);
                    bufferPools.idx.release(reply.recycledIdx);
                    const { meta, floats } = reply;
                    if (meta.length < 3) throw new Error('Truncated clash chunk metadata');
                    if (meta[1] > 0) throw new Error(`Clash chunk rejected ${meta[1]} invalid element(s)`);
                    const count = meta[2];
                    if (meta.length < 3 + count * 2 || floats.length < count * 11) {
                      throw new Error('Truncated clash chunk result payload');
                    }
                    ruleExamined += meta[0];
                    totalDoneNarrow += spec.pairsA.length;

                    for (let r = 0; r < count; r += 1) {
                      const localPair = meta[3 + r * 2];
                      if (localPair * 2 + 1 >= pagePairs.length) continue;
                      const fl = meta[3 + r * 2 + 1];
                      const fb = r * 11;
                      const df = floats[fb + 1];
                      pageFindings.push({
                        origIdx: localPair, a: pagePairs[localPair * 2], b: pagePairs[localPair * 2 + 1],
                        status: STATUS_MAP[fl & 0xff] ?? 'hard',
                        distance: floats[fb],
                        distanceKind: DIST_KIND_MAP[(fl >> 8) & 0xff] ?? 'estimate',
                        depthFloor: Number.isNaN(df) ? undefined : df,
                        point: [floats[fb + 2], floats[fb + 3], floats[fb + 4]],
                        bounds: { min: [floats[fb + 5], floats[fb + 6], floats[fb + 7]], max: [floats[fb + 8], floats[fb + 9], floats[fb + 10]] },
                      });
                    }

                    if (wIdx === 0 && !cursorDone) {
                      if (spec.oversized || w.wasmMemoryBytes > WORKER_RECYCLE_BYTES) broadWorkerDeferredRecycle = true;
                    } else {
                      await pool.maybeRecycle(wIdx, spec.oversized);
                    }

                    const now = performance.now();
                    if (now - lastProgressAt >= PROGRESS_MIN_INTERVAL_MS) {
                      lastProgressAt = now;
                      onProgress?.({ phase: 'narrow', rule: rule.id, done: totalDoneNarrow, total: totalSeenBroad });
                    }
                  } catch (err) {
                    if (packed.flatPositions.buffer.byteLength > 0) bufferPools.pos.release(packed.flatPositions.buffer);
                    if (packed.flatIndices.buffer.byteLength > 0) bufferPools.idx.release(packed.flatIndices.buffer);
                    fail(err);
                    return;
                  } finally {
                    pool.release(spec.estimatedBytes);
                    inFlight -= 1;
                    if (spec.oversized) oversizedInFlight = false;
                    idleWorkers.push(wIdx);
                  }

                  if (!settled) {
                    if (nextChunkIdx >= chunks.length && inFlight === 0) {
                      settled = true;
                      resolvePage();
                    } else {
                      void pump();
                    }
                  }
                })();
              }
            } catch (err) {
              fail(err);
            } finally {
              packBusy = false;
              if (!settled && nextChunkIdx < chunks.length && idleWorkers.length > 0) {
                void pump();
              }
            }
          };

          void pump();
        });

        const tRed = performance.now();
        await reducePageFindings(
          catalog, rule, pageFindings, refCache, seen, useNumericDedup, ruleStride, clashes, signal,
        );
        reduceMs += performance.now() - tRed;
      }

      if (broadWorkerDeferredRecycle) {
        await pool.maybeRecycle(0, true);
      }

      coverageEntry.candidatesExamined = ruleExamined;
      remainingGlobal = Math.max(0, remainingGlobal - ruleExamined);
      onProgress?.({ phase: 'narrow', rule: rule.id, done: totalSeenBroad, total: totalSeenBroad });
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    pool.dispose();
    bufferPools.pos.clear();
    bufferPools.idx.clear();
    chunkArena.positions = new Float32Array(0);
    chunkArena.indices = new Uint32Array(0);
  }

  seen.clear();
  refCache.length = 0;
  await yieldSlice();
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');

  clashes.sort((x, y) =>
    (x.a.key < y.a.key ? -1 : x.a.key > y.a.key ? 1 : 0) ||
    (x.b.key < y.b.key ? -1 : x.b.key > y.b.key ? 1 : 0) ||
    (x.rule < y.rule ? -1 : x.rule > y.rule ? 1 : 0),
  );

  const result: ClashResult = {
    clashes, summary: summarizeClashes(clashes), rulesRun: rules.map(withoutMembership),
    ruleCoverage, settings: { tolerance, excludeVoidsAndHosts },
    ...(droppedPairs > 0 ? { truncated: { reason: 'maxCandidatePairs', droppedPairs } } : {}),
  };

  (globalThis as { __ifc_lite_clash_last_profile__?: Record<string, number> }).__ifc_lite_clash_last_profile__ = {
    catalogMs, rulesMs, poolInitMs,
    broadMs: +broadMs.toFixed(1), partitionMs: +partitionMs.toFixed(1),
    packMs: +packMs.toFixed(1), reduceMs: +reduceMs.toFixed(1),
    totalMs: +(performance.now() - tRunStart).toFixed(1),
    chunks: chunkTotal, workers: pool.workerCount,
    recycleCount: pool.recycleCount, maxWasmMiB: +(pool.maxWasmMemoryBytes / (1024 * 1024)).toFixed(1),
  };

  const buildElementTypes = createLazyElementTypesBuilder(sharedTable, tagsSnapshot, countSnapshot);
  return { result, federationIdentity: catalog.federationIdentity, exclusions: catalog.exclusions, rules, buildElementTypes };
}
