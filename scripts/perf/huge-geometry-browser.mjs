/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Browser plumbing of the huge-geometry harness (scripts/perf/huge-geometry.md):
 * one fresh Chrome process and profile per run on the host's real GPU,
 * process memory sampling, and failure evidence (crash, device loss, store
 * error, timeout).
 *
 * GPU: chrome-headless-shell (Playwright's bundled one) with Vulkan, the
 * launch `ifc-gpu-check --probe` proves on Pop, plus the high-performance
 * adapter pin. Do not force the NVIDIA Vulkan ICD (VK_ICD_FILENAMES): its
 * GLX-backed library fails headless and Chrome silently falls back to
 * SwiftShader. Any software adapter (SwiftShader, llvmpipe, fallback) fails
 * the run up front: such numbers do not count.
 */

import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromePids, vramOf } from './scenoptic-bench-sampling.mjs';
import { DEVICE_LOSS_PATTERNS, isSoftwareAdapter } from './retained-qual-browser.mjs';
import { DIALOG_MARKS, NOTICES, PAGE_PROBE } from './oom-load-probe-page.mjs';
import { DIALOG_BUTTONS, MEMORY_WARNING, withTimeout } from './oom-load-probe-lib.mjs';
import { COUNT_FRAMES, openAndWaitInteractive, openViewerPage } from './viewer-load-probe.mjs';
import { HARNESS_INIT } from './huge-geometry-page.mjs';
import { shownFrames } from './huge-geometry-report.mjs';

export const ROOT = new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
export const MAX_TIMEOUT_MS = 2 ** 31 - 1;
export const VIEWPORT = Object.freeze({ width: 1600, height: 900 });
/** `ifc-gpu-check`'s Pop launch (IFC_GPU_CHROME_ARGS) plus the high-performance adapter pin. */
export const DEFAULT_GPU_ARGS = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-features=Vulkan', '--use-angle=vulkan'];

function invalidNumber(name, expected, usage) {
  console.error(`--${name} must be ${expected}`);
  console.error(usage);
  process.exit(2);
}

export function positiveFinite(name, raw, usage) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) invalidNumber(name, 'a positive finite number', usage);
  return value;
}

export function nonNegativeInteger(name, raw, usage) {
  const value = Number(raw);
  if (!raw.trim() || !Number.isInteger(value) || value < 0) invalidNumber(name, 'a non-negative integer', usage);
  return value;
}

export function positiveInteger(name, raw, usage) {
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) invalidNumber(name, 'a positive integer', usage);
  return value;
}

export function loadPlaywright() {
  return createRequire(join(ROOT, 'package.json'))('@playwright/test');
}

/** `promise`, or a rejection naming `what` after `ms` (the timer is cleared once the promise settles). */
export const bounded = (promise, ms, what = 'step') => withTimeout(promise, ms, () => { throw new Error(`${what} timed out after ${ms} ms`); });

export function gpuArgs() {
  const fromHelper = (process.env.IFC_GPU_CHROME_ARGS ?? '').split(/\s+/).filter(Boolean);
  return [...(fromHelper.length ? fromHelper : DEFAULT_GPU_ARGS), '--use-webgpu-power-preference=default-high-performance',
    '--no-first-run', '--hide-scrollbars', '--enable-precise-memory-info'];
}

/** Race an operation against a Node-side deadline, closing only its owning context on expiry. */
async function withLoadDeadline(operation, { timeoutMs, context, onTimeout = () => {} }) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new RangeError(`load timeout must be positive and at most ${MAX_TIMEOUT_MS} ms`);
  }
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      const result = { ok: false, timedOut: `hard per-load timeout after ${Math.round(timeoutMs / 1000)} s`, harnessTimeout: true };
      onTimeout();
      void Promise.resolve().then(() => context.close()).catch(() => {});
      resolve(result);
    }, timeoutMs);
  });
  try { return await Promise.race([Promise.resolve().then(operation), timeout]); }
  finally { clearTimeout(timer); }
}

/**
 * `HUGE_GEOMETRY_GLOBALS="__IFC_LITE_X=1,__IFC_LITE_Y=0"` sets viewer perf
 * globals before boot, so one build can A/B a runtime flag (spike lanes).
 * Only `__IFC_LITE_*` names with numeric values are accepted.
 */
export function pageGlobalsInit(raw = process.env.HUGE_GEOMETRY_GLOBALS ?? '') {
  const pairs = raw.split(',').map((x) => x.trim()).filter(Boolean).map((x) => x.split('='));
  for (const [k, v] of pairs) if (!/^__IFC_LITE_[A-Z0-9_]+$/.test(k ?? '') || !/^-?\d+(\.\d+)?$/.test(v ?? '')) throw new Error(`bad HUGE_GEOMETRY_GLOBALS entry ${k}=${v}`);
  return pairs.length ? [pairs.map(([k, v]) => `globalThis.${k} = ${Number(v)};`).join('\n')] : [];
}

/** Launch a fresh persistent profile; returns `{ context, page, profileDir, events, close }`. */
export async function launchGpu({ viewport = VIEWPORT, extraInit = [] } = {}) {
  const { chromium } = loadPlaywright();
  const profileDir = mkdtempSync(join(tmpdir(), 'huge-geometry-profile-'));
  // On the PC, ifc-gpu-check starts Windows Chrome on the real GPU and exports IFC_GPU_CDP_URL: attach to it
  // (a fresh context per run). Per-process memory sampling is Linux-only and stays empty there.
  const cdpUrl = process.env.IFC_GPU_CDP_URL;
  const browser = cdpUrl ? await chromium.connectOverCDP(cdpUrl) : null;
  const context = browser
    ? await browser.newContext({ viewport })
    : await chromium.launchPersistentContext(profileDir, { headless: true, viewport, args: gpuArgs(), timeout: 60000 });
  const owned = browser ? null : trackChromeProcesses(profileDir);
  owned?.();
  const closeContext = () => {
    owned?.();
    return context.close();
  };
  const shared = `globalThis.__hgShownFrames = ${shownFrames.toString()};`; // the report's frame filter, for live HUDs
  for (const script of [COUNT_FRAMES, DIALOG_MARKS, HARNESS_INIT, shared, ...pageGlobalsInit(), ...extraInit]) await context.addInitScript(script);
  const page = context.pages()[0] ?? await context.newPage();
  const events = { console: [], pageErrors: [], crashed: false, closed: false };
  page.on('console', (m) => { if (events.console.length < 5000) events.console.push(`[${m.type()}] ${m.text().slice(0, 600)}`); });
  page.on('pageerror', (e) => events.pageErrors.push(String(e).slice(0, 2000)));
  page.on('crash', () => { events.crashed = true; });
  page.on('close', () => { events.closed = true; });
  return { context, page, profileDir, events, closeContext, version: (browser ?? context.browser())?.version() ?? null, windowsPaths: Boolean(cdpUrl),
    async close() {
      try { await bounded(closeContext(), 30000, 'browser close'); }
      catch (err) { console.warn(`huge-geometry: browser close: ${err.message}`); }
      const contextLeaked = browser ? browser.contexts().includes(context) : false;
      // A CDP-attached browser stays up for the next run: close() only disconnects it, which lets node exit.
      if (browser) { try { await browser.close(); } catch (err) { console.warn(`huge-geometry: CDP disconnect: ${err.message}`); } }
      const deadline = Date.now() + 5000;
      let leakedPids = owned?.() ?? [];
      while (leakedPids.length && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        leakedPids = owned?.() ?? [];
      }
      if (contextLeaked || leakedPids.length) {
        console.error(`huge-geometry: Chrome leak for owned profile ${profileDir}: ${contextLeaked ? 'CDP context survived close' : leakedPids.join(',')}`);
        return { contextLeaked, leakedPids, profileDir };
      }
      rmSync(profileDir, { recursive: true, force: true });
      return { contextLeaked: false, leakedPids, profileDir };
    } };
}

function readProcessTable() {
  const processes = new Map();
  for (const entry of readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
      const fields = stat.slice(stat.lastIndexOf(') ') + 2).split(' ');
      processes.set(Number(entry), { state: fields[0], parent: Number(fields[1]), group: Number(fields[2]), start: fields[19] });
    } catch { /* exited between readdir and read */ }
  }
  return processes;
}

/** Remember observed process identities and dedicated browser groups across reparenting. */
export function trackChromeProcesses(profileDir, sample = readProcessTable, roots = chromePids) {
  const owned = new Map();
  const groups = new Set();
  const scan = () => {
    const table = sample();
    for (const [pid, start] of owned) if (table.get(pid)?.start !== start) owned.delete(pid);
    for (const pid of roots(profileDir)) {
      const process = table.get(pid);
      if (!process) continue;
      owned.set(pid, process.start);
      if (process.group === pid) groups.add(pid);
    }
    for (const group of groups) {
      if (table.has(group) && !owned.has(group)) groups.delete(group);
      else if (![...table.values()].some((process) => process.group === group)) groups.delete(group);
    }
    for (let grew = true; grew;) {
      grew = false;
      for (const [pid, process] of table) {
        if (owned.has(pid) || !(owned.has(process.parent) || groups.has(process.group))) continue;
        owned.set(pid, process.start);
        grew = true;
      }
    }
    return [...owned.keys()].filter((pid) => table.get(pid)?.state !== 'Z');
  };
  return scan;
}

/** The profile's browser process(es) plus every descendant. */
export function chromeTree(profileDir) {
  return trackChromeProcesses(profileDir)();
}

const processType = (pid) => {
  try {
    const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    const t = /--type=([\w-]+)/.exec(cmd)?.[1] ?? 'browser';
    return t === 'utility' ? 'utility' : t;
  } catch { return null; }
};
const pssOf = (pid) => {
  try { return Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))?.[1] ?? 0) / 1024; }
  catch { return 0; }
};

/**
 * Sample PSS per Chrome process type, the main thread's JS heap (CDP) and,
 * every `vramEveryMs`, NVIDIA VRAM of the profile's processes. `stop()`
 * returns peaks and the last sample.
 */
export function startSampler(profileDir, cdp, { intervalMs = 250, vramEveryMs = 2000 } = {}) {
  // null until sampled: an unsampled metric (process memory on CDP-attached Windows Chrome) is absent, not 0.
  const peak = { totalPssMiB: null, rendererPssMiB: null, gpuPssMiB: null, jsHeapMiB: null, vramMiB: null };
  let last = null, pids = [], scanned = 0, vramAt = 0, busy = false, samples = 0;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      if (Date.now() - scanned > 1000) { pids = chromeTree(profileDir); scanned = Date.now(); }
      const by = {};
      for (const pid of pids) { const t = processType(pid); if (t) by[t] = (by[t] ?? 0) + pssOf(pid); }
      const total = Object.values(by).reduce((a, b) => a + b, 0);
      let jsHeapMiB = last?.jsHeapMiB ?? null;
      try {
        const m = await withTimeout(cdp.send('Performance.getMetrics'), 1500, () => null);
        const v = m?.metrics?.find((x) => x.name === 'JSHeapUsedSize')?.value;
        if (Number.isFinite(v)) jsHeapMiB = v / 2 ** 20;
      } catch { jsHeapMiB = last?.jsHeapMiB ?? null; /* page busy or gone: keep the previous value */ }
      let vramMiB = last?.vramMiB ?? null;
      if (Date.now() - vramAt > vramEveryMs) { vramAt = Date.now(); vramMiB = vramOf(pids); }
      const procs = pids.length > 0; // no visible Chrome processes: PSS was not sampled
      last = { t: Date.now(), totalPssMiB: procs ? total : null, rendererPssMiB: procs ? by.renderer ?? 0 : null,
        gpuPssMiB: procs ? by['gpu-process'] ?? 0 : null, jsHeapMiB, vramMiB, byType: by };
      for (const k of Object.keys(peak)) if (Number.isFinite(last[k])) peak[k] = Math.max(peak[k] ?? -Infinity, last[k]);
      samples++;
    } finally { busy = false; }
  };
  const timer = setInterval(() => { void tick(); }, intervalMs);
  void tick();
  return { peek: () => last, async stop() { clearInterval(timer); await tick(); return { peak, last, samples }; } };
}

/** Classify a failed load from its evidence. Order matters: the most specific symptom wins. */
export function classifyFailure({ crashed, deviceLost, storeError, pageErrors, timedOut, loadError = null, console: lines }) {
  const text = [storeError ?? '', loadError ?? '', ...(pageErrors ?? []), ...(lines ?? []).filter((l) => l.startsWith('[error]'))].join('\n');
  if (crashed) return { kind: 'renderer-crash', detail: 'page crashed (tab killed: OOM or renderer fault)' };
  if (deviceLost) return { kind: 'device-lost', detail: deviceLost };
  if (/out of memory|memory access out of bounds|Array buffer allocation failed|WebAssembly\.Memory|could not allocate memory|RangeError: Invalid array length|Invalid typed array length/i.test(text)) {
    return { kind: 'out-of-memory', detail: text.split('\n').find((l) => /memory|allocation|Invalid (typed )?array length/i.test(l))?.slice(0, 600) ?? text.slice(0, 600) };
  }
  if (storeError) return { kind: 'load-error', detail: String(storeError).slice(0, 600) };
  if (timedOut) return { kind: 'timeout', detail: timedOut };
  if (pageErrors?.length) return { kind: 'page-error', detail: pageErrors[0].slice(0, 600) };
  if (loadError) return { kind: 'load-error', detail: loadError };
  return { kind: 'unknown', detail: 'load did not complete' };
}

const deviceLossLine = (lines) => lines.find((l) => DEVICE_LOSS_PATTERNS.some((re) => re.test(l))) ?? null;

/**
 * Open the viewer, verify a hardware adapter, load `files` through the
 * canonical file input (`useIfcLoader.loadFile`) and wait until fully
 * interactive, or fail with evidence. A pre-load memory warning is answered
 * with "Continue loading" so the ladder reaches the real failure point.
 * `url` replaces the default `${baseUrl}/?perfTrace=1` (a viewer elsewhere, or extra query flags).
 */
export async function loadModel(session, baseUrl, files, { timeoutMs, url = null }) {
  const { page, context, events } = session;
  let started = Date.now();
  let adapter = null, settled = false, deadlineExpired = false, continued = 0;
  const first = await withLoadDeadline(async () => {
    await openViewerPage(context, url ?? `${baseUrl}/?perfTrace=1`);
    if (deadlineExpired) return null;
    adapter = await page.evaluate(async () => {
      const a = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
      if (!a) return null;
      const i = a.info ?? {};
      return { vendor: i.vendor ?? '', architecture: i.architecture ?? '', description: i.description ?? '', fallback: a.isFallbackAdapter ?? i.isFallbackAdapter ?? null };
    });
    if (deadlineExpired) return null;
    if (isSoftwareAdapter(adapter)) throw Object.assign(new Error(`software or missing WebGPU adapter: ${JSON.stringify(adapter)}`), { fatal: true });
    started = Date.now();
    // Windows Chrome (PC, CDP) reads uploads by Windows path, and Playwright stats paths on the Node
    // side, so set the converted paths on the input straight through CDP.
    let target = page;
    if (session.windowsPaths) {
      const winFiles = files.map((f) => execFileSync('wslpath', ['-w', f], { encoding: 'utf8' }).trim());
      const cdp = await context.newCDPSession(page);
      target = { evaluate: page.evaluate.bind(page), waitForFunction: page.waitForFunction.bind(page),
        locator: (selector) => ({ setInputFiles: async () => {
          const { result } = await cdp.send('Runtime.evaluate', { expression: `document.querySelector(${JSON.stringify(selector)})` });
          await cdp.send('DOM.setFileInputFiles', { files: winFiles, objectId: result.objectId });
        } }) };
    }
    if (deadlineExpired) return null;
    const loading = openAndWaitInteractive(target, files, { timeoutMs }).then((v) => { settled = true; return { ok: true, value: v }; },
      (err) => { settled = true; return { ok: false, error: err }; });
    const watchdog = (async () => {
      while (!settled && !deadlineExpired) {
        await new Promise((r) => setTimeout(r, 1000));
        if (settled || deadlineExpired) return null;
        if (events.crashed || events.closed) return { ok: false, crashed: true };
        const lost = deviceLossLine(events.console);
        if (lost) return { ok: false, deviceLost: lost };
        let snap = null;
        try { snap = await withTimeout(page.evaluate(PAGE_PROBE), 5000, () => null); }
        catch (err) { if (events.crashed || events.closed) return { ok: false, crashed: true }; console.warn(`huge-geometry: probe: ${err.message}`); }
        if (deadlineExpired) return null;
        if (snap?.error) return { ok: false, storeError: snap.error, snap };
        if (snap) session.lastSnap = snap;
        const dialog = page.locator('[role=dialog],[role=alertdialog]').filter({ hasText: MEMORY_WARNING });
        // Bounded: on a starved page an unbounded locator call held this loop (and the timeout below) for 30+ minutes.
        if (await withTimeout(dialog.count().catch(() => 0), 5000, () => 0)) {
          await dialog.first().locator('button').filter({ hasText: DIALOG_BUTTONS.continue }).first().click({ timeout: 10000 })
            .catch((err) => console.warn(`huge-geometry: memory dialog: ${err.message}`));
          continued++;
        }
        if (Date.now() - started > timeoutMs) return { ok: false, timedOut: `not interactive after ${Math.round(timeoutMs / 1000)} s; open spans: ${(session.lastSnap?.openSpans ?? []).join(', ')}` };
      }
      return null;
    })();
    return Promise.race([loading, watchdog.then((w) => w ?? loading)]);
  }, { timeoutMs, context: { close: session.closeContext ?? (() => context.close()) }, onTimeout: () => { deadlineExpired = true; } });
  const out = { adapter, memoryDialogContinued: continued, wallMs: Date.now() - started };
  if (first.ok) return { ...out, ok: true, timings: first.value };
  if (first.harnessTimeout || first.timedOut) return { ...out, ok: false,
    failure: { kind: 'harness-load-timeout', detail: first.timedOut }, notices: [], lastSnap: session.lastSnap ?? null };
  // Bounded: after a timeout the page's main thread may still be blocked.
  const notices = await withTimeout(page.evaluate(NOTICES).catch(() => []), 10000, () => []);
  // A rejected load is a timeout only when it says so (a destroyed context or an upload failure is not).
  const loadError = first.error ? String(first.error.message ?? first.error).slice(0, 600) : null;
  const failure = classifyFailure({ crashed: first.crashed || events.crashed, deviceLost: first.deviceLost ?? deviceLossLine(events.console),
    storeError: first.storeError, pageErrors: events.pageErrors, timedOut: first.timedOut ?? (/time(d)?\s?out/i.test(loadError ?? '') ? loadError : null),
    loadError, console: events.console });
  return { ...out, ok: false, failure, notices, lastSnap: session.lastSnap ?? null };
}
