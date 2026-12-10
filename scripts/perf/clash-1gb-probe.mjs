#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Real-browser (Chromium + Firefox, real GPU) clash detection benchmark probe
 * for 1 GB+ IFC models.
 *
 * Usage:
 *   node scripts/perf/clash-1gb-probe.mjs \
 *     --dist apps/viewer/dist \
 *     --fixture /mnt/c/ifc-bench/holter-1gb.ifc \
 *     --browser chrome-win|chromium|chromium-hw|firefox \
 *     [--scenarios all,matrix,duplicates,cancel,leak3] \
 *     [--no-coi] [--enforce-targets] [--timeout-sec 180] [--out DIR]
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isMainEntry } from '../lib/is-main-entry.mjs';
import { findFreePort } from './gigabyte-memory-probe-lib.mjs';
import { HARNESS_INIT, SCENE_STATS } from './huge-geometry-page.mjs';
import { DIALOG_BUTTONS, MEMORY_WARNING, withTimeout } from './oom-load-probe-lib.mjs';
import { DIALOG_MARKS } from './oom-load-probe-page.mjs';
import { startOsMemoryMonitor } from './os-process-memory.mjs';
import { isSoftwareAdapter } from './retained-qual-browser.mjs';
import { COUNT_FRAMES, openAndWaitInteractive, openViewerPage } from './viewer-load-probe.mjs';
import {
  CLASH_PROBE_INIT, launchWinChrome, memDelta, MiB, OOM_RE, snapMem,
  startClashViewerServer, startPidTreeMemoryMonitor, withPeakTracking,
} from './clash-1gb-probe-env.mjs';
import { evaluateTargetChecks, measurePostClashUx, runClashScenario } from './clash-1gb-probe-scenarios.mjs';

function loadPlaywright() {
  return createRequire(new URL('../../package.json', import.meta.url))('@playwright/test');
}

export async function runClashProbe(opts) {
  const fixturePath = resolve(opts.fixture);
  if (!existsSync(fixturePath)) throw new Error(`Fixture not found: ${fixturePath}`);
  if (!existsSync(join(resolve(opts.dist), 'index.html'))) {
    throw new Error(`Viewer dist missing index.html: ${resolve(opts.dist)}`);
  }
  const outDir = opts.out ? resolve(opts.out) : mkdtempSync(join(tmpdir(), 'clash-1gb-probe-'));
  mkdirSync(outDir, { recursive: true });
  const resultPath = join(outDir, 'result.json');
  rmSync(resultPath, { force: true });

  const { chromium, firefox } = loadPlaywright();
  const { server, baseUrl } = await startClashViewerServer(opts.dist, { coi: opts.coi });
  const cleanups = [{ name: 'http-server', fn: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) }];

  const events = { console: [], pageErrors: [], crashed: false, closed: false };
  const result = {
    tool: 'clash-1gb-probe',
    browser: opts.browser,
    coi: opts.coi,
    fixture: basename(fixturePath),
    fixtureMiB: +(statSync(fixturePath).size / MiB).toFixed(1),
    scenariosRequested: opts.scenarios,
    ok: false,
  };

  let memMonitor = { latest: () => null, sampleNow: () => null, stop: () => {} };

  try {
    let context, page, windowsPaths = false, pwCdp = null;

    if (opts.browser === 'chrome-win') {
      const cdpPort = await findFreePort();
      const winChrome = await launchWinChrome(cdpPort);
      cleanups.push({ name: 'win-chrome', fn: () => winChrome.dispose() });
      const browser = await chromium.connectOverCDP(winChrome.cdpHttpUrl);
      cleanups.push({ name: 'cdp-browser', fn: () => withTimeout(browser.close(), 5000, () => {}) });
      result.browserVersion = browser.version();
      context = await browser.newContext({ viewport: { width: 1600, height: 960 } });
      cleanups.push({ name: 'context', fn: () => withTimeout(context.close(), 8000, () => {}) });
      windowsPaths = true;
      memMonitor = withPeakTracking(startOsMemoryMonitor({ cdpHttpUrl: winChrome.cdpHttpUrl, intervalMs: 100 }), 100);
      cleanups.push({ name: 'mem-monitor', fn: () => memMonitor.stop() });
    } else if (opts.browser === 'chromium' || opts.browser === 'chromium-hw') {
      const profileDir = mkdtempSync(join(tmpdir(), 'clash-probe-ch-'));
      cleanups.push({ name: 'profile', fn: () => rmSync(profileDir, { recursive: true, force: true }) });
      const hw = opts.browser === 'chromium-hw';
      const fromHost = (process.env.IFC_GPU_CHROME_ARGS ?? '').split(/\s+/).filter(Boolean);
      const hwBase = fromHost.length > 0 ? fromHost : ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-features=Vulkan', '--use-angle=vulkan'];
      const args = hw
        ? [...hwBase, '--use-webgpu-power-preference=default-high-performance', '--no-first-run', '--hide-scrollbars', '--enable-precise-memory-info']
        : ['--enable-unsafe-webgpu', '--use-gl=angle', '--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader', '--no-first-run', '--enable-precise-memory-info'];
      context = await chromium.launchPersistentContext(profileDir, {
        headless: true,
        viewport: { width: 1600, height: 960 },
        args,
      });
      cleanups.push({ name: 'context', fn: () => withTimeout(context.close(), 8000, () => {}) });
      result.browserVersion = context.browser()?.version() ?? null;
      memMonitor = withPeakTracking(startOsMemoryMonitor({ profileDir, intervalMs: 100 }), 100);
      cleanups.push({ name: 'mem-monitor', fn: () => memMonitor.stop() });
    } else if (opts.browser === 'firefox' || opts.browser === 'firefox-headed') {
      const headed = opts.browser === 'firefox-headed';
      const ffServer = await firefox.launchServer({
        headless: !headed,
        env: headed ? { ...process.env, DISPLAY: process.env.DISPLAY || ':1' } : process.env,
        firefoxUserPrefs: {
          'dom.webgpu.enabled': true,
          'gfx.webgpu.force-enabled': true,
          'gfx.webgpu.ignore-blocklist': true,
          'gfx.webrender.all': true,
        },
      });
      cleanups.push({ name: 'ff-server', fn: () => withTimeout(ffServer.close(), 8000, () => {}) });
      const ffPid = ffServer.process()?.pid ?? null;
      if (ffPid) {
        memMonitor = withPeakTracking(startPidTreeMemoryMonitor(ffPid, 100), 100);
        cleanups.push({ name: 'mem-monitor', fn: () => memMonitor.stop() });
      }
      const browser = await firefox.connect(ffServer.wsEndpoint());
      cleanups.push({ name: 'browser', fn: () => withTimeout(browser.close(), 8000, () => {}) });
      result.browserVersion = browser.version();
      context = await browser.newContext({ viewport: { width: 1600, height: 960 } });
      cleanups.push({ name: 'context', fn: () => withTimeout(context.close(), 8000, () => {}) });
    } else {
      throw new Error(`Unsupported --browser: ${opts.browser}`);
    }

    for (const init of [COUNT_FRAMES, DIALOG_MARKS, HARNESS_INIT, CLASH_PROBE_INIT]) {
      await context.addInitScript(init);
    }

    page = await openViewerPage(context, `${baseUrl}/?perfTrace=1`);
    page.on('console', (m) => {
      const text = `[${m.type()}] ${m.text().slice(0, 500)}`;
      if (events.console.length >= 2000) events.console.shift();
      events.console.push(text);
    });
    page.on('pageerror', (e) => events.pageErrors.push(String(e).slice(0, 800)));
    page.on('crash', () => { events.crashed = true; });
    page.on('close', () => { events.closed = true; });

    result.env = await page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter().catch(() => null);
      return {
        crossOriginIsolated: globalThis.crossOriginIsolated ?? false,
        hasSAB: typeof SharedArrayBuffer !== 'undefined',
        cores: navigator.hardwareConcurrency,
        adapter: adapter ? {
          vendor: adapter.info?.vendor ?? '',
          arch: adapter.info?.architecture ?? '',
          device: adapter.info?.device ?? '',
          desc: adapter.info?.description ?? '',
          fallback: adapter.isFallbackAdapter ?? adapter.info?.isFallbackAdapter ?? null,
        } : null,
      };
    });
    result.env.isSoftwareGpu = isSoftwareAdapter(result.env.adapter);

    let targetPage = page;
    if (windowsPaths) {
      pwCdp = await context.newCDPSession(page);
      cleanups.push({ name: 'pw-cdp', fn: () => withTimeout(pwCdp.detach(), 3000, () => {}) });
      const winFile = execFileSync('wslpath', ['-w', fixturePath], { encoding: 'utf8' }).trim();
      targetPage = {
        evaluate: page.evaluate.bind(page),
        waitForFunction: page.waitForFunction.bind(page),
        locator: (sel) => ({
          setInputFiles: async () => {
            const { result: obj } = await pwCdp.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(sel)})` });
            if (!obj.objectId) throw new Error('Viewer file input unavailable');
            await pwCdp.send('DOM.setFileInputFiles', { files: [winFile], objectId: obj.objectId });
          },
        }),
      };
    }

    const loadT0 = Date.now();
    let loadDone = false;
    const loadPromise = openAndWaitInteractive(targetPage, [fixturePath], { timeoutMs: opts.loadTimeoutSec * 1000 })
      .then((t) => { loadDone = true; return { ok: true, timings: t }; })
      .catch((err) => { loadDone = true; return { ok: false, error: String(err?.message ?? err) }; });

    const dialogWatch = (async () => {
      let clicked = false;
      while (!loadDone) {
        await new Promise((r) => setTimeout(r, 800));
        if (loadDone || events.crashed || events.closed) break;
        if (!clicked) {
          const dialog = page.locator('[role=dialog],[role=alertdialog]').filter({ hasText: MEMORY_WARNING });
          if ((await dialog.count().catch(() => 0)) > 0) {
            try {
              await dialog.first().locator('button').filter({ hasText: DIALOG_BUTTONS.continue }).first().click({ timeout: 5000 });
              clicked = true;
            } catch { /* swallow-ok: retry dialog click on next poll */ }
          }
        }
      }
    })();

    const loadOutcome = await loadPromise;
    await dialogWatch;
    if (!loadOutcome.ok && /scene never settled/i.test(loadOutcome.error ?? '')) {
      const settleDeadline = Date.now() + 90_000;
      let settledLate = false;
      let lastSettleDiag = null;
      while (Date.now() < settleDeadline && !events.crashed && !events.closed) {
        const st = await page.evaluate(() => {
          const s = globalThis.__ifc_lite_viewer_store__?.getState();
          const models = [...(s?.models?.values?.() ?? [])];
          const hook = globalThis.__ifc_lite_scene_settled__;
          const sceneSettled = typeof hook === 'function' ? Boolean(hook()) : null;
          const rStats = globalThis.__ifc_lite_render_stats__?.() ?? null;
          const meshes = models.reduce((acc, m) => acc + (m?.geometryResult?.meshes?.length ?? 0), 0);
          return {
            loading: Boolean(s?.loading),
            streaming: Boolean(s?.geometryStreamingActive),
            models: models.length,
            meshes,
            hasHook: typeof hook === 'function',
            sceneSettled,
            hasAdapter: Boolean(rStats?.adapter),
            drawCalls: rStats?.frame?.drawCalls ?? null,
            instancedDrawn: rStats?.frame?.instancedDrawn ?? null,
          };
        }).catch(() => null);
        lastSettleDiag = st;
        if (st && !st.loading && !st.streaming && st.models > 0 && st.sceneSettled === true) {
          settledLate = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      result.settleDiag = { lastSettleDiag, consoleTail: events.console.slice(-15) };
      if (settledLate) {
        loadOutcome.ok = true;
        loadOutcome.note = 'settled after 15s cap';
      }
    }
    result.load = { ...loadOutcome, wallMs: Date.now() - loadT0 };
    if (!loadOutcome.ok) throw new Error(`Model load failed: ${loadOutcome.error}`);

    await page.waitForTimeout(1500);
    result.scene = await page.evaluate(SCENE_STATS);
    result.scene.instancedEntityCount = await page.evaluate(() => {
      const s = globalThis.__ifc_lite_viewer_store__?.getState();
      const models = [...(s?.models?.values?.() ?? [])];
      let compact = 0, flat = 0;
      for (const m of models) {
        for (const mesh of m?.geometryResult?.meshes ?? []) {
          if (mesh?.compact) compact++; else flat++;
        }
      }
      const rStats = globalThis.__ifc_lite_render_stats__?.();
      return { compactMeshes: compact, f32Meshes: flat, instancedDrawn: rStats?.frame?.instancedDrawn ?? null };
    });
    result.scene.compactBeforeClash = await page.evaluate(() => globalThis.__ifc_lite_compact_stats__?.() ?? null);
    result.loadedBaselineOs = snapMem(memMonitor);

    await page.evaluate(() => globalThis.__clashOrbit?.start?.());
    await page.waitForTimeout(1200);
    result.idleOrbit = await page.evaluate(() => globalThis.__clashOrbit?.stop?.());

    result.scenarios = {};
    for (const sc of opts.scenarios) {
      if (events.crashed || events.closed) {
        result.scenarios[sc] = { name: sc, ok: false, crashed: true, reason: 'browser already crashed' };
        continue;
      }
      if (sc === 'all') {
        result.scenarios.all = await runClashScenario(page, memMonitor, events, {
          name: 'all', buttonRegex: /Detect all clashes/i, timeoutSec: opts.timeoutSec,
          outDir, captureActiveScreenshot: !opts.scenarios.includes('leak3'),
        });
        if (!events.crashed && !events.closed) {
          result.compactRightAfterAll = await page.evaluate(() => globalThis.__ifc_lite_compact_stats__?.() ?? null).catch(() => null);
        }
        if (result.scenarios.all.ok && (result.scenarios.all.summary?.clashCount ?? 0) > 0) {
          result.postClashUx = await measurePostClashUx(page, outDir);
        }
      } else if (sc === 'matrix') {
        result.scenarios.matrix = await runClashScenario(page, memMonitor, events, {
          name: 'matrix', buttonRegex: /Discipline matrix/i, timeoutSec: opts.timeoutSec, outDir,
        });
      } else if (sc === 'duplicates') {
        result.scenarios.duplicates = await runClashScenario(page, memMonitor, events, {
          name: 'duplicates', buttonRegex: /Find duplicates/i, timeoutSec: opts.timeoutSec, outDir,
        });
      } else if (sc === 'cancel') {
        result.scenarios.cancel = await runClashScenario(page, memMonitor, events, {
          name: 'cancel', buttonRegex: /Detect all clashes/i, timeoutSec: opts.timeoutSec,
          outDir, cancelAfterMs: 1800,
        });
      } else if (sc === 'leak3') {
        const runs = [];
        for (let k = 1; k <= 3; k++) {
          if (events.crashed || events.closed) break;
          runs.push(await runClashScenario(page, memMonitor, events, {
            name: `leak-run-${k}`, buttonRegex: /Detect all clashes/i, timeoutSec: opts.timeoutSec, outDir,
            settleMs: 2500, captureActiveScreenshot: k === 1,
          }));
        }
        const leakDelta = runs.length === 3 ? memDelta(runs[2].afterOs, runs[0].afterOs) : null;
        result.scenarios.leak3 = { ok: runs.length === 3 && runs.every((r) => r.ok), runs, run3MinusRun1MiB: leakDelta };
      }
    }

    if (!events.crashed && !events.closed) {
      result.compactAfterClash = await page.evaluate(() => globalThis.__ifc_lite_compact_stats__?.() ?? null);
      await page.evaluate(() => globalThis.__ifc_lite_viewer_store__?.getState()?.clearClash?.()).catch(() => {});
      await new Promise((r) => setTimeout(r, 1000));
      result.afterClearOs = snapMem(memMonitor);
      result.afterClearDeltaMiB = memDelta(result.afterClearOs, result.loadedBaselineOs);
    }

    const checks = evaluateTargetChecks(result, opts);
    result.targetChecks = checks;
    result.ok = opts.enforceTargets
      ? Object.values(checks).every(Boolean)
      : checks.scenariosRunOk && checks.coiMatches && checks.nonNullMemory;
  } catch (err) {
    result.fatalError = String(err?.stack ?? err).slice(0, 1500);
    result.ok = false;
  } finally {
    result.pageErrors = events.pageErrors;
    result.consoleErrors = events.console.filter((l) => l.startsWith('[error]') || OOM_RE.test(l)).slice(-40);
    for (const c of cleanups.reverse()) {
      try { await c.fn(); } catch (e) { console.warn(`cleanup ${c.name} failed:`, e?.message ?? e); }
    }
    writeFileSync(resultPath, JSON.stringify(result, null, 2));
  }
  return { result, resultPath, outDir };
}

async function main() {
  const { values } = parseArgs({
    options: {
      dist: { type: 'string', default: 'apps/viewer/dist' },
      fixture: { type: 'string' },
      browser: { type: 'string', default: 'chrome-win' },
      scenarios: { type: 'string', default: 'all,matrix,duplicates,cancel,leak3' },
      'no-coi': { type: 'boolean', default: false },
      'timeout-sec': { type: 'string', default: '180' },
      'load-timeout-sec': { type: 'string', default: '240' },
      'enforce-targets': { type: 'boolean', default: false },
      out: { type: 'string' },
    },
  });
  if (!values.fixture) {
    console.error('Usage: node scripts/perf/clash-1gb-probe.mjs --dist apps/viewer/dist --fixture FILE.ifc [--browser chrome-win|chromium|chromium-hw|firefox] [--scenarios all,matrix,duplicates,cancel,leak3] [--no-coi] [--enforce-targets] [--out DIR]');
    process.exit(2);
  }
  const { result, resultPath } = await runClashProbe({
    dist: values.dist,
    fixture: values.fixture,
    browser: values.browser,
    coi: !values['no-coi'],
    enforceTargets: Boolean(values['enforce-targets']),
    scenarios: values.scenarios.split(',').map((s) => s.trim()).filter(Boolean),
    timeoutSec: Number(values['timeout-sec']),
    loadTimeoutSec: Number(values['load-timeout-sec']),
    out: values.out,
  });
  console.log(JSON.stringify({
    ok: result.ok, browser: result.browser, coi: result.coi, fixture: result.fixture,
    env: result.env,
    fatalError: result.fatalError ?? null,
    load: result.load ? { ok: result.load.ok, wallMs: result.load.wallMs, error: result.load.error ?? null } : null,
    scene: result.scene ?? null,
    loadedBaselineOs: result.loadedBaselineOs,
    idleOrbit: result.idleOrbit,
    scenarios: Object.fromEntries(Object.entries(result.scenarios ?? {}).map(([k, v]) => [k, {
      ok: v.ok, wallMs: v.wallMs, oom: v.oom, crashed: v.crashed, timedOut: v.timedOut,
      fps: v.orbit?.fps, medianCbMs: v.orbit?.medianCbMs, maxDtMs: v.orbit?.maxDtMs,
      peakDeltaMiB: v.peakDeltaMiB, retainedDeltaMiB: v.retainedDeltaMiB,
      cancelLatencyMs: v.cancelLatencyMs, cancelWorkerSettleMs: v.cancelWorkerSettleMs,
      clashCount: v.summary?.clashCount, candidatesExamined: v.summary?.candidatesExamined,
      digest: v.summary?.digest, profile: v.profile ?? null, run3MinusRun1MiB: v.run3MinusRun1MiB,
    }])),
    afterClearDeltaMiB: result.afterClearDeltaMiB ?? null,
    postClashUx: result.postClashUx,
    targetChecks: result.targetChecks ?? null,
    settleDiag: result.settleDiag ?? null,
    compactBeforeClash: result.scene?.compactBeforeClash ?? null,
    compactRightAfterAll: result.compactRightAfterAll ?? null,
    compactAfterClash: result.compactAfterClash ?? null,
    pageErrors: (result.pageErrors ?? []).slice(0, 5),
    consoleErrors: (result.consoleErrors ?? []).slice(0, 10),
    resultPath,
  }, null, 2));
}

if (isMainEntry(import.meta.url)) main();
