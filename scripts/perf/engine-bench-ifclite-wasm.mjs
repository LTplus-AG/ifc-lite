#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single-file benchmark driver for `@ifc-lite/wasm` in both single-thread
 * (`--threads 1`) and multi-thread (`--threads N`, Node `worker_threads` pool)
 * modes.
 *
 * Uses `buildPrePassStreaming` with the canonical 5-type exclude list and
 * `skip_type_geometry = true` (matching IfcOpenShell and web-ifc exclude sets)
 * followed by `processGeometryBatch` / `processGeometryBatchFromSource` and
 * JS-accessible Float32Array/Uint32Array mesh extraction. Volume is computed
 * outside the timed window.
 */

import { readFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  computeProductVolumeM3,
  EXCLUDE_TYPES_UPPER,
  isExcludedType,
  roundTo,
} from './engine-bench-metrics.mjs';
import { concatU32, toSabU32, WasmWorkerPool } from './engine-bench-wasm-pool.mjs';
import { runShardedPrepass, SHARD_MIN_BYTES } from './engine-bench-wasm-sharded.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');

function parseArgs(argv) {
  const out = {
    file: null,
    threads: 1,
    iters: 1,
    warmup: 0,
    volume: false,
    mode: null,
    wasmDir: resolve(REPO_ROOT, 'packages/wasm/pkg'),
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--threads') out.threads = Number(argv[++i]);
    else if (a === '--iters') out.iters = Number(argv[++i]);
    else if (a === '--warmup') out.warmup = Number(argv[++i]);
    else if (a === '--volume') out.volume = true;
    else if (a === '--mode') out.mode = argv[++i];
    else if (a === '--wasm-dir') out.wasmDir = resolve(argv[++i]);
    else if (!a.startsWith('--')) out.file = a;
    else throw new Error(`unknown flag: ${a}`);
  }
  if (!out.file) throw new Error('missing IFC file path');
  if (!Number.isInteger(out.threads) || out.threads < 1) throw new Error('--threads must be >= 1');
  return out;
}

function makePrepassCollector() {
  const state = { meta: null, entityIndex: null, styles: null, columns: null, jobChunks: [] };
  const onEvent = (ev) => {
    if (!ev || !ev.type) return;
    if (ev.type === 'meta') {
      state.meta = {
        unitScale: ev.unitScale ?? 1.0,
        rtcX: ev.rtcOffset?.[0] ?? 0,
        rtcY: ev.rtcOffset?.[1] ?? 0,
        rtcZ: ev.rtcOffset?.[2] ?? 0,
        needsShift: Boolean(ev.needsShift),
        planeAngleToRadians: ev.planeAngleToRadians ?? null,
      };
    } else if (ev.type === 'entity-index') {
      state.entityIndex = { ids: ev.ids, starts: ev.starts, lengths: ev.lengths };
    } else if (ev.type === 'styles') {
      state.styles = {
        voidKeys: ev.voidKeys,
        voidCounts: ev.voidCounts,
        voidValues: ev.voidValues,
        styleIds: ev.styleIds,
        styleColors: ev.styleColors,
        materialElementIds: ev.materialElementIds ?? null,
        materialColorCounts: ev.materialColorCounts ?? null,
        materialColors: ev.materialColors ?? null,
      };
    } else if (ev.type === 'prepass-columns') {
      state.columns = ev;
    } else if (ev.type === 'jobs' && ev.jobs && ev.jobs.length > 0) {
      state.jobChunks.push(ev.jobs);
    }
  };
  return { state, onEvent };
}

function runPrepass(api, bytes) {
  const { state, onEvent } = makePrepassCollector();
  api.buildPrePassStreaming(bytes, onEvent, 1_000_000, EXCLUDE_TYPES_UPPER, true);
  return state;
}

function summarizeCollected(capturedMap, computeVolume) {
  let volumeM3 = null;
  if (computeVolume) {
    let vol = 0;
    for (const list of capturedMap.values()) vol += computeProductVolumeM3(list);
    volumeM3 = roundTo(vol, 6);
  }
  return volumeM3;
}

function tallyMesh(mesh, seen, byType, counts, captured) {
  const { expressId, ifcType, positions, indices, origin } = mesh;
  if (!seen.has(expressId)) {
    seen.add(expressId);
    byType[ifcType] = (byType[ifcType] ?? 0) + 1;
    if (ifcType === 'IfcWall' || ifcType === 'IfcWallStandardCase' || ifcType === 'IfcWallElementedCase') counts.walls += 1;
    if (ifcType === 'IfcSlab' || ifcType === 'IfcSlabElementedCase') counts.slabs += 1;
  }
  counts.vertices += positions.length / 3;
  counts.triangles += indices.length / 3;
  if (captured) {
    let list = captured.get(expressId);
    if (!list) {
      list = [];
      captured.set(expressId, list);
    }
    list.push({ positions, indices, stride: 3, origin });
  }
}

function runLocalBatch(api, bytes, jobs, pre, computeVolume, seen, byType, counts, captured) {
  if (jobs.length === 0 || !pre.meta || !pre.styles) return;
  const m = pre.meta;
  const s = pre.styles;
  const collection = api.processGeometryBatch(
    bytes, jobs, m.unitScale, m.rtcX, m.rtcY, m.rtcZ, m.needsShift,
    s.voidKeys, s.voidCounts, s.voidValues, s.styleIds, s.styleColors,
    m.planeAngleToRadians, s.materialElementIds, s.materialColorCounts, s.materialColors,
  );
  try {
    const len = collection.length;
    for (let i = 0; i < len; i++) {
      const mesh = collection.takeMesh(i);
      if (!mesh) continue;
      try {
        if (mesh.geometryClass === 2) continue;
        const ifcType = mesh.ifcType || 'Unknown';
        if (isExcludedType(ifcType)) continue;
        const positions = mesh.positions;
        const indices = mesh.indices;
        if (positions.length === 0 || indices.length < 3) continue;
        const origin = computeVolume ? mesh.origin : null;
        tallyMesh({ expressId: mesh.expressId, ifcType, positions, indices, origin }, seen, byType, counts, captured);
      } finally {
        mesh.free();
      }
    }
  } finally {
    collection.free();
  }
}

function measureSingleThread(api, bytes, computeVolume) {
  const seen = new Set();
  const byType = {};
  const counts = { vertices: 0, triangles: 0, walls: 0, slabs: 0 };
  const captured = computeVolume ? new Map() : null;

  const t0 = performance.now();
  let pre;
  try {
    pre = runPrepass(api, bytes);
    if (pre.columns) {
      const c = pre.columns;
      api.setReferencedRepmaps(c.referencedRepmaps);
      api.setInstantiatedTypeIds(c.instantiatedTypeIds);
      api.setMaterialLayerIndex(
        c.mliElementIds, c.mliAxis, c.mliLayerCounts,
        c.mliDirectionSense, c.mliOffset, c.mliLayerMaterialIds, c.mliLayerThicknesses,
      );
    }
  } catch (err) {
    api.clearPrePassCache();
    throw err;
  }
  const tParseMs = performance.now() - t0;

  const tg0 = performance.now();
  try {
    const jobs = concatU32(pre.jobChunks);
    runLocalBatch(api, bytes, jobs, pre, computeVolume, seen, byType, counts, captured);
  } finally {
    api.clearPrePassCache();
  }
  const tGeomMs = performance.now() - tg0;
  const volumeM3 = summarizeCollected(captured, computeVolume);

  return {
    tParseMs,
    tQueryMs: 0,
    tGeomMs,
    tTotalMs: tParseMs + tGeomMs,
    products: seen.size,
    productIds: computeVolume ? [...seen].sort((a, b) => a - b) : null,
    vertices: counts.vertices,
    triangles: counts.triangles,
    volumeM3,
    walls: counts.walls,
    slabs: counts.slabs,
    byType,
  };
}

async function measureMultiThread(api, pool, bytes, computeVolume) {
  const seen = new Set();
  const byType = {};
  const counts = { vertices: 0, triangles: 0, walls: 0, slabs: 0 };
  const captured = computeVolume ? new Map() : null;

  const t0 = performance.now();
  let pre = null;
  let jobsAll;
  let totalJobs;
  let runLocal = false;
  if (bytes.byteLength >= SHARD_MIN_BYTES && pool.threads >= 2) {
    pre = await runShardedPrepass(api, pool, bytes, EXCLUDE_TYPES_UPPER, makePrepassCollector);
  }
  if (pre) {
    jobsAll = concatU32(pre.jobChunks);
    totalJobs = jobsAll.length / 3;
  } else {
    try {
      pre = runPrepass(api, bytes);
      jobsAll = concatU32(pre.jobChunks);
      totalJobs = jobsAll.length / 3;
      // Match the native small-file serial threshold: avoid SAB copies and worker
      // IPC setup overhead when there is only 1 job or a tiny few-job model.
      runLocal = totalJobs <= 1 || (totalJobs <= 8 && bytes.byteLength < 64 * 1024);
      if (!runLocal) {
        api.clearPrePassCache();
      } else if (pre.columns) {
        const c = pre.columns;
        api.setReferencedRepmaps(c.referencedRepmaps);
        api.setInstantiatedTypeIds(c.instantiatedTypeIds);
        api.setMaterialLayerIndex(
          c.mliElementIds, c.mliAxis, c.mliLayerCounts,
          c.mliDirectionSense, c.mliOffset, c.mliLayerMaterialIds, c.mliLayerThicknesses,
        );
      }
    } catch (err) {
      api.clearPrePassCache();
      throw err;
    }
  }
  const tParseMs = performance.now() - t0;

  const tg0 = performance.now();
  if (runLocal) {
    try {
      runLocalBatch(api, bytes, jobsAll, pre, computeVolume, seen, byType, counts, captured);
    } finally {
      api.clearPrePassCache();
    }
  } else if (totalJobs > 0 && pre.meta && pre.styles && (pre.workersPrepared || pre.entityIndex)) {
    const activeCount = Math.min(pool.threads, totalJobs);
    const activeWorkers = pool.workers.slice(0, activeCount);
    if (pre.workersPrepared) {
      const metaMsg = { type: 'set-meta', meta: pre.meta, styles: pre.styles, columns: pre.columns };
      await Promise.all(activeWorkers.map((w) => pool.callWorker(w, metaMsg)));
    } else {
      const sourceSab = new SharedArrayBuffer(bytes.byteLength);
      new Uint8Array(sourceSab).set(bytes);
      const setupMsg = {
        type: 'setup',
        sourceSab,
        sourceByteLength: bytes.byteLength,
        indexIdsSab: toSabU32(pre.entityIndex.ids),
        indexStartsSab: toSabU32(pre.entityIndex.starts),
        indexLengthsSab: toSabU32(pre.entityIndex.lengths),
        indexLen: pre.entityIndex.ids.length,
        meta: pre.meta,
        styles: pre.styles,
        columns: pre.columns,
      };
      await Promise.all(activeWorkers.map((w) => pool.callWorker(w, setupMsg)));
    }

    const chunkJobs = Math.max(8, Math.min(256, Math.ceil(totalJobs / (activeCount * 8))));
    let cursor = 0;
    const workerLoops = activeWorkers.map(async (w) => {
      while (cursor < totalJobs) {
        const start = cursor;
        const end = Math.min(totalJobs, start + chunkJobs);
        cursor = end;
        const slice = jobsAll.slice(start * 3, end * 3);
        const res = await pool.callWorker(w, { type: 'batch', jobs: slice, needOrigin: computeVolume }, [slice.buffer]);
        for (const mesh of res.meshes) {
          tallyMesh(mesh, seen, byType, counts, captured);
        }
      }
      await pool.callWorker(w, { type: 'clear' });
    });
    await Promise.all(workerLoops);
    if (pre.workersPrepared && activeCount < pool.workers.length) {
      await Promise.all(pool.workers.slice(activeCount).map((w) => pool.callWorker(w, { type: 'clear' })));
    }
  } else if (pre.workersPrepared) {
    await Promise.all(pool.workers.map((w) => pool.callWorker(w, { type: 'clear' })));
  }
  const tGeomMs = performance.now() - tg0;
  const volumeM3 = summarizeCollected(captured, computeVolume);

  return {
    tParseMs,
    tQueryMs: 0,
    tGeomMs,
    tTotalMs: tParseMs + tGeomMs,
    products: seen.size,
    productIds: computeVolume ? [...seen].sort((a, b) => a - b) : null,
    vertices: counts.vertices,
    triangles: counts.triangles,
    volumeM3,
    walls: counts.walls,
    slabs: counts.slabs,
    byType,
  };
}

async function main() {
  const cli = parseArgs(process.argv.slice(2));
  const wasmJsPath = resolve(cli.wasmDir, 'ifc-lite.js');
  const wasmBinPath = resolve(cli.wasmDir, 'ifc-lite_bg.wasm');
  const wasmBytes = await readFile(wasmBinPath);
  const wasmModule = await WebAssembly.compile(wasmBytes);
  const wasmMod = await import(pathToFileURL(wasmJsPath).href);
  await wasmMod.default({ module_or_path: wasmModule });
  const version = typeof wasmMod.version === 'function' ? wasmMod.version() : 'unknown';

  const api = new wasmMod.IfcAPI();
  const pool = cli.threads > 1 ? new WasmWorkerPool(cli.threads, wasmJsPath, wasmModule) : null;
  if (pool) await pool.init();

  const origLog = console.log;
  const origWarn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  try {
    const buf = await readFile(cli.file);
    const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    const fileName = basename(cli.file);
    const engine = cli.threads === 1 ? 'ifclite_wasm_st' : `ifclite_wasm_mt_${cli.threads}t`;

    for (let w = 0; w < cli.warmup; w++) {
      if (pool) await measureMultiThread(api, pool, bytes, false);
      else measureSingleThread(api, bytes, false);
    }

    const rows = [];
    for (let iter = 0; iter < cli.iters; iter++) {
      const calcVol = cli.volume && iter === cli.iters - 1;
      const r = pool
        ? await measureMultiThread(api, pool, bytes, calcVol)
        : measureSingleThread(api, bytes, calcVol);
      rows.push({
        engine,
        version,
        threads: cli.threads,
        file: fileName,
        sizeBytes: bytes.byteLength,
        mode: cli.mode ?? (cli.warmup === 0 && iter === 0 ? 'cold' : 'warm'),
        iter,
        ...r,
      });
    }
    process.stdout.write(`${JSON.stringify(rows)}\n`);
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    api.free();
    if (pool) await pool.terminate();
  }
}

main().catch((err) => {
  process.stderr.write(`engine-bench-ifclite-wasm: ${err?.stack || err}\n`);
  process.exit(1);
});
