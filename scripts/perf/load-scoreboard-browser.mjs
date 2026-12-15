/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Browser lanes of `load-scoreboard.mjs`. One sample = one fresh Chrome
 * process with an empty profile: the cold open (empty IndexedDB), then
 * `warmOpens` reopens in a new page of the same browser (IndexedDB filled).
 * The first reopen streams the cache hit and writes the scene snapshot; the
 * last one is the steady-state warm open the `browser-warm` lane reports.
 *
 * Launch matches `scenoptic-bench.mjs` (headed on a private Xvfb, NVIDIA
 * Vulkan ICD only, because headless Chrome on Pop loses the WebGPU device),
 * plus `--use-webgpu-power-preference=default-high-performance` so the
 * default adapter cannot flip to the Intel iGPU (#8787). The adapter the
 * renderer actually used is recorded per sample.
 *
 * Peak memory: the largest sum of PSS over the profile's Chrome processes,
 * sampled every 250 ms from the input event to readiness (includes the
 * browser's own baseline; PSS does not double-count shared pages). Per-process
 * VmHWM is kept beside it as the OS high-water witness for short peaks.
 */

import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromePids, memoryOf, vramOf } from './scenoptic-bench-sampling.mjs';
import { COUNT_FRAMES, openAndWaitInteractive, openViewerPage, readOutputFingerprint, replacePage, waitCacheWrites, waitSceneSnapshots, webglAroundPick, framesBetween, presentTimes } from './viewer-load-probe.mjs';
import { UI_QUIET_CAP_MS, browserShares, browserStages, expectedCacheTier, failedOpenIndex, gpuUnhealthy, openIdentity, stageShares, uiQuietValue } from './load-scoreboard-stats.mjs';
import { BOOT_OBSERVERS, BOOT_SETTLE_CAP_MS, SHELL_QUIET_CAP_MS, armAfterBootSettled, quietAtArm, readBenchLongTasks, waitShellQuiet, waitUiQuiet } from './viewer-load-boot.mjs';
import { rebaseToArm, waitCacheEntryStable, waitFirstPaint } from './load-scoreboard-lanes.mjs';
import { expectSceneSnapshot, prepareWarmOpen } from './viewer-scene-snapshot.mjs';
import { readGpuHealth } from '../../tests/benchmark/gpu-health.ts';
import { IDENTITY_QUERY, corruptStoredSnapshots, readSceneIdentity, settleIdentityWrites } from './load-scoreboard-identity.mjs';
import { epochWindow, markTraceWindow, startCpuTraceSafe, stopCpuTrace } from './load-scoreboard-cputrace.mjs';
import { outsideOwnCgroup } from './load-scoreboard-host.mjs';
import { INSTR_WRAPPER, laneInstructions, parseInstrSamples } from './load-scoreboard-instr.mjs';
import { CDP_TIMEOUT_MS, CHROME_ARGS, NVIDIA_ICD, cdpChromeArgs, closeProbeContext, openProbeContext, stageFile, withTimeout } from './load-scoreboard-launch.mjs';

/** Lane-name suffix of each arm; the default arm keeps the default lane names. */
export const ARM_LANE_SUFFIX = { quiet: '', 'first-paint': '-early', 'boot-settled': '-settled' };

// The launch flags live with the rest of the launch (load-scoreboard-launch.mjs); kept importable from here.
export { CHROME_ARGS, NVIDIA_ICD, cdpChromeArgs };

/** Translate a local file path to the path Windows Chrome reads over CDP on WSL. */
export function toCdpHostPath(filePath) {
  const real = existsSync(filePath) ? realpathSync(filePath) : resolve(filePath);
  return process.env.WSL_DISTRO_NAME ? execFileSync('wslpath', ['-w', real], { encoding: 'utf8', timeout: 5000 }).trim() : real;
}

/** Over CDP Chrome runs outside this job, so its CPU and stall are unknown: never a measured 0 (settleHostLoad). */
export const CDP_BROWSER_OUTSIDE = Object.freeze({ cpuMs: null, pressureUs: null, reason: 'browser attached over IFC_GPU_CDP_URL runs outside this host job; its CPU is not measured' });

/**
 * waitShellQuiet whose whole wait, over CDP (`cdp`), ends at its cap plus the CDP bound: a renderer busy past that
 * fails the caller, where a local run would mark it capped, since a Chrome that stopped answering looks the same from here.
 */
export function boundedShellQuiet(page, { cdp = false, capMs = SHELL_QUIET_CAP_MS, cdpTimeoutMs = CDP_TIMEOUT_MS } = {}) {
  const quiet = waitShellQuiet(page, { timeoutMs: capMs });
  return cdp ? withTimeout(quiet, capMs + cdpTimeoutMs, 'CDP shell-quiet wait') : quiet;
}

/**
 * Wrap a Playwright Page so `#file-input-*` picks upload host paths over CDP DOM.setFileInputFiles. Playwright's
 * CDPSession.send has no timeout, so every protocol call, the detach and the open's own page reads (short reads,
 * including the readiness result's readback; the readiness wait is waitForFunction with its own timeout) are bounded
 * by `timeoutMs`.
 */
export async function wrapPageForCdpUpload(context, page, { toHostPath = toCdpHostPath, timeoutMs = CDP_TIMEOUT_MS } = {}) {
  const cdp = await withTimeout(context.newCDPSession(page), timeoutMs, 'CDP newCDPSession');
  const send = (method, params) => withTimeout(cdp.send(method, params), timeoutMs, `CDP ${method}`);
  const target = {
    evaluate: (fn, arg) => withTimeout(page.evaluate(fn, arg), timeoutMs, 'CDP page evaluate'),
    waitForFunction: async (fn, arg, options) => {
      const handle = await page.waitForFunction(fn, arg, options);
      return { jsonValue: () => withTimeout(handle.jsonValue(), timeoutMs, 'CDP readiness readback') };
    },
    locator: (selector) => ({
      setInputFiles: async (files) => {
        const list = (Array.isArray(files) ? files : [files]).map(toHostPath);
        // Playwright's own setInputFiles waits for the input to be attached; keep that.
        await page.locator(selector).waitFor({ state: 'attached', timeout: 60000 });
        const { result } = await send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` });
        if (!result?.objectId) throw new Error(`File input ${selector} not found for CDP upload`);
        try { await send('DOM.setFileInputFiles', { files: list, objectId: result.objectId }); } finally {
          await send('Runtime.releaseObject', { objectId: result.objectId }).catch(() => { /* swallow-ok: the session may already be gone */ });
        }
      },
    }),
  };
  return { target, detach: () => withTimeout(cdp.detach(), timeoutMs, 'CDP detach').catch(() => { /* swallow-ok: page or context may already be closed */ }) };
}

export function loadPlaywright(root) {
  const require = createRequire(join(process.env.LOAD_SCOREBOARD_DEPS ?? root, 'package.json'));
  return require('@playwright/test');
}

function vmHwmMiB(pid) {
  try {
    return Number(/^VmHWM:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? NaN) / 1024;
  } catch { return NaN; }
}

/** Sample PSS/RSS of the profile's Chrome processes until `stop()`. */
export function startMemorySampler(profileDir, intervalMs = 250) {
  let pids = chromePids(profileDir), scannedAt = Date.now();
  const peak = { pssMiB: 0, rssMiB: 0, samples: 0, withProcesses: 0 };
  const hwm = new Map();
  const tick = () => {
    if (Date.now() - scannedAt > 1000) { pids = chromePids(profileDir); scannedAt = Date.now(); }
    const m = memoryOf(pids);
    peak.pssMiB = Math.max(peak.pssMiB, m.pssMiB);
    peak.rssMiB = Math.max(peak.rssMiB, m.rssMiB);
    peak.samples++;
    if (pids.length > 0) peak.withProcesses++;
    for (const pid of pids) { const v = vmHwmMiB(pid); if (Number.isFinite(v)) hwm.set(pid, Math.max(hwm.get(pid) ?? 0, v)); }
  };
  tick();
  const timer = setInterval(tick, intervalMs);
  return {
    stop() {
      clearInterval(timer);
      tick();
      const values = [...hwm.values()];
      // No Chrome process found in any tick is no measurement, not 0 MiB.
      const seen = peak.withProcesses > 0;
      return { peakPssMiB: seen ? peak.pssMiB : null, peakRssSumMiB: seen ? peak.rssMiB : null, samples: peak.samples, samplesWithProcesses: peak.withProcesses, intervalMs,
        maxProcessHwmMiB: values.length ? Math.max(...values) : null, processes: values.length };
    },
  };
}

function summarizeOpen(open, memory) {
  const { byGroup } = browserStages(open.trace);
  const { shares, milestones } = browserShares(open.trace, open.interactiveMs);
  return {
    firstGeometryMs: open.firstFrameMs, interactiveMs: open.interactiveMs, geometryMs: open.geometryMs, propsMs: open.propsMs,
    storeSettledMs: open.storeSettledMs, settleQuantized: open.settleQuantized, completeFrameMs: open.completeFrameMs,
    publishPaintMs: open.publishPaintMs, settlePaintMs: open.settlePaintMs, inputDelayMs: open.inputDelayMs, clockFrom: open.clockFrom, pickDelayMs: open.pickDelayMs, interactiveFromChangeMs: open.interactiveFromChangeMs,
    // A capped quiet wait is not a measurement: it is kept as null with the flag (uiQuietValue).
    uiQuietMs: uiQuietValue(open), uiQuietTimedOut: Boolean(open.uiQuietTimedOut), uiQuietRawMs: open.uiQuietMs ?? null,
    longTasksAfterReady: open.longTasksAfterReady ?? null, shell: open.shell ?? null,
    framesToInteractive: open.framesToInteractive ?? null, ...open.webgl,
    // The mark's settled gate (viewer-load-probe interactiveProbe): the old span rule's value, whether the viewer's
    // settled check held the mark and for how long, and the presented frames from the change event to 3 s past it.
    interactiveMsOldGate: open.interactiveMsOldGate ?? null, sceneSettledCheck: open.sceneSettledCheck ?? null, sceneSettleHeldMs: open.sceneSettleHeldMs ?? null,
    presentTimesFromChangeMs: open.presentTimesFromChangeMs ?? null,
    peakMemoryMiB: memory ? memory.peakPssMiB : null,
    peakMemoryMetric: memory ? 'peak sampled PSS sum over Chrome processes (250 ms), incl. browser baseline' : 'not sampled (timing pass)', memory,
    loadPaths: open.loadPaths, cacheTiers: open.cacheTiers, cacheHit: open.cacheHit, snapshotAdopted: open.snapshotAdopted,
    stageShares: shares, stageGroupShares: stageShares(byGroup, open.interactiveMs), milestones,
    cpuTime: open.cpuTime ?? null, cpuTraceFile: open.cpuTraceFile ?? null,
    trace: open.trace,
  };
}

/**
 * One browser sample (cold + warm opens) for `fixture` on `side`. Never
 * throws: failures are kept as samples with `ok: false` and an error.
 * `pass: 'timing'` takes no memory samples (the 250 ms PSS sampler cost about
 * 12% on Holter); `pass: 'memory'` repeats the sample with the sampler on and
 * is used for peak memory only. Both arm each open on a quiet shell with the
 * main-thread perf counters off (viewer-load-boot.mjs).
 * `arm` names the lanes it produces (`ARM_LANE_SUFFIX`): `'quiet'` is the default lanes.
 * `'first-paint'` is the `-early` lanes (load-scoreboard-lanes.mjs): every open picked at the
 * first paint, timed from the pick. `'boot-settled'` is the `-settled` lanes: every open armed
 * once the viewer reports its idle boot work settled, then on a quiet shell, with the signal
 * re-checked at the arm (`armAfterBootSettled`); a side declaring `bootSignal: false` arms on the
 * quiet shell alone and is reported as a different protocol.
 * Returns { lanes: { 'browser-cold<suffix>', 'browser-warm1<suffix>', 'browser-warm<suffix>' }, warmOpens, meta }.
 */
export async function browserSample({ chromium, executablePath, baseUrl, setRoot, side, fixture, warmOpens, outDir, tag, log, pass = 'timing', arm = 'quiet', cpuTrace = false, instructions = false, cdpTimeoutMs = CDP_TIMEOUT_MS, cdpStageDir = null, uiQuietCapMs = UI_QUIET_CAP_MS, shellQuietCapMs = SHELL_QUIET_CAP_MS, bootSettleCapMs = BOOT_SETTLE_CAP_MS }) {
  const suffix = ARM_LANE_SUFFIX[arm];
  if (suffix === undefined) throw new Error(`unknown arm ${arm}`);
  const early = arm === 'first-paint';
  const coldLane = `browser-cold${suffix}`, warm1Lane = `browser-warm1${suffix}`, warmLane = `browser-warm${suffix}`;
  setRoot(side.dist);
  const cdpUrl = process.env.IFC_GPU_CDP_URL || null;
  // Over CDP the attached Chrome brings its own profile: no local one to create or sample.
  const profileDir = cdpUrl ? null : mkdtempSync(join(tmpdir(), 'load-scoreboard-'));
  const env = cdpUrl ? process.env : { ...process.env, VK_ICD_FILENAMES: NVIDIA_ICD, VK_DRIVER_FILES: NVIDIA_ICD };
  // Opt-in instruction counting (load-scoreboard-instr.mjs): Chrome runs under the counting wrapper; timed pass only.
  const instrOut = !cdpUrl && instructions && pass === 'timing' && process.platform === 'linux' ? `${profileDir}.instr.ndjson` : null;
  if (instrOut) Object.assign(env, { LOAD_SCOREBOARD_INSTR_CHROME: executablePath, LOAD_SCOREBOARD_INSTR_OUT: instrOut });
  const instrWindows = [];
  const query = `?perfTrace=1${side.query ? `&${side.query}` : ''}${pass === 'identity' ? `&${IDENTITY_QUERY}` : ''}`;
  const sizeMB = statSync(fixture.path).size / 2 ** 20;
  const uncached = expectedCacheTier(statSync(fixture.path).size).startsWith('none');
  const timeoutMs = Math.max(15 * 60 * 1000, sizeMB * 12 * 1000);
  const consoleLogs = [];
  const chromeArgs = cdpUrl ? cdpChromeArgs() : CHROME_ARGS;
  const meta = { pass, query, executablePath: cdpUrl ? null : executablePath, chromeArgs, ...(cdpUrl ? { cdpUrl } : {}), pageErrors: [], crashed: false, identityOpens: [] };
  // Declared here, after meta (review #10138): a non-Linux host records why instead of throwing.
  if (instructions && pass === 'timing' && !instrOut) {
    meta.instructionsUnavailable = cdpUrl ? 'instruction counting wraps a local Chrome; unavailable when attaching over IFC_GPU_CDP_URL'
      : `instruction counting supports x86 Linux PMUs cpu / cpu_core+cpu_atom; this host: ${process.platform}`;
  }
  const lanes = { [coldLane]: { lane: coldLane, ok: false } };
  if (warmOpens > 1) lanes[warm1Lane] = { lane: warm1Lane, ok: false };
  if (warmOpens > 0) lanes[warmLane] = { lane: warmLane, ok: false };
  const result = { lanes, warmOpens: [], meta };
  let browser = null, context = null, page = null, phase = 'launch', coldFingerprint = null;
  const watch = (p) => {
    p.on('console', (m) => { if (consoleLogs.length < 5000) consoleLogs.push(m.text()); });
    p.on('pageerror', (e) => meta.pageErrors.push(e.message.slice(0, 300)));
    p.on('crash', () => { meta.crashed = true; });
  };
  const measuredOpen = async (label) => {
    phase = `${label}-shell`;
    // Opt-in CPU trace (plan/side `cpuTrace`): started before the quiet-shell wait, so its start-up cost is not in the open.
    // A failed trace start makes CPU time unavailable for this open; it never fails the load (review #10138).
    const started = cpuTrace && pass === 'timing' ? await startCpuTraceSafe(context, page) : null;
    const tracing = started?.cdp ?? null;
    // Over CDP each arm's whole wait ends at its cap plus the CDP bound (first paint: one rAF, the CDP bound alone).
    const firstPaint = () => (cdpUrl ? withTimeout(waitFirstPaint(page), cdpTimeoutMs, 'CDP first-paint arm') : waitFirstPaint(page));
    const bootSettled = () => { // its waits run back to back
      const armed = armAfterBootSettled(page, { expectSignal: side.bootSignal !== false, timeoutMs: bootSettleCapMs, shellTimeoutMs: shellQuietCapMs });
      return cdpUrl ? withTimeout(armed, bootSettleCapMs + shellQuietCapMs + cdpTimeoutMs, 'CDP boot-settled arm') : armed;
    };
    const shell = early ? await firstPaint()
      : arm === 'boot-settled' ? await bootSettled()
        : await boundedShellQuiet(page, { cdp: Boolean(cdpUrl), capMs: shellQuietCapMs, cdpTimeoutMs });
    phase = label;
    const sampler = pass === 'memory' && !cdpUrl ? startMemorySampler(profileDir) : null;
    const upload = cdpUrl ? await wrapPageForCdpUpload(context, page, { timeoutMs: cdpTimeoutMs }) : null;
    const reads = upload ? upload.target : page; // over CDP its evaluate is bounded, also after the detach
    let open;
    try { open = await openAndWaitInteractive(reads, [staged?.path ?? fixture.path], { timeoutMs }); } finally {
      if (sampler) meta[`${label}Memory`] = sampler.stop();
      await upload?.detach();
    }
    // From in-page timestamps, at the measured boundaries (pick = originAbs .. interactive): canvas frames the viewer
    // rendered, and whether WebGL (the start screen's mark) drew around the pick. A counter that was never installed is null.
    const counters = await reads.evaluate(() => ({ frames: globalThis.__benchFrameTimes ?? null, gl: globalThis.__benchGl ?? null }));
    open.framesToInteractive = framesBetween(counters.frames, open.originAbs, open.originAbs + open.interactiveMs);
    open.presentTimesFromChangeMs = presentTimes(counters.frames, open.originAbs, open.originAbs + open.interactiveMs + 3000);
    open.webgl = webglAroundPick(counters.gl, open.originAbs, open.originAbs + open.interactiveMs);
    // Epoch window of this open for the instruction counter (after the open; not timed).
    // The measured interval of this open (page clock): from the input event, or for the first-paint arm from the
    // first paint (rebaseToArm adds that pick delay to the wall time), to the interactive mark (review #10138).
    const fromAbs = early && Number.isFinite(shell?.armedAtMs) && shell.armedAtMs <= open.originAbs ? shell.armedAtMs : open.originAbs;
    const toAbs = open.originAbs + open.interactiveMs;
    if (instrOut) { const w = await epochWindow(page, fromAbs, toAbs); if (w) instrWindows.push({ label, window: w }); }
    // A mark created now with an earlier startTime gets its trace ts from that startTime (Chrome; args.data.callTime holds the creation time).
    const markError = tracing ? await markTraceWindow(reads, fromAbs, toAbs, open.originAbs) : null; // bounded over CDP
    // Its polls run at the page's pace (raw page); over CDP the whole wait still ends at its cap plus a CDP bound, so a
    // Chrome that stopped answering reaches catch and finally.
    const uiQuiet = waitUiQuiet(page, open.originAbs + open.interactiveMs, open.originAbs, { timeoutMs: uiQuietCapMs });
    Object.assign(open, { shell }, await (cdpUrl ? withTimeout(uiQuiet, uiQuietCapMs + cdpTimeoutMs, 'CDP UI-quiet wait') : uiQuiet));
    if (!early) Object.assign(shell, quietAtArm(await reads.evaluate(readBenchLongTasks), shell.armAbs));
    if (tracing) Object.assign(open, await stopCpuTrace(tracing, { spans: open.trace, file: join(outDir, `${tag}-${label}.cputrace.json.gz`) }));
    if (started && !tracing) open.cpuTime = { error: started.error };
    if (markError) open.cpuTime = { error: markError };
    if (early) open = rebaseToArm(open);
    const memory = meta[`${label}Memory`] ?? null;
    // Identity pass (untimed, flag on): what the scene holds after this open, for the reopen verdict.
    if (pass === 'identity') meta.identityOpens.push({ label, identity: await readSceneIdentity(page) });
    const fingerprint = await readOutputFingerprint(page); // may hash every mesh byte: its own pace, as the identity read
    const f0 = (v) => (Number.isFinite(v) ? v.toFixed(0) : 'n/a');
    log?.(`  ${tag} ${pass} ${label}: first ${f0(open.firstFrameMs)} ms, interactive ${f0(open.interactiveMs)} ms, ui quiet ${open.uiQuietTimedOut ? 'capped' : `${f0(open.uiQuietMs)} ms`}, input delay ${f0(open.inputDelayMs)} ms${memory ? `, peak PSS ${f0(memory.peakPssMiB)} MiB` : ''}, path ${open.loadPaths.join(',')}`);
    const { identity, elements, identitySource } = openIdentity({ label, fingerprint, coldFingerprint });
    if (label === 'cold') coldFingerprint = fingerprint;
    // Per-element hashes go to their own file (large); the row keeps the partition-independent identity.
    if (pass === 'timing') writeFileSync(join(outDir, `${tag}-${label}.elements.json`), JSON.stringify(elements));
    return { ...summarizeOpen(open, memory), fingerprint: identity, identitySource,
      models: fingerprint.map(({ elements: _e, ...rest }) => rest) };
  };
  // Over CDP from WSL the fixture is copied to Windows' own temp dir first, untimed, so the cold open does not read it
  // through \\wsl.localhost (9P). Without a Windows temp dir (or off WSL) it is read where it is.
  let staged = null;
  // Over CDP a stalled remote Chrome may never answer a GPU-health read or a screenshot: bounded, so the sample ends.
  const cdpBound = (p, what) => (cdpUrl ? withTimeout(p, cdpTimeoutMs, what) : p);
  try {
    if (cdpUrl) staged = stageFile(fixture.path, cdpStageDir); // the run's stage dir (runLaunch); null: read where it is
    ({ browser, context } = await openProbeContext({ chromium, mode: cdpUrl ? 'cdp' : 'local', profileDir, env,
      executablePath: instrOut ? INSTR_WRAPPER : executablePath, timeoutMs: cdpTimeoutMs }));
    meta.browserVersion = (browser ?? context.browser())?.version() ?? null;
    await context.addInitScript(COUNT_FRAMES);
    await context.addInitScript(BOOT_OBSERVERS, { countersOff: true });
    page = context.pages()[0] ?? await context.newPage();
    watch(page);
    phase = 'boot';
    page = await openViewerPage(context, `${baseUrl}/${query}`);
    lanes[coldLane] = { lane: coldLane, ok: true, ...(await measuredOpen('cold')) };
    meta.adapter = await cdpBound(page.evaluate(() => globalThis.__ifc_lite_render_stats__?.()?.adapter ?? null), 'CDP adapter read')
      .catch((e) => ({ error: String(e) })); // metadata only: a stalled read does not fail the sample
    meta.gpuHealthCold = await cdpBound(readGpuHealth(page, consoleLogs), 'CDP GPU health').catch((e) => ({ error: String(e) }));
    if (gpuUnhealthy(meta.gpuHealthCold) || meta.crashed) {
      throw new Error(meta.crashed ? 'renderer crashed' : gpuUnhealthy(meta.gpuHealthCold));
    }
    if (warmOpens > 0) {
      // Every step that prepares reopen i is attributed to open i (`warm<i>-prep`), so a
      // failure there taints that open and later ones, never an earlier clean open.
      phase = 'warm1-prep';
      meta.cacheWriteSettled = await waitCacheWrites(page);
      for (let i = 1; i <= warmOpens; i++) {
        phase = `warm${i}-prep`;
        // Uncached tiers never write a snapshot: waiting for one cost 60 s per sample (H6).
        // The viewer's own rule decides whether a snapshot will be written (viewer-scene-snapshot.mjs).
        meta.snapshotExpected = expectSceneSnapshot({ query, files: 1, cached: !uncached });
        // A reopen whose cache write or expected snapshot is missing fails as that open (warm<i>-prep).
        const prep = await prepareWarmOpen({ open: i, cacheWriteSettled: meta.cacheWriteSettled, snapshotExpected: meta.snapshotExpected,
          waitSnapshot: () => waitSceneSnapshots(page),
          // A snapshot captured at the end of the cold load is there or not before the first reopen, never racing it.
          waitEntryStable: () => (uncached ? Promise.resolve({ skipped: 'uncached tier: no cache entry is written' }) : waitCacheEntryStable(page)) });
        if (i === 1) meta.entryBeforeWarm1 = prep.entry ?? null;
        if (prep.snapshotWritten !== undefined) meta.snapshotWritten = prep.snapshotWritten;
        if (prep.failure) throw new Error(prep.failure);
        // Harness proof only: an altered stored snapshot must read RESTORE MISMATCH in the identity pass.
        if (pass === 'identity') {
          // The viewer writes its snapshot in an idle period after interactive, often after the identity read
          // above: wait for every cache write to close, then take the written signatures into this open's record.
          // Only then may the control alter the stored snapshot (a pending write would overwrite the alteration).
          meta.identityWritesSettled = await waitCacheWrites(page);
          // A write still pending could overwrite the control's alteration or miss its signature: no verdict from this reopen on.
          if (meta.identityWritesSettled !== true) throw new Error('identity pass: cache writes did not settle before the reopen');
          await settleIdentityWrites(page, meta.identityOpens.at(-1));
          if (process.env.LOAD_SCOREBOARD_CORRUPT_SNAPSHOT === '1') {
            const corrupted = { open: i, ...(await corruptStoredSnapshots(page, i)) };
            (meta.corrupted ??= []).push(corrupted);
            // A control that altered nothing where a snapshot is stored proves nothing: fail the reopen (review #9863).
            if (!uncached && !(corrupted.altered > 0)) throw new Error(`identity control altered no stored snapshot (${corrupted.error ?? 'none found'})`);
          }
        }
        await replacePage(context, page);
        page = context.pages().at(-1);
        watch(page);
        phase = `warm${i}`;
        page = await openViewerPage(context, `${baseUrl}/${query}`);
        const warm = await measuredOpen(`warm${i}`);
        result.warmOpens.push({ open: i, interactiveMs: warm.interactiveMs, firstGeometryMs: warm.firstGeometryMs, loadPaths: warm.loadPaths,
          snapshotAdopted: warm.snapshotAdopted, peakMemoryMiB: warm.peakMemoryMiB });
        // The lane keeps its name whatever path the reopen took; the snapshot state is recorded beside it.
        if (i === 1) Object.assign(warm, { snapshotPresentBeforeOpen: meta.entryBeforeWarm1?.snapshotPresent ?? null, cacheEntryStable: meta.entryBeforeWarm1?.stable ?? null });
        if (i === 1 && warmOpens > 1) lanes[warm1Lane] = { lane: warm1Lane, ok: true, ...warm };
        if (i === warmOpens) lanes[warmLane] = { lane: warmLane, ok: true, ...warm };
      }
    }
    // A loss seen only at the end cannot be placed in one reopen: it taints every warm open.
    phase = 'warm1';
    meta.gpuHealth = await cdpBound(readGpuHealth(page, consoleLogs), 'CDP GPU health').catch((e) => ({ error: String(e) }));
    meta.vramMiB = cdpUrl ? null : vramOf(chromePids(profileDir));
    if (gpuUnhealthy(meta.gpuHealth)) throw new Error(gpuUnhealthy(meta.gpuHealth));
    if (meta.crashed) throw new Error('renderer crashed');
  } catch (err) {
    const error = `${phase}: ${String(err?.message ?? err).slice(0, 600)}`;
    log?.(`  ${tag} FAILED ${error}`);
    if (page) {
      await cdpBound(page.screenshot({ path: join(outDir, `FAILED-${tag}.png`) }), 'CDP screenshot')
        .catch(() => { /* swallow-ok: the failure screenshot is a best-effort extra; the sample's error is recorded */ });
    }
    // A cold read that already failed is the answer (over CDP it timed out: reading again would wait a second bound).
    if (!meta.gpuHealth && meta.gpuHealthCold?.error) meta.gpuHealth = meta.gpuHealthCold;
    if (!meta.gpuHealth && page) meta.gpuHealth = await cdpBound(readGpuHealth(page, consoleLogs), 'CDP GPU health').catch((e) => ({ error: String(e) }));
    // A failure taints every lane of this sample that had not already finished cleanly before it.
    // A failure taints the open it happened in and every later one; earlier clean opens keep their result.
    const failedOpen = failedOpenIndex(phase);
    const index = { [coldLane]: 0, [warm1Lane]: 1, [warmLane]: warmOpens };
    for (const [name, lane] of Object.entries(lanes)) if (index[name] >= failedOpen) lanes[name] = { ...lane, ok: false, error };
  } finally {
    // The browser process runs in its own systemd scope: its CPU is this sample's, not foreign (settleHostLoad).
    if (cdpUrl) meta.browserOutside = { ...CDP_BROWSER_OUTSIDE };
    else {
      try { meta.browserOutside = outsideOwnCgroup(chromePids(profileDir)); } catch (err) { meta.browserOutside = { cpuMs: null, pressureUs: null, error: String(err?.message ?? err).slice(0, 200) }; }
    }
    // A local close is unbounded as before (the profile is removed after it); a remote one may never answer.
    await closeProbeContext({ browser, context, mode: cdpUrl ? 'cdp' : 'local', timeoutMs: cdpTimeoutMs });
    meta.stagedLeftover = staged?.cleanup() ?? null;
    if (meta.stagedLeftover) log?.(`  ${tag} WARNING: staged fixture copy left behind: ${meta.stagedLeftover}`);
    if (profileDir) rmSync(profileDir, { recursive: true, force: true });
    writeFileSync(join(outDir, `${tag}.console.log`), consoleLogs.join('\n'));
    if (instructions && pass === 'timing') {
      // The wrapper writes its last totals when Chrome has exited; the open windows were taken from the page. Every lane
      // carries a figure or the reason it has none (non-Linux, permissions, wrapper output).
      const parsed = instrOut ? parseInstrSamples(existsSync(instrOut) ? readFileSync(instrOut, 'utf8') : '') : null;
      const laneOf = { cold: coldLane, warm1: warmOpens > 1 ? warm1Lane : warmLane, [`warm${warmOpens}`]: warmLane };
      try {
        laneInstructions(lanes, { parsed, unavailable: instrOut ? null : meta.instructionsUnavailable, windows: instrWindows.map(({ label, window }) => ({ lane: laneOf[label], window })) });
      } catch (err) {
        laneInstructions(lanes, { unavailable: `instruction figures failed: ${String(err?.message ?? err).slice(0, 200)}` });
      }
      if (parsed?.unavailable) meta.instructionsUnavailable = parsed.unavailable;
      if (instrOut) rmSync(instrOut, { force: true });
    }
  }
  return result;
}
