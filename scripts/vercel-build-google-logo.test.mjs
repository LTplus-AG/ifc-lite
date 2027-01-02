/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure Node/bash tests for #14678 Google Maps attribution logo build-time
 * staging in `scripts/vercel-build.sh` and cache-safety headers in `vercel.json`:
 * - Downloads, verifies SHA-256, and atomically extracts only
 *   `GoogleMaps_Logo_WithDarkOutline.svg` when `VITE_GOOGLE_MAPS_KEY` is set.
 * - Emits a warning, writes no file or temp residue, preserves pre-existing
 *   files, and exits 0 on checksum mismatch, HTTP error, unreachable host, or
 *   timeout.
 * - Makes zero download requests when `VITE_GOOGLE_MAPS_KEY` is unset or blank
 *   or when building `@ifc-lite/viewer-embed...`.
 * - Never prints `VITE_GOOGLE_MAPS_KEY` on success or error paths.
 * - Ensures `vercel.json` overrides the 1-year immutable `/assets/(.*)` cache
 *   header for `/assets/google-maps-logo-outlined.svg` so missing-logo 404s
 *   and logo updates are never cached for a year.
 *
 * Run: node --test scripts/vercel-build-google-logo.test.mjs
 */

import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const WASM_HEADER = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
const LOGO_ENTRY = 'Google_Maps_Attribution_Assets/GoogleMaps_Logo_WithDarkOutline/GoogleMaps_Logo_WithDarkOutline.svg';
const LOGO_REL_PATH = 'apps/viewer/public/assets/google-maps-logo-outlined.svg';
const SENTINEL_KEY = 'AIzaSy-TEST-SENTINEL-KEY-DO-NOT-LEAK-14678';

/** Build a valid ZIP archive buffer from `{ name, data, compress? }` entries. */
function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, data, compress = true } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8');
    const compressed = compress ? deflateRawSync(raw) : raw;
    const method = compress ? 8 : 0;
    const checksum = crc32(raw) >>> 0;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function seedWasmRuntimeArtifacts(root) {
  const pkgJson = JSON.parse(readFileSync(join(REPO_ROOT, 'packages/wasm/package.json'), 'utf8'));
  const required = [
    ['pkg', 'ifc-lite_bg.wasm'],
    ['pkg', 'ifc-lite.js'],
    ['pkg-extras', 'ifc_lite_wasm_extras_bg.wasm'],
    ['pkg-extras', 'ifc_lite_wasm_extras.js'],
  ];
  for (const [subpath, target] of Object.entries(pkgJson.exports ?? {})) {
    if (!subpath.startsWith('./')) continue;
    const rel = typeof target === 'string' ? target : (target?.import ?? target?.default);
    if (typeof rel !== 'string' || !rel.startsWith('./pkg-')) continue;
    const dir = posix.dirname(rel.slice(2));
    const base = posix.basename(rel, '.js');
    required.push([dir, `${base}_bg.wasm`], [dir, `${base}.js`]);
  }
  for (const [dir, file] of required) {
    const abs = join(root, 'packages/wasm', dir, file);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, file.endsWith('.wasm') ? WASM_HEADER : 'export default function init() {}\n');
  }
  const tilesDir = join(root, 'packages/tiles3d/dist/metadata-wasm');
  mkdirSync(tilesDir, { recursive: true });
  writeFileSync(join(tilesDir, 'ifc_lite_context_bg.wasm'), WASM_HEADER);
  writeFileSync(join(tilesDir, 'ifc_lite_context.js'), 'export default function init() {}\n');
}

function makeBuildFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ifc-vercel-google-logo-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const write = (rel, content, opts) => {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, opts);
    return abs;
  };
  const copy = (rel) => {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    copyFileSync(join(REPO_ROOT, rel), abs);
    return abs;
  };

  copy('scripts/vercel-build.sh');
  copy('scripts/lib/vercel-google-maps-logo.sh');
  copy('scripts/lib/vercel-sourcemaps.sh');
  copy('scripts/lib/vercel-node-heap.sh');
  copy('scripts/run-build-wasm.mjs');
  copy('scripts/lib/is-main-entry.mjs');
  copy('packages/wasm/package.json');
  seedWasmRuntimeArtifacts(root);

  // Stub npx: simulate a viewer build that copies apps/viewer/public/assets if present.
  write(
    'bin/npx',
    `#!/usr/bin/env bash
set -euo pipefail
mkdir -p apps/viewer/dist
if [ -f apps/viewer/public/assets/google-maps-logo-outlined.svg ]; then
  mkdir -p apps/viewer/dist/assets
  cp apps/viewer/public/assets/google-maps-logo-outlined.svg apps/viewer/dist/assets/google-maps-logo-outlined.svg
fi
exit 0
`,
    { mode: 0o755 },
  );

  const runBuild = (filter = '@ifc-lite/viewer...', extraEnv = {}) => {
    const env = {
      ...process.env,
      HOME: join(root, 'empty-home'),
      PATH: `${join(root, 'bin')}:${dirname(process.execPath)}:/usr/bin:/bin`,
      ...extraEnv,
    };
    for (const k of [
      'VITE_GOOGLE_MAPS_KEY',
      'GOOGLE_MAPS_LOGO_ARCHIVE_URL',
      'GOOGLE_MAPS_LOGO_ARCHIVE_SHA256',
      'GOOGLE_MAPS_LOGO_TIMEOUT_MS',
      'POSTHOG_CLI_API_KEY',
      'POSTHOG_CLI_ENV_ID',
      'TURBO_TOKEN',
      'TURBO_TEAM',
    ]) {
      if (!(k in extraEnv)) delete env[k];
    }
    return new Promise((resolve, reject) => {
      const child = spawn('bash', ['scripts/vercel-build.sh', filter], {
        cwd: root,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  };

  return { root, write, runBuild };
}

async function startServer(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  );
  const { port } = server.address();
  return { server, url: `http://127.0.0.1:${port}/Google_Maps_Attribution_Assets.zip` };
}

function assertNoKeyLeak(res) {
  const combined = `${res.stdout}\n${res.stderr}`;
  assert.equal(combined.includes(SENTINEL_KEY), false, `VITE_GOOGLE_MAPS_KEY leaked in build output:\n${combined}`);
}

test('success: matching SHA-256 extracts only GoogleMaps_Logo_WithDarkOutline.svg unchanged and never prints key', async (t) => {
  const { root, runBuild } = makeBuildFixture(t);
  const syntheticSvg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 24"><title>Synthetic Test Logo</title></svg>\n';
  const archive = buildZip([
    { name: 'Google_Maps_Attribution_Assets/.DS_Store', data: 'ignore-me' },
    { name: 'Google_Maps_Attribution_Assets/GoogleMaps_Logo_White/GoogleMaps_Logo_White.svg', data: '<svg>white</svg>' },
    { name: LOGO_ENTRY, data: syntheticSvg, compress: true },
  ]);
  const expectedSha = sha256Hex(archive);

  let requests = 0;
  const { url } = await startServer(t, (_req, res) => {
    requests += 1;
    res.writeHead(200, { 'Content-Type': 'application/zip' });
    res.end(archive);
  });

  const res = await runBuild('@ifc-lite/viewer...', {
    VITE_GOOGLE_MAPS_KEY: SENTINEL_KEY,
    GOOGLE_MAPS_LOGO_ARCHIVE_URL: url,
    GOOGLE_MAPS_LOGO_ARCHIVE_SHA256: expectedSha,
  });

  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  assert.equal(requests, 1);
  assertNoKeyLeak(res);

  const logoPath = join(root, LOGO_REL_PATH);
  assert.equal(existsSync(logoPath), true, 'expected extracted logo file to exist');
  assert.equal(readFileSync(logoPath, 'utf8'), syntheticSvg);

  const assetsDirEntries = readdirSync(join(root, 'apps/viewer/public/assets'));
  assert.deepEqual(assetsDirEntries, ['google-maps-logo-outlined.svg'], 'must not leave sibling entries or temp files');
  assert.equal(readFileSync(join(root, 'apps/viewer/dist/assets/google-maps-logo-outlined.svg'), 'utf8'), syntheticSvg);
});

test('success with cached turbo dist: copies verified logo into apps/viewer/dist/assets atomically', async (t) => {
  const { root, write, runBuild } = makeBuildFixture(t);
  // Simulate a Turbo cache hit that restores apps/viewer/dist without copying public/assets.
  write(
    'bin/npx',
    `#!/usr/bin/env bash
set -euo pipefail
mkdir -p apps/viewer/dist
exit 0
`,
    { mode: 0o755 },
  );

  const syntheticSvg = '<svg xmlns="http://www.w3.org/2000/svg"><title>Cached Dist Test</title></svg>\n';
  const archive = buildZip([{ name: LOGO_ENTRY, data: syntheticSvg, compress: false }]);
  const expectedSha = sha256Hex(archive);

  const { url } = await startServer(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/zip' });
    res.end(archive);
  });

  const res = await runBuild('@ifc-lite/viewer...', {
    VITE_GOOGLE_MAPS_KEY: SENTINEL_KEY,
    GOOGLE_MAPS_LOGO_ARCHIVE_URL: url,
    GOOGLE_MAPS_LOGO_ARCHIVE_SHA256: expectedSha,
  });

  assert.equal(res.status, 0, `${res.stdout}\n${res.stderr}`);
  assertNoKeyLeak(res);
  assert.equal(readFileSync(join(root, 'apps/viewer/dist/assets/google-maps-logo-outlined.svg'), 'utf8'), syntheticSvg);
  assert.deepEqual(readdirSync(join(root, 'apps/viewer/dist/assets')), ['google-maps-logo-outlined.svg']);
});

test('wrong checksum: emits warning, writes no file or temp residue, preserves pre-existing file, exits 0, never prints key', async (t) => {
  const { root, write, runBuild } = makeBuildFixture(t);
  const archive = buildZip([
    { name: LOGO_ENTRY, data: '<svg>tampered</svg>\n' },
  ]);

  const { url } = await startServer(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/zip' });
    res.end(archive);
  });

  // 1. Fresh checkout (no pre-existing file) against the hardcoded default SHA-256.
  const freshRes = await runBuild('@ifc-lite/viewer...', {
    VITE_GOOGLE_MAPS_KEY: SENTINEL_KEY,
    GOOGLE_MAPS_LOGO_ARCHIVE_URL: url,
  });
  assert.equal(freshRes.status, 0, `${freshRes.stdout}\n${freshRes.stderr}`);
  assert.match(freshRes.stderr, /checksum mismatch/i);
  assert.match(freshRes.stderr, /text fallback/i);
  assertNoKeyLeak(freshRes);
  assert.equal(existsSync(join(root, LOGO_REL_PATH)), false, 'must not write logo on checksum mismatch');
  assert.equal(existsSync(join(root, 'apps/viewer/public/assets')), false, 'must not leave empty assets dir on failure');

  // 2. Pre-existing file is preserved untouched on checksum mismatch.
  const existingContent = '<svg>pre-existing</svg>\n';
  write(LOGO_REL_PATH, existingContent);
  const preserveRes = await runBuild('@ifc-lite/viewer...', {
    VITE_GOOGLE_MAPS_KEY: SENTINEL_KEY,
    GOOGLE_MAPS_LOGO_ARCHIVE_URL: url,
    GOOGLE_MAPS_LOGO_ARCHIVE_SHA256: '0'.repeat(64),
  });
  assert.equal(preserveRes.status, 0, `${preserveRes.stdout}\n${preserveRes.stderr}`);
  assert.match(preserveRes.stderr, /checksum mismatch/i);
  assertNoKeyLeak(preserveRes);
  assert.equal(readFileSync(join(root, LOGO_REL_PATH), 'utf8'), existingContent);
  assert.deepEqual(readdirSync(join(root, 'apps/viewer/public/assets')), ['google-maps-logo-outlined.svg']);
});

test('no network / timeout: emits warning, leaves no half-written file, exits 0, never prints key', async (t) => {
  const { root, runBuild } = makeBuildFixture(t);

  // 1. Unreachable local port (start then close immediately to get an unused port).
  const closedServer = createServer();
  await new Promise((resolve) => closedServer.listen(0, '127.0.0.1', resolve));
  const closedPort = closedServer.address().port;
  await new Promise((resolve) => closedServer.close(resolve));

  const unreachableRes = await runBuild('@ifc-lite/viewer...', {
    VITE_GOOGLE_MAPS_KEY: SENTINEL_KEY,
    GOOGLE_MAPS_LOGO_ARCHIVE_URL: `http://127.0.0.1:${closedPort}/Google_Maps_Attribution_Assets.zip`,
  });
  assert.equal(unreachableRes.status, 0, `${unreachableRes.stdout}\n${unreachableRes.stderr}`);
  assert.match(unreachableRes.stderr, /Google Maps attribution logo unavailable/i);
  assert.match(unreachableRes.stderr, /text fallback/i);
  assertNoKeyLeak(unreachableRes);
  assert.equal(existsSync(join(root, LOGO_REL_PATH)), false);

  // 2. Stalled server that never responds -> hits GOOGLE_MAPS_LOGO_TIMEOUT_MS.
  const { url: stallUrl } = await startServer(t, (_req, _res) => {
    // Intentionally never reply so AbortSignal.timeout triggers.
  });
  const timeoutRes = await runBuild('@ifc-lite/viewer...', {
    VITE_GOOGLE_MAPS_KEY: SENTINEL_KEY,
    GOOGLE_MAPS_LOGO_ARCHIVE_URL: stallUrl,
    GOOGLE_MAPS_LOGO_TIMEOUT_MS: '200',
  });
  assert.equal(timeoutRes.status, 0, `${timeoutRes.stdout}\n${timeoutRes.stderr}`);
  assert.match(timeoutRes.stderr, /Google Maps attribution logo unavailable/i);
  assert.match(timeoutRes.stderr, /text fallback/i);
  assertNoKeyLeak(timeoutRes);
  assert.equal(existsSync(join(root, LOGO_REL_PATH)), false);
  assert.equal(existsSync(join(root, 'apps/viewer/public/assets')), false);
});

test('no key or non-viewer filter: makes zero download attempts and exits 0', async (t) => {
  const { root, runBuild } = makeBuildFixture(t);
  let requests = 0;
  const { url } = await startServer(t, (_req, res) => {
    requests += 1;
    res.writeHead(500);
    res.end();
  });

  // Unset key
  const unsetRes = await runBuild('@ifc-lite/viewer...', {
    GOOGLE_MAPS_LOGO_ARCHIVE_URL: url,
  });
  assert.equal(unsetRes.status, 0, `${unsetRes.stdout}\n${unsetRes.stderr}`);

  // Blank/whitespace-only key
  const blankRes = await runBuild('@ifc-lite/viewer...', {
    VITE_GOOGLE_MAPS_KEY: '   \t ',
    GOOGLE_MAPS_LOGO_ARCHIVE_URL: url,
  });
  assert.equal(blankRes.status, 0, `${blankRes.stdout}\n${blankRes.stderr}`);

  // Non-viewer filter (@ifc-lite/viewer-embed...) with key set
  const embedRes = await runBuild('@ifc-lite/viewer-embed...', {
    VITE_GOOGLE_MAPS_KEY: SENTINEL_KEY,
    GOOGLE_MAPS_LOGO_ARCHIVE_URL: url,
  });
  assert.equal(embedRes.status, 0, `${embedRes.stdout}\n${embedRes.stderr}`);
  assertNoKeyLeak(embedRes);

  assert.equal(requests, 0, 'no download should be attempted without a viewer build key');
  assert.equal(existsSync(join(root, LOGO_REL_PATH)), false);
});

test('vercel.json overrides 1-year immutable /assets/ Cache-Control for the unhashed Google Maps logo', () => {
  const config = JSON.parse(readFileSync(join(REPO_ROOT, 'vercel.json'), 'utf8'));

  const headersFor = (pathname) => {
    const out = new Map();
    for (const rule of config.headers ?? []) {
      const re = new RegExp(`^${rule.source}$`);
      if (!re.test(pathname)) continue;
      for (const { key, value } of rule.headers) out.set(key.toLowerCase(), value);
    }
    return Object.fromEntries(out);
  };

  const logoHeaders = headersFor('/assets/google-maps-logo-outlined.svg');
  assert.equal(logoHeaders['cache-control'], 'public, max-age=0, must-revalidate');
  assert.doesNotMatch(logoHeaders['cache-control'] ?? '', /immutable|31536000/);

  const hashedAssetHeaders = headersFor('/assets/app-1234abcd.js');
  assert.equal(hashedAssetHeaders['cache-control'], 'public, max-age=31536000, immutable');

  const rewriteFor = (pathname) => {
    for (const rule of config.rewrites ?? []) {
      const re = new RegExp(`^${rule.source}$`);
      if (re.test(pathname)) return rule.destination;
    }
    return null;
  };

  // Dotted asset paths must not match the SPA catch-all rewrite to /index.html.
  assert.equal(rewriteFor('/assets/google-maps-logo-outlined.svg'), null);
  assert.equal(rewriteFor('/viewer/some-route'), '/index.html');
});
