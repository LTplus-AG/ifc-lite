/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Multi-worker chunked WASM clash runner: off-thread paged broad phase, <=2 ms
 * time-sliced packing/reduction, interned ClashElementRef, numeric dedup, and
 * prototype-budgeted worker pool targeting < 512 MiB peak OS RAM delta (benchmarked in PR 7/7).
 */

import type { CompactDecodeArena } from '@ifc-lite/geometry/compact-shell';
import {
  DEFAULT_CLASH_SETTINGS, NonFiniteToleranceError, summarizeClashes,
  type Clash, type ClashElementRef, type ClashProgress, type ClashResult, type ClashRule, type ClashRuleCoverage,
} from '@ifc-lite/clash';
import { buildClashCatalog, yieldSlice } from './clash-catalog';
import { createCompactRuleCoverage, type SharedCoverageTable } from './clash-catalog-geom';
import { ChunkBufferPool, packChunkBuffers, packPrototypes, partitionPageIntoChunks, type ChunkBufferPools } from './clash-chunk-pack';
import { appendChunkFindings, catalogPairKeysUnique, createLazyElementTypesBuilder, reducePageFindings, resolveCatalogRuleGroups, resolveRuleCap, resolveRuleThresholds, sliceBroadPageForCap, withoutMembership, type RawFinding } from './clash-page-reduce';
import { readAgainWhenReleased, refuseReleasedShapes } from './clash-released-shapes';
import { ClashWorkerPool, pickClashWorkerCount, prototypeTableBytes, schedulePageChunks, WORKER_RECYCLE_BYTES, type ClashWorkerHandle } from './clash-worker-pool';
import type { ClashFederationIdentity } from './federation-identity';
import type { CompactStepExclusions } from './clash-compact-exclusions';

const BROAD_PAGE_PAIRS = 32_768, PROGRESS_MIN_INTERVAL_MS = 60;

export interface WorkerClashRunOutput {
  readonly result: ClashResult; readonly federationIdentity: ClashFederationIdentity;
  readonly exclusions: CompactStepExclusions; readonly rules: readonly ClashRule[];
  readonly buildElementTypes: () => Array<{ model: string; key: string; tag: string }>;
}

interface WorkerClashRunOptions {
  rulesOrBuild: ClashRule[] | ((elements: ReadonlyArray<{ model: string; key: string; ref: number; tag: string }>) => ClashRule[]);
  tolerance: number; excludeVoidsAndHosts?: boolean; maxCandidatePairs?: number;
  signal?: AbortSignal; onProgress?: (p: ClashProgress) => void;
}

/** Run clash detection across the multi-worker Rust/WASM pool, again when shapes were released from memory during it (#14887). */
export function runClashWithWorkers(opts: WorkerClashRunOptions): Promise<WorkerClashRunOutput | null> {
  return readAgainWhenReleased(opts.signal, () => detectWithWorkers(opts), refuseReleasedShapes);
}

/** One end-to-end read and detection, releasing all resources in `finally`. */
async function detectWithWorkers(opts: WorkerClashRunOptions): Promise<WorkerClashRunOutput | null> {
  const { rulesOrBuild, tolerance, signal, onProgress } = opts;
  if (!Number.isFinite(tolerance)) throw new NonFiniteToleranceError('settings.tolerance', tolerance);
  const excludeVoidsAndHosts = opts.excludeVoidsAndHosts ?? DEFAULT_CLASH_SETTINGS.excludeVoidsAndHosts;
  const maxPairsGlobal = opts.maxCandidatePairs ?? Infinity;

  const tRunStart = performance.now(), catalog = await buildClashCatalog(signal);
  const catalogMs = +(performance.now() - tRunStart).toFixed(1), tRulesStart = performance.now();
  const { rules, ruleGroups } = await resolveCatalogRuleGroups(catalog, rulesOrBuild, signal, tolerance);
  if (catalog.count === 0) return null;
  const useNumericDedup = rules.length <= 64 && new Set(rules.map((r) => r.id)).size === rules.length && await catalogPairKeysUnique(catalog, signal);
  const rulesMs = +(performance.now() - tRulesStart).toFixed(1);

  const packedProtos = packPrototypes(catalog), protoBytes = prototypeTableBytes(packedProtos);
  const pool = new ClashWorkerPool(pickClashWorkerCount(protoBytes), protoBytes);
  const onAbort = () => pool.dispose();
  signal?.addEventListener('abort', onAbort, { once: true });

  const sharedTable: SharedCoverageTable = { modelIds: catalog.modelIds, modelIdx: catalog.modelIdx, keys: catalog.keys, refs: catalog.refs };
  const tagsSnapshot = catalog.tags, countSnapshot = catalog.count;
  const clashes: Clash[] = [], ruleCoverage: ClashRuleCoverage[] = [], seen = new Map<string | number, number>();
  const refCache = new Array<ClashElementRef | undefined>(catalog.count);
  let remainingGlobal = maxPairsGlobal, droppedPairs = 0;
  let poolInitMs = 0, broadMs = 0, partitionMs = 0, packMs = 0, reduceMs = 0, chunkTotal = 0;
  const chunkArena: CompactDecodeArena = { positions: new Float32Array(0), posLen: 0, indices: new Uint32Array(0), idxLen: 0 };
  const bufferPools: ChunkBufferPools = { pos: new ChunkBufferPool(pool.workerCount + 2), idx: new ChunkBufferPool(pool.workerCount + 2) };
  let broadCatalogOwner: ClashWorkerHandle | null = null;

  try {
    const tPool = performance.now();
    await pool.init(signal);
    await Promise.all(Array.from({ length: pool.workerCount }, (_, i) => pool.getWorker(i).ensurePrototypes(packedProtos)));
    poolInitMs = +(performance.now() - tPool).toFixed(1);

    for (let ruleIdx = 0; ruleIdx < rules.length; ruleIdx += 1) {
      if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
      const rule = rules[ruleIdx];
      const { ruleTolerance, isClearance, clearance, margin } = resolveRuleThresholds(rule, tolerance);
      const { groupA, groupB, fromA, fromB } = ruleGroups[ruleIdx];
      const coverageEntry = createCompactRuleCoverage(rule.id, sharedTable, groupA, groupB, fromA, fromB, 0);
      ruleCoverage.push(coverageEntry);
      onProgress?.({ phase: 'broad', rule: rule.id, done: 0, total: 0 });
      if (signal?.aborted || pool.isDisposed()) throw new DOMException('Clash run aborted', 'AbortError');
      if (groupA.length === 0 || (groupB && groupB.length === 0)) continue;

      const mode = isClearance ? 1 : 0, reportTouch = rule.reportTouch ?? false, isSelfRule = groupB === null;
      const { ruleCap, maxPairsU32 } = resolveRuleCap(remainingGlobal);

      const broadWorker = pool.getWorker(0);
      const tBInit = performance.now();
      if (broadCatalogOwner !== broadWorker) {
        const aabbsCopy = new Float64Array(catalog.aabbs), objIdsCopy = new Uint32Array(catalog.objectIds);
        await broadWorker.send({ type: 'broadSetCatalog', id: 0, aabbsF64: aabbsCopy, objectIds: objIdsCopy }, [aabbsCopy.buffer, objIdsCopy.buffer]);
        broadCatalogOwner = broadWorker;
      }
      const gACopy = new Uint32Array(groupA), gBCopy = groupB ? new Uint32Array(groupB) : undefined;
      await broadWorker.send({ type: 'broadInit', id: 0, groupA: gACopy, groupB: gBCopy, margin, maxPairs: maxPairsU32 }, gBCopy ? [gACopy.buffer, gBCopy.buffer] : [gACopy.buffer]);
      broadMs += performance.now() - tBInit;

      let ruleExamined = 0, totalSeenBroad = 0, totalDoneNarrow = 0, lastProgressAt = 0, cursorDone = false, broadWorkerDeferredRecycle = false;
      const ruleStride = ruleIdx * catalog.count * catalog.count;
      while (!cursorDone) {
        if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
        const tBPage = performance.now();
        const pageRes = await broadWorker.send({ type: 'broadNextPage', id: 0, pageLimit: BROAD_PAGE_PAIRS });
        broadMs += performance.now() - tBPage;
        if (pageRes.type !== 'broadPage') throw new Error('Unexpected broad phase response');
        cursorDone = pageRes.done;
        const { pairs: pagePairs, accepted, dropped } = sliceBroadPageForCap(pageRes.pairs, pageRes.accepted, pageRes.dropped, totalSeenBroad, ruleCap);
        droppedPairs += dropped; totalSeenBroad += accepted;
        if (accepted === 0) continue;

        const tPart = performance.now();
        const { chunks, excludedExactExamined } = await partitionPageIntoChunks(catalog, pagePairs, excludeVoidsAndHosts, catalog.exclusions, isSelfRule, margin, signal);
        partitionMs += performance.now() - tPart; ruleExamined += excludedExactExamined;
        if (chunks.length === 0) continue;
        chunkTotal += chunks.length;

        const pageFindings: RawFinding[] = [];
        await schedulePageChunks(
          chunks, pool, !cursorDone,
          async (chunkIdx, pageSignal) => {
            const tPack = performance.now();
            const packed = await packChunkBuffers(catalog, chunks[chunkIdx], chunkArena, pageSignal, bufferPools);
            packMs += performance.now() - tPack;
            return packed;
          },
          (packed) => {
            if (packed.flatPositions.buffer.byteLength > 0) bufferPools.pos.release(packed.flatPositions.buffer);
            if (packed.flatIndices.buffer.byteLength > 0) bufferPools.idx.release(packed.flatIndices.buffer);
          },
          async (chunkIdx, wIdx, packed) => {
            const spec = chunks[chunkIdx], w = pool.getWorker(wIdx);
            await w.ensurePrototypes(packedProtos);
            const { chunkOrigin, ...wirePacked } = packed;
            const reply = await w.send(
              { type: 'runChunk', id: 0, ...wirePacked, isSelfRule, mode, tolerance: ruleTolerance, clearance, reportTouch },
              [
                packed.flatPositions.buffer, packed.flatPosRanges.buffer, packed.flatIndices.buffer, packed.flatIdxRanges.buffer,
                packed.instProtoIds.buffer, packed.instMat3.buffer, packed.instOrigins.buffer,
                packed.elemSlots.buffer, packed.pairA.buffer, packed.pairB.buffer, packed.origPairIdx.buffer,
              ],
            );
            if (reply.type !== 'chunkResult') throw new Error('Unexpected chunk result');
            bufferPools.pos.release(reply.recycledPos); bufferPools.idx.release(reply.recycledIdx);
            ruleExamined += appendChunkFindings(reply.meta, reply.floats, pagePairs, chunkOrigin, pageFindings);
            totalDoneNarrow += spec.pairsA.length;
            if (wIdx === 0 && !cursorDone) {
              if (spec.oversized || w.wasmMemoryBytes > WORKER_RECYCLE_BYTES) broadWorkerDeferredRecycle = true;
            } else await pool.maybeRecycle(wIdx, spec.oversized);
            const now = performance.now();
            if (now - lastProgressAt >= PROGRESS_MIN_INTERVAL_MS) {
              lastProgressAt = now; onProgress?.({ phase: 'narrow', rule: rule.id, done: totalDoneNarrow, total: totalSeenBroad });
            }
          },
          signal,
        );

        const tRed = performance.now();
        await reducePageFindings(catalog, rule, pageFindings, refCache, seen, useNumericDedup, ruleStride, clashes, signal);
        reduceMs += performance.now() - tRed;
      }

      if (broadWorkerDeferredRecycle) await pool.maybeRecycle(0, true);
      coverageEntry.candidatesExamined = ruleExamined;
      remainingGlobal = Math.max(0, ruleCap - totalSeenBroad);
      onProgress?.({ phase: 'narrow', rule: rule.id, done: totalSeenBroad, total: totalSeenBroad });
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    pool.dispose(); bufferPools.pos.clear(); bufferPools.idx.clear();
    chunkArena.positions = new Float32Array(0); chunkArena.indices = new Uint32Array(0);
  }

  seen.clear(); refCache.length = 0;
  await yieldSlice();
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
  clashes.sort((x, y) => (x.a.key < y.a.key ? -1 : x.a.key > y.a.key ? 1 : 0) || (x.b.key < y.b.key ? -1 : x.b.key > y.b.key ? 1 : 0) || (x.rule < y.rule ? -1 : x.rule > y.rule ? 1 : 0));

  const result: ClashResult = {
    clashes, summary: summarizeClashes(clashes), rulesRun: rules.map(withoutMembership), ruleCoverage,
    settings: { tolerance, excludeVoidsAndHosts },
    ...(droppedPairs > 0 ? { truncated: { reason: 'maxCandidatePairs', droppedPairs } } : {}),
  };
  (globalThis as { __ifc_lite_clash_last_profile__?: Record<string, number> }).__ifc_lite_clash_last_profile__ = {
    catalogMs, rulesMs, poolInitMs, broadMs: +broadMs.toFixed(1), partitionMs: +partitionMs.toFixed(1),
    packMs: +packMs.toFixed(1), reduceMs: +reduceMs.toFixed(1), totalMs: +(performance.now() - tRunStart).toFixed(1),
    chunks: chunkTotal, workers: pool.workerCount, recycleCount: pool.recycleCount,
    maxWasmMiB: +(pool.maxWasmMemoryBytes / (1024 * 1024)).toFixed(1),
  };
  return { result, federationIdentity: catalog.federationIdentity, exclusions: catalog.exclusions, rules, buildElementTypes: createLazyElementTypesBuilder(sharedTable, tagsSnapshot, countSnapshot) };
}
