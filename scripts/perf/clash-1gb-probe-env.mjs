/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Browser hosting, HTTP viewer server (COOP/COEP toggle), OS memory sampling,
 * independent 100 ms high-water peak tracker, and live orbit init script for
 * `clash-1gb-probe.mjs`.
 */

import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { collectDescendantPids, parseSmapsRollupBytes } from './os-process-memory.mjs';

export const MiB = 2 ** 20;
const WIN_CHROME = '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe';
export const OOM_RE = /out of memory|memory access out of bounds|Array buffer allocation failed|WebAssembly\.Memory|could not allocate memory|RangeError: Invalid array length|Invalid typed array length|unreachable/i;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
};

export function toMiB(bytes) {
  return bytes === null || bytes === undefined || !Number.isFinite(bytes) ? null : +(bytes / MiB).toFixed(1);
}

/** Static viewer HTTP server with configurable COOP/COEP headers (`coi: true|false`). */
export async function startClashViewerServer(distDir, { coi = true, port = 0 } = {}) {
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
export function readLinuxPidTreeMemory(rootPid) {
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
    } catch { /* swallow-ok: process may exit between /proc scan and stat read */ }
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
    } catch { /* swallow-ok: child process may exit before smaps_rollup read */ }
  }
  return procCount > 0 ? { kind: 'linux-pid-tree', privateBytes, pssBytes, workingSetBytes, procCount } : null;
}

export function rawToMiBSnap(m) {
  if (!m) return { pssMiB: null, privateMiB: null, workingSetMiB: null, procCount: 0 };
  return {
    pssMiB: toMiB(m.pssBytes),
    privateMiB: toMiB(m.privateBytes),
    workingSetMiB: toMiB(m.workingSetBytes),
    procCount: m.procCount ?? 0,
  };
}

export function snapMem(memMonitor) {
  return rawToMiBSnap(memMonitor.sampleNow() ?? memMonitor.latest());
}

export function memDelta(peak, base) {
  const diff = (a, b) => (a !== null && b !== null ? +(a - b).toFixed(1) : null);
  return {
    pssMiB: diff(peak.pssMiB, base.pssMiB),
    privateMiB: diff(peak.privateMiB, base.privateMiB),
    workingSetMiB: diff(peak.workingSetMiB, base.workingSetMiB),
  };
}

export function updatePeak(peak, cur) {
  for (const k of ['pssMiB', 'privateMiB', 'workingSetMiB']) {
    if (cur[k] !== null && (peak[k] === null || cur[k] > peak[k])) peak[k] = cur[k];
  }
}

export function startPidTreeMemoryMonitor(rootPid, intervalMs = 100) {
  let latest = readLinuxPidTreeMemory(rootPid);
  const timer = setInterval(() => { latest = readLinuxPidTreeMemory(rootPid); }, intervalMs);
  return {
    latest: () => latest,
    sampleNow: () => { latest = readLinuxPidTreeMemory(rootPid); return latest; },
    stop: () => clearInterval(timer),
  };
}

/** Independent high-water OS memory peak tracker sampled every `peakIntervalMs`. */
export function withPeakTracking(baseMonitor, peakIntervalMs = 100) {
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
export async function launchWinChrome(cdpPort) {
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
    } catch { /* swallow-ok: poll CDP until Chrome starts listening */ }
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
    } catch { /* swallow-ok: best-effort Windows Chrome teardown */ }
    await new Promise((r) => setTimeout(r, 500));
    try { rmSync(profileWsl, { recursive: true, force: true }); } catch { /* swallow-ok: temp profile cleanup */ }
  };

  return { cdpHttpUrl, profileWsl, profileWin, dispose };
}

/** Page-side init script capturing unhandledrejections + live continuous orbit FPS sampler. */
export const CLASH_PROBE_INIT = () => {
  globalThis.__clashProbeErrors = [];
  globalThis.addEventListener('unhandledrejection', (e) => {
    globalThis.__clashProbeErrors.push(`unhandledrejection: ${String(e.reason ?? e).slice(0, 400)}`);
  });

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
        if (this.frames.length < 30000) this.frames.push({ ts, dtMs, cbMs });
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
      } catch { /* swallow-ok: best-effort camera restore */ }
      const raw = this.frames.slice(1);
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
