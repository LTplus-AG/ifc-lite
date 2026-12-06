#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Master interleaved cross-engine benchmark orchestrator:
 * compares ifc-lite (native 1t/Nt, WASM ST, WASM MT) against web-ifc and
 * IfcOpenShell (1t and Nt, hybrid-manifold-cgal-simple-opencascade) across a
 * directory or list of IFC models.
 *
 * Runs engines interleaved (rotated order per round) for both cold (fresh
 * subprocess per sample) and warm (1 warmup + K timed iterations) modes,
 * computes medians, records host load, verifies element/triangle/volume
 * completeness against the reference engine, and ranks files worst-ratio-first.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { cpus, homedir, loadavg } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  geoMean,
  interleavedOrder,
  roundTo,
} from './engine-bench-metrics.mjs';
import {
  aggregateEngine,
  computeFileRatios,
  printSummaryTable,
} from './engine-bench-summary.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');

function parseArgs(argv) {
  const out = {
    modelsDir: resolve(REPO_ROOT, 'tests/models'),
    files: [],
    filter: null,
    outPath: null,
    threads: 8,
    coldRounds: 1,
    warmIters: 3,
    timeoutSec: 300,
    engines: ['ifclite_native_mt', 'ifclite_native_1t', 'ifclite_wasm_mt', 'ifclite_wasm_st', 'webifc', 'ifcopenshell_mt', 'ifcopenshell_1t'],
    venvDir: process.env.ENGINE_BENCH_VENV || join(homedir(), 'delusion09-venv'),
    webifcDir: process.env.ENGINE_BENCH_WEBIFC_DIR || join(homedir(), 'delusion09-webifc'),
    nativeBin: resolve(REPO_ROOT, 'target/release/examples/engine_bench'),
    wasmDir: resolve(REPO_ROOT, 'packages/wasm/pkg'),
    kernel: 'hybrid-manifold-cgal-simple-opencascade',
    fallbackKernels: ['hybrid-cgal-simple-opencascade', 'opencascade'],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--models-dir') out.modelsDir = resolve(argv[++i]);
    else if (a === '--filter') out.filter = new RegExp(argv[++i], 'i');
    else if (a === '--out') out.outPath = resolve(argv[++i]);
    else if (a === '--threads') out.threads = Number(argv[++i]);
    else if (a === '--cold-rounds') out.coldRounds = Number(argv[++i]);
    else if (a === '--warm-iters') out.warmIters = Number(argv[++i]);
    else if (a === '--timeout-sec') out.timeoutSec = Number(argv[++i]);
    else if (a === '--engines') out.engines = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--venv') out.venvDir = resolve(argv[++i]);
    else if (a === '--webifc-dir') out.webifcDir = resolve(argv[++i]);
    else if (a === '--native-bin') out.nativeBin = resolve(argv[++i]);
    else if (a === '--wasm-dir') out.wasmDir = resolve(argv[++i]);
    else if (a === '--kernel') out.kernel = argv[++i];
    else if (!a.startsWith('--')) out.files.push(resolve(argv[i]));
    else throw new Error(`unknown flag: ${a}`);
  }
  return out;
}

function discoverModels(modelsDir, filter) {
  const found = [];
  const seen = new Set();
  function walk(dir, depth) {
    if (depth > 4) return;
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, ent.name);
      if (ent.isDirectory() || ent.isSymbolicLink()) {
        let st;
        try { st = statSync(full); } catch { continue; }
        if (st.isDirectory()) {
          const real = execFileSync('readlink', ['-f', full], { encoding: 'utf8' }).trim();
          if (seen.has(real)) continue;
          seen.add(real);
          walk(full, depth + 1);
          continue;
        }
      }
      if (/\.ifc$/i.test(ent.name)) {
        const rel = relative(modelsDir, full);
        if (filter && !filter.test(rel)) continue;
        const st = statSync(full);
        found.push({ path: full, rel, name: ent.name, sizeBytes: st.size });
      }
    }
  }
  walk(modelsDir, 0);
  found.sort((a, b) => a.sizeBytes - b.sizeBytes || a.rel.localeCompare(b.rel));
  return found;
}

function buildCommand(engine, filePath, opts, { iters, warmup, volume, mode, kernelOverride }) {
  const volFlag = volume ? ['--volume'] : [];
  const kernel = kernelOverride ?? opts.kernel;
  if (engine === 'ifclite_native_mt') {
    return [opts.nativeBin, [filePath, '--threads', String(opts.threads), '--iters', String(iters), '--warmup', String(warmup), '--mode', mode, ...volFlag]];
  }
  if (engine === 'ifclite_native_1t') {
    return [opts.nativeBin, [filePath, '--threads', '1', '--iters', String(iters), '--warmup', String(warmup), '--mode', mode, ...volFlag]];
  }
  if (engine === 'ifclite_wasm_mt') {
    return [process.execPath, [resolve(__dirname, 'engine-bench-ifclite-wasm.mjs'), filePath, '--threads', String(opts.threads), '--wasm-dir', opts.wasmDir, '--iters', String(iters), '--warmup', String(warmup), '--mode', mode, ...volFlag]];
  }
  if (engine === 'ifclite_wasm_st') {
    return [process.execPath, [resolve(__dirname, 'engine-bench-ifclite-wasm.mjs'), filePath, '--threads', '1', '--wasm-dir', opts.wasmDir, '--iters', String(iters), '--warmup', String(warmup), '--mode', mode, ...volFlag]];
  }
  if (engine === 'webifc') {
    return [process.execPath, [resolve(__dirname, 'engine-bench-webifc.mjs'), filePath, '--webifc-dir', opts.webifcDir, '--iters', String(iters), '--warmup', String(warmup), '--mode', mode, ...volFlag]];
  }
  if (engine === 'ifcopenshell_mt') {
    return [join(opts.venvDir, 'bin/python'), [resolve(__dirname, 'engine-bench-ifcopenshell.py'), filePath, '--threads', String(opts.threads), '--kernel', kernel, '--iters', String(iters), '--warmup', String(warmup), '--mode', mode, ...volFlag]];
  }
  if (engine === 'ifcopenshell_1t') {
    return [join(opts.venvDir, 'bin/python'), [resolve(__dirname, 'engine-bench-ifcopenshell.py'), filePath, '--threads', '1', '--kernel', kernel, '--iters', String(iters), '--warmup', String(warmup), '--mode', mode, ...volFlag]];
  }
  throw new Error(`unknown engine: ${engine}`);
}

function runEngineSample(engine, filePath, opts, sampleOpts, timeoutMs, activeKernels) {
  const isIos = engine.startsWith('ifcopenshell_');
  const candidates = isIos
    ? (activeKernels[engine] ? [activeKernels[engine]] : [opts.kernel, ...opts.fallbackKernels])
    : [null];
  let lastErr = null;
  for (const k of candidates) {
    const [bin, args] = buildCommand(engine, filePath, opts, { ...sampleOpts, kernelOverride: k ?? undefined });
    const out = runSubprocess(bin, args, timeoutMs);
    if (out.ok) {
      if (isIos && k) activeKernels[engine] = k;
      return out;
    }
    lastErr = out.error;
    if (!isIos) break;
  }
  return { ok: false, error: lastErr || 'failed' };
}

function runSubprocess(bin, args, timeoutMs) {
  const res = spawnSync(bin, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (res.error) return { ok: false, error: res.error.message };
  if (res.status !== 0) {
    const tail = (res.stderr || res.stdout || '').trim().split('\n').slice(-4).join(' | ');
    return { ok: false, error: `exit ${res.status}: ${tail}` };
  }
  const lines = res.stdout.trim().split('\n').filter(Boolean);
  let jsonLine = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].trimStart().startsWith('[')) {
      jsonLine = lines[i];
      break;
    }
  }
  if (!jsonLine) {
    return { ok: false, error: `no JSON array in stdout (last line: ${(lines[lines.length - 1] ?? '').slice(0, 80)})` };
  }
  try {
    const rows = JSON.parse(jsonLine);
    return { ok: true, rows };
  } catch (err) {
    return { ok: false, error: `invalid JSON: ${err.message}` };
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const files = opts.files.length > 0
    ? opts.files.map((p) => ({ path: p, rel: basename(p), name: basename(p), sizeBytes: statSync(p).size }))
    : discoverModels(opts.modelsDir, opts.filter);

  if (files.length === 0) {
    process.stderr.write('engine-bench: no IFC files matched\n');
    process.exit(1);
  }

  let gitCommit = 'unknown';
  try { gitCommit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).trim(); } catch { /* ignore outside git */ }

  const meta = {
    startedAt: new Date().toISOString(),
    gitCommit,
    threads: opts.threads,
    cpuCount: cpus().length,
    loadAvgStart: loadavg().map((v) => roundTo(v, 2)),
    coldRounds: opts.coldRounds,
    warmIters: opts.warmIters,
    engines: opts.engines,
    kernel: opts.kernel,
    excludeTypes: ['IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcSpace', 'IfcBuilding', 'IfcBuildingStorey'],
    fileCount: files.length,
  };

  const results = [];
  const timeoutMs = opts.timeoutSec * 1000;

  for (let fi = 0; fi < files.length; fi++) {
    const f = files[fi];
    const mb = (f.sizeBytes / 1048576).toFixed(2);
    const load = loadavg()[0].toFixed(1);
    process.stderr.write(`[${fi + 1}/${files.length}] ${f.rel} (${mb} MB, load=${load})\n`);

    const perEngineSamples = Object.fromEntries(opts.engines.map((e) => [e, []]));
    const perEngineErrors = Object.fromEntries(opts.engines.map((e) => [e, null]));
    const activeKernels = {};
    const failedEngines = new Set();

    // Cold rounds (interleaved across engines, fresh subprocess per sample)
    for (let r = 0; r < opts.coldRounds; r++) {
      const order = interleavedOrder(opts.engines, fi + r);
      for (const eng of order) {
        if (failedEngines.has(eng)) continue;
        const needVol = opts.warmIters === 0 && r === opts.coldRounds - 1;
        const out = runEngineSample(eng, f.path, opts, { iters: 1, warmup: 0, volume: needVol, mode: 'cold' }, timeoutMs, activeKernels);
        if (!out.ok) {
          perEngineErrors[eng] = out.error;
          failedEngines.add(eng);
          process.stderr.write(`  [cold r${r}] ${eng}: FAIL (${out.error.slice(0, 120)})\n`);
        } else {
          perEngineSamples[eng].push(...out.rows);
        }
      }
    }

    // Warm rounds (1 warmup + warmIters timed per process, interleaved across engines)
    if (opts.warmIters > 0) {
      const order = interleavedOrder(opts.engines, fi + opts.coldRounds);
      for (const eng of order) {
        if (failedEngines.has(eng)) continue;
        const out = runEngineSample(eng, f.path, opts, { iters: opts.warmIters, warmup: 1, volume: true, mode: 'warm' }, timeoutMs, activeKernels);
        if (!out.ok) {
          perEngineErrors[eng] = out.error;
          failedEngines.add(eng);
          process.stderr.write(`  [warm] ${eng}: FAIL (${out.error.slice(0, 120)})\n`);
        } else {
          perEngineSamples[eng].push(...out.rows);
        }
      }
    }

    const enginesMap = {};
    for (const eng of opts.engines) {
      enginesMap[eng] = aggregateEngine(perEngineSamples[eng], perEngineErrors[eng]);
    }
    const summary = computeFileRatios(enginesMap);
    const row = {
      rel: f.rel,
      name: f.name,
      sizeBytes: f.sizeBytes,
      loadAvg: loadavg().map((v) => roundTo(v, 2)),
      engines: enginesMap,
      summary,
    };
    results.push(row);

    const nmt = summary.speedupsWarm.ifclite_native_mt ?? summary.speedupsCold.ifclite_native_mt;
    const wmt = summary.speedupsWarm.ifclite_wasm_mt ?? summary.speedupsCold.ifclite_wasm_mt;
    const wst = summary.speedupsWarm.ifclite_wasm_st ?? summary.speedupsCold.ifclite_wasm_st;
    process.stderr.write(
      `  -> ratios vs best(${summary.bestCompetitorWarm?.engine ?? 'n/a'}): `
      + `natMT=${nmt ?? 'n/a'}x wasmMT=${wmt ?? 'n/a'}x wasmST=${wst ?? 'n/a'}x `
      + `cov=${summary.coverage.ifclite_native_mt?.counts ? 'OK' : summary.coverage.ifclite_native_mt?.reason ?? 'n/a'}\n`,
    );

    if (opts.outPath) {
      writeFileSync(opts.outPath, JSON.stringify({ meta: { ...meta, finishedAt: new Date().toISOString(), loadAvgEnd: loadavg().map((v) => roundTo(v, 2)) }, results }, null, 2));
    }
  }

  const natRatios = results.filter((r) => r.summary.coverage.ifclite_native_mt?.counts).map((r) => r.summary.speedupsWarm.ifclite_native_mt ?? r.summary.speedupsCold.ifclite_native_mt).filter(Boolean);
  const wmtRatios = results.filter((r) => r.summary.coverage.ifclite_wasm_mt?.counts).map((r) => r.summary.speedupsWarm.ifclite_wasm_mt ?? r.summary.speedupsCold.ifclite_wasm_mt).filter(Boolean);
  const wstRatios = results.filter((r) => r.summary.coverage.ifclite_wasm_st?.counts).map((r) => r.summary.speedupsWarm.ifclite_wasm_st ?? r.summary.speedupsCold.ifclite_wasm_st).filter(Boolean);

  const report = {
    meta: {
      ...meta,
      finishedAt: new Date().toISOString(),
      loadAvgEnd: loadavg().map((v) => roundTo(v, 2)),
      geoMeanSpeedupVsBest: {
        ifclite_native_mt: roundTo(geoMean(natRatios), 3),
        ifclite_wasm_mt: roundTo(geoMean(wmtRatios), 3),
        ifclite_wasm_st: roundTo(geoMean(wstRatios), 3),
      },
    },
    results,
  };

  const primaryEngine = opts.engines.includes('ifclite_native_mt')
    ? 'ifclite_native_mt'
    : (opts.engines.find((e) => e.startsWith('ifclite_')) ?? 'ifclite_native_mt');
  printSummaryTable(results, primaryEngine);
  if (opts.outPath) {
    writeFileSync(opts.outPath, JSON.stringify(report, null, 2));
    process.stderr.write(`\nWrote JSON report to ${opts.outPath}\n`);
  } else {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  }
}

if (existsSync(fileURLToPath(import.meta.url)) && process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
