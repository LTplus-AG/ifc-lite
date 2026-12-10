#!/usr/bin/env node
/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Real-browser (Chromium + Firefox, real GPU) clash detection benchmark probe
 * for 1 GB+ IFC models.
 *
 * Measures:
 * - Loaded-model baseline OS RAM (PSS / Private / WorkingSet) and idle orbit FPS
 * - Active clash execution across: all-elements Hard (tol 0.002), Discipline matrix,
 *   Find duplicates, mid-run Cancel latency (<100 ms target), and 3-run leak delta
 * - Concurrent live viewport orbit FPS & rAF callback ms while clash is running
 * - Peak additional OS RAM delta above loaded-model baseline
 * - Post-clash UX (virtualized list scroll FPS, grouping switch, focus, highlight)
 * - Deterministic clash-set digest for parity verification
 * - Optional `--no-coi` to verify `!crossOriginIsolated` fallback
 *
 * Usage:
 *   node scripts/perf/clash-1gb-probe.mjs \
 *     --dist apps/viewer/dist \
 *     --fixture /mnt/c/ifc-bench/holter-1gb.ifc \
 *     --browser chrome-win|chromium|firefox \
 *     [--scenarios all,matrix,duplicates,cancel,leak3] \
 *     [--no-coi] [--timeout-sec 180] [--out /mnt/c/ifc-bench/clash/runs/...]
 */

import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync, createReadStream, existsSync, mkdirSync, mkdtempSync,
  readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, extname, join, normalize, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { isMainEntry } from '../lib/is-main-entry.mjs';
import { findFreePort } from './gigabyte-memory-probe-lib.mjs';
import { HARNESS_INIT, SCENE_STATS } from './huge-geometry-page.mjs';
import { DIALOG_BUTTONS, MEMORY_WARNING, withTimeout } from './oom-load-probe-lib.mjs';
import { DIALOG_MARKS, PAGE_PROBE } from './oom-load-probe-page.mjs';
import { collectDescendantPids, parseSmapsRollupBytes, startOsMemoryMonitor } from './os-process-memory.mjs';
import { isSoftwareAdapter } from './retained-qual-browser.mjs';
import { COUNT_FRAMES, openAndWaitInteractive, openViewerPage } from './viewer-load-probe.mjs';

const MiB = 2 ** 20;
const WIN_CHROME = '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe';
const OOM_RE = /out of memory|memory access out of bounds|Array buffer allocation failed|WebAssembly\.Memory|could not allocate memory|RangeError: Invalid array length|Invalid typed array length|unreachable/i;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
};

function loadPlaywright() {
  return createRequire(new URL('../../package.json', import.meta.url))('@playwright/test');
}

function round1(v) {
  return v === null || v === undefined || !Number.isFinite(v) ? null : +v.toFixed(1);
}

function toMiB(bytes) {
  return bytes === null || bytes === undefined || !Number.isFinite(bytes) ? null : +(bytes / MiB).toFixed(1);
}

/** Static viewer HTTP server with configurable COOP/COEP headers (`coi: true|false`). */
async function startClashViewerServer(distDir, { coi = true, port = 0 } = {}) {
  const root = resolve(distDir);
  const server = createHttpServer((req, res) => {
    let pathname;
    try {
      pathname = decodeURIComponent((req.url ?? '/').split('?')[0]);
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (pathname.includes('\0')) { res.writeHead(400).end(); return; }
    if (pathname.endsWith('/')) pathname += 'index.html';
    let file = normalize(join(root, pathname));
    if (!file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    if (!existsSync(file) || statSync(file).isDirectory()) {
      if (extname(pathname)) { res.writeHead(404).end(); return; }
      file = join(root, 'index.html');
      if (!existsSync(file)) { res.writeHead(404).end(); return; }
    }
    const headers = {
      'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
    };
    if (coi) {
      headers['Cross-Origin-Opener-Policy'] = 'same-origin';
      headers['Cross-Origin-Embedder-Policy'] = 'credentialless';
    }
    const stream = createReadStream(file);
    res.on('close', () => { if (!res.writableEnded) stream.destroy(); });
    stream.once('open', () => { res.writeHead(200, headers); stream.pipe(res); });
    stream.on('error', () => { if (!res.headersSent) res.writeHead(500).end(); });
  });
  await new Promise((res, rej) => {
    server.once('error', rej);
    server.listen(port, '127.0.0.1', () => { server.off('error', rej); res(); });
  });
  const actualPort = server.address().port;
  return { server, port: actualPort, baseUrl: `http://127.0.0.1:${actualPort}` };
}

/** Linux `/proc` process-tree OS memory reader by root PID (works for Firefox & Chromium). */
function readLinuxPidTreeMemory(rootPid) {
  if (!rootPid || process.platform !== 'linux') return null;
  let entries;
  try { entries = readdirSync('/proc'); } catch { return null; }
  const parentByPid = new Map();
  let rootAlive = false;
  for (const name of entries) {
    if (!/^\d+$/.test(name)) continue;
    const pid = Number(name);
    if (pid === rootPid) rootAlive = true;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
      const cp = stat.lastIndexOf(')');
      if (cp !== -1) {
        const ppid = Number(stat.slice(cp + 2).split(' ')[1]);
        if (Number.isInteger(ppid)) parentByPid.set(pid, ppid);
      }
    } catch { /* exited */ }
  }
  if (!rootAlive) return null;
  const pids = collectDescendantPids([rootPid], parentByPid);
  let privateBytes = 0, pssBytes = 0, workingSetBytes = 0, procCount = 0;
  for (const pid of pids) {
    try {
      const rollup = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
      const m = parseSmapsRollupBytes(rollup);
      privateBytes += m.privateBytes;
      pssBytes += m.pssBytes;
      workingSetBytes += m.workingSetBytes;
      procCount++;
    } catch { /* exited or unreadable */ }
  }
  return procCount > 0 ? { kind: 'linux-pid-tree', privateBytes, pssBytes, workingSetBytes, procCount } : null;
}

function rawToMiBSnap(m) {
  if (!m) return { pssMiB: null, privateMiB: null, workingSetMiB: null, procCount: 0 };
  return {
    pssMiB: toMiB(m.pssBytes),
    privateMiB: toMiB(m.privateBytes),
    workingSetMiB: toMiB(m.workingSetBytes),
    procCount: m.procCount ?? 0,
  };
}

function startPidTreeMemoryMonitor(rootPid, intervalMs = 100) {
  let latest = readLinuxPidTreeMemory(rootPid);
  const timer = setInterval(() => { latest = readLinuxPidTreeMemory(rootPid); }, intervalMs);
  return {
    latest: () => latest,
    sampleNow: () => { latest = readLinuxPidTreeMemory(rootPid); return latest; },
    stop: () => clearInterval(timer),
  };
}

/**
 * Wraps any OS memory monitor with an independent high-water peak tracker sampled
 * every `peakIntervalMs` so short packing/transfer spikes between outer polls are
 * never missed.
 */
function withPeakTracking(baseMonitor, peakIntervalMs = 100) {
  let peak = { pssMiB: null, privateMiB: null, workingSetMiB: null };
  let sampleCount = 0;
  const absorb = (raw) => {
    const s = rawToMiBSnap(raw);
    if (s.pssMiB !== null || s.privateMiB !== null || s.workingSetMiB !== null) {
      sampleCount++;
      updatePeak(peak, s);
    }
    return s;
  };
  absorb(baseMonitor.sampleNow?.() ?? baseMonitor.latest?.());
  const timer = setInterval(() => {
    absorb(baseMonitor.sampleNow?.() ?? baseMonitor.latest?.());
  }, peakIntervalMs);
  return {
    latest: () => baseMonitor.latest(),
    sampleNow: () => {
      const raw = baseMonitor.sampleNow?.() ?? baseMonitor.latest?.();
      absorb(raw);
      return raw;
    },
    resetPeak: (seedSnap) => {
      peak = seedSnap ? { pssMiB: seedSnap.pssMiB, privateMiB: seedSnap.privateMiB, workingSetMiB: seedSnap.workingSetMiB } : { pssMiB: null, privateMiB: null, workingSetMiB: null };
      absorb(baseMonitor.sampleNow?.() ?? baseMonitor.latest?.());
    },
    getPeak: () => ({ ...peak }),
    sampleCount: () => sampleCount,
    stop: () => {
      clearInterval(timer);
      baseMonitor.stop?.();
    },
  };
}

/** Launch Windows Chrome on RTX GPU with isolated profile and CDP port. */
async function launchWinChrome(cdpPort) {
  if (!existsSync(WIN_CHROME)) throw new Error(`Windows Chrome not found at ${WIN_CHROME}`);
  const tempWin = execFileSync('cmd.exe', ['/c', 'echo %LOCALAPPDATA%'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).replace(/\r/g, '').trim() + '\\Temp';
  const tempWsl = execFileSync('wslpath', ['-u', tempWin], { encoding: 'utf8' }).trim();
  const profileWsl = join(tempWsl, `ifclite-clash-probe-${randomBytes(5).toString('hex')}`);
  mkdirSync(profileWsl, { recursive: true });
  const profileWin = execFileSync('wslpath', ['-w', profileWsl], { encoding: 'utf8' }).trim();

  const child = spawn(WIN_CHROME, [
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profileWin}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-backgrounding-occluded-windows',
    '--enable-unsafe-webgpu', '--ignore-gpu-blocklist',
    '--window-size=1600,960', '--window-position=40,40',
    'about:blank',
  ], { detached: true, stdio: 'ignore' });
  child.unref();

  const cdpHttpUrl = `http://127.0.0.1:${cdpPort}`;
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${cdpHttpUrl}/json/version`);
      if (r.ok) break;
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  const verify = await fetch(`${cdpHttpUrl}/json/version`);
  if (!verify.ok) throw new Error(`Windows Chrome CDP did not come up on ${cdpHttpUrl}`);

  const dispose = async () => {
    try {
      const ps = `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*--remote-debugging-port=${cdpPort}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`;
      execFileSync('/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe', [
        '-NoProfile', '-NonInteractive', '-InputFormat', 'None', '-Command', ps,
      ], { timeout: 10_000, stdio: 'ignore' });
    } catch { /* best effort */ }
    await new Promise((r) => setTimeout(r, 500));
    try { rmSync(profileWsl, { recursive: true, force: true }); } catch { /* best effort */ }
  };

  return { cdpHttpUrl, profileWsl, profileWin, dispose };
}

/** Page-side init script capturing unhandledrejections + clash orbit helper. */
const CLASH_PROBE_INIT = () => {
  globalThis.__clashProbeErrors = [];
  globalThis.addEventListener('unhandledrejection', (e) => {
    globalThis.__clashProbeErrors.push(`unhandledrejection: ${String(e.reason ?? e).slice(0, 400)}`);
  });

  // Live continuous orbit FPS sampler during active clash detection.
  globalThis.__clashOrbit = {
    active: false,
    rafId: 0,
    frames: [],
    start() {
      const s = globalThis.__ifc_lite_viewer_store__?.getState();
      const cam = s?.cameraCallbacks;
      if (!cam?.getViewpoint || !cam?.applyViewpoint) return false;
      const home = cam.getViewpoint();
      const T = home.target, P = home.position;
      const d = [P.x - T.x, P.y - T.y, P.z - T.z];
      const zUp = Math.abs(home.up.z) >= Math.abs(home.up.y);
      const H = zUp ? 2 : 1;
      const horiz = [0, 1, 2].filter((a) => a !== H);
      const tv = [T.x, T.y, T.z];
      const a0 = Math.atan2(d[horiz[1]], d[horiz[0]]);
      const r = Math.hypot(d[horiz[0]], d[horiz[1]]);

      this.home = home;
      this.active = true;
      this.frames = [];
      this.startTs = performance.now();
      let lastTs = this.startTs;
      let step = 0;

      const tick = (ts) => {
        if (!this.active) return;
        const t0 = performance.now();
        const a = a0 + (step++ * 0.025);
        const pos = [...tv];
        pos[horiz[0]] += r * Math.cos(a);
        pos[horiz[1]] += r * Math.sin(a);
        pos[H] += d[H];
        cam.applyViewpoint({
          ...home,
          position: { x: pos[0], y: pos[1], z: pos[2] },
          target: { x: tv[0], y: tv[1], z: tv[2] },
        }, false);
        const cbMs = performance.now() - t0;
        const dtMs = ts - lastTs;
        lastTs = ts;
        if (this.frames.length < 30000) {
          this.frames.push({ ts, dtMs, cbMs });
        }
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
      return true;
    },
    stop() {
      this.active = false;
      if (this.rafId) cancelAnimationFrame(this.rafId);
      const elapsedMs = performance.now() - (this.startTs ?? performance.now());
      try {
        if (this.home) globalThis.__ifc_lite_viewer_store__?.getState()?.cameraCallbacks?.applyViewpoint?.(this.home, false);
      } catch { /* ignore */ }
      const raw = this.frames.slice(1); // skip first delta
      this.frames = [];
      if (raw.length === 0) {
        return { frames: 0, elapsedMs: +elapsedMs.toFixed(1), fps: 0, medianCbMs: null, p95CbMs: null, maxCbMs: null, medianDtMs: null, p95DtMs: null, maxDtMs: null, stallsOver50ms: 0, stallsOver200ms: 0 };
      }
      const cbs = raw.map((f) => f.cbMs).sort((a, b) => a - b);
      const dts = raw.map((f) => f.dtMs).sort((a, b) => a - b);
      const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];
      return {
        frames: raw.length,
        elapsedMs: +elapsedMs.toFixed(1),
        fps: +(raw.length / Math.max(0.001, elapsedMs / 1000)).toFixed(1),
        medianCbMs: +pct(cbs, 0.5).toFixed(2),
        p95CbMs: +pct(cbs, 0.95).toFixed(2),
        maxCbMs: +cbs[cbs.length - 1].toFixed(2),
        medianDtMs: +pct(dts, 0.5).toFixed(2),
        p95DtMs: +pct(dts, 0.95).toFixed(2),
        maxDtMs: +dts[dts.length - 1].toFixed(2),
        stallsOver50ms: dts.filter((x) => x > 50).length,
        stallsOver200ms: dts.filter((x) => x > 200).length,
      };
    },
  };
};

function snapMem(memMonitor) {
  const m = memMonitor.sampleNow() ?? memMonitor.latest();
  if (!m) return { pssMiB: null, privateMiB: null, workingSetMiB: null, procCount: 0 };
  return {
    pssMiB: toMiB(m.pssBytes),
    privateMiB: toMiB(m.privateBytes),
    workingSetMiB: toMiB(m.workingSetBytes),
    procCount: m.procCount ?? 0,
  };
}

function memDelta(peak, base) {
  const diff = (a, b) => (a !== null && b !== null ? +(a - b).toFixed(1) : null);
  return {
    pssMiB: diff(peak.pssMiB, base.pssMiB),
    privateMiB: diff(peak.privateMiB, base.privateMiB),
    workingSetMiB: diff(peak.workingSetMiB, base.workingSetMiB),
  };
}

function updatePeak(peak, cur) {
  for (const k of ['pssMiB', 'privateMiB', 'workingSetMiB']) {
    if (cur[k] !== null && (peak[k] === null || cur[k] > peak[k])) peak[k] = cur[k];
  }
}

/** Collect bit-exact IEEE-754 clash result digest, per-rule coverage, and counts inside the page. */
async function readClashResultSummary(page) {
  return page.evaluate(() => {
    const s = globalThis.__ifc_lite_viewer_store__?.getState();
    const res = s?.clashRawResult ?? s?.clashResult;
    if (!res) return { hasResult: false, error: s?.clashError ?? null };
    const clashes = res.clashes ?? [];
    const f64Buf = new ArrayBuffer(8);
    const f64View = new Float64Array(f64Buf);
    const u64View = new BigUint64Array(f64Buf);
    const fhex = (v) => {
      if (v === null || v === undefined) return 'none';
      f64View[0] = Number(v);
      return u64View[0].toString(16).padStart(16, '0');
    };
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    const feed = (str) => {
      for (let i = 0; i < str.length; i++) {
        const ch = str.charCodeAt(i);
        h1 ^= ch; h1 = Math.imul(h1, 0x01000193) >>> 0;
        h2 ^= (ch + i) & 0xff; h2 = Math.imul(h2, 0x01000193) >>> 0;
      }
      h1 ^= 10; h1 = Math.imul(h1, 0x01000193) >>> 0;
    };
    for (const c of clashes) {
      const boundsArr = c.bounds?.min && c.bounds?.max ? [...c.bounds.min, ...c.bounds.max] : null;
      const bounds = boundsArr ? boundsArr.map(fhex).join(',') : 'none';
      const pt = c.point ? c.point.map(fhex).join(',') : 'none';
      feed([
        c.id, c.rule ?? '', c.status, c.severity, c.distanceKind ?? '',
        c.a?.model ?? '', c.a?.key ?? '', String(c.a?.ref ?? ''),
        c.b?.model ?? '', c.b?.key ?? '', String(c.b?.ref ?? ''),
        fhex(c.distance), fhex(c.depthFloor), pt, bounds,
      ].join('|'));
    }
    const coverageSummary = (res.ruleCoverage ?? []).map((cov) => ({
      rule: cov.rule,
      candidatesExamined: cov.candidatesExamined ?? 0,
      matchedA: cov.matchedA ?? 0,
      matchedB: cov.matchedB ?? null,
    }));
    for (const cov of coverageSummary) {
      feed(`COV|${cov.rule}|${cov.candidatesExamined}|${cov.matchedA}|${cov.matchedB ?? 'null'}`);
    }
    const candidatesExamined = coverageSummary.reduce((a, c) => a + c.candidatesExamined, 0);
    return {
      hasResult: true,
      error: s?.clashError ?? null,
      clashCount: clashes.length,
      groupCount: s?.clashGroups?.length ?? 0,
      candidatesExamined,
      ruleCoverage: coverageSummary,
      bySeverity: res.summary?.bySeverity ?? null,
      byRule: res.summary?.byRule ?? null,
      digest: `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`,
      truncated: res.truncated ?? null,
    };
  });
}

/** Ensure the Clash panel is open and its Detection controls are expanded. */
async function ensureClashControlsOpen(page) {
  await page.evaluate(() => {
    const s = globalThis.__ifc_lite_viewer_store__?.getState();
    s?.setClashPanelVisible?.(true);
    s?.setClashMode?.('hard');
    s?.setClashTolerance?.(0.002);
  });
  await page.waitForTimeout(250);
  // If detection controls collapsed after an earlier run, expand them.
  const detectAllBtn = page.getByRole('button', { name: /Detect all clashes/i });
  if ((await detectAllBtn.count()) === 0) {
    const toggle = page.locator('button[aria-expanded="false"]').filter({ hasText: /detection/i }).first();
    if ((await toggle.count()) > 0) {
      await toggle.click({ timeout: 5000 });
      await page.waitForTimeout(150);
    }
  }
}

/** Run one clash scenario while orbiting live and sampling OS memory. */
async function runClashScenario(page, memMonitor, events, opts) {
  const { name, buttonRegex, timeoutSec, outDir, captureActiveScreenshot = false, cancelAfterMs = null } = opts;
  await ensureClashControlsOpen(page);
  await page.waitForTimeout(300);

  const baselineOs = snapMem(memMonitor);
  memMonitor.resetPeak?.(baselineOs);
  const peakOs = { ...baselineOs };
  const prevSeq = await page.evaluate(() => globalThis.__ifc_lite_viewer_store__?.getState()?.clashRunSeq ?? 0);
  const prevErrCount = events.pageErrors.length;
  const prevUnhandled = await page.evaluate(() => globalThis.__clashProbeErrors?.length ?? 0);

  const btn = page.getByRole('button', { name: buttonRegex }).first();
  if ((await btn.count()) === 0) {
    return { name, ok: false, reason: `button matching ${buttonRegex} not found` };
  }

  // Start live orbit right before clicking run
  await page.evaluate(() => globalThis.__clashOrbit?.start?.());
  const t0 = Date.now();
  await btn.click({ timeout: 10_000 });

  let started = false;
  let finished = false;
  let cancelled = false;
  let cancelLatencyMs = null;
  let cancelWorkerSettleMs = null;
  let activeShotTaken = false;
  let lastProgress = null;
  let timedOut = false;
  const deadline = t0 + timeoutSec * 1000;

  while (Date.now() < deadline) {
    const m = snapMem(memMonitor);
    updatePeak(peakOs, m);
    if (memMonitor.getPeak) updatePeak(peakOs, memMonitor.getPeak());
    if (events.crashed || events.closed) break;

    const st = await withTimeout(
      page.evaluate(() => {
        const s = globalThis.__ifc_lite_viewer_store__?.getState();
        return {
          running: Boolean(s?.clashRunning),
          seq: s?.clashRunSeq ?? 0,
          progress: s?.clashProgress ?? null,
          error: s?.clashError ?? null,
        };
      }).catch(() => null),
      5000,
      () => null,
    );

    if (st) {
      if (st.running) started = true;
      if (st.progress) lastProgress = st.progress;

      if (captureActiveScreenshot && !activeShotTaken && st.running && (Date.now() - t0 > 600 || (st.progress?.done ?? 0) > 0)) {
        activeShotTaken = true;
        try {
          await withTimeout(page.screenshot({ path: join(outDir, `screenshot-active-${name}.png`) }), 5000, () => null);
        } catch { /* non-fatal */ }
      }

      if (cancelAfterMs !== null && !cancelled && st.running && ((st.progress?.done ?? 0) > 0 || Date.now() - t0 >= cancelAfterMs)) {
        cancelled = true;
        const cancelBtn = page.getByRole('button', { name: /Cancel detection/i }).first();
        const cStart = Date.now();
        if ((await cancelBtn.count()) > 0) {
          await cancelBtn.click({ timeout: 5000 });
        } else {
          await page.evaluate(() => {
            const btns = [...document.querySelectorAll('button')];
            const b = btns.find((x) => /cancel/i.test(x.textContent ?? ''));
            b?.click();
          });
        }
        // Poll tightly (10ms) to measure both UI flag settlement and worker termination settlement!
        while (Date.now() - cStart < 10_000) {
          const cst = await page.evaluate(() => ({
            stillRunning: Boolean(globalThis.__ifc_lite_viewer_store__?.getState()?.clashRunning),
            activeWorkers: typeof globalThis.__ifc_lite_clash_active_workers__ === 'number'
              ? globalThis.__ifc_lite_clash_active_workers__
              : 0,
          })).catch(() => ({ stillRunning: false, activeWorkers: 0 }));
          if (!cst.stillRunning && cancelLatencyMs === null) {
            cancelLatencyMs = Date.now() - cStart;
          }
          if (!cst.stillRunning && cst.activeWorkers === 0) {
            cancelWorkerSettleMs = Date.now() - cStart;
            break;
          }
          await new Promise((r) => setTimeout(r, 10));
        }
        finished = true;
        break;
      }

      if ((started && !st.running) || st.seq > prevSeq) {
        finished = true;
        break;
      }
      // Fast completion before first poll saw running=true
      if (!started && Date.now() - t0 > 1500 && st.seq > prevSeq) {
        finished = true;
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  if (!finished && !events.crashed && !events.closed) {
    timedOut = true;
  }

  const wallMs = Date.now() - t0;
  let orbit = null;
  if (!events.crashed && !events.closed) {
    orbit = await withTimeout(
      page.evaluate(() => globalThis.__clashOrbit?.stop?.()).catch(() => null),
      5000,
      () => null,
    );
  }

  // Let GC / worker release settle briefly, then sample post-run OS memory.
  await new Promise((r) => setTimeout(r, 1200));
  const afterOs = snapMem(memMonitor);
  updatePeak(peakOs, afterOs);
  if (memMonitor.getPeak) updatePeak(peakOs, memMonitor.getPeak());

  const summary = (!events.crashed && !events.closed)
    ? await withTimeout(readClashResultSummary(page).catch(() => ({ hasResult: false })), 5000, () => ({ hasResult: false }))
    : { hasResult: false };

  const newUnhandled = (!events.crashed && !events.closed)
    ? await page.evaluate((prev) => (globalThis.__clashProbeErrors ?? []).slice(prev), prevUnhandled).catch(() => [])
    : [];
  const newPageErrors = events.pageErrors.slice(prevErrCount);
  const consoleOom = events.console.filter((l) => OOM_RE.test(l));
  const oom = events.crashed || consoleOom.length > 0 || newPageErrors.some((e) => OOM_RE.test(e)) || (summary.error && OOM_RE.test(summary.error));

  const pairs = summary.candidatesExamined || lastProgress?.total || 0;
  const pairsPerSec = wallMs > 0 && pairs > 0 ? Math.round((pairs / wallMs) * 1000) : null;

  return {
    name,
    ok: !oom && !timedOut && !events.crashed && !events.closed && !summary.error && newPageErrors.length === 0 && newUnhandled.length === 0 && (cancelAfterMs !== null ? cancelLatencyMs !== null : summary.hasResult),
    wallMs,
    timedOut,
    crashed: events.crashed,
    oom,
    cancelLatencyMs,
    cancelWorkerSettleMs,
    lastProgress,
    pairsPerSec,
    orbit,
    baselineOs,
    peakOs,
    peakDeltaMiB: memDelta(peakOs, baselineOs),
    afterOs,
    retainedDeltaMiB: memDelta(afterOs, baselineOs),
    summary,
    newPageErrors,
    newUnhandled,
  };
}

/** Measure post-clash UI smoothness: virtual list scroll, grouping switch, focus, highlight all. */
async function measurePostClashUx(page, outDir) {
  const result = { scroll: null, groupingSwitchMs: {}, focusMs: null, highlightAllMs: null };
  // 1. Scroll the virtualized clash list while recording rAF FPS
  result.scroll = await page.evaluate(async () => {
    const scroller = [...document.querySelectorAll('div')].find((el) => {
      const style = getComputedStyle(el);
      return (style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 200;
    });
    if (!scroller) return { ok: false, reason: 'no scrollable clash list found' };
    const frames = [];
    const maxScroll = scroller.scrollHeight - scroller.clientHeight;
    let lastTs = performance.now();
    const startTs = lastTs;
    for (let i = 0; i < 60; i++) {
      const t0 = performance.now();
      scroller.scrollTop = Math.floor(((i + 1) / 60) * maxScroll);
      const cbMs = performance.now() - t0;
      const ts = await new Promise((r) => requestAnimationFrame(r));
      frames.push({ dtMs: ts - lastTs, cbMs });
      lastTs = ts;
    }
    scroller.scrollTop = 0;
    const elapsedMs = performance.now() - startTs;
    const cbs = frames.map((f) => f.cbMs).sort((a, b) => a - b);
    const dts = frames.map((f) => f.dtMs).sort((a, b) => a - b);
    const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];
    return {
      ok: true,
      scrollHeight: scroller.scrollHeight,
      frames: frames.length,
      fps: +(frames.length / Math.max(0.001, elapsedMs / 1000)).toFixed(1),
      medianCbMs: +pct(cbs, 0.5).toFixed(2),
      maxCbMs: +cbs[cbs.length - 1].toFixed(2),
      medianDtMs: +pct(dts, 0.5).toFixed(2),
    };
  });

  // 2. Grouping switch timings
  for (const mode of ['typePair', 'rule', 'severity']) {
    const ms = await page.evaluate(async (m) => {
      const t0 = performance.now();
      globalThis.__ifc_lite_viewer_store__?.getState()?.setClashGroupBy?.(m);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return +(performance.now() - t0).toFixed(1);
    }, mode);
    result.groupingSwitchMs[mode] = ms;
  }

  // 3. Focus first clash row + screenshot post-clash inspection
  const focusT0 = Date.now();
  const clicked = await page.evaluate(() => {
    const rowBtn = [...document.querySelectorAll('button')].find((b) => b.querySelector('[data-clash-side]') || /Ifc[A-Z]/.test(b.textContent ?? '') && b.closest('[data-index]'));
    if (!rowBtn) return false;
    rowBtn.click();
    return true;
  });
  if (clicked) {
    await page.waitForTimeout(400);
    result.focusMs = Date.now() - focusT0;
  }
  try {
    await page.screenshot({ path: join(outDir, 'screenshot-post-clash.png') });
  } catch { /* non-fatal */ }

  return result;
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
      // Matches scripts/perf/huge-geometry-browser.mjs DEFAULT_GPU_ARGS: works headless on Pop NVIDIA Vulkan without Xvfb.
      const args = hw
        ? ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-features=Vulkan', '--use-angle=vulkan', '--use-webgpu-power-preference=default-high-performance', '--no-first-run', '--enable-precise-memory-info']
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
    } else if (opts.browser === 'firefox') {
      // Use launchServer() so server.process().pid exposes the real Firefox root PID for OS memory sampling!
      const ffServer = await firefox.launchServer({
        headless: true,
        firefoxUserPrefs: {
          'dom.webgpu.enabled': true,
          'gfx.webgpu.force-enabled': true,
          'gfx.webgpu.ignore-blocklist': true,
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

    // Wire file input (WSL -> Windows path via CDP when using chrome-win)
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

    // Load fixture + auto-continue memory warning dialog if displayed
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
            } catch { /* retry next tick */ }
          }
        }
      }
    })();

    const loadOutcome = await loadPromise;
    await dialogWatch;
    // On 1 GB+ models, GPU scene finalization / instanced shard draining can exceed
    // viewer-load-probe's 15s SCENE_SETTLE_CAP_MS even though the load succeeded; wait
    // up to 90s for `__ifc_lite_scene_settled__()` (or store `models.size >= 1 && !loading`).
    if (!loadOutcome.ok && /scene never settled/i.test(loadOutcome.error ?? '')) {
      const settleDeadline = Date.now() + 90_000;
      let settledLate = false;
      while (Date.now() < settleDeadline && !events.crashed && !events.closed) {
        const st = await page.evaluate(() => {
          const s = globalThis.__ifc_lite_viewer_store__?.getState();
          const models = [...(s?.models?.values?.() ?? [])];
          const hook = globalThis.__ifc_lite_scene_settled__;
          const sceneSettled = typeof hook === 'function' ? Boolean(hook()) : null;
          return {
            loading: Boolean(s?.loading),
            streaming: Boolean(s?.geometryStreamingActive),
            models: models.length,
            complete: models.length > 0 && models.every((m) => m.loadState === 'complete' || m.loadState === undefined),
            sceneSettled,
          };
        }).catch(() => null);
        if (st && !st.loading && !st.streaming && st.complete && (st.sceneSettled === true || (st.sceneSettled === null && result.env?.adapter === null))) {
          settledLate = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 500));
      }
      if (settledLate) {
        loadOutcome.ok = true;
        loadOutcome.note = 'settled after 15s cap';
      }
    }
    result.load = { ...loadOutcome, wallMs: Date.now() - loadT0 };
    if (!loadOutcome.ok) throw new Error(`Model load failed: ${loadOutcome.error}`);

    // Wait 1.5s for post-load GPU/GC settle, then record loaded-model baseline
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
    result.loadedBaselineOs = snapMem(memMonitor);

    // Idle orbit baseline (1.2s)
    await page.evaluate(() => globalThis.__clashOrbit?.start?.());
    await page.waitForTimeout(1200);
    result.idleOrbit = await page.evaluate(() => globalThis.__clashOrbit?.stop?.());

    // Run requested clash scenarios
    result.scenarios = {};
    for (const sc of opts.scenarios) {
      if (events.crashed || events.closed) {
        result.scenarios[sc] = { name: sc, ok: false, crashed: true, reason: 'browser already crashed' };
        continue;
      }
      if (sc === 'all') {
        result.scenarios.all = await runClashScenario(page, memMonitor, events, {
          name: 'all', buttonRegex: /Detect all clashes/i, timeoutSec: opts.timeoutSec,
          outDir, captureActiveScreenshot: true,
        });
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
          outDir, cancelAfterMs: 600,
        });
      } else if (sc === 'leak3') {
        const runs = [];
        for (let k = 1; k <= 3; k++) {
          if (events.crashed || events.closed) break;
          runs.push(await runClashScenario(page, memMonitor, events, {
            name: `leak-run-${k}`, buttonRegex: /Detect all clashes/i, timeoutSec: opts.timeoutSec, outDir,
          }));
        }
        const leakDelta = runs.length === 3 ? memDelta(runs[2].afterOs, runs[0].afterOs) : null;
        result.scenarios.leak3 = { ok: runs.length === 3 && runs.every((r) => r.ok), runs, run3MinusRun1MiB: leakDelta };
      }
    }

    // Measure post-Clear retention after scenarios complete (catches leaked caches / host state).
    if (!events.crashed && !events.closed) {
      await page.evaluate(() => globalThis.__ifc_lite_viewer_store__?.getState()?.clearClash?.()).catch(() => {});
      await new Promise((r) => setTimeout(r, 1000));
      result.afterClearOs = snapMem(memMonitor);
      result.afterClearDeltaMiB = memDelta(result.afterClearOs, result.loadedBaselineOs);
    }

    // Evaluate explicit hard-target gates (Finding #13)
    const primaryMem = (d) => d?.pssMiB ?? d?.privateMiB ?? null;
    const checks = {
      coiMatches: result.env?.crossOriginIsolated === opts.coi,
      nonNullMemory: primaryMem(result.loadedBaselineOs) !== null,
      realGpu: opts.browser === 'chromium' ? Boolean(result.env?.adapter) : (Boolean(result.env?.adapter) && !result.env?.isSoftwareGpu),
      scenariosRunOk: Object.values(result.scenarios).every((s) => s?.ok),
    };
    const allSc = result.scenarios.all;
    if (allSc) {
      const peakDelta = primaryMem(allSc.peakDeltaMiB);
      checks.peakDeltaLe512MiB = peakDelta !== null && peakDelta <= 512;
      checks.wallLe15s = allSc.wallMs !== undefined && allSc.wallMs <= 15_000;
      const longEnough = (allSc.orbit?.elapsedMs ?? 0) >= 400;
      checks.orbitSmooth = Boolean(allSc.orbit)
        && allSc.orbit.medianCbMs !== null && allSc.orbit.medianCbMs < 4
        && (longEnough ? allSc.orbit.fps >= 55 : (allSc.orbit.maxDtMs ?? 999) < 50);
    }
    const cancelSc = result.scenarios.cancel;
    if (cancelSc) {
      checks.cancelLt100ms = cancelSc.cancelLatencyMs !== null && cancelSc.cancelLatencyMs < 100
        && (cancelSc.cancelWorkerSettleMs === null || cancelSc.cancelWorkerSettleMs < 100);
    }
    const leakSc = result.scenarios.leak3;
    if (leakSc) {
      const leakD = primaryMem(leakSc.run3MinusRun1MiB);
      checks.leak3Zero = leakD !== null && Math.abs(leakD) <= 32;
    }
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
      digest: v.summary?.digest, run3MinusRun1MiB: v.run3MinusRun1MiB,
    }])),
    afterClearDeltaMiB: result.afterClearDeltaMiB ?? null,
    postClashUx: result.postClashUx,
    targetChecks: result.targetChecks ?? null,
    pageErrors: (result.pageErrors ?? []).slice(0, 5),
    resultPath,
  }, null, 2));
}

if (isMainEntry(import.meta.url)) main();
