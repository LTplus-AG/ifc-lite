#!/usr/bin/env -S npx tsx
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * First-geometry benchmark harness covering three scenarios separately:
 *   (a) cold-fzk:     fresh browser process + empty caches -> AC20-FZK-Haus.ifc
 *   (b) warm-fzk:     second model in the same session (after Snowdon settles) -> AC20-FZK-Haus.ifc
 *   (c) cold-snowdon: fresh browser process + empty caches -> 01_Snowdon_Towers_Sample_Structural(1).ifc
 *       cold-holter:  fresh browser process + empty caches -> ISSUE_053_20181220Holter_Tower_10.ifc
 *
 * Uses the existing `ViewerBenchmarkPage`, `load-trace` span tree, and
 * `COUNT_FRAMES` WebGPU present observer. Runs interleaved rounds and reports
 * medians with a full click-to-first-pixel phase breakdown.
 *
 * Usage:
 *   npx tsx scripts/perf/first-geometry-bench.mts --dist-branch apps/viewer/dist \
 *     [--dist-base /path/to/base-dist] [--iters 3] [--port 5406] \
 *     [--models-dir /linux/path/to/models] [--scenarios cold-fzk,warm-fzk,cold-snowdon,cold-holter]
 */

import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { appendFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { loadavg, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStaticServer } from './browser-static-server.js';
import { closeBrowserWithTimeout, closeContextWithTimeout, raceWithTimeout } from './browser-cold-teardown.js';
import { COUNT_FRAMES, readOutputFingerprint } from './viewer-load-probe.mjs';
import { extractFirstGeometryBreakdown, formatBreakdownMarkdown, summarizeSamples } from './first-geometry-breakdown.mjs';
import { armPickObserver, PAGE_OBSERVERS_INIT, parseBatchCounts, readPageExtras } from './first-geometry-observers.mts';
import { ViewerBenchmarkPage } from '../../tests/benchmark/viewer-benchmark-page.ts';
import { readGpuHealth } from '../../tests/benchmark/gpu-health.ts';
import { metricsFromLoadTrace } from '../../tests/benchmark/load-trace-metrics.ts';
import { waitForMetadataRenderReadiness, probeMetadataRenderTrace } from '../../tests/benchmark/metadata-render-readiness.ts';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const ROOT = resolve(__dirname, '../..');

const SWIFTSHADER_ARGS = [
  '--enable-gpu',
  '--enable-webgpu',
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--disable-vulkan-surface',
  '--ignore-gpu-blocklist',
];

const argv = process.argv.slice(2);
const flag = (name: string): string | null => {
  const i = argv.indexOf(name);
  return i !== -1 ? (argv[i + 1] ?? null) : null;
};

const ITERS = Number(flag('--iters') ?? '3');
const PORT = Number(flag('--port') ?? process.env.PLAYWRIGHT_PORT ?? '5406');
const DIST_BRANCH = resolve(ROOT, flag('--dist-branch') ?? 'apps/viewer/dist');
const DIST_BASE_ARG = flag('--dist-base');
const DIST_BASE = DIST_BASE_ARG ? resolve(ROOT, DIST_BASE_ARG) : null;
const BASE_LABEL = flag('--base-label') ?? 'base';
const BRANCH_LABEL = flag('--branch-label') ?? 'branch';
const MODELS_DIR = flag('--models-dir');
const TIMEOUT_MS = Number(flag('--timeout-ms') ?? '240000');
const CLOSE_TIMEOUT_MS = Number(flag('--close-timeout-ms') ?? '30000');
const GEOM_WORKERS = Number(flag('--geom-workers') ?? process.env.VIEWER_BENCHMARK_GEOM_WORKERS ?? '4');
const EXTRA_QUERY = flag('--query') ?? '';
const RESULTS_DIR = resolve(
  ROOT,
  flag('--results-dir') ?? join(tmpdir(), `ifc-lite-first-geom-${Date.now()}-${process.pid}`),
);
const SCENARIO_LIST = (flag('--scenarios') ?? 'cold-fzk,warm-fzk,cold-snowdon,cold-holter')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

function resolveModel(name: string, repoSubdir: string): string {
  if (MODELS_DIR) {
    const local = resolve(MODELS_DIR, name);
    if (existsSync(local)) return local;
  }
  const repoPath = join(ROOT, 'tests/models', repoSubdir, name);
  if (!existsSync(repoPath)) {
    throw new Error(`Model not found: ${name} (checked ${MODELS_DIR ?? 'no --models-dir'} and ${repoPath})`);
  }
  return repoPath;
}

const FZK_PATH = resolveModel('AC20-FZK-Haus.ifc', 'ara3d');
const SNOWDON_PATH = resolveModel('01_Snowdon_Towers_Sample_Structural(1).ifc', 'various');
const HOLTER_PATH = resolveModel('ISSUE_053_20181220Holter_Tower_10.ifc', 'ara3d');

interface ScenarioSpec {
  id: string;
  targetPath: string;
  warmupPath?: string;
  /** Reload page in same context after warmup cache write finishes, then reopen `targetPath`. */
  reloadAfterCacheWrite?: boolean;
}

const SCENARIO_MAP: Record<string, ScenarioSpec> = {
  'cold-fzk': { id: 'cold-fzk', targetPath: FZK_PATH },
  'warm-fzk': { id: 'warm-fzk', warmupPath: SNOWDON_PATH, targetPath: FZK_PATH },
  'cold-snowdon': { id: 'cold-snowdon', targetPath: SNOWDON_PATH },
  'cold-holter': { id: 'cold-holter', targetPath: HOLTER_PATH },
  'cached-holter': { id: 'cached-holter', warmupPath: HOLTER_PATH, targetPath: HOLTER_PATH, reloadAfterCacheWrite: true },
};

for (const id of SCENARIO_LIST) {
  if (!SCENARIO_MAP[id]) throw new Error(`Unknown scenario "${id}" (valid: ${Object.keys(SCENARIO_MAP).join(', ')})`);
}
if (!existsSync(DIST_BRANCH)) throw new Error(`--dist-branch not found: ${DIST_BRANCH}`);
if (DIST_BASE && !existsSync(DIST_BASE)) throw new Error(`--dist-base not found: ${DIST_BASE}`);
mkdirSync(RESULTS_DIR, { recursive: true });

async function runLoadOnPage(page: Page, bp: ViewerBenchmarkPage, filePath: string, timeoutMs: number) {
  const logStartIdx = bp.getConsoleLogs().length;
  const prevLoads = await armPickObserver(page);
  const input = page.locator('#file-input-open');
  await input.waitFor({ state: 'attached', timeout: 30_000 });
  await input.setInputFiles(filePath);

  await page.waitForFunction(
    (n: number) => {
      const api = (globalThis as unknown as { __IFC_LITE_LOAD_TRACE__?: { loads?: () => unknown[] } }).__IFC_LITE_LOAD_TRACE__;
      return (api?.loads?.().length ?? 0) > n;
    },
    prevLoads,
    { timeout: 60_000, polling: 25 },
  );

  await waitForMetadataRenderReadiness({
    trace: () => probeMetadataRenderTrace(page),
    logs: () => bp.getConsoleLogs().slice(logStartIdx),
    canvasReady: async () => page.evaluate(() => {
      const c = document.querySelector('canvas');
      return !!c && c.width > 0 && c.height > 0;
    }),
    now: () => Date.now(),
    pause: () => page.waitForTimeout(50),
    timeoutMs,
    completionMode: 'metadata-render',
  });

  // Give one animation frame so post-finalize present timestamp lands.
  await page.waitForTimeout(100);
  await bp.refreshLoadTrace();
  const trace = bp.getLoadTrace();
  if (!trace) throw new Error('Missing load trace after completion');
  const extras = await readPageExtras(page);
  const counts = parseBatchCounts(bp.getConsoleLogs().slice(logStartIdx));
  const canonicalMetrics = metricsFromLoadTrace(trace);
  const breakdown = extractFirstGeometryBreakdown(trace, { ...extras, ...counts, canonicalMetrics });
  const fp = await readOutputFingerprint(page);
  const outputIdentity = fp.map((m: { identity: string }) => m.identity).join('; ');
  return { breakdown, trace, extras, outputIdentity, logs: bp.getConsoleLogs().slice(logStartIdx) };
}

async function runScenarioSample(origin: string, spec: ScenarioSpec) {
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let page: Page | undefined;
  const hostLoadStart = loadavg().map((n) => Math.round(n * 100) / 100);
  try {
    const launchEnv = (process.env.TMPDIR?.length ?? 0) > 40 ? { ...process.env, TMPDIR: '/tmp' } : undefined;
    browser = await chromium.launch({ headless: true, channel: 'chrome', args: SWIFTSHADER_ARGS, env: launchEnv });
    context = await raceWithTimeout(browser.newContext({ viewport: { width: 1280, height: 800 } }), CLOSE_TIMEOUT_MS, 'newContext');
    page = await raceWithTimeout(context.newPage(), CLOSE_TIMEOUT_MS, 'newPage');
    await page.addInitScript(COUNT_FRAMES);
    await page.addInitScript(PAGE_OBSERVERS_INIT);
    const bp = new ViewerBenchmarkPage(page, origin);
    const extra = EXTRA_QUERY ? `&${EXTRA_QUERY.replace(/^\?/, '')}` : '';
    await bp.setup({ query: `?perfTrace=1&geomWorkers=${GEOM_WORKERS}${extra}` });
    const isolation = await page.evaluate(() => ({
      crossOriginIsolated: globalThis.crossOriginIsolated,
      sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    }));
    if (!isolation.crossOriginIsolated || !isolation.sharedArrayBuffer) {
      throw new Error('Viewer is not cross-origin isolated');
    }

    if (spec.warmupPath) {
      const warmSizeMB = statSync(spec.warmupPath).size / (1024 * 1024);
      const warmTimeoutMs = Math.max(TIMEOUT_MS, warmSizeMB > 100 ? 360_000 : TIMEOUT_MS);
      await runLoadOnPage(page, bp, spec.warmupPath, warmTimeoutMs);
      await bp.settleLoadCounters({ pollMs: 150, quietPolls: 3, maxMs: 10_000 });
      if (spec.reloadAfterCacheWrite) {
        // Wait for background cache write to complete before reloading the page.
        const deadline = Date.now() + 60_000;
        while (Date.now() < deadline) {
          if (bp.getConsoleLogs().some((l) => /\[useIfcCache\].*(?:Cached|Saved|cache write complete|wrote)/i.test(l))) break;
          await page.waitForTimeout(200);
        }
        await page.waitForTimeout(300);
        await bp.setup({ query: `?perfTrace=1&geomWorkers=${GEOM_WORKERS}${extra}` });
      } else {
        await page.waitForTimeout(250);
      }
    }

    const sizeMB = statSync(spec.targetPath).size / (1024 * 1024);
    const timeoutMs = Math.max(TIMEOUT_MS, sizeMB > 100 ? 360_000 : TIMEOUT_MS);
    const result = await runLoadOnPage(page, bp, spec.targetPath, timeoutMs);
    const gpuHealth = await raceWithTimeout(readGpuHealth(page, result.logs), CLOSE_TIMEOUT_MS, 'gpuHealth');
    if (gpuHealth.contaminated) {
      throw new Error(`GPU contaminated: ${gpuHealth.reasons.join('; ')}`);
    }
    return {
      ok: true,
      hostLoadStart,
      hostLoadEnd: loadavg().map((n) => Math.round(n * 100) / 100),
      gpuHealth,
      outputIdentity: result.outputIdentity,
      breakdown: result.breakdown,
      traceSpansCount: result.trace.spans.length,
      trace: result.trace,
      extras: result.extras,
      logs: result.logs,
    };
  } finally {
    await closeContextWithTimeout(context, CLOSE_TIMEOUT_MS);
    await closeBrowserWithTimeout(browser, CLOSE_TIMEOUT_MS);
  }
}

let currentRoot = DIST_BRANCH;
const server = await startStaticServer({ port: PORT, host: '127.0.0.1', root: () => currentRoot });
const origin = `http://127.0.0.1:${PORT}`;
const jsonlPath = join(RESULTS_DIR, 'runs.jsonl');
const records: Array<Record<string, unknown>> = [];

const sides: Array<{ label: string; root: string }> = DIST_BASE
  ? [{ label: BASE_LABEL, root: DIST_BASE }, { label: BRANCH_LABEL, root: DIST_BRANCH }]
  : [{ label: BRANCH_LABEL, root: DIST_BRANCH }];

console.log(`first-geometry-bench: serving on ${origin}, scenarios=${SCENARIO_LIST.join(',')}, iters=${ITERS}, geomWorkers=${GEOM_WORKERS}`);
console.log(`first-geometry-bench: results -> ${RESULTS_DIR}`);

try {
  for (let round = 1; round <= ITERS; round++) {
    // Flip A/B order on even rounds to cancel host-load drift.
    const order = sides.length === 2 && round % 2 === 0 ? [sides[1], sides[0]] : sides;
    for (const scenarioId of SCENARIO_LIST) {
      const spec = SCENARIO_MAP[scenarioId];
      for (const side of order) {
        currentRoot = side.root;
        const tag = `[r${round}/${ITERS}] ${side.label} ${scenarioId}`;
        try {
          const { trace, extras, logs, ...sample } = await runScenarioSample(origin, spec);
          const rec = { round, side: side.label, scenario: scenarioId, ...sample };
          records.push(rec);
          appendFileSync(jsonlPath, JSON.stringify(rec) + '\n');
          if (round === 1) {
            writeFileSync(join(RESULTS_DIR, `${side.label}-${scenarioId}-r1.trace.json`), JSON.stringify(trace, null, 2));
            writeFileSync(join(RESULTS_DIR, `${side.label}-${scenarioId}-r1.extras.json`), JSON.stringify(extras, null, 2));
            writeFileSync(join(RESULTS_DIR, `${side.label}-${scenarioId}-r1.console.log`), logs.join('\n') + '\n');
          }
          const b = sample.breakdown;
          console.log(
            `${tag}: firstVis=${b.firstVisibleGeometryMs}ms firstPres=${b.firstPresentedFrameMs}ms ` +
            `firstBatch=${b.firstBatchAtMs}ms stream=${b.streamCompleteMs}ms meta=${b.metadataCompleteMs}ms ` +
            `meshes=${b.totalMeshes} (load=${sample.hostLoadStart[0]})`,
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const rec = { round, side: side.label, scenario: scenarioId, ok: false, error: message };
          records.push(rec);
          appendFileSync(jsonlPath, JSON.stringify(rec) + '\n');
          console.error(`${tag}: FAILED: ${message}`);
        }
      }
    }
  }
} finally {
  server.close();
}

const summary = summarizeSamples(records, { baseLabel: BASE_LABEL, branchLabel: BRANCH_LABEL });
const markdown = formatBreakdownMarkdown(summary);
writeFileSync(join(RESULTS_DIR, 'summary.json'), JSON.stringify(summary, null, 2) + '\n');
writeFileSync(join(RESULTS_DIR, 'summary.md'), markdown);
console.log('\n' + markdown);
if (records.some((r) => !r.ok)) process.exitCode = 1;
