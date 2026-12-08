#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Multi-target raw-CDP memory, GPU, latency and interactivity probe for huge
 * (340 MB - 1 GB+) IFC loads in the browser viewer.
 *
 * Samples every target (page + every worker) over raw CDP (`Target.getTargets`,
 * `Target.attachToTarget { flatten: true }`, `Runtime.getHeapUsage` usedSize +
 * backingStorageSize) paired by timestamp with renderer GPU stats
 * (`__ifc_lite_render_stats__`), then verifies orbit, pick, property lookup
 * for sampled GUIDs, entity count and screenshot.
 */

import { execFileSync } from 'node:child_process';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join, normalize, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { isMainEntry } from '../lib/is-main-entry.mjs';
import { startCdpTargetSampler } from './cdp-target-sampler.mjs';
import { classifyFailure, loadPlaywright } from './huge-geometry-browser.mjs';
import { HARNESS_INIT, SCENE_STATS } from './huge-geometry-page.mjs';
import { runInteractivityChecks } from './gigabyte-memory-page.mjs';
import { DIALOG_BUTTONS, MEMORY_WARNING, withTimeout } from './oom-load-probe-lib.mjs';
import { DIALOG_MARKS, NOTICES, PAGE_PROBE } from './oom-load-probe-page.mjs';
import { COUNT_FRAMES, openAndWaitInteractive, openViewerPage } from './viewer-load-probe.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
};

/** Start a COOP/COEP viewer server on an explicit port; fails if the port is already occupied. */
async function startStrictViewerServer(distDir, port) {
  const root = resolve(distDir);
  const server = createHttpServer((req, res) => {
    let pathname = decodeURIComponent((req.url ?? '/').split('?')[0]);
    if (pathname.endsWith('/')) pathname += 'index.html';
    let file = normalize(join(root, pathname));
    if (!file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    if (!existsSync(file) || statSync(file).isDirectory()) {
      if (extname(pathname)) { res.writeHead(404).end(); return; }
      file = join(root, 'index.html');
    }
    res.writeHead(200, {
      'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    });
    createReadStream(file).pipe(res);
  });
  await new Promise((res, rej) => {
    server.once('error', rej);
    server.listen(port, '127.0.0.1', () => { server.off('error', rej); res(); });
  });
  return { server, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

async function findFreePort() {
  return new Promise((res, rej) => {
    const s = createNetServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close((err) => (err ? rej(err) : res(port)));
    });
    s.on('error', rej);
  });
}

export async function runGigabyteProbe(opts) {
  const outDir = opts.out ? resolve(opts.out) : mkdtempSync(join(tmpdir(), 'gigabyte-probe-'));
  mkdirSync(outDir, { recursive: true });
  const ndjsonPath = join(outDir, 'samples.ndjson');
  writeFileSync(ndjsonPath, '');

  const fixturePath = resolve(opts.fixture);
  const fixtureBytes = statSync(fixturePath).size;
  const { chromium } = loadPlaywright();
  const { server, baseUrl } = await startStrictViewerServer(opts.dist, opts.port);

  let browser = null;
  let context = null;
  let profileDir = null;
  let sampler = null;
  const events = { console: [], pageErrors: [], crashed: false, closed: false };

  const result = {
    tool: 'gigabyte-memory-probe',
    fixture: basename(fixturePath),
    fixtureBytes,
    fixtureMiB: +(fixtureBytes / (2 ** 20)).toFixed(1),
    deviceMemoryGB: opts.deviceMemory,
    cores: opts.cores,
    query: opts.query,
    gl: opts.cdpUrl ? 'cdp-external' : opts.gl,
    port: opts.port,
    ok: false,
  };

  try {
    let cdpHttpUrl = opts.cdpUrl;
    const windowsPaths = Boolean(opts.cdpUrl && process.env.WSL_DISTRO_NAME);
    if (opts.cdpUrl) {
      browser = await chromium.connectOverCDP(opts.cdpUrl);
      context = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    } else {
      const cdpPort = await findFreePort();
      cdpHttpUrl = `http://127.0.0.1:${cdpPort}`;
      profileDir = mkdtempSync(join(tmpdir(), 'gigabyte-probe-profile-'));
      const glArgs = opts.gl === 'vulkan'
        ? ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-features=Vulkan', '--use-angle=vulkan']
        : ['--enable-unsafe-webgpu', '--use-gl=angle', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader'];
      context = await chromium.launchPersistentContext(profileDir, {
        headless: true,
        viewport: { width: 1600, height: 900 },
        args: [...glArgs, `--remote-debugging-port=${cdpPort}`, '--no-first-run', '--enable-precise-memory-info'],
        timeout: 60_000,
      });
    }

    await context.addInitScript(({ dm, hc }) => {
      if (dm !== null) Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => dm, configurable: true });
      if (hc !== null) Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { get: () => hc, configurable: true });
    }, { dm: opts.deviceMemory, hc: opts.cores });
    for (const script of [COUNT_FRAMES, DIALOG_MARKS, HARNESS_INIT]) await context.addInitScript(script);

    const url = `${baseUrl}/?${opts.query}`;
    const page = await openViewerPage(context, url);
    page.on('console', (m) => { if (events.console.length < 3000) events.console.push(`[${m.type()}] ${m.text().slice(0, 500)}`); });
    page.on('pageerror', (e) => events.pageErrors.push(String(e).slice(0, 1000)));
    page.on('crash', () => { events.crashed = true; });
    page.on('close', () => { events.closed = true; });

    result.chromeVersion = (browser ?? context.browser())?.version() ?? null;
    result.navigator = await page.evaluate(() => ({
      deviceMemory: navigator.deviceMemory ?? null,
      cores: navigator.hardwareConcurrency,
      crossOriginIsolated: globalThis.crossOriginIsolated ?? false,
    }));

    sampler = await startCdpTargetSampler({
      cdpHttpUrl,
      originPrefix: baseUrl,
      profileDir,
      intervalMs: opts.sampleMs,
      ndjsonPath,
    });
    await sampler.sampleNow();
    sampler.resetClock();

    const pwCdp = (windowsPaths || opts.cpuProfile) ? await context.newCDPSession(page) : null;
    let targetPage = page;
    if (windowsPaths && pwCdp) {
      const winFile = execFileSync('wslpath', ['-w', fixturePath], { encoding: 'utf8' }).trim();
      targetPage = {
        evaluate: page.evaluate.bind(page),
        waitForFunction: page.waitForFunction.bind(page),
        locator: (sel) => ({
          setInputFiles: async () => {
            const { result: obj } = await pwCdp.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(sel)})` });
            if (!obj.objectId) throw new Error('Viewer file input is unavailable');
            await pwCdp.send('DOM.setFileInputFiles', { files: [winFile], objectId: obj.objectId });
          },
        }),
      };
    }
    if (opts.cpuProfile && pwCdp) {
      await pwCdp.send('Profiler.enable');
      await pwCdp.send('Profiler.setSamplingInterval', { interval: 2000 });
      await pwCdp.send('Profiler.start');
    }

    const startedAt = Date.now();
    let settled = false;
    let memoryDialogShown = false;
    let memoryDialogContinued = false;
    let lastSnap = null;
    const timeoutMs = opts.timeoutSec * 1000;

    const loadPromise = openAndWaitInteractive(targetPage, [fixturePath], { timeoutMs })
      .then((timings) => { settled = true; return { ok: true, timings }; })
      .catch((err) => { settled = true; return { ok: false, error: err }; });

    const watchdog = (async () => {
      while (!settled) {
        await new Promise((r) => setTimeout(r, 1000));
        if (settled) return null;
        if (events.crashed || events.closed) return { ok: false, crashed: true };
        const snap = await withTimeout(page.evaluate(PAGE_PROBE).catch(() => null), 4000, () => null);
        if (snap) lastSnap = snap;
        if (snap?.error) return { ok: false, storeError: snap.error };
        const dialog = page.locator('[role=dialog],[role=alertdialog]').filter({ hasText: MEMORY_WARNING });
        if (!memoryDialogContinued && await withTimeout(dialog.count().catch(() => 0), 2000, () => 0)) {
          memoryDialogShown = true;
          if (opts.onMemoryDialog === 'fail') return { ok: false, storeError: 'memory warning dialog shown' };
          await dialog.first().locator('button').filter({ hasText: DIALOG_BUTTONS.continue }).first().click({ timeout: 5000 }).catch(() => {});
          memoryDialogContinued = true;
        }
        if (Date.now() - startedAt > timeoutMs) {
          return { ok: false, timedOut: `not interactive after ${opts.timeoutSec}s (open spans: ${(lastSnap?.openSpans ?? []).join(', ')})` };
        }
      }
      return null;
    })();

    const outcome = await Promise.race([loadPromise, watchdog.then((w) => w ?? loadPromise)]);
    result.wallMs = Date.now() - startedAt;
    result.memoryDialogShown = memoryDialogShown;
    result.memoryDialogContinued = memoryDialogContinued;

    if (outcome.ok) {
      if (opts.cpuProfile && pwCdp) {
        const { profile } = await pwCdp.send('Profiler.stop');
        writeFileSync(join(outDir, 'page.cpuprofile'), JSON.stringify(profile));
        const byFn = new Map();
        const nodes = new Map((profile.nodes ?? []).map((n) => [n.id, n]));
        const deltas = profile.timeDeltas ?? [];
        for (let i = 0; i < (profile.samples?.length ?? 0); i++) {
          const cf = nodes.get(profile.samples[i])?.callFrame;
          const key = cf ? `${cf.functionName || '(anon)'}@${basename(cf.url || '')}:${cf.lineNumber}` : '(unknown)';
          byFn.set(key, (byFn.get(key) ?? 0) + (deltas[i] ?? 0) / 1000);
        }
        result.cpuProfileTop = [...byFn.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([fn, ms]) => ({ fn, ms: Math.round(ms) }));
      }
      result.loaded = true;
      result.memoryLogs = events.console.filter((l) => /\[Memory\]|\[stream\]|\[useIfc\]|\[GeomStream\]|\[GpuOnly\]|\[source-compaction\]/.test(l)).slice(-60);
      const t = outcome.timings;
      result.timings = {
        firstFrameMs: t.firstFrameMs !== null ? Math.round(t.firstFrameMs) : null,
        geometryMs: Math.round(t.geometryMs),
        propsMs: Math.round(t.propsMs),
        interactiveMs: Math.round(t.interactiveMs),
        loadPaths: t.loadPaths,
        topSpans: (t.spans?.[0] ?? []).sort((a, b) => b.ms - a.ms).slice(0, 35),
      };
      // Wait briefly for post-interactive steady state sample, then run checks.
      await new Promise((r) => setTimeout(r, 1500));
      await sampler.sampleNow();
      result.scene = await page.evaluate(SCENE_STATS).catch(() => null);
      if (opts.screenshot) {
        try {
          const shotPath = resolve(opts.screenshot);
          await page.locator('canvas').first().screenshot({ path: shotPath, timeout: 15_000 });
          result.screenshot = shotPath;
        } catch (error) {
          result.screenshotError = error.message;
        }
      }
      result.checks = await runInteractivityChecks(page, { orbitFrames: opts.orbitFrames, guids: opts.guids });
      result.ok = !events.crashed && !events.closed && !result.screenshotError
        && Object.values(result.checks).every((check) => check?.ok);
      result.pageErrors = events.pageErrors;
    } else {
      const notices = await withTimeout(page.evaluate(NOTICES).catch(() => []), 5000, () => []);
      const loadError = outcome.error ? String(outcome.error.message ?? outcome.error).slice(0, 500) : null;
      result.failure = classifyFailure({
        crashed: Boolean(outcome.crashed || events.crashed),
        deviceLost: null,
        storeError: outcome.storeError ?? null,
        pageErrors: events.pageErrors,
        timedOut: outcome.timedOut ?? (/timeout/i.test(loadError ?? '') ? loadError : null),
        loadError,
        console: events.console,
      });
      result.notices = notices;
      result.lastSnap = lastSnap;
      result.consoleTail = events.console.slice(-25);
    }
  } finally {
    if (sampler) result.memory = await sampler.stop();
    if (context) await withTimeout(context.close().catch(() => {}), 10_000, () => {});
    if (browser) await withTimeout(browser.close().catch(() => {}), 5_000, () => {});
    if (profileDir) rmSync(profileDir, { recursive: true, force: true });
    server.close();
  }

  result.ok &&= result.memory?.sampleCount > 0 && result.memory?.peaks?.maxConcurrentWorkers > 0
    && result.memory?.peaks?.gpuMiB > 0;
  writeFileSync(join(outDir, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  return { result, outDir };
}

function cli() {
  const { values: v } = parseArgs({
    options: {
      dist: { type: 'string' },
      fixture: { type: 'string' },
      port: { type: 'string' },
      'device-memory': { type: 'string' },
      cores: { type: 'string' },
      query: { type: 'string' },
      gl: { type: 'string' },
      'cdp-url': { type: 'string' },
      'timeout-sec': { type: 'string' },
      'sample-ms': { type: 'string' },
      'on-memory-dialog': { type: 'string' },
      'orbit-frames': { type: 'string' },
      guids: { type: 'string' },
      screenshot: { type: 'string' },
      'cpu-profile': { type: 'boolean' },
      out: { type: 'string' },
    },
  });
  if (!v.dist || !v.fixture) {
    console.error('Usage: node scripts/perf/gigabyte-memory-probe.mjs --dist apps/viewer/dist --fixture FILE.ifc [--port 5408] [--device-memory 8] [--cores 8] [--query perfTrace=1] [--gl swiftshader|vulkan] [--cdp-url URL] [--timeout-sec 180] [--out DIR]');
    process.exit(2);
  }
  const port = Number(v.port ?? process.env.PLAYWRIGHT_PORT ?? 5408);
  const opts = {
    dist: resolve(v.dist),
    fixture: resolve(v.fixture),
    port,
    deviceMemory: v['device-memory'] === 'auto' ? null : Number(v['device-memory'] ?? 8),
    cores: v.cores === 'auto' ? null : Number(v.cores ?? 8),
    query: v.query ?? 'perfTrace=1',
    gl: v.gl ?? 'swiftshader',
    cdpUrl: v['cdp-url'] ?? process.env.IFC_GPU_CDP_URL ?? null,
    timeoutSec: Number(v['timeout-sec'] ?? 180),
    sampleMs: Number(v['sample-ms'] ?? 250),
    onMemoryDialog: v['on-memory-dialog'] ?? 'continue',
    orbitFrames: Number(v['orbit-frames'] ?? 12),
    guids: v.guids ? v.guids.split(',').map((s) => s.trim()).filter(Boolean) : [],
    screenshot: v.screenshot ?? null,
    cpuProfile: Boolean(v['cpu-profile']),
    out: v.out ?? null,
  };
  runGigabyteProbe(opts).then(({ result, outDir }) => {
    const m = result.memory?.peaks;
    const line = [
      `ok=${result.ok}`,
      `file=${result.fixture}(${result.fixtureMiB}MiB)`,
      `interactive=${result.timings?.interactiveMs ?? 'FAIL'}ms`,
      `geom=${result.timings?.geometryMs ?? '-'}ms`,
      `props=${result.timings?.propsMs ?? '-'}ms`,
      `peakTargets=${m?.targetsUsedPlusBackingMiB ?? '-'}MiB(used=${m?.targetsUsedMiB ?? '-'},backing=${m?.targetsBackingMiB ?? '-'})`,
      `peakGpu=${m?.gpuMiB ?? '-'}MiB`,
      `peakCombined=${m?.combinedUsedBackingPlusGpuMiB ?? '-'}MiB`,
      ...(m?.osPrivateMiB != null ? [`peakOsPriv=${m.osPrivateMiB}MiB`, `peakOsWS=${m.osWorkingSetMiB}MiB`] : []),
      `workers=${m?.maxConcurrentWorkers ?? '-'}`,
      `dialog=${result.memoryDialogShown}`,
      ...(result.failure ? [`failure=${result.failure.kind}:${result.failure.detail.slice(0, 120)}`] : []),
      `[${outDir}/result.json]`,
    ].join(' ');
    console.log(line);
    process.exit(result.ok ? 0 : 1);
  }, (err) => {
    console.error(err);
    process.exit(2);
  });
}

if (isMainEntry(import.meta.url)) cli();
