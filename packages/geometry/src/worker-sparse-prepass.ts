/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Worker-side sparse pre-pass driver for out-of-core ingest.
 *
 * Replaces the whole-file pre-pass worker (~2.8 GiB peak on 1+ GB IFCs) with a
 * bounded sparse-arena pre-pass (~40–90 MiB peak) that invokes the canonical
 * Rust resolvers via `IfcAPI.sparsePrepass(stage, packedU32, scalarsF64)` with
 * miss-driven retries, preserving byte-identity with the whole-file pre-pass.
 */

import type { IfcAPI } from '@ifc-lite/wasm';
import { checkEmptyGeometryInput } from './empty-geometry-input.js';
import { byteSourceFromBacking, type SharedSourceBacking } from './blocked-source.js';
import {
  createSparseInstallScratch, ensureSparseClosure, findIndexRow, installSparseIds,
  type OutOfCoreIndex, type SparseFetchStats,
} from './out-of-core.js';
import { computeAllSparseJobAffinities } from './worker-sparse-affinity.js';

const CLASS_CODE_MASK = 0x3f;
const CLASS_PROJECT = 2, CLASS_SITE = 3, CLASS_STYLED_ITEM = 4, CLASS_INDEXED_COLOUR_MAP = 5;
const CLASS_MATERIAL_DEF_REPR = 6, CLASS_REL_ASSOCIATES_MATERIAL = 7, CLASS_REL_VOIDS = 8;
const CLASS_REL_FILLS = 9, CLASS_REL_AGGREGATES = 10, CLASS_MAPPED_ITEM = 11;
const CLASS_REL_DEFINES_BY_TYPE = 12, CLASS_MATERIAL_LAYER_SET = 13;
const CLASS_FLAG_TYPE_CANDIDATE = 0x40, CLASS_FLAG_GEOMETRY_JOB = 0x80;
const FIRST_WAVE_JOBS = 1024, INITIAL_RTC_SAMPLE_COUNT = 64, RTC_BATCH_STEP = 128, MAX_STAGE_RETRIES = 16, MAX_RTC_CANDIDATES = 8192;
const MAX_SPARSE_HEADER_BYTES = 2 * 1024 * 1024, MAX_STAGE1_CLOSURE_BYTES = 32 * 1024 * 1024;

export interface GeometryWorkerPrePassSparseMessage {
  type: 'prepass-streaming-sparse';
  source: SharedSourceBacking;
  sortedIds: Uint32Array;
  sortedStarts: Uint32Array;
  sortedLengths: Uint32Array;
  fileIds: Uint32Array;
  fileStarts: Uint32Array;
  fileLengths: Uint32Array;
  fileClasses: Uint8Array;
  fileTypeIndices: Uint16Array;
  typeStrings: string[];
  totalRecords: number;
  chunkSize?: number;
  disabledTypes?: string[];
  skipTypeGeometry?: boolean;
  budgetBytes?: number;
}

type SparsePrepassApi = Pick<IfcAPI, 'sparseBegin' | 'sparseEnd' | 'sparseExpand' | 'sparseInstall' | 'sparseMarkAbsent' | 'sparsePrepass'>;
const EMPTY_F64 = new Float64Array(0);
const EMPTY_U32 = new Uint32Array(0);

function packU32Slices(...slices: readonly Uint32Array[]): Uint32Array {
  let total = 0;
  for (const s of slices) total += 1 + s.length;
  const out = new Uint32Array(total);
  let pos = 0;
  for (const s of slices) { out[pos++] = s.length; out.set(s, pos); pos += s.length; }
  return out;
}

function expandRecordAttrs(api: SparsePrepassApi, ids: Uint32Array, attrs: Uint32Array): Uint32Array {
  return api.sparsePrepass(0, packU32Slices(ids, attrs), EMPTY_F64) as Uint32Array;
}

function splitMisses(misses: Uint32Array, index: OutOfCoreIndex): { known: Uint32Array; absent: Uint32Array } {
  if (misses.length === 0) return { known: misses, absent: misses };
  const known: number[] = [], absent: number[] = [];
  for (let i = 0; i < misses.length; i++) {
    const id = misses[i];
    if (findIndexRow(index.ids, id) >= 0) known.push(id); else absent.push(id);
  }
  return {
    known: known.length === misses.length ? misses : Uint32Array.from(known),
    absent: absent.length === 0 ? EMPTY_U32 : Uint32Array.from(absent),
  };
}

function u32From(list: number[]): Uint32Array {
  return list.length === 0 ? EMPTY_U32 : Uint32Array.from(list);
}

function concatU32(lists: readonly Uint32Array[]): Uint32Array {
  let total = 0;
  for (const l of lists) total += l.length;
  if (total === 0) return EMPTY_U32;
  const merged = new Uint32Array(total);
  let pos = 0;
  for (const l of lists) { merged.set(l, pos); pos += l.length; }
  return merged;
}

/** Run the canonical 3-stage sparse pre-pass over a bounded WASM sparse arena. */
export function runSparsePrepass(
  ifcApi: IfcAPI,
  msg: GeometryWorkerPrePassSparseMessage,
  emit: (event: Record<string, unknown>) => void,
): void {
  const api: SparsePrepassApi = ifcApi;
  const source = byteSourceFromBacking(msg.source, 64 * 1024 * 1024);
  const index: OutOfCoreIndex = {
    ids: msg.sortedIds,
    starts: msg.sortedStarts,
    lengths: msg.sortedLengths,
  };
  const scratch = createSparseInstallScratch();
  const stats: SparseFetchStats = { rounds: 0, reads: 0, bytesRead: 0, records: 0, readMs: 0 };

  const { fileIds, fileStarts, fileLengths, fileClasses, fileTypeIndices, typeStrings } = msg;
  const n = fileIds.length;
  const disabledSet = new Set((msg.disabledTypes ?? []).map((t) => t.toUpperCase()));
  const skipTypeGeometry = msg.skipTypeGeometry === true;

  // Build O(1) lookup flags indexed by u16 typeIndex (~100-800 distinct types).
  const tCount = typeStrings.length;
  const isDisabledType = new Uint8Array(tCount), isClosureRootType = new Uint8Array(tCount), isRecordRootType = new Uint8Array(tCount);
  const isTextureMapType = new Uint8Array(tCount), isFillAreaType = new Uint8Array(tCount), isRepMapType = new Uint8Array(tCount);
  const isShapeRepType = new Uint8Array(tCount), isPdsType = new Uint8Array(tCount);
  for (let t = 0; t < tCount; t++) {
    const kw = typeStrings[t].toUpperCase();
    if (disabledSet.has(kw)) isDisabledType[t] = 1;
    if (kw === 'IFCPROJECT' || kw === 'IFCGEOMETRICREPRESENTATIONCONTEXT' || kw === 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT') isClosureRootType[t] = 1;
    if (kw === 'IFCSITE' || kw === 'IFCGRID') isRecordRootType[t] = 1;
    if (kw === 'IFCINDEXEDTRIANGLETEXTUREMAP') isTextureMapType[t] = 1;
    if (kw === 'IFCANNOTATIONFILLAREA') isFillAreaType[t] = 1;
    if (kw === 'IFCREPRESENTATIONMAP') isRepMapType[t] = 1;
    if (kw === 'IFCSHAPEREPRESENTATION') isShapeRepType[t] = 1;
    if (kw === 'IFCPRODUCTDEFINITIONSHAPE') isPdsType[t] = 1;
  }

  let projectId: number | undefined, siteId: number | undefined, hasLayerSet = false, hasRepresentationMap = false, unsupportedReason: string | undefined;
  let firstEntityStart = n > 0 ? fileStarts[0] : 0;
  const closureRoots: number[] = [], recordRoots: number[] = [], textureMapIds: number[] = [];
  const styledIds: number[] = [], colourMapIds: number[] = [], materialDefIds: number[] = [];
  const relMaterialIds: number[] = [], voidIds: number[] = [], fillsIds: number[] = [];
  const aggregateIds: number[] = [], mappedItemIds: number[] = [], definesByTypeIds: number[] = [];
  const laterProjectIds: number[] = [], mappedItemRows: number[] = [], shapeRepRows: number[] = [], pdsRows: number[] = [], geomJobRows: number[] = [], typeCandidateIds: number[] = [];

  for (let i = 0; i < n; i++) {
    const id = fileIds[i], start = fileStarts[i], cls = fileClasses[i], code = cls & CLASS_CODE_MASK, ti = fileTypeIndices[i];
    if (start < firstEntityStart) firstEntityStart = start;
    if (isClosureRootType[ti]) closureRoots.push(id);
    if (isRecordRootType[ti]) recordRoots.push(id);
    if (isTextureMapType[ti]) textureMapIds.push(id);
    if (isFillAreaType[ti]) unsupportedReason = 'annotation fill areas';
    if (isRepMapType[ti]) hasRepresentationMap = true;
    if (isShapeRepType[ti]) shapeRepRows.push(i);
    if (isPdsType[ti]) pdsRows.push(i);

    switch (code) {
      case CLASS_PROJECT: if (projectId === undefined) projectId = id; else laterProjectIds.push(id); break; // Rust refuses other units (#14634)
      case CLASS_SITE:
        if (siteId === undefined) siteId = id;
        // Rust's shard classifier (`shard_classes.rs`) emits bare PREPASS_CLASS_SITE (3)
        // without PREPASS_CLASS_FLAG_GEOMETRY_JOB, matching `prepass_discovery.rs`:
        // schedule IfcSite unless disabled so terrain/DGM site geometry is never dropped.
        if (!isDisabledType[ti]) geomJobRows.push(i);
        break;
      case CLASS_STYLED_ITEM: styledIds.push(id); break;
      case CLASS_INDEXED_COLOUR_MAP: colourMapIds.push(id); break;
      case CLASS_MATERIAL_DEF_REPR: materialDefIds.push(id); break;
      case CLASS_REL_ASSOCIATES_MATERIAL: relMaterialIds.push(id); break;
      case CLASS_REL_VOIDS: voidIds.push(id); break;
      case CLASS_REL_FILLS: fillsIds.push(id); break;
      case CLASS_REL_AGGREGATES: aggregateIds.push(id); break;
      case CLASS_MAPPED_ITEM: mappedItemIds.push(id); mappedItemRows.push(i); break;
      case CLASS_REL_DEFINES_BY_TYPE: definesByTypeIds.push(id); break;
      case CLASS_MATERIAL_LAYER_SET: hasLayerSet = true; break;
    }
    if (code === 0 && !isDisabledType[ti]) {
      if ((cls & CLASS_FLAG_GEOMETRY_JOB) !== 0) geomJobRows.push(i);
      if (!skipTypeGeometry && (cls & CLASS_FLAG_TYPE_CANDIDATE) !== 0) typeCandidateIds.push(id);
    }
  }

  const rawHeader = firstEntityStart > 0 && firstEntityStart <= MAX_SPARSE_HEADER_BYTES ? source.read(0, firstEntityStart) : null;
  if (firstEntityStart > MAX_SPARSE_HEADER_BYTES) unsupportedReason = 'oversized header';
  const headerBytes = rawHeader ? (rawHeader.buffer instanceof ArrayBuffer ? rawHeader : rawHeader.slice()) : new Uint8Array(0);
  const emitRefusal = (reason: string) => emit({
    type: 'sparse-facts', unsupported: reason,
    preamble: new Uint8Array(0), inverseTargets: new Uint32Array(0), inverseReferrers: new Uint32Array(0),
  });
  // Reserve=0 lets the pre-pass arena grow on demand to only the records Stages 1-3 install.
  api.sparseBegin(headerBytes, 0);

  try {
    if (unsupportedReason !== undefined) { emitRefusal(unsupportedReason); return; }
    // ── Stage 1: Meta (units, RTC, site rotation/origin) + SparseFacts ──
    // Pull RTC candidates in exact file order across ALL geometry jobs (regardless of
    // disabledTypes, matching whole-file `file_geometry_spans`), expanding lazily until
    // Rust reports `rtcSampleCount >= 50` (`rtcResolved`) or the file's jobs are exhausted.
    const rtcCandidates: number[] = [];
    const isRtcCandidate = (c: number) => (c & CLASS_FLAG_GEOMETRY_JOB) !== 0 || (c & CLASS_CODE_MASK) === CLASS_SITE;
    let rtcScanRow = 0;
    // `batchSize` 0 only peeks: true when another candidate remains (the cap check), nothing installed.
    const expandRtcCandidates = (batchSize: number): boolean => {
      if (batchSize === 0) { for (; rtcScanRow < n; rtcScanRow++) if (isRtcCandidate(fileClasses[rtcScanRow])) return true; return false; }
      const startLen = rtcCandidates.length;
      while (rtcScanRow < n && rtcCandidates.length - startLen < batchSize) {
        if (isRtcCandidate(fileClasses[rtcScanRow])) rtcCandidates.push(fileIds[rtcScanRow]);
        rtcScanRow++;
      }
      if (rtcCandidates.length === startLen) return false;
      const batch = Uint32Array.from(rtcCandidates.slice(startLen));
      installSparseIds(api, source, index, batch, stats, scratch);
      const placementRoots = expandRecordAttrs(api, batch, Uint32Array.of(5));
      if (placementRoots.length > 0) {
        ensureSparseClosure(api, source, index, placementRoots, stats, undefined, scratch);
      }
      return true;
    };
    expandRtcCandidates(INITIAL_RTC_SAMPLE_COUNT);

    const closureRootsArr = u32From(closureRoots);
    const recordRootsArr = u32From(recordRoots);
    const colourMapIdsArr = u32From(colourMapIds);
    const textureMapIdsArr = u32From(textureMapIds);
    if (closureRootsArr.length > 0) {
      ensureSparseClosure(api, source, index, closureRootsArr, stats, undefined, scratch);
    }
    if (recordRootsArr.length > 0) installSparseIds(api, source, index, recordRootsArr, stats, scratch);
    if (siteId !== undefined) {
      const sitePlacement = expandRecordAttrs(api, Uint32Array.of(siteId), Uint32Array.of(5));
      if (sitePlacement.length > 0) {
        ensureSparseClosure(api, source, index, sitePlacement, stats, undefined, scratch);
      }
    }
    if (colourMapIdsArr.length > 0) installSparseIds(api, source, index, colourMapIdsArr, stats, scratch);
    if (textureMapIdsArr.length > 0) installSparseIds(api, source, index, textureMapIdsArr, stats, scratch);

    // `closure`: Stage 1's RTC probe stops at the first uninstalled record, so install a miss's forward closure; capped per load (a sampled site's terrain must not fill the heap), then one level per retry.
    let closureBytes = 0; const handleMisses = (misses: Uint32Array, canRetry: boolean, closure = false): boolean => {
      const { known, absent } = splitMisses(misses, index);
      if (absent.length > 0) api.sparseMarkAbsent(absent);
      if (!canRetry || (known.length === 0 && absent.length === 0)) return false;
      const b0 = stats.bytesRead;
      if (known.length > 0) installSparseIds(api, source, index, known, stats, scratch);
      if (closure && known.length > 0) ensureSparseClosure(api, source, index, known, stats, undefined, scratch, MAX_STAGE1_CLOSURE_BYTES - closureBytes - (stats.bytesRead - b0));
      if (closure) closureBytes += stats.bytesRead - b0;
      return true;
    };
    const runStage = <T extends { misses: Uint32Array }>(stage: number, packed: Uint32Array, scalars: Float64Array): T => {
      for (let attempt = 0; ; attempt++) {
        const res = api.sparsePrepass(stage, packed, scalars) as T;
        if (handleMisses(res.misses, attempt < MAX_STAGE_RETRIES)) continue;
        return res;
      }
    };

    let metaResult: {
      meta: Record<string, unknown>; sparseFacts: Record<string, unknown>;
      rtcSampleCount: number; rtcResolved: boolean; misses: Uint32Array;
    };
    let allowPlacementFallback = false;
    let missAttempts = 0;
    let rtcCandidatesArr = u32From(rtcCandidates);
    for (;;) {
      const stage1Header = Uint32Array.of(
        projectId !== undefined ? 1 : 0, projectId ?? 0,
        siteId !== undefined ? 1 : 0, siteId ?? 0,
        msg.totalRecords, msg.sortedIds.length,
        allowPlacementFallback ? 1 : 0, ...laterProjectIds,
      );
      metaResult = api.sparsePrepass(
        1,
        packU32Slices(stage1Header, rtcCandidatesArr, closureRootsArr, recordRootsArr, colourMapIdsArr, textureMapIdsArr),
        EMPTY_F64,
      ) as typeof metaResult;
      if (typeof metaResult.sparseFacts.unsupported === 'string') { emitRefusal(metaResult.sparseFacts.unsupported); return; }
      if (handleMisses(metaResult.misses, missAttempts < MAX_STAGE_RETRIES, true)) { missAttempts++; continue; }
      if (metaResult.misses.length > 0) { emitRefusal('sparse pre-pass Stage 1 exceeded retry budget'); return; }
      if (!metaResult.rtcResolved && rtcCandidates.length >= MAX_RTC_CANDIDATES && expandRtcCandidates(0)) { emitRefusal('sparse pre-pass RTC sample budget exhausted'); return; }
      const nextBatch = Math.min(RTC_BATCH_STEP, MAX_RTC_CANDIDATES - rtcCandidates.length);
      if (!metaResult.rtcResolved && nextBatch > 0 && expandRtcCandidates(nextBatch)) {
        rtcCandidatesArr = u32From(rtcCandidates); missAttempts = 0; continue;
      }
      if (metaResult.rtcSampleCount === 0 && !allowPlacementFallback) {
        allowPlacementFallback = true; missAttempts = 0; continue;
      }
      break;
    }

    const rawUnitScale = metaResult.meta.unitScale as number | undefined;
    const lengthUnitScale = typeof rawUnitScale === 'number' && Number.isFinite(rawUnitScale) ? rawUnitScale : 1.0;
    const planeAngleToRadians = (metaResult.meta.planeAngleToRadians as number | undefined) ?? 1.0;

    // ── Stage 2: Styles, Voids, Material Colours, PrepassColumns ──
    const styledIdsArr = u32From(styledIds), materialDefIdsArr = u32From(materialDefIds);
    const relMaterialIdsArr = u32From(relMaterialIds), voidIdsArr = u32From(voidIds);
    const fillsIdsArr = u32From(fillsIds), aggregateIdsArr = u32From(aggregateIds);
    const definesByTypeIdsArr = u32From(definesByTypeIds), mappedItemIdsArr = u32From(mappedItemIds);

    // Install all Stage 2 root records in ONE file-offset-sorted sequential pass.
    const stage2Roots = concatU32([
      styledIdsArr, materialDefIdsArr, relMaterialIdsArr,
      voidIdsArr, fillsIdsArr, aggregateIdsArr, definesByTypeIdsArr, mappedItemIdsArr,
    ]);
    if (stage2Roots.length > 0) installSparseIds(api, source, index, stage2Roots, stats, scratch);

    const closureLists: Uint32Array[] = [];
    if (styledIdsArr.length > 0) closureLists.push(expandRecordAttrs(api, styledIdsArr, Uint32Array.of(1)));
    if (colourMapIdsArr.length > 0) closureLists.push(expandRecordAttrs(api, colourMapIdsArr, Uint32Array.of(2)));
    if (materialDefIdsArr.length > 0) closureLists.push(expandRecordAttrs(api, materialDefIdsArr, Uint32Array.of(2, 3)));
    if (relMaterialIdsArr.length > 0) closureLists.push(expandRecordAttrs(api, relMaterialIdsArr, Uint32Array.of(5)));
    const combinedClosureRoots = concatU32(closureLists);
    if (combinedClosureRoots.length > 0) {
      ensureSparseClosure(api, source, index, combinedClosureRoots, stats, undefined, scratch);
    }
    if (mappedItemIdsArr.length > 0) {
      const repMapRefs = expandRecordAttrs(api, mappedItemIdsArr, Uint32Array.of(0));
      if (repMapRefs.length > 0) installSparseIds(api, source, index, repMapRefs, stats, scratch);
    }

    const stage2 = runStage<{ styles: Record<string, unknown>; columns: Record<string, unknown>; misses: Uint32Array }>(
      2,
      packU32Slices(
        Uint32Array.of(hasLayerSet ? 1 : 0),
        styledIdsArr, colourMapIdsArr, materialDefIdsArr, relMaterialIdsArr,
        voidIdsArr, fillsIdsArr, aggregateIdsArr, definesByTypeIdsArr, mappedItemIdsArr,
      ),
      Float64Array.of(planeAngleToRadians),
    );
    if (stage2.misses.length > 0) { emitRefusal('sparse pre-pass Stage 2 exceeded retry budget'); return; }

    // ── Stage 3: Optional Type-Library Jobs (complete before emitting so any refusal restarts whole-file pre-pass cleanly) ──
    let omittedTypeRecords = 0;
    let typeJobIds: Uint32Array = EMPTY_U32;
    if (!skipTypeGeometry && hasRepresentationMap && typeCandidateIds.length > 0) {
      const candidatesArr = u32From(typeCandidateIds);
      const referencedRepmaps = (stage2.columns.referencedRepmaps as Uint32Array | undefined) ?? EMPTY_U32;
      const instantiatedTypeIds = (stage2.columns.instantiatedTypeIds as Uint32Array | undefined) ?? EMPTY_U32;
      installSparseIds(api, source, index, candidatesArr, stats, scratch);
      const refSet = referencedRepmaps.length > 0 ? new Set(referencedRepmaps) : null;
      const allMapRefs = expandRecordAttrs(api, candidatesArr, Uint32Array.of(6));
      const unrefMaps = refSet ? allMapRefs.filter((id) => !refSet.has(id)) : allMapRefs;
      if (unrefMaps.length > 0) {
        installSparseIds(api, source, index, unrefMaps, stats, scratch);
        const shapeReps = expandRecordAttrs(api, unrefMaps, Uint32Array.of(1));
        if (shapeReps.length > 0) installSparseIds(api, source, index, shapeReps, stats, scratch);
      }
      const stage3 = runStage<{ typeJobIds: Uint32Array; omittedTypeRecords: number; misses: Uint32Array }>(
        3,
        packU32Slices(candidatesArr, referencedRepmaps, instantiatedTypeIds),
        Float64Array.of(lengthUnitScale, planeAngleToRadians),
      );
      if (stage3.misses.length > 0) { emitRefusal('sparse pre-pass Stage 3 exceeded retry budget'); return; }
      omittedTypeRecords = stage3.omittedTypeRecords ?? 0;
      typeJobIds = stage3.typeJobIds;
    }

    // All stages succeeded with zero unresolved misses: emit held unit reports once and stream events.
    api.sparsePrepass(4, EMPTY_U32, EMPTY_F64);
    emit(metaResult.meta);
    emit(metaResult.sparseFacts);
    emit(stage2.styles);
    emit(stage2.columns);

    const chunkSize = Math.max(1024, msg.chunkSize ?? 50_000);
    let totalJobs = 0;
    const emitRowsSlice = (from: number, to: number, allAffinity: Uint32Array | null, firstWave: number) => {
      const count = to - from;
      if (count <= 0) return;
      const jobs = new Uint32Array(count * 3);
      for (let k = 0; k < count; k++) {
        const row = geomJobRows[from + k], o = k * 3;
        jobs[o] = fileIds[row]; jobs[o + 1] = fileStarts[row]; jobs[o + 2] = fileStarts[row] + fileLengths[row];
      }
      const affinity = allAffinity && from >= firstWave ? allAffinity.slice(from - firstWave, to - firstWave) : undefined;
      totalJobs += count;
      emit(affinity ? { type: 'jobs', jobs, affinity } : { type: 'jobs', jobs });
    };
    const firstWave = Math.min(FIRST_WAVE_JOBS, geomJobRows.length);
    emitRowsSlice(0, firstWave, null, firstWave);
    const allAffinity = computeAllSparseJobAffinities(source, fileIds, fileStarts, fileLengths, mappedItemRows, shapeRepRows, pdsRows, geomJobRows, firstWave);
    for (let offset = firstWave; offset < geomJobRows.length; offset += chunkSize) {
      emitRowsSlice(offset, Math.min(geomJobRows.length, offset + chunkSize), allAffinity, firstWave);
    }
    if (typeJobIds.length > 0) {
      const jobs = new Uint32Array(typeJobIds.length * 3);
      let written = 0;
      for (let i = 0; i < typeJobIds.length; i++) {
        const id = typeJobIds[i], row = findIndexRow(index.ids, id);
        if (row < 0) continue;
        const o = written * 3;
        jobs[o] = id; jobs[o + 1] = index.starts[row]; jobs[o + 2] = index.starts[row] + index.lengths[row];
        written++;
      }
      if (written > 0) {
        totalJobs += written;
        emit({ type: 'jobs', jobs: written === typeJobIds.length ? jobs : jobs.slice(0, written * 3) });
      }
    }
    if (!totalJobs) checkEmptyGeometryInput(source.read(0, Math.min(source.size, 257)));
    emit({ type: 'complete', totalJobs, omittedTypeRecords });
  } finally {
    api.sparseEnd();
  }
}
