/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure and HTTP-server helpers for `gigabyte-memory-probe.mjs`:
 * strict COOP/COEP viewer server, CLI option validation, failure classification,
 * and CPU profile summarization.
 */

import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { createReadStream, statSync } from 'node:fs';
import { basename, extname, join, normalize, resolve, sep } from 'node:path';
import { DEVICE_LOSS_PATTERNS } from './retained-qual-browser.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.wasm': 'application/wasm', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2',
};

const VALID_GL = new Set(['swiftshader', 'vulkan']);
const VALID_DIALOG_MODES = new Set(['continue', 'fail']);
const OOM_RE = /out of memory|memory access out of bounds|Array buffer allocation failed|WebAssembly\.Memory|could not allocate memory|RangeError: Invalid array length|Invalid typed array length/i;

export function deviceLossLine(consoleLines) {
  return (consoleLines ?? []).find((line) => DEVICE_LOSS_PATTERNS.some((re) => re.test(line))) ?? null;
}

/** Parse a numeric CLI string strictly, rejecting empty or whitespace-only values. */
export function parseStrictNumber(raw) {
  if (raw === undefined || raw === null) return Number.NaN;
  const s = String(raw).trim();
  return s === '' ? Number.NaN : Number(s);
}

/** Classify a failed load from its evidence; most specific symptom wins. */
export function classifyProbeFailure({ crashed, deviceLost, storeError, pageErrors, timedOut, loadError = null, console: lines }) {
  const text = [storeError ?? '', loadError ?? '', ...(pageErrors ?? []), ...(lines ?? []).filter((l) => l.startsWith('[error]'))].join('\n');
  if (crashed) return { kind: 'renderer-crash', detail: 'page crashed (tab killed: OOM or renderer fault)' };
  if (deviceLost) return { kind: 'device-lost', detail: deviceLost };
  if (OOM_RE.test(text)) {
    const match = text.split('\n').find((l) => OOM_RE.test(l));
    return { kind: 'out-of-memory', detail: (match ?? text).slice(0, 600) };
  }
  if (storeError) return { kind: 'load-error', detail: String(storeError).slice(0, 600) };
  if (timedOut) return { kind: 'timeout', detail: timedOut };
  if (pageErrors?.length) return { kind: 'page-error', detail: pageErrors[0].slice(0, 600) };
  if (loadError) return { kind: 'load-error', detail: loadError };
  return { kind: 'unknown', detail: 'load did not complete' };
}

/** Validate CLI/programmatic probe options before launching Chromium. */
export function validateProbeOptions(opts) {
  if (!VALID_GL.has(opts.gl)) throw new Error(`--gl must be one of swiftshader|vulkan, got ${opts.gl}`);
  if (!VALID_DIALOG_MODES.has(opts.onMemoryDialog)) {
    throw new Error(`--on-memory-dialog must be one of continue|fail, got ${opts.onMemoryDialog}`);
  }
  if (!Number.isInteger(opts.port) || opts.port < 0 || opts.port > 65535) {
    throw new Error(`--port must be an integer 0..65535, got ${opts.port}`);
  }
  for (const [flag, val] of [['--timeout-sec', opts.timeoutSec], ['--sample-ms', opts.sampleMs], ['--orbit-frames', opts.orbitFrames]]) {
    if (!Number.isInteger(val) || val <= 0) throw new Error(`${flag} must be a positive integer, got ${val}`);
  }
  if (opts.deviceMemory !== null && (!Number.isFinite(opts.deviceMemory) || opts.deviceMemory <= 0)) {
    throw new Error(`--device-memory must be "auto" or a positive number, got ${opts.deviceMemory}`);
  }
  if (opts.cores !== null && (!Number.isInteger(opts.cores) || opts.cores <= 0)) {
    throw new Error(`--cores must be "auto" or a positive integer, got ${opts.cores}`);
  }
  if (opts.cdpUrl !== null && opts.cdpUrl !== undefined) {
    let parsed;
    try { parsed = new URL(opts.cdpUrl); } catch {
      throw new Error(`--cdp-url must be a valid http(s) URL, got ${opts.cdpUrl}`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`--cdp-url must use http: or https:, got ${opts.cdpUrl}`);
    }
  }
}

function isRegularFile(path) {
  try { return statSync(path).isFile(); } catch {
    // swallow-ok: missing path, broken symlink, or EACCES treated as non-regular file (404)
    return false;
  }
}

/** Start a COOP/COEP viewer server on an explicit port; fails if the port is already occupied. */
export async function startStrictViewerServer(distDir, port) {
  const root = resolve(distDir);
  const server = createHttpServer((req, res) => {
    let pathname;
    try {
      pathname = decodeURIComponent((req.url ?? '/').split('?')[0]);
    } catch {
      // swallow-ok: malformed percent-encoding from client returns HTTP 400
      res.writeHead(400).end();
      return;
    }
    if (pathname.includes('\0')) { res.writeHead(400).end(); return; }
    if (pathname.endsWith('/')) pathname += 'index.html';
    let file = normalize(join(root, pathname));
    if (!file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
    if (!isRegularFile(file)) {
      if (extname(pathname)) { res.writeHead(404).end(); return; }
      file = join(root, 'index.html');
      if (!isRegularFile(file)) { res.writeHead(404).end(); return; }
    }
    const headers = {
      'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    };
    const stream = createReadStream(file);
    res.on('close', () => { if (!res.writableEnded) stream.destroy(); });
    stream.once('open', () => {
      res.writeHead(200, headers);
      stream.pipe(res);
    });
    stream.on('error', (err) => {
      console.warn(`[gigabyte-probe] static stream error (${file}): ${err.message}`);
      if (!res.headersSent) { res.writeHead(500).end(); }
      else { res.destroy(err); }
    });
  });
  await new Promise((res, rej) => {
    server.once('error', rej);
    server.listen(port, '127.0.0.1', () => { server.off('error', rej); res(); });
  });
  const actualPort = server.address().port;
  return { server, port: actualPort, baseUrl: `http://127.0.0.1:${actualPort}` };
}

export async function findFreePort() {
  return new Promise((res, rej) => {
    const s = createNetServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close((err) => (err ? rej(err) : res(port)));
    });
    s.on('error', rej);
  });
}

export function summarizeCpuProfile(profile) {
  const byFn = new Map();
  const nodes = new Map((profile.nodes ?? []).map((n) => [n.id, n]));
  const deltas = profile.timeDeltas ?? [];
  for (let i = 0; i < (profile.samples?.length ?? 0); i++) {
    const cf = nodes.get(profile.samples[i])?.callFrame;
    const key = cf ? `${cf.functionName || '(anon)'}@${basename(cf.url || '')}:${cf.lineNumber}` : '(unknown)';
    byFn.set(key, (byFn.get(key) ?? 0) + (deltas[i] ?? 0) / 1000);
  }
  return [...byFn.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([fn, ms]) => ({ fn, ms: Math.round(ms) }));
}
