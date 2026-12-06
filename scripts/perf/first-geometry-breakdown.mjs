/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Click-to-first-pixel phase breakdown and interleaved-round summary for the
 * first-geometry benchmark (`scripts/perf/first-geometry-bench.mts`).
 *
 * Pure functions over `LoadTraceSnapshotJson` plus page-side ResourceTiming and
 * WebGPU present timestamps (`GPUCanvasContext.prototype.getCurrentTexture`),
 * kept separate from Playwright so every calculation is unit-tested.
 */

const round1 = (value) => (value === null || value === undefined || !Number.isFinite(value) ? null : Math.round(value * 10) / 10);
const diff = (a, b) => (a !== null && b !== null ? round1(a - b) : null);

function canonicalMetricsFromSnapshot(snapshot) {
  const t0 = snapshot.start;
  const firstEnded = (name) => snapshot.spans.find((s) => s.name === name && s.end !== null);
  const pool = snapshot.spans.find((s) => s.name === 'geometry.pool');
  const firstBatch = firstEnded('geometry.firstBatch');
  const metadataSpanName = snapshot.attrs?.loadPath === 'cache' ? 'cache.storeReady' : 'parser.complete';
  const rel = (name) => {
    const sp = firstEnded(name);
    return sp ? Math.round(sp.end - t0) : null;
  };
  return {
    totalWallClockMs: snapshot.end !== null ? Math.round(snapshot.end - t0) : null,
    firstBatchWaitMs: pool && firstBatch ? Math.round(firstBatch.end - pool.start) : null,
    firstAppendGeometryBatchMs: rel('geometry.firstAppend'),
    firstVisibleGeometryMs: rel('geometry.firstVisible'),
    streamCompleteMs: rel('geometry.streamComplete'),
    metadataStartMs: rel('parser.start'),
    spatialReadyMs: rel('parser.spatialReady'),
    metadataCompleteMs: rel(metadataSpanName),
  };
}

function matchingSpans(spans, name) {
  return spans.filter((sp) => sp.name === name && sp.end !== null);
}

function firstSpan(spans, name) {
  let best = null;
  for (const sp of spans) {
    if (sp.name === name && sp.end !== null && (!best || sp.start < best.start)) best = sp;
  }
  return best;
}

function lastSpan(spans, name) {
  let best = null;
  for (const sp of spans) {
    if (sp.name === name && sp.end !== null && (!best || sp.end > best.end)) best = sp;
  }
  return best;
}

function firstSpanByEnd(spans, name) {
  let best = null;
  for (const sp of spans) {
    if (sp.name === name && sp.end !== null && (!best || sp.end < best.end)) best = sp;
  }
  return best;
}

/**
 * Extract the full click -> first-pixel timeline and mutually-additive slices
 * from one load-trace snapshot and optional browser-side observers.
 *
 * All timeline offsets are ms since `snapshot.start` (matching
 * `tests/benchmark/load-trace-metrics.ts` and `tests/benchmark/baseline.json`).
 * `pickToLoadStartMs` captures any gap between the input `change` event and
 * `loadTracer.startLoad`.
 */
export function extractFirstGeometryBreakdown(snapshot, extras = {}) {
  const canonical = extras.canonicalMetrics ?? canonicalMetricsFromSnapshot(snapshot);
  const t0 = snapshot.start;
  const spans = snapshot.spans;
  const relStart = (sp) => (sp ? round1(sp.start - t0) : null);
  const relEnd = (sp) => (sp && sp.end !== null ? round1(sp.end - t0) : null);
  const dur = (sp) => (sp && sp.end !== null ? round1(sp.end - sp.start) : null);

  const fileRead = firstSpan(spans, 'file.read');
  const engineInit = firstSpan(spans, 'engine.init');
  const pool = spans.find((sp) => sp.name === 'geometry.pool') ?? null;
  const workerReadies = matchingSpans(spans, 'geometry.workerReady');
  const firstWorkerReady = workerReadies.reduce((best, sp) => (!best || sp.end < best.end ? sp : best), null);
  const lastWorkerReady = workerReadies.reduce((best, sp) => (!best || sp.end > best.end ? sp : best), null);
  const shardScan = firstSpan(spans, 'geometry.shardScan');
  const shardStitch = firstSpan(spans, 'shard.stitch');
  const entityIndex = firstSpan(spans, 'geometry.entityIndex');
  const prepassStyles = firstSpan(spans, 'prepass.styles');
  const prepassComplete = firstSpan(spans, 'prepass.complete');
  const firstSourceInstall = firstSpan(spans, 'worker.sourceInstall');
  const firstBatchWasm = firstSpanByEnd(spans, 'worker.batch.wasm');
  const firstBatchCollect = firstSpanByEnd(spans, 'worker.batch.collect');
  const firstBatchPost = firstSpanByEnd(spans, 'worker.batch.post');
  const firstBatch = firstSpan(spans, 'geometry.firstBatch');
  const firstAppend = firstSpan(spans, 'geometry.firstAppend');
  const firstStreamQueue = firstSpan(spans, 'stream.queue');
  const firstCameraFit = firstSpan(spans, 'camera.fit');
  const firstFlush = firstSpan(spans, 'scene.flushPending');
  const firstVisible = firstSpan(spans, 'geometry.firstVisible');
  const sceneFinalize = lastSpan(spans, 'scene.finalize');

  const pickAt = typeof extras.pickAt === 'number' && Number.isFinite(extras.pickAt) ? extras.pickAt : null;
  const presentTimes = Array.isArray(extras.presentTimes) ? extras.presentTimes : [];
  // First presented WebGPU frame at or after the first GPU upload started (or
  // after firstAppend if upload happened outside flushPending, e.g. instanced-only).
  const uploadAnchorAbs = firstFlush?.start ?? firstAppend?.end ?? null;
  const firstPresentAbs = uploadAnchorAbs !== null
    ? (presentTimes.find((t) => Number.isFinite(t) && t >= uploadAnchorAbs) ?? null)
    : null;
  const firstPresentedFrameMs = firstPresentAbs !== null ? round1(firstPresentAbs - t0) : null;

  const wasmRes = extras.wasmResource ?? null;
  const wasmFetchMs = wasmRes && Number.isFinite(wasmRes.duration) ? round1(wasmRes.duration) : null;
  const wasmTransferBytes = wasmRes && Number.isFinite(wasmRes.transferSize) ? wasmRes.transferSize : null;
  const wasmFetchStartMs = wasmRes && Number.isFinite(wasmRes.fetchStart) ? round1(wasmRes.fetchStart - t0) : null;
  const wasmFetchEndMs = wasmRes && Number.isFinite(wasmRes.responseEnd) ? round1(wasmRes.responseEnd - t0) : null;

  const gpuInit = extras.gpuInit ?? null;
  const sumDurs = (arr) => (Array.isArray(arr) && arr.length > 0
    ? round1(arr.reduce((acc, c) => acc + Math.max(0, (c.end ?? 0) - (c.start ?? 0)), 0))
    : null);
  const firstStartRel = (arr) => (Array.isArray(arr) && arr.length > 0 ? round1(arr[0].start - t0) : null);
  const lastEndRel = (arr) => (Array.isArray(arr) && arr.length > 0 ? round1(arr[arr.length - 1].end - t0) : null);
  const gpuAdapterStartMs = firstStartRel(gpuInit?.adapterCalls);
  const gpuAdapterMs = sumDurs(gpuInit?.adapterCalls);
  const gpuDeviceMs = sumDurs(gpuInit?.deviceCalls);
  const gpuPipelinesStartMs = firstStartRel(gpuInit?.pipelineCalls);
  const gpuPipelinesEndMs = lastEndRel(gpuInit?.pipelineCalls);
  const gpuPipelinesMs = sumDurs(gpuInit?.pipelineCalls);
  const gpuPipelineCount = Array.isArray(gpuInit?.pipelineCalls) ? gpuInit.pipelineCalls.length : null;

  const poolStartMs = relStart(pool);
  const entityIndexMs = relEnd(entityIndex);
  const prepassStylesMs = relEnd(prepassStyles);
  const firstBatchAtMs = relEnd(firstBatch);
  const firstAppendMs = relEnd(firstAppend);
  const firstVisibleMs = canonical.firstVisibleGeometryMs ?? null;
  const firstGpuUploadStartMs = relStart(firstFlush);
  const firstGpuUploadEndMs = relEnd(firstFlush);

  return {
    // Canonical metrics (exact parity with load-trace-metrics.ts / baseline.json)
    firstVisibleGeometryMs: firstVisibleMs,
    firstPresentedFrameMs,
    firstAppendGeometryBatchMs: canonical.firstAppendGeometryBatchMs ?? null,
    firstBatchWaitMs: canonical.firstBatchWaitMs ?? null,
    streamCompleteMs: canonical.streamCompleteMs ?? null,
    metadataStartMs: canonical.metadataStartMs ?? null,
    spatialReadyMs: canonical.spatialReadyMs ?? null,
    metadataCompleteMs: canonical.metadataCompleteMs ?? null,
    totalWallClockMs: canonical.totalWallClockMs ?? null,
    sceneFinalizeMs: relEnd(sceneFinalize),

    // Detailed click -> first pixel milestones (ms since trace.start)
    pickToLoadStartMs: pickAt !== null ? round1(t0 - pickAt) : null,
    fileReadStartMs: relStart(fileRead),
    fileReadEndMs: relEnd(fileRead),
    fileReadMs: dur(fileRead),
    engineInitStartMs: relStart(engineInit),
    engineInitEndMs: relEnd(engineInit),
    engineInitMs: dur(engineInit),
    poolStartMs,
    firstWorkerReadyMs: relEnd(firstWorkerReady),
    lastWorkerReadyMs: relEnd(lastWorkerReady),
    workerBootMs: diff(relEnd(lastWorkerReady), poolStartMs),
    wasmFetchStartMs,
    wasmFetchEndMs,
    wasmFetchMs,
    wasmTransferBytes,
    gpuAdapterStartMs,
    gpuAdapterMs,
    gpuDeviceMs,
    gpuPipelinesStartMs,
    gpuPipelinesEndMs,
    gpuPipelinesMs,
    gpuPipelineCount,
    shardScanStartMs: relStart(shardScan),
    shardScanEndMs: relEnd(shardScan),
    shardScanMs: dur(shardScan),
    shardStitchMs: dur(shardStitch),
    entityIndexMs,
    prepassStylesMs,
    prepassCompleteMs: relEnd(prepassComplete),
    firstWorkerSourceInstallMs: dur(firstSourceInstall),
    firstWorkerWasmStartMs: relStart(firstBatchWasm),
    firstWorkerWasmEndMs: relEnd(firstBatchWasm),
    firstWorkerWasmMs: dur(firstBatchWasm),
    firstWorkerCollectMs: dur(firstBatchCollect),
    firstWorkerPostMs: dur(firstBatchPost),
    firstBatchAtMs,
    firstStreamQueueMs: relEnd(firstStreamQueue),
    firstCameraFitMs: relEnd(firstCameraFit),
    firstGpuUploadStartMs,
    firstGpuUploadEndMs,
    firstGpuUploadMs: dur(firstFlush),
    firstVisibleFromPickMs: pickAt !== null && firstVisible ? round1(firstVisible.end - pickAt) : null,
    firstPresentedFromPickMs: pickAt !== null && firstPresentAbs !== null ? round1(firstPresentAbs - pickAt) : null,

    // Mutually-additive critical-path slices (ms)
    slicePrePoolMs: poolStartMs,
    slicePoolToEntityIndexMs: diff(entityIndexMs, poolStartMs),
    sliceEntityIndexToStylesMs: diff(prepassStylesMs, entityIndexMs),
    sliceStylesToFirstBatchMs: diff(firstBatchAtMs, prepassStylesMs ?? entityIndexMs ?? poolStartMs),
    sliceFirstBatchToAppendMs: diff(firstAppendMs, firstBatchAtMs),
    sliceAppendToFirstVisibleMs: diff(firstVisibleMs, firstAppendMs),
    sliceAppendToFirstGpuUploadMs: diff(firstGpuUploadEndMs, firstAppendMs),
    sliceGpuUploadToPresentMs: diff(firstPresentedFrameMs, firstGpuUploadEndMs),

    // Counts and load path metadata
    firstBatchMeshes: extras.firstBatchMeshes ?? null,
    totalBatches: extras.totalBatches ?? null,
    totalMeshes: extras.totalMeshes ?? null,
    loadPath: typeof snapshot.attrs?.loadPath === 'string' ? snapshot.attrs.loadPath : null,
    workerCount: typeof snapshot.attrs?.workerCount === 'number' ? snapshot.attrs.workerCount : null,
  };
}

export function median(values) {
  const finite = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (finite.length === 0) return null;
  const mid = Math.floor(finite.length / 2);
  return finite.length % 2 === 1 ? finite[mid] : round1((finite[mid - 1] + finite[mid]) / 2);
}

export const SUMMARY_KEYS = [
  'firstVisibleGeometryMs',
  'firstPresentedFrameMs',
  'firstAppendGeometryBatchMs',
  'firstBatchAtMs',
  'firstBatchWaitMs',
  'streamCompleteMs',
  'metadataCompleteMs',
  'sceneFinalizeMs',
  'totalWallClockMs',
  'pickToLoadStartMs',
  'fileReadMs',
  'engineInitMs',
  'poolStartMs',
  'workerBootMs',
  'wasmFetchMs',
  'gpuAdapterMs',
  'gpuDeviceMs',
  'gpuPipelinesMs',
  'gpuPipelineCount',
  'shardScanMs',
  'shardStitchMs',
  'entityIndexMs',
  'prepassStylesMs',
  'prepassCompleteMs',
  'firstWorkerSourceInstallMs',
  'firstWorkerWasmMs',
  'firstWorkerCollectMs',
  'firstWorkerPostMs',
  'firstGpuUploadStartMs',
  'firstGpuUploadEndMs',
  'firstGpuUploadMs',
  'slicePrePoolMs',
  'slicePoolToEntityIndexMs',
  'sliceEntityIndexToStylesMs',
  'sliceStylesToFirstBatchMs',
  'sliceFirstBatchToAppendMs',
  'sliceAppendToFirstVisibleMs',
  'sliceAppendToFirstGpuUploadMs',
  'sliceGpuUploadToPresentMs',
  'firstBatchMeshes',
  'totalBatches',
  'totalMeshes',
];

/**
 * Group samples by scenario and side, returning medians over clean (`ok === true`)
 * samples and A/B deltas when both `baseLabel` and `branchLabel` exist.
 */
export function summarizeSamples(records, { baseLabel = 'base', branchLabel = 'branch' } = {}) {
  const byScenario = new Map();
  for (const rec of records) {
    if (!byScenario.has(rec.scenario)) byScenario.set(rec.scenario, new Map());
    const sides = byScenario.get(rec.scenario);
    if (!sides.has(rec.side)) sides.set(rec.side, []);
    sides.get(rec.side).push(rec);
  }
  const scenarios = {};
  for (const [scenario, sides] of byScenario) {
    const sideStats = {};
    for (const [side, list] of sides) {
      const ok = list.filter((r) => r.ok && r.breakdown);
      const medians = {};
      for (const key of SUMMARY_KEYS) medians[key] = median(ok.map((r) => r.breakdown[key]));
      sideStats[side] = {
        total: list.length,
        ok: ok.length,
        failed: list.length - ok.length,
        medians,
        identities: [...new Set(ok.map((r) => r.outputIdentity).filter(Boolean))],
      };
    }
    let comparison = null;
    if (baseLabel !== branchLabel && sideStats[baseLabel] && sideStats[branchLabel]) {
      comparison = {};
      for (const key of SUMMARY_KEYS) {
        const b = sideStats[baseLabel].medians[key];
        const t = sideStats[branchLabel].medians[key];
        if (typeof b === 'number' && typeof t === 'number' && b > 0) {
          comparison[key] = {
            base: b,
            branch: t,
            deltaMs: round1(t - b),
            pct: round1(((t - b) / b) * 100),
            speedup: t > 0 ? round1(b / t) : null,
          };
        }
      }
    }
    scenarios[scenario] = { sides: sideStats, comparison };
  }
  return { baseLabel, branchLabel, scenarios };
}

const fmt = (v) => (v === null || v === undefined ? 'n/a' : `${v}`);

export function formatBreakdownMarkdown(summary) {
  const lines = [];
  for (const [scenario, entry] of Object.entries(summary.scenarios)) {
    lines.push(`### Scenario: ${scenario}`);
    const sideNames = Object.keys(entry.sides);
    const hasAB = entry.comparison !== null;
    lines.push(hasAB
      ? `| Metric | ${summary.baseLabel} (med) | ${summary.branchLabel} (med) | Delta | Speedup |`
      : `| Metric | ${sideNames.map((s) => `${s} (med)`).join(' | ')} |`);
    lines.push(hasAB ? '|---|---:|---:|---:|---:|' : `|---|${sideNames.map(() => '---:').join('|')}|`);
    const rows = [
      ['firstVisibleGeometryMs', 'First visible geometry (ms)'],
      ['firstPresentedFrameMs', 'First presented GPU frame (ms)'],
      ['firstAppendGeometryBatchMs', 'First appendGeometryBatch (ms)'],
      ['firstBatchAtMs', 'First batch from load start (ms)'],
      ['firstBatchWaitMs', 'First batch from pool start (ms)'],
      ['streamCompleteMs', 'Stream complete (ms)'],
      ['metadataCompleteMs', 'Metadata complete (ms)'],
      ['sceneFinalizeMs', 'Scene finalize (ms)'],
      ['totalWallClockMs', 'Total wall-clock (ms)'],
      ['fileReadMs', '  file.read (ms)'],
      ['engineInitMs', '  engine.init (ms)'],
      ['poolStartMs', '  slice: pre-pool (ms)'],
      ['workerBootMs', '  worker boot (ms)'],
      ['wasmFetchMs', '  wasm fetch (ms)'],
      ['gpuAdapterMs', '  WebGPU adapter (ms)'],
      ['gpuDeviceMs', '  WebGPU device (ms)'],
      ['gpuPipelinesMs', '  WebGPU pipelines (ms)'],
      ['gpuPipelineCount', '  WebGPU pipelines (count)'],
      ['shardScanMs', '  shard scan (ms)'],
      ['shardStitchMs', '  shard stitch (ms)'],
      ['entityIndexMs', '  entityIndex ready @ (ms)'],
      ['prepassStylesMs', '  prepass.styles @ (ms)'],
      ['prepassCompleteMs', '  prepass.complete @ (ms)'],
      ['firstWorkerSourceInstallMs', '  worker.sourceInstall (ms)'],
      ['firstWorkerWasmMs', '  first worker.batch.wasm (ms)'],
      ['firstWorkerCollectMs', '  first worker.batch.collect (ms)'],
      ['firstWorkerPostMs', '  first worker.batch.post (ms)'],
      ['firstGpuUploadStartMs', '  first GPU upload start @ (ms)'],
      ['firstGpuUploadMs', '  first GPU upload dur (ms)'],
      ['slicePrePoolMs', '  [slice] 0 -> pool (ms)'],
      ['slicePoolToEntityIndexMs', '  [slice] pool -> entityIndex (ms)'],
      ['sliceEntityIndexToStylesMs', '  [slice] entityIndex -> styles (ms)'],
      ['sliceStylesToFirstBatchMs', '  [slice] styles -> firstBatch (ms)'],
      ['sliceFirstBatchToAppendMs', '  [slice] firstBatch -> append (ms)'],
      ['sliceAppendToFirstVisibleMs', '  [slice] append -> firstVisible (ms)'],
      ['sliceAppendToFirstGpuUploadMs', '  [slice] append -> GPU upload (ms)'],
      ['sliceGpuUploadToPresentMs', '  [slice] GPU upload -> present (ms)'],
      ['firstBatchMeshes', 'First batch meshes'],
      ['totalBatches', 'Total batches'],
      ['totalMeshes', 'Total meshes'],
    ];
    for (const [key, label] of rows) {
      if (hasAB) {
        const b = entry.sides[summary.baseLabel].medians[key];
        const t = entry.sides[summary.branchLabel].medians[key];
        const c = entry.comparison[key];
        const delta = c ? `${c.deltaMs > 0 ? '+' : ''}${c.deltaMs} (${c.pct > 0 ? '+' : ''}${c.pct}%)` : 'n/a';
        const speedup = c?.speedup ? `${c.speedup}x` : 'n/a';
        lines.push(`| ${label} | ${fmt(b)} | ${fmt(t)} | ${delta} | ${speedup} |`);
      } else {
        lines.push(`| ${label} | ${sideNames.map((s) => fmt(entry.sides[s].medians[key])).join(' | ')} |`);
      }
    }
    for (const s of sideNames) {
      const st = entry.sides[s];
      lines.push(`- ${s}: ${st.ok}/${st.total} clean samples${st.identities.length ? `, identity: ${st.identities.join(' | ')}` : ''}`);
    }
    lines.push('');
  }
  return lines.join('\n');
}
