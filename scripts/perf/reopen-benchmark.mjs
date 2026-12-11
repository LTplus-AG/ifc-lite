/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Re-open benchmark: open model -> reload page -> open same model.
 * Measures from the file-input change event to fully interactive
 * (first frame + hierarchy & property query + real canvas pick),
 * plus cold-open interactive time, off-path cache write tail,
 * per-phase span breakdown, and cold-vs-reopen correctness parity.
 */

import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { createRequire } from 'node:module';
import { isMainEntry } from '../lib/is-main-entry.mjs';
import {
  INIT_FRAME_HOOK,
  armObserver,
  captureCanvasPng,
  collectCorrectnessDigest,
  comparePngsInPage,
  performPick,
  prepareOfflineReload,
  readTimingsAndTrace,
  waitForPickReady,
  waitShell,
} from './reopen-benchmark-probes.mjs';

const require = createRequire(import.meta.url);
const loadChromium = () => require('@playwright/test').chromium;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
};

const DEFAULT_FIXTURES = [
  'tests/models/ara3d/AC20-FZK-Haus.ifc',
  'tests/models/ara3d/ISSUE_053_20181220Holter_Tower_10.ifc',
];

const CHROME_ARGS = [
  '--enable-unsafe-webgpu', '--enable-features=Vulkan',
  '--use-vulkan=swiftshader', '--use-angle=swiftshader',
  '--disable-vulkan-surface', '--ignore-gpu-blocklist', '--enable-gpu',
];

const VALUE_OPTIONS = new Set(['--fixtures', '--iters', '--dist', '--dist-a', '--dist-b',
  '--port', '--out', '--timeout-ms', '--query', '--max-pixel-diff-pct']);

export function parseArgs(argv) {
  const opts = {
    fixtures: DEFAULT_FIXTURES, iters: 3, dist: 'apps/viewer/dist', distA: null, distB: null,
    port: Number(process.env.PLAYWRIGHT_PORT ?? 5410), offline: false, out: null, timeoutMs: 300_000, query: '', maxPixelDiffPct: 0,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = argv[i + 1];
    if (VALUE_OPTIONS.has(a) && (!value?.trim() || value.startsWith('--') || value === '-h')) {
      throw new Error(`Invalid ${a}: expected a value`);
    }
    if (a === '--fixtures') {
      opts.fixtures = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
      if (opts.fixtures.length === 0) throw new Error('Invalid --fixtures: provide at least one IFC fixture');
    } else if (a === '--iters') opts.iters = Number(argv[++i]);
    else if (a === '--dist') opts.dist = argv[++i];
    else if (a === '--dist-a') opts.distA = argv[++i];
    else if (a === '--dist-b') opts.distB = argv[++i];
    else if (a === '--port') opts.port = Number(argv[++i]);
    else if (a === '--offline') opts.offline = true;
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--timeout-ms') opts.timeoutMs = Number(argv[++i]);
    else if (a === '--query') opts.query = argv[++i];
    else if (a === '--max-pixel-diff-pct') opts.maxPixelDiffPct = Number(argv[++i]);
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node scripts/perf/reopen-benchmark.mjs [--fixtures a,b] [--iters 3] [--dist apps/viewer/dist] [--dist-a dir --dist-b dir] [--port 5410] [--offline] [--out report.json]');
      process.exit(0);
    } else throw new Error(`Unknown argument: ${a}`);
  }
  if (Boolean(opts.distA) !== Boolean(opts.distB)) throw new Error('Specify both --dist-a and --dist-b together');
  if (!Number.isInteger(opts.iters) || opts.iters < 1) throw new Error(`Invalid --iters: ${opts.iters}`);
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) throw new Error(`Invalid --port: ${opts.port}`);
  if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs <= 0) throw new Error(`Invalid --timeout-ms: ${opts.timeoutMs}`);
  if (!Number.isFinite(opts.maxPixelDiffPct) || opts.maxPixelDiffPct < 0 || opts.maxPixelDiffPct > 100) throw new Error(`Invalid --max-pixel-diff-pct: ${opts.maxPixelDiffPct}`);
  return opts;
}

async function startServer(getRoot, port) {
  let online = true;
  const server = createServer((req, res) => {
    if (!online) { res.socket?.destroy(); return; }
    const root = resolve(getRoot());
    let pathname;
    try { pathname = decodeURIComponent((req.url ?? '/').split('?')[0]); }
    catch { res.writeHead(400).end(); return; }
    if (pathname.endsWith('/')) pathname += 'index.html';
    let file = normalize(join(root, pathname));
    if (!file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    if (!existsSync(file) || statSync(file).isDirectory()) {
      if (extname(pathname)) { res.writeHead(404).end(); return; }
      file = join(root, 'index.html');
    }
    const headers = {
      'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
      'Cache-Control': pathname.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-store',
    };
    res.writeHead(200, headers);
    createReadStream(file).pipe(res);
  });
  await new Promise((res, rej) => {
    server.once('error', rej);
    server.listen(port, '127.0.0.1', res);
  });
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}`, setOnline: (v) => { online = v; } };
}

async function waitForBackgroundCacheWrites(page, timeoutMs) {
  const start = Date.now();
  const info = await page.waitForFunction(() => {
    const load = globalThis.__IFC_LITE_LOAD_TRACE__?.latest();
    if (!load || load.end === null) return null;
    const cw = load.spans.find((s) => s.name === 'cache.write');
    const sw = load.spans.find((s) => s.name === 'cache.writeSceneSnapshot');
    const tier = load.attrs?.cacheTier ?? 'none';
    const sinceEnd = performance.now() - load.end;
    if (tier === 'none' && !cw && !sw) {
      // Off-path OPFS snapshot writes arm via afterModelSettled after load.end; wait up to 10s for a span before concluding uncached.
      if (sinceEnd < 10_000) return null;
      return { settled: true, tier, writeMs: null, snapshotOutcome: 'uncached' };
    }
    if (!cw && !sw) return null;
    const cwDone = !cw || cw.end !== null;
    const expectSnap = !window.location.search.includes('perf.sceneSnapshot=0');
    const swDone = sw ? sw.end !== null : (!expectSnap || sinceEnd >= 10_000);
    if (cwDone && swDone) {
      return {
        settled: true,
        tier,
        writeMs: cw ? Math.round(cw.end - cw.start) : null,
        snapshotMs: sw ? Math.round(sw.end - sw.start) : null,
        snapshotOutcome: sw?.attrs?.outcome ?? null,
        snapshotReason: sw?.attrs?.reason ?? null,
      };
    }
    return null;
  }, null, { timeout: Math.min(timeoutMs, 120_000), polling: 200 }).then((h) => h.jsonValue(), () => ({ settled: false, timedOut: true }));
  if (info.settled && info.tier !== 'none' && info.writeMs === null) {
    await page.waitForTimeout(1500);
    return page.evaluate(() => {
      const load = globalThis.__IFC_LITE_LOAD_TRACE__?.latest();
      const cw = load?.spans?.find((s) => s.name === 'cache.write');
      const sw = load?.spans?.find((s) => s.name === 'cache.writeSceneSnapshot');
      return {
        settled: (!cw || cw.end !== null) && (!sw || sw.end !== null),
        tier: load?.attrs?.cacheTier ?? 'none',
        writeMs: cw && cw.end !== null ? Math.round(cw.end - cw.start) : null,
        snapshotMs: sw && sw.end !== null ? Math.round(sw.end - sw.start) : null,
        snapshotOutcome: sw?.attrs?.outcome ?? null,
        snapshotReason: sw?.attrs?.reason ?? null,
      };
    });
  }
  return { ...info, waitedMs: Date.now() - start };
}

async function setFixtureFile(page, cdp, fixturePath, isWindowsCdp) {
  if (!isWindowsCdp) {
    await page.locator('#file-input-open').setInputFiles(fixturePath);
    return;
  }
  const realPath = realpathSync(fixturePath);
  const hostPath = process.env.WSL_DISTRO_NAME ? execFileSync('wslpath', ['-w', realPath], { encoding: 'utf8' }).trim() : realPath;
  const { result } = await cdp.send('Runtime.evaluate', { expression: 'document.querySelector("#file-input-open")' });
  if (!result?.objectId) throw new Error('File input #file-input-open not found for CDP upload');
  await cdp.send('DOM.setFileInputFiles', { files: [hostPath], objectId: result.objectId });
}

async function probeWebGpuAdapter(page) {
  return page.evaluate(async () => {
    const adapter = await navigator.gpu?.requestAdapter().catch(() => null);
    if (!adapter) return null;
    const i = adapter.info ?? {};
    return { vendor: i.vendor ?? '', architecture: i.architecture ?? '', description: i.description ?? '', isFallbackAdapter: adapter.isFallbackAdapter ?? null };
  });
}

async function runSinglePair({ baseUrl, fixturePath, query, offline, setOnline, timeoutMs }) {
  const cdpUrl = process.env.IFC_GPU_CDP_URL ?? null;
  const profileDir = cdpUrl ? null : mkdtempSync('/tmp/ifc-reopen-bench-');
  const url = `${baseUrl}/?perfTrace=1${query ? `&${query}` : ''}`;
  let browser = null;
  let context = null;
  let page = null;
  let cdp = null;
  try {
    if (cdpUrl) {
      browser = await loadChromium().connectOverCDP(cdpUrl);
      context = browser.contexts()[0];
      if (!context) throw new Error('IFC_GPU_CDP_URL browser has no persistent default context');
      page = await context.newPage();
      await page.setViewportSize({ width: 1280, height: 720 });
      cdp = await context.newCDPSession(page);
      await cdp.send('Storage.clearDataForOrigin', { origin: baseUrl, storageTypes: 'all' });
      await cdp.send('Network.enable');
      await cdp.send('Network.clearBrowserCache').catch(() => { /* swallow-ok: browser cache clear is best-effort */ });
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
      await page.addInitScript(INIT_FRAME_HOOK);
    } else {
      context = await loadChromium().launchPersistentContext(profileDir, {
        channel: 'chrome', headless: true, viewport: { width: 1280, height: 720 },
        args: CHROME_ARGS, env: { ...process.env, TMPDIR: '/tmp' },
      });
      await context.addInitScript(INIT_FRAME_HOOK);
      page = context.pages()[0] ?? await context.newPage();
    }
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await waitShell(page, timeoutMs);
    const adapter = await probeWebGpuAdapter(page);

    // 1. Cold open
    await armObserver(page);
    await setFixtureFile(page, cdp, fixturePath, Boolean(cdpUrl));
    await waitForPickReady(page, timeoutMs);
    const coldPick = await performPick(page, null, timeoutMs);
    const cold = await readTimingsAndTrace(page);
    const coldDigest = await collectCorrectnessDigest(page);
    const coldProjection = await page.evaluate(() => globalThis.__ifc_lite_view_projection__());
    const cacheTail = await waitForBackgroundCacheWrites(page, timeoutMs);
    if (!cacheTail.settled) {
      await page.waitForFunction(() => {
        const load = globalThis.__IFC_LITE_LOAD_TRACE__?.latest();
        return load?.spans?.every((s) => !s.name.startsWith('cache.write') || s.end !== null);
      }, null, { timeout: 120_000, polling: 250 }).catch(() => { /* swallow-ok: timeout falls through to reopen */ });
    }
    // Capture cold color frame after settle so lazy symbolic overlays (IfcGrid / IfcAnnotation)
    // have painted on cold just as they paint immediately from cached symbolicFlat on reopen.
    const coldPng = await captureCanvasPng(page);
    if (offline) {
      await prepareOfflineReload(page, timeoutMs);
      setOnline(false);
      await context.setOffline(true).catch(async () => {
        if (cdp) await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
      });
    }

    // 2. Reload page
    const reloadStart = Date.now();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await waitShell(page, timeoutMs);
    const reloadMs = Date.now() - reloadStart;
    const reopenCrossOriginIsolated = await page.evaluate(() => globalThis.crossOriginIsolated === true);

    // 3. Re-open same model
    await armObserver(page, { sampleEntityId: cold.propertySampleId });
    await setFixtureFile(page, cdp, fixturePath, Boolean(cdpUrl));
    await waitForPickReady(page, timeoutMs);
    const reopenPick = await performPick(page, coldPick.fraction, timeoutMs);
    const reopen = await readTimingsAndTrace(page);
    const reopenDigest = await collectCorrectnessDigest(page, coldDigest.sampledGuids);
    const reopenProjection = await page.evaluate(() => globalThis.__ifc_lite_view_projection__());
    const reopenPng = await captureCanvasPng(page);
    const pixelCompare = await comparePngsInPage(page, coldPng, reopenPng);

    const propMismatches = coldDigest.sampledGuids.filter((g) => coldDigest.propHashes[g] !== reopenDigest.propHashes[g]);
    const projValid = Array.isArray(coldProjection) && Array.isArray(reopenProjection) && coldProjection.length === 16 && reopenProjection.length === 16 && coldProjection.every(Number.isFinite) && reopenProjection.every(Number.isFinite);
    const projectionMaxAbsDiff = projValid ? Math.max(...coldProjection.map((v, i) => Math.abs(v - reopenProjection[i]))) : Infinity;
    const correctness = {
      entityCountMatch: coldDigest.entityCount > 0 && coldDigest.entityCount === reopenDigest.entityCount, spatialNodeCountMatch: coldDigest.spatialNodeCount === reopenDigest.spatialNodeCount,
      storeysMatch: JSON.stringify(coldDigest.storeys) === JSON.stringify(reopenDigest.storeys), sampledGuidsChecked: coldDigest.sampledGuids.length,
      propMismatches: propMismatches.length, pickMatch: coldPick.expressId === reopenPick.expressId,
      coldPickExpressId: coldPick.expressId, reopenPickExpressId: reopenPick.expressId, projectionMaxAbsDiff,
      pixelDiffCount: pixelCompare.diffPixels, pixelDiffPct: pixelCompare.diffPct, pixelMeanAbsDiff: pixelCompare.meanAbsDiff, reopenCrossOriginIsolated,
    };
    return { ok: true, adapter, cold, cacheTail, reloadMs, reopen, correctness };
  } finally {
    setOnline(true);
    await context?.setOffline(false).catch(() => { /* swallow-ok: teardown cleanup */ });
    if (cdp) {
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }).catch(() => { /* swallow-ok: teardown cleanup */ });
      await cdp.send('Storage.clearDataForOrigin', { origin: baseUrl, storageTypes: 'all' }).catch(() => { /* swallow-ok: teardown cleanup */ });
      await cdp.detach().catch(() => { /* swallow-ok: teardown cleanup */ });
    }
    if (cdpUrl) {
      await page?.close().catch(() => { /* swallow-ok: teardown cleanup */ });
      await browser?.close().catch(() => { /* swallow-ok: CDP disconnect */ });
    } else {
      await context?.close().catch(() => { /* swallow-ok: teardown cleanup */ });
      if (profileDir) rmSync(profileDir, { recursive: true, force: true });
    }
  }
}

function median(values) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (nums.length === 0) return null;
  const m = Math.floor(nums.length / 2);
  return nums.length % 2 ? nums[m] : Math.round(((nums[m - 1] + nums[m]) / 2) * 10) / 10;
}

function summarizeSpans(runs) {
  const byName = new Map();
  for (const r of runs) {
    const totals = new Map();
    for (const sp of r.spans) if (!sp.milestone) totals.set(sp.name, (totals.get(sp.name) ?? 0) + sp.ms);
    for (const [name, ms] of totals) { if (!byName.has(name)) byName.set(name, []); byName.get(name).push(ms); }
  }
  return [...byName.entries()].map(([name, arr]) => ({ name, medianMs: median(arr) })).filter((x) => x.medianMs !== null && x.medianMs >= 1).sort((a, b) => b.medianMs - a.medianMs);
}

export function evaluateSamplePass(sample, opts) {
  const c = sample.cold, w = sample.reopen, eq = sample.correctness;
  const expectOpfsReopen = !opts.query.includes('opfsCache=0') && !opts.query.includes('perf.sceneSnapshot=0');
  const pixelOk = opts.maxPixelDiffPct === 0
    ? (eq.pixelDiffCount === 0 && eq.pixelDiffPct === 0)
    : (eq.pixelDiffPct <= opts.maxPixelDiffPct && eq.pixelMeanAbsDiff <= 0.05);
  return Boolean(eq.entityCountMatch && eq.spatialNodeCountMatch && eq.storeysMatch && eq.pickMatch
    && eq.sampledGuidsChecked > 0 && eq.propMismatches === 0 && pixelOk
    && Number.isFinite(eq.projectionMaxAbsDiff) && eq.projectionMaxAbsDiff <= 1e-6
    && (!expectOpfsReopen || (w.loadPath === 'cache' && w.cacheTier === 'opfs' && w.snapshotAdopted))
    && (!opts.offline || eq.reopenCrossOriginIsolated)
    && c.interactiveMs !== null && w.interactiveMs !== null);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const sides = opts.distA && opts.distB
    ? [{ id: 'A', dist: opts.distA }, { id: 'B', dist: opts.distB }]
    : [{ id: 'single', dist: opts.dist }];
  let activeRoot = sides[0].dist;
  const { server, baseUrl, setOnline } = await startServer(() => activeRoot, opts.port);
  const report = { startedAt: new Date().toISOString(), opts, results: {} };
  let failed = false;

  try {
    for (const side of sides) report.results[side.id] = {};
    for (const fix of opts.fixtures) {
      const absPath = isAbsolute(fix) ? fix : resolve(fix);
      if (!existsSync(absPath)) throw new Error(`Fixture missing: ${absPath}`);
      for (const side of sides) report.results[side.id][fix] = [];
    }

    for (let iter = 0; iter < opts.iters; iter++) {
      const fixOrder = iter % 2 === 0 ? opts.fixtures : [...opts.fixtures].reverse();
      const sideOrder = iter % 2 === 0 ? sides : [...sides].reverse();
      for (const fix of fixOrder) {
        const absPath = isAbsolute(fix) ? fix : resolve(fix);
        const label = fix.split('/').pop();
        for (const side of sideOrder) {
          activeRoot = side.dist;
          process.stdout.write(`[iter ${iter + 1}/${opts.iters}] ${side.id} ${label} ... `);
          let sample;
          try {
            sample = await runSinglePair({ baseUrl, fixturePath: absPath, query: opts.query, offline: opts.offline, setOnline, timeoutMs: opts.timeoutMs });
          } catch (error) {
            failed = true;
            report.results[side.id][fix].push({ ok: false, error: String(error) });
            if (opts.out) writeFileSync(opts.out, JSON.stringify(report, null, 2));
            console.error(error);
            continue;
          }
          const c = sample.cold, w = sample.reopen, eq = sample.correctness;
          const passed = evaluateSamplePass(sample, opts);
          sample.ok = passed;
          failed ||= !passed;
          report.results[side.id][fix].push(sample);
          if (opts.out) writeFileSync(opts.out, JSON.stringify(report, null, 2));
          const gpuTag = sample.adapter ? `${sample.adapter.vendor || 'unknown'}/${sample.adapter.architecture || 'unknown'}` : 'no-gpu';
          console.log(`[${gpuTag}] cold=${c.interactiveMs}ms (1st=${c.firstFrameMs}, store=${c.storeReadyMs}, prop=${c.propertyQueryMs}, pick=${c.pickDoneMs}) | reopen=${w.interactiveMs}ms (path=${w.loadPath}, tier=${w.cacheTier}, snap=${w.snapshotAdopted}, 1st=${w.firstFrameMs}, store=${w.storeReadyMs}, prop=${w.propertyQueryMs}, pick=${w.pickDoneMs}) | write=${sample.cacheTail.snapshotOutcome ?? 'none'} (${sample.cacheTail.snapshotReason ?? 'none'}) | parity: ent=${eq.entityCountMatch} propDiff=${eq.propMismatches} pick=${eq.pickMatch} pxDiff=${eq.pixelDiffPct}% coi=${eq.reopenCrossOriginIsolated}`);
        }
      }
    }

    console.log('\n=== MEDIAN SUMMARY ===');
    for (const fix of opts.fixtures) {
      const label = fix.split('/').pop();
      for (const side of sides) {
        const results = report.results[side.id][fix];
        const samples = results.filter((sample) => sample.ok);
        const med = (fn) => median(samples.map(fn));
        console.log(`\n${label} [${side.id}] (${samples.length}/${results.length} completed):`);
        console.log(`  Cold   interactive=${med((s) => s.cold.interactiveMs)}ms | firstFrame=${med((s) => s.cold.firstFrameMs)}ms | store=${med((s) => s.cold.storeReadyMs)}ms | prop=${med((s) => s.cold.propertyQueryMs)}ms | pickUnblock=${med((s) => s.cold.pickUnblockedMs)}ms | pickDone=${med((s) => s.cold.pickDoneMs)}ms | cacheWrite=${med((s) => s.cacheTail.writeMs)}ms | snapOut=${samples.map((s) => s.cacheTail.snapshotOutcome ?? 'none').join(',')}`);
        console.log(`  Reopen interactive=${med((s) => s.reopen.interactiveMs)}ms | firstFrame=${med((s) => s.reopen.firstFrameMs)}ms | store=${med((s) => s.reopen.storeReadyMs)}ms | prop=${med((s) => s.reopen.propertyQueryMs)}ms | pickUnblock=${med((s) => s.reopen.pickUnblockedMs)}ms | pickDone=${med((s) => s.reopen.pickDoneMs)}ms | reload=${med((s) => s.reloadMs)}ms`);
        console.log(`  Reopen top spans: ${summarizeSpans(samples.map((s) => s.reopen)).slice(0, 15).map((x) => `${x.name}=${x.medianMs}ms`).join(', ')}`);
      }
    }

    if (opts.out) console.log(`\nWrote JSON report to ${opts.out}`);
    if (failed) process.exitCode = 1;
  } finally { server.close(); }
}
if (isMainEntry(import.meta.url)) main().catch((err) => { console.error(err); process.exit(1); });
