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
 *
 * Gate a peak-memory budget on `peakOsPss` (the Chrome process tree's PSS, which
 * counts shared memory the renderer and GPU process map). The CDP sums are
 * diagnostics, not a gate: a busy thread answers late, so samples at the spike
 * can be stale; shared memory is counted once per isolate; and `gpu` is the
 * viewer's own buffer accounting.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { isMainEntry } from '../lib/is-main-entry.mjs';
import { fetchBrowserVersion } from './raw-cdp-client.mjs';
import { startCdpTargetSampler } from './cdp-target-sampler.mjs';
import { HARNESS_INIT, SCENE_STATS } from './huge-geometry-page.mjs';
import { runInteractivityChecks } from './gigabyte-memory-page.mjs';
import {
  analyzePngNonBlank, captureMultiAngleScreenshots, loadManifestSamples,
  runLateOffsetPickCheck, runWarmReopenCheck, waitForUnboundedIndexReady,
} from './gigabyte-memory-probe-unbounded.mjs';
import {
  classifyProbeFailure, deviceLossLine, findFreePort, formatProbeSummary,
  parseProbeCliArgs, startStrictViewerServer, summarizeCpuProfile, validateProbeOptions,
} from './gigabyte-memory-probe-lib.mjs';
import { DIALOG_BUTTONS, MEMORY_WARNING, runCleanup, withTimeout } from './oom-load-probe-lib.mjs';
import { DIALOG_MARKS, NOTICES, PAGE_PROBE } from './oom-load-probe-page.mjs';
import { COUNT_FRAMES, openAndWaitInteractive, openViewerPage } from './viewer-load-probe.mjs';

const CONSOLE_TAIL_MAX = 3000;

function loadPlaywright() {
  return createRequire(new URL('../../package.json', import.meta.url))('@playwright/test');
}

/** Decide whether fixture paths sent over CDP must be converted to Windows paths (WSL -> Windows Chrome). */
export function resolveWindowsPathsMode({ cdpUrl, browserUserAgent = '', windowsPaths = null, isWsl = Boolean(process.env.WSL_DISTRO_NAME) }) {
  if (!cdpUrl) return false;
  if (typeof windowsPaths === 'boolean') return windowsPaths;
  return isWsl && /\bWindows\b/i.test(String(browserUserAgent ?? ''));
}

export async function runGigabyteProbe(opts) {
  validateProbeOptions(opts);
  const fixturePath = resolve(opts.fixture);
  const fixtureStat = statSync(fixturePath);
  if (!fixtureStat.isFile()) throw new Error(`--fixture is not a regular file: ${fixturePath}`);
  const fixtureBytes = fixtureStat.size;
  if (!existsSync(join(resolve(opts.dist), 'index.html'))) {
    throw new Error(`--dist is missing index.html (build the viewer first): ${resolve(opts.dist)}`);
  }

  const outDir = opts.out ? resolve(opts.out) : mkdtempSync(join(tmpdir(), 'gigabyte-probe-'));
  mkdirSync(outDir, { recursive: true });
  const ndjsonPath = join(outDir, 'samples.ndjson');
  const resultPath = join(outDir, 'result.json');
  rmSync(resultPath, { force: true });
  writeFileSync(ndjsonPath, '');

  const { chromium } = loadPlaywright();
  const { server, port: actualPort, baseUrl } = await startStrictViewerServer(opts.dist, opts.port);

  const cleanups = [{
    name: 'http-server',
    fn: () => new Promise((res) => { server.closeAllConnections?.(); server.close(() => res()); }),
  }];
  let browser = null;
  let context = null;
  let profileDir = null;
  let sampler = null;
  let pwCdp = null;
  let cpuProfileStarted = false;
  let fatalError = null;
  const events = { console: [], pageErrors: [], crashed: false, closed: false, deviceLost: null };
  const cleanQuery = String(opts.query ?? '').replace(/^\?+/, '');

  const result = {
    tool: 'gigabyte-memory-probe', fixture: basename(fixturePath), fixtureBytes,
    fixtureMiB: +(fixtureBytes / (2 ** 20)).toFixed(1), deviceMemoryGB: opts.deviceMemory,
    cores: opts.cores, query: cleanQuery, gl: opts.cdpUrl ? 'cdp-external' : opts.gl,
    port: actualPort, ok: false,
  };

  try {
    let cdpHttpUrl = opts.cdpUrl, windowsPaths = false, ownedPage = null;
    if (opts.cdpUrl) {
      const versionInfo = await fetchBrowserVersion(opts.cdpUrl).catch(() => /* swallow-ok: unreachable /json/version surfaces on connectOverCDP */ null);
      windowsPaths = resolveWindowsPathsMode({
        cdpUrl: opts.cdpUrl, browserUserAgent: versionInfo?.['User-Agent'] ?? '', windowsPaths: opts.windowsPaths ?? null,
      });
      browser = await chromium.connectOverCDP(opts.cdpUrl);
      cleanups.push({ name: 'cdp-browser', fn: () => withTimeout(browser.close(), 5_000, () => { throw new Error('browser.close timed out'); }) });
      // Reuse persistent on-disk default context so OPFS writes hit disk rather than Incognito RAM, but open a probe-owned tab.
      const existingCtx = browser.contexts()[0];
      context = existingCtx ?? await browser.newContext({ viewport: { width: 1600, height: 900 } });
      if (existingCtx) {
        ownedPage = await context.newPage();
        cleanups.push({ name: 'probe-page', fn: () => (ownedPage.isClosed() ? null : withTimeout(ownedPage.close(), 5_000, () => null)) });
      } else {
        cleanups.push({ name: 'browser-context', fn: () => withTimeout(context.close(), 10_000, () => { throw new Error('context.close timed out'); }) });
      }
    } else {
      const cdpPort = await findFreePort();
      cdpHttpUrl = `http://127.0.0.1:${cdpPort}`;
      profileDir = mkdtempSync(join(tmpdir(), 'gigabyte-probe-profile-'));
      cleanups.push({ name: 'profile-dir', fn: () => rmSync(profileDir, { recursive: true, force: true }) });
      const glArgs = opts.gl === 'vulkan'
        ? ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-features=Vulkan', '--use-angle=vulkan']
        : ['--enable-unsafe-webgpu', '--use-gl=angle', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader'];
      context = await chromium.launchPersistentContext(profileDir, {
        headless: true, viewport: { width: 1600, height: 900 }, timeout: 60_000,
        args: [...glArgs, `--remote-debugging-port=${cdpPort}`, '--no-first-run', '--enable-precise-memory-info'],
      });
      cleanups.push({ name: 'browser-context', fn: () => withTimeout(context.close(), 10_000, () => { throw new Error('context.close timed out'); }) });
    }

    const installInitScripts = async (target) => {
      await target.addInitScript(({ dm, hc }) => {
        if (dm !== null) Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: () => dm, configurable: true });
        if (hc !== null) Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { get: () => hc, configurable: true });
      }, { dm: opts.deviceMemory, hc: opts.cores });
      for (const script of [COUNT_FRAMES, DIALOG_MARKS, HARNESS_INIT]) await target.addInitScript(script);
    };
    await installInitScripts(ownedPage ?? context);

    const url = cleanQuery ? `${baseUrl}/?${cleanQuery}` : `${baseUrl}/`;
    const page = await openViewerPage(context, url, { page: ownedPage ?? undefined });
    await page.setViewportSize({ width: 1600, height: 900 }).catch(() => { /* swallow-ok: viewport already set */ });
    page.on('console', (m) => {
      const entry = `[${m.type()}] ${m.text().slice(0, 500)}`;
      events.deviceLost ??= deviceLossLine([entry]);
      if (events.console.length >= CONSOLE_TAIL_MAX) events.console.shift();
      events.console.push(entry);
    });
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
      cdpHttpUrl, originPrefix: baseUrl, profileDir, windowsHost: windowsPaths, intervalMs: opts.sampleMs, ndjsonPath,
    });
    cleanups.push({ name: 'cdp-sampler', fn: async () => { result.memory = await sampler.stop(); } });
    await sampler.sampleNow();
    sampler.resetClock();

    if (windowsPaths || opts.cpuProfile) {
      pwCdp = await context.newCDPSession(page);
      cleanups.push({
        name: 'pw-cdp',
        fn: async () => {
          if (cpuProfileStarted) {
            cpuProfileStarted = false;
            await withTimeout(pwCdp.send('Profiler.stop'), 3_000, () => null).catch((err) => {
              console.warn(`[gigabyte-probe] Profiler.stop during cleanup failed: ${err?.message ?? err}`);
            });
          }
          await withTimeout(pwCdp.detach(), 3_000, () => null);
        },
      });
    }
    let targetPage = page;
    const makeTargetPage = async (p) => {
      if (!windowsPaths) return p;
      const winFile = execFileSync('wslpath', ['-w', fixturePath], { encoding: 'utf8' }).trim();
      const cdpSess = p === page && pwCdp ? pwCdp : await context.newCDPSession(p);
      return {
        evaluate: p.evaluate.bind(p),
        waitForFunction: p.waitForFunction.bind(p),
        locator: (sel) => ({
          setInputFiles: async () => {
            const { result: obj } = await cdpSess.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(sel)})` });
            if (!obj.objectId) throw new Error('Viewer file input is unavailable');
            await cdpSess.send('DOM.setFileInputFiles', { files: [winFile], objectId: obj.objectId });
          },
        }),
      };
    };
    targetPage = await makeTargetPage(page);
    if (opts.cpuProfile && pwCdp) {
      await pwCdp.send('Profiler.enable');
      await pwCdp.send('Profiler.setSamplingInterval', { interval: 2000 });
      await pwCdp.send('Profiler.start');
      cpuProfileStarted = true;
    }

    const startedAt = Date.now();
    let settled = false, memoryDialogShown = false, memoryDialogContinued = false, lastSnap = null;
    const timeoutMs = opts.timeoutSec * 1000;

    const loadPromise = openAndWaitInteractive(targetPage, [fixturePath], { timeoutMs })
      .then((timings) => { settled = true; return { ok: true, timings }; })
      .catch((err) => { settled = true; return { ok: false, error: err }; });

    const manifestInfo = opts.manifest ? loadManifestSamples(opts.manifest, fixturePath, { allowNoPsets: Boolean(opts.allowNoPsets) }) : null;
    const effectiveGuids = opts.guids?.length ? opts.guids : (manifestInfo?.sampleGuids ?? []);
    const effectiveSampleIds = opts.sampleIds?.length ? opts.sampleIds : (manifestInfo?.sampleIds ?? []);
    const effectivePropExpectedIds = opts.sampleIds?.length ? null : (manifestInfo?.propExpectedIds ?? null);
    const effectiveExpectedEntities = opts.expectedEntities ?? manifestInfo?.expectedEntities ?? null;
    let lastProgressLog = 0;

    const watchdog = (async () => {
      while (!settled) {
        await new Promise((r) => setTimeout(r, 1000));
        if (settled) return null;
        if (events.crashed || events.closed) return { ok: false, crashed: true };
        const snap = await withTimeout(
          page.evaluate(PAGE_PROBE).catch(() => /* swallow-ok: page busy or closed during watchdog poll */ null),
          4000, () => null,
        );
        if (snap) lastSnap = snap;
        if (opts.liveProgress && Date.now() - lastProgressLog >= 5000) {
          lastProgressLog = Date.now();
          const cur = sampler?.peek();
          console.error(`[gigabyte-probe] t=${Math.round((Date.now() - startedAt) / 1000)}s pss=${cur?.osPssMiB ?? '-'}MiB priv=${cur?.osPrivateMiB ?? '-'}MiB gpu=${cur?.gpuMiB ?? '-'}MiB vram=${cur?.hwVramUsedMiB ?? '-'}MiB workers=${cur?.workerCount ?? '-'}`);
        }
        if (snap?.error) return { ok: false, storeError: snap.error };
        const dialog = page.locator('[role=dialog],[role=alertdialog]').filter({ hasText: MEMORY_WARNING });
        const dialogCount = await withTimeout(
          dialog.count().catch(() => /* swallow-ok: dialog locator race during navigation/close */ 0),
          2000, () => 0,
        );
        if (!memoryDialogContinued && dialogCount > 0) {
          memoryDialogShown = true;
          if (opts.onMemoryDialog === 'fail') return { ok: false, storeError: 'memory warning dialog shown' };
          try {
            await withTimeout(
              dialog.first().locator('button').filter({ hasText: DIALOG_BUTTONS.continue }).first().click({ timeout: 5000 }),
              6000, () => { throw new Error('continue button click timed out'); },
            );
            memoryDialogContinued = true;
          } catch (err) {
            console.warn(`[gigabyte-probe] memory dialog click failed (will retry): ${err?.message ?? err}`);
          }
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
      if (cpuProfileStarted && pwCdp) {
        cpuProfileStarted = false;
        const { profile } = await pwCdp.send('Profiler.stop');
        writeFileSync(join(outDir, 'page.cpuprofile'), JSON.stringify(profile));
        result.cpuProfileTop = summarizeCpuProfile(profile);
      }
      result.loaded = true;
      result.memoryLogs = events.console.filter((l) => /\[Memory\]|\[stream\]|\[useIfc\]|\[GeomStream\]|\[GpuOnly\]|\[source-compaction\]|\[unbounded\]|WebGPU|validation/i.test(l)).slice(-80);
      const t = outcome.timings;
      result.timings = {
        firstFrameMs: t.firstFrameMs !== null ? Math.round(t.firstFrameMs) : null,
        geometryMs: t.geometryMs == null ? null : Math.round(t.geometryMs), propsMs: t.propsMs == null ? null : Math.round(t.propsMs),
        interactiveMs: Math.round(t.interactiveMs), loadPaths: t.loadPaths,
        topSpans: (t.spans?.[0] ?? []).sort((a, b) => b.ms - a.ms).slice(0, 35),
      };
      await new Promise((r) => setTimeout(r, 1500));
      await sampler.sampleNow();
      result.scene = await page.evaluate(SCENE_STATS).catch((err) => {
        console.warn(`[gigabyte-probe] SCENE_STATS evaluation failed: ${err?.message ?? err}`);
        return null;
      });
      const requireUnbounded = /\.ifc$/i.test(fixturePath) && (fixtureBytes >= 2 ** 31 || ((u) => ['1', 'true'].includes(u) || (fixtureBytes >= 500 * 2 ** 20 && ['500mib', '500mb', '500m'].includes(u)))(new URLSearchParams(cleanQuery).get('perf.unbounded')?.trim().toLowerCase() ?? ''));
      result.unboundedIndex = await waitForUnboundedIndexReady(page, Math.max(opts.timeoutSec, 600) * 1000, { required: requireUnbounded });
      if (result.unboundedIndex?.ok) {
        await new Promise((r) => setTimeout(r, 800));
        await sampler.sampleNow();
      }
      if (opts.screenshot) {
        try {
          const shotPath = resolve(opts.screenshot);
          await page.locator('canvas').first().screenshot({ path: shotPath, timeout: 15_000 });
          result.screenshot = shotPath;
          result.screenshotStats = analyzePngNonBlank(shotPath);
        } catch (error) { result.screenshotError = error.message; }
      }
      if (opts.screenshotsDir) {
        try { result.multiAngle = await captureMultiAngleScreenshots(page, opts.screenshotsDir); }
        catch (error) { result.multiAngle = { ok: false, error: error.message }; }
      }
      result.checks = await runInteractivityChecks(page, {
        orbitFrames: opts.orbitFrames, zoomFrames: opts.zoomFrames ?? 0,
        guids: effectiveGuids, sampleIds: effectiveSampleIds, propExpectedIds: effectivePropExpectedIds,
        expectedEntities: effectiveExpectedEntities, allowNoPsets: Boolean(opts.allowNoPsets),
      });
      const targetSample = opts.sampleIds?.length
        ? (manifestInfo?.allSamples?.find((s) => s.expressId === effectiveSampleIds.at(-1)) ?? null)
        : (manifestInfo?.samples?.at(-1) ?? null);
      const latePick = await runLateOffsetPickCheck(page, effectiveSampleIds, {
        targetSample, requireSamples: Boolean(opts.manifest || opts.sampleIds?.length),
        allowNoPsets: Boolean(opts.allowNoPsets) || (targetSample?.propSetCount === 0 && Boolean(effectivePropExpectedIds?.length)),
      });
      if (latePick) result.checks.lateOffsetPick = latePick;
      result.memoryLogs = events.console.filter((l) => /\[Memory\]|\[stream\]|\[useIfc\]|\[GeomStream\]|\[GpuOnly\]|\[source-compaction\]|\[unbounded\]|WebGPU|validation/i.test(l)).slice(-80);
      const coldClosed = events.closed;
      if (opts.warmReopen) {
        try {
          result.warmReopen = await runWarmReopenCheck({
            context, coldPage: page, baseUrl, cleanQuery, fixturePath, makeTargetPage, initPage: ownedPage ? installInitScripts : null,
            timeoutSec: opts.timeoutSec, orbitFrames: opts.orbitFrames, zoomFrames: opts.zoomFrames ?? 0,
            guids: effectiveGuids, sampleIds: effectiveSampleIds, propExpectedIds: effectivePropExpectedIds,
            expectedEntities: effectiveExpectedEntities, allowNoPsets: Boolean(opts.allowNoPsets),
            screenshotsDir: opts.screenshotsDir,
          });
        } catch (error) { result.warmReopen = { ok: false, error: error.message }; }
      }
      const lost = events.deviceLost ?? deviceLossLine(events.console);
      if (lost) result.deviceLost = lost;
      result.ok = !events.crashed && !coldClosed && !lost && !result.screenshotError
        && (!result.unboundedIndex || result.unboundedIndex.ok !== false)
        && (!result.screenshotStats || result.screenshotStats.ok)
        && (!result.multiAngle || result.multiAngle.ok)
        && (!result.warmReopen || result.warmReopen.ok)
        && Object.values(result.checks).every((check) => check?.ok);
      result.pageErrors = events.pageErrors;
    } else {
      const notices = await withTimeout(
        page.evaluate(NOTICES).catch(() => /* swallow-ok: crashed/closed page has no DOM notices */ []),
        5000, () => [],
      );
      const loadError = outcome.error ? String(outcome.error.message ?? outcome.error).slice(0, 500) : null;
      result.failure = classifyProbeFailure({
        crashed: Boolean(outcome.crashed || events.crashed || events.closed),
        deviceLost: events.deviceLost ?? deviceLossLine(events.console),
        storeError: outcome.storeError ?? null,
        pageErrors: events.pageErrors,
        timedOut: outcome.timedOut ?? (/timeout/i.test(loadError ?? '') ? loadError : null),
        loadError, console: events.console,
      });
      result.notices = notices;
      result.lastSnap = lastSnap;
      result.consoleTail = events.console.slice(-25);
    }
  } catch (err) {
    fatalError = err;
    result.ok = false;
    result.failure = { kind: 'setup-error', detail: String(err?.message ?? err).slice(0, 600) };
  } finally {
    const cleanupWarnings = await runCleanup(cleanups);
    if (cleanupWarnings.length > 0) {
      result.cleanupWarnings = cleanupWarnings;
      for (const w of cleanupWarnings) console.warn(`[gigabyte-probe] cleanup warning: ${w}`);
    }
    const telemetryFailures = [];
    if (result.memory?.disconnectedError) telemetryFailures.push(result.memory.disconnectedError);
    if (!(result.memory?.sampleCount > 0)) telemetryFailures.push('no CDP memory samples recorded');
    if (!(result.memory?.pageHeapSampleCount > 0)) telemetryFailures.push('no viewer-page heap readings recorded');
    if (result.loaded) {
      if (!(result.memory?.peaks?.maxConcurrentWorkers > 0)) telemetryFailures.push('no worker targets observed');
      if (!(result.memory?.peaks?.gpuMiB > 0)) telemetryFailures.push('no GPU memory stats observed');
      if (!(result.memory?.peaks?.osPrivateMiB > 0)) telemetryFailures.push('no OS process-tree memory samples observed');
    }
    if (telemetryFailures.length > 0) {
      result.telemetryFailures = telemetryFailures;
      result.ok = false;
    }
    writeFileSync(resultPath, `${JSON.stringify(result, null, 2)}\n`);
  }
  if (fatalError) throw fatalError;
  return { result, outDir };
}

function cli() {
  const opts = parseProbeCliArgs();
  try { validateProbeOptions(opts); } catch (err) { console.error(err.message); process.exit(2); }
  runGigabyteProbe(opts).then(({ result, outDir }) => {
    console.log(formatProbeSummary(result, outDir));
    process.exit(result.ok ? 0 : 1);
  }, (err) => { console.error(err); process.exit(2); });
}

if (isMainEntry(import.meta.url)) cli();
