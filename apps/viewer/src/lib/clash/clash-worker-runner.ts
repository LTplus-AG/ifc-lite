/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Multi-worker chunked WASM clash runner for 1 GB+ models.
 *
 * - Runs paged broad phase (`ClashBroadCursor`, 32k pairs/page) off-thread.
 * - Partitions and packs chunks time-sliced (<= 3 ms/slice) via `clash-chunk-pack`.
 * - Enforces pool-wide pre-dispatch byte admission (`POOL_BUDGET_BYTES = 256 MiB`),
 *   serializing oversized pairs (> 64 MiB) at concurrency 1 and recycling workers
 *   above 128 MiB WASM linear memory.
 * - Reduces worker findings in exact canonical ordinal order with strict `<`
 *   `mostSevere` tie-breaking and O(1) `CompactStepExclusions`.
 * - Synchronous `< 100 ms` cancel via AbortSignal -> `pool.dispose()`.
 */

import {
  clashMemberSet,
  DEFAULT_CLASH_SETTINGS,
  inClashSet,
  inferClashSeverity,
  NonFiniteToleranceError,
  summarizeClashes,
  type Clash,
  type ClashDistanceKind,
  type ClashProgress,
  type ClashResult,
  type ClashRule,
  type ClashRuleCoverage,
  type ClashStatus,
} from '@ifc-lite/clash';
import { buildClashCatalog, yieldSlice } from './clash-catalog';
import {
  catalogClashPairId,
  catalogElementRef,
  createCompactRuleCoverage,
  pairKeyForCatalog,
  type ClashCatalog,
  type SharedCoverageTable,
} from './clash-catalog-geom';
import {
  packChunkBuffers,
  packPrototypes,
  partitionPageIntoChunks,
} from './clash-chunk-pack';
import { ClashWorkerPool } from './clash-worker-pool';
import type { ClashFederationIdentity } from './federation-identity';
import type { CompactStepExclusions } from './clash-compact-exclusions';

const STATUS_MAP: readonly ClashStatus[] = ['hard', 'clearance', 'touch'];
const DIST_KIND_MAP: readonly ClashDistanceKind[] = ['mesh', 'estimate'];
const U32_MAX = 0xffff_ffff;
const BROAD_PAGE_PAIRS = 32_768;
const PACK_SLICE_MS = 3;
const PROGRESS_MIN_INTERVAL_MS = 60;

export interface WorkerClashRunOutput {
  readonly result: ClashResult;
  readonly federationIdentity: ClashFederationIdentity;
  readonly exclusions: CompactStepExclusions;
  readonly rules: readonly ClashRule[];
  readonly elementTypes: ReadonlyArray<{ model: string; key: string; tag: string }>;
}

interface RawFinding {
  origIdx: number;
  a: number;
  b: number;
  status: ClashStatus;
  distance: number;
  distanceKind: ClashDistanceKind;
  depthFloor: number | undefined;
  point: [number, number, number];
  bounds: { min: [number, number, number]; max: [number, number, number] };
}

function mostSevere(candStatus: ClashStatus, candDist: number, cur: Clash): boolean {
  const rank: Record<ClashStatus, number> = { hard: 0, clearance: 0, touch: 1 };
  const diff = rank[candStatus] - rank[cur.status];
  return diff !== 0 ? diff < 0 : candDist < cur.distance;
}

function withoutMembership(rule: ClashRule): ClashRule {
  if (!rule.membersA && !rule.membersB) return rule;
  const { membersA: _a, membersB: _b, ...config } = rule;
  return config;
}

function reducePageFindings(
  catalog: ClashCatalog,
  rule: ClashRule,
  pageFindings: RawFinding[],
  seen: Map<string, number>,
  clashes: Clash[],
): void {
  pageFindings.sort((x, y) => x.origIdx - y.origIdx);
  for (const f of pageFindings) {
    const id = catalogClashPairId(rule.id, pairKeyForCatalog(catalog, f.a), pairKeyForCatalog(catalog, f.b));
    const existing = seen.get(id);
    if (existing !== undefined && !mostSevere(f.status, f.distance, clashes[existing])) continue;
    const refA = catalogElementRef(catalog, f.a);
    const refB = catalogElementRef(catalog, f.b);
    const record: Clash = {
      id, a: refA, b: refB, rule: rule.id, status: f.status, distance: f.distance,
      distanceKind: f.distanceKind,
      ...(f.depthFloor !== undefined ? { depthFloor: f.depthFloor } : {}),
      point: f.point, bounds: f.bounds,
      severity: rule.severity ?? inferClashSeverity(refA.tag, refB.tag),
    };
    if (existing !== undefined) clashes[existing] = record;
    else { seen.set(id, clashes.length); clashes.push(record); }
  }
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

  const catalog = await buildClashCatalog(signal);
  if (catalog.count === 0) return null;

  const stubs = new Array<{ model: string; key: string; ref: number; tag: string }>(catalog.count);
  for (let i = 0; i < catalog.count; i += 1) {
    stubs[i] = { model: catalog.modelIds[catalog.modelIdx[i]], key: catalog.keys[i], ref: catalog.refs[i], tag: catalog.tags[i] };
  }
  const rules = typeof rulesOrBuild === 'function' ? rulesOrBuild(stubs) : rulesOrBuild;

  const pool = new ClashWorkerPool();
  const onAbort = () => pool.dispose();
  signal?.addEventListener('abort', onAbort, { once: true });

  const sharedTable: SharedCoverageTable = {
    modelIds: catalog.modelIds,
    modelIdx: catalog.modelIdx,
    keys: catalog.keys,
    refs: catalog.refs,
  };

  const clashes: Clash[] = [];
  const seen = new Map<string, number>();
  const ruleCoverage: ClashRuleCoverage[] = [];
  let remainingGlobal = maxPairsGlobal;
  let droppedPairs = 0;

  try {
    await pool.init(signal);
    const packedProtos = packPrototypes(catalog);
    await Promise.all(
      Array.from({ length: pool.workerCount }, (_, i) => pool.getWorker(i).ensurePrototypes(packedProtos)),
    );

    for (const rule of rules) {
      if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
      const ruleTolerance = rule.tolerance ?? tolerance;
      if (!Number.isFinite(ruleTolerance)) {
        throw new NonFiniteToleranceError(`rule "${rule.id}".tolerance`, ruleTolerance);
      }

      const membersA = clashMemberSet(rule.membersA);
      const membersB = clashMemberSet(rule.membersB);
      const hasB = rule.b !== undefined || rule.membersB !== undefined;
      const gA: number[] = [];
      const gB: number[] | null = hasB ? [] : null;
      let sliceStart = performance.now();

      for (let i = 0; i < catalog.count; i += 1) {
        if ((i & 4095) === 0 && performance.now() - sliceStart >= PACK_SLICE_MS) {
          await yieldSlice();
          if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
          sliceStart = performance.now();
        }
        const stub = stubs[i];
        if (inClashSet(stub, rule.a, membersA)) gA.push(i);
        if (gB && inClashSet(stub, rule.b ?? '', membersB)) gB.push(i);
      }

      const groupA = Uint32Array.from(gA);
      const groupB = gB ? Uint32Array.from(gB) : null;
      const coverageEntry = createCompactRuleCoverage(
        rule.id, sharedTable, groupA, groupB, Boolean(membersA), Boolean(membersB), 0,
      );
      ruleCoverage.push(coverageEntry);

      onProgress?.({ phase: 'broad', rule: rule.id, done: 0, total: 0 });
      if (groupA.length === 0 || (groupB && groupB.length === 0)) continue;

      const isClearance = rule.mode === 'clearance';
      const clearance = rule.clearance ?? 0;
      const mode = isClearance ? 1 : 0;
      const reportTouch = rule.reportTouch ?? false;
      const margin = Math.max(ruleTolerance, isClearance ? clearance : 0);
      const isSelfRule = groupB === null;
      const maxPairsU32 = Number.isFinite(remainingGlobal)
        ? Math.min(U32_MAX - 1, Math.max(0, Math.floor(remainingGlobal)))
        : U32_MAX;

      const aabbsCopy = new Float64Array(catalog.aabbs);
      const objIdsCopy = new Uint32Array(catalog.objectIds);
      const gACopy = new Uint32Array(groupA);
      const gBCopy = groupB ? new Uint32Array(groupB) : undefined;
      const broadTransfers: Transferable[] = [aabbsCopy.buffer, objIdsCopy.buffer, gACopy.buffer];
      if (gBCopy) broadTransfers.push(gBCopy.buffer);

      const broadWorker = pool.getWorker(0);
      await broadWorker.send(
        { type: 'broadInit', id: 0, aabbsF64: aabbsCopy, objectIds: objIdsCopy, groupA: gACopy, groupB: gBCopy, margin, maxPairs: maxPairsU32 },
        broadTransfers,
      );

      let ruleExamined = 0;
      let totalSeenBroad = 0;
      let totalDoneNarrow = 0;
      let lastProgressAt = 0;
      let cursorDone = false;
      let broadWorkerDeferredRecycle = false;

      while (!cursorDone) {
        if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
        const pageRes = await broadWorker.send({ type: 'broadNextPage', id: 0, pageLimit: BROAD_PAGE_PAIRS });
        if (pageRes.type !== 'broadPage') throw new Error('Unexpected broad phase response');
        cursorDone = pageRes.done;
        droppedPairs += pageRes.dropped;
        totalSeenBroad += pageRes.accepted;

        const { chunks, excludedExactExamined } = partitionPageIntoChunks(
          catalog, pageRes.pairs, pageRes.startOrdinal, excludeVoidsAndHosts, catalog.exclusions, isSelfRule, margin,
        );
        ruleExamined += excludedExactExamined;
        if (chunks.length === 0) continue;

        const pageFindings: RawFinding[] = [];
        const pairLookup = new Map<number, [number, number]>();
        for (const ch of chunks) {
          for (let k = 0; k < ch.origIdxs.length; k += 1) {
            pairLookup.set(ch.origIdxs[k], [ch.pairsA[k], ch.pairsB[k]]);
          }
        }

        let nextChunkIdx = 0;
        let inFlight = 0;
        const idleWorkers: number[] = Array.from({ length: pool.workerCount }, (_, i) => i);

        await new Promise<void>((resolvePage, rejectPage) => {
          let settled = false;
          const fail = (err: unknown) => {
            if (settled) return;
            settled = true;
            rejectPage(err instanceof Error ? err : new Error(String(err)));
          };

          const pump = async () => {
            while (!settled && nextChunkIdx < chunks.length && idleWorkers.length > 0) {
              if (signal?.aborted || pool.isDisposed()) {
                fail(new DOMException('Clash run aborted', 'AbortError'));
                return;
              }
              const spec = chunks[nextChunkIdx];
              if (spec.oversized && inFlight > 0) break;
              if (!pool.canAdmit(spec.estimatedBytes)) break;

              // Prefer non-0 worker for oversized chunks while worker 0 holds an open broad cursor.
              let pickPos = 0;
              if (spec.oversized && !cursorDone && idleWorkers.length > 1) {
                const nonZero = idleWorkers.findIndex((idx) => idx !== 0);
                if (nonZero >= 0) pickPos = nonZero;
              }
              const wIdx = idleWorkers.splice(pickPos, 1)[0];
              nextChunkIdx += 1;
              inFlight += 1;
              pool.reserve(spec.estimatedBytes);

              (async () => {
                try {
                  const packed = await packChunkBuffers(catalog, spec, signal);
                  if (signal?.aborted || pool.isDisposed()) {
                    throw new DOMException('Clash run aborted', 'AbortError');
                  }
                  const w = pool.getWorker(wIdx);
                  await w.ensurePrototypes(packedProtos);
                  const reply = await w.send(
                    {
                      type: 'runChunk', id: 0,
                      maxBvhBytes: spec.oversized ? 256 * 1024 * 1024 : pool.perWorkerBvhCapBytes,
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
                  const { meta, floats } = reply;
                  ruleExamined += meta[0] ?? 0;
                  totalDoneNarrow += spec.pairsA.length;

                  const count = meta[2] ?? 0;
                  for (let r = 0; r < count; r += 1) {
                    const ord = meta[3 + r * 2];
                    const pair = pairLookup.get(ord);
                    if (!pair) continue;
                    const fl = meta[3 + r * 2 + 1];
                    const fb = r * 11;
                    const df = floats[fb + 1];
                    pageFindings.push({
                      origIdx: ord, a: pair[0], b: pair[1],
                      status: STATUS_MAP[fl & 0xff] ?? 'hard',
                      distance: floats[fb],
                      distanceKind: DIST_KIND_MAP[(fl >> 8) & 0xff] ?? 'estimate',
                      depthFloor: Number.isNaN(df) ? undefined : df,
                      point: [floats[fb + 2], floats[fb + 3], floats[fb + 4]],
                      bounds: { min: [floats[fb + 5], floats[fb + 6], floats[fb + 7]], max: [floats[fb + 8], floats[fb + 9], floats[fb + 10]] },
                    });
                  }

                  if (wIdx === 0 && !cursorDone) {
                    if (spec.oversized || w.wasmMemoryBytes > 128 * 1024 * 1024) broadWorkerDeferredRecycle = true;
                  } else {
                    await pool.maybeRecycle(wIdx, spec.oversized);
                  }

                  const now = performance.now();
                  if (now - lastProgressAt >= PROGRESS_MIN_INTERVAL_MS) {
                    lastProgressAt = now;
                    onProgress?.({ phase: 'narrow', rule: rule.id, done: totalDoneNarrow, total: totalSeenBroad });
                  }
                } catch (err) {
                  fail(err);
                  return;
                } finally {
                  pool.release(spec.estimatedBytes);
                  inFlight -= 1;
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
          };

          void pump();
        });

        reducePageFindings(catalog, rule, pageFindings, seen, clashes);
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
  }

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

  const elementTypes = stubs.map(({ model, key, tag }) => ({ model, key, tag }));
  return { result, federationIdentity: catalog.federationIdentity, exclusions: catalog.exclusions, rules, elementTypes };
}
