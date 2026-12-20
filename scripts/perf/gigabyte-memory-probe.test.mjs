/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RAW_CDP_PATH = fileURLToPath(new URL('./raw-cdp-client.mjs', import.meta.url));
const SAMPLER_PATH = fileURLToPath(new URL('./cdp-target-sampler.mjs', import.meta.url));
const OS_MEM_PATH = fileURLToPath(new URL('./os-process-memory.mjs', import.meta.url));
const PAGE_PATH = fileURLToPath(new URL('./gigabyte-memory-page.mjs', import.meta.url));
const LIB_PATH = fileURLToPath(new URL('./gigabyte-memory-probe-lib.mjs', import.meta.url));
const CLI_PATH = fileURLToPath(new URL('./gigabyte-memory-probe.mjs', import.meta.url));

/** Minimal RFC 6455 text frame encoder/decoder for testing `startCdpTargetSampler` with zero external deps. */
function encodeWsText(text) {
  const payload = Buffer.from(text, 'utf8');
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  const hdr = Buffer.alloc(4);
  hdr[0] = 0x81; hdr[1] = 126; hdr.writeUInt16BE(payload.length, 2);
  return Buffer.concat([hdr, payload]);
}

function createMockCdpServer(opts = {}) {
  const detachedRequests = [];
  const sockets = new Set();
  const server = createHttpServer((req, res) => {
    if (req.url === '/json/version') {
      const port = server.address().port;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/mock`,
        'User-Agent': opts.userAgent ?? 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0.0.0',
      }));
      return;
    }
    res.writeHead(404).end();
  });
  let wsSend = null;
  let activeSocket = null;
  server.on('upgrade', (req, socket) => {
    activeSocket = socket;
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const key = req.headers['sec-websocket-key'];
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    wsSend = (obj) => { if (!socket.destroyed) socket.write(encodeWsText(JSON.stringify(obj))); };
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
        const need = off + (masked ? 4 : 0) + len;
        if (buf.length < need) return;
        const mask = masked ? buf.subarray(off, off + 4) : null;
        const payload = Buffer.from(buf.subarray(off + (masked ? 4 : 0), need));
        buf = buf.subarray(need);
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
        if (opcode === 8) { socket.end(); return; }
        if (opcode !== 1) continue;
        const msg = JSON.parse(payload.toString('utf8'));
        if (msg.method === 'Target.getTargets') {
          wsSend({ id: msg.id, result: { targetInfos: [{ targetId: 'page-1', type: 'page', url: 'http://127.0.0.1:5408/' }] } });
        } else if (msg.method === 'Target.attachToTarget') {
          wsSend({ method: 'Target.attachedToTarget', params: { sessionId: 'S-page', targetInfo: { targetId: 'page-1', type: 'page', url: 'http://127.0.0.1:5408/' } } });
          wsSend({ id: msg.id, result: { sessionId: 'S-page' } });
        } else if (msg.method === 'Target.detachFromTarget') {
          detachedRequests.push(msg.params.sessionId);
          wsSend({ id: msg.id, result: {} });
        } else if (msg.method === 'Runtime.getHeapUsage') {
          if (opts.failHeapFor?.has(msg.sessionId)) {
            wsSend({ id: msg.id, error: { code: -32000, message: 'heap busy' } });
            continue;
          }
          const isWorker = msg.sessionId === 'S-worker';
          wsSend({ id: msg.id, result: { usedSize: isWorker ? 16 * 2 ** 20 : (opts.pageHeapBytes ?? 32 * 2 ** 20), totalSize: 64 * 2 ** 20, backingStorageSize: isWorker ? 8 * 2 ** 20 : 0 } });
        } else if (msg.method === 'Runtime.evaluate') {
          wsSend({ id: msg.id, result: { result: { value: { gpu: { total: 40 * 2 ** 20, renderTargets: { total: 10 * 2 ** 20 } }, cpuBytes: 4 * 2 ** 20 } } } });
        } else {
          wsSend({ id: msg.id, result: {} });
        }
      }
    });
  });
  return {
    server, sockets, detachedRequests, sendEvent: (ev) => wsSend?.(ev),
    dropSocket: () => { try { activeSocket?.write(Buffer.from([0x88, 0x00])); } catch { /* swallow-ok: test mock socket */ } activeSocket?.destroy(); },
  };
}

function rawGet(port, path) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('gigabyte-memory-probe helpers', () => {
  it('enforces exact origin matching and rejects RawCdpClient connect timeouts / closed sockets cleanly', async () => {
    assert.ok(existsSync(RAW_CDP_PATH), 'raw-cdp-client.mjs must exist');
    const { classifyTargetRole, matchesTargetOrigin, RawCdpClient } = await import(pathToFileURL(RAW_CDP_PATH).href);

    const origin = 'http://127.0.0.1:5408';
    assert.equal(matchesTargetOrigin({ type: 'page', url: 'http://127.0.0.1:5408/?perfTrace=1' }, origin), true);
    assert.equal(matchesTargetOrigin({ type: 'worker', url: 'http://127.0.0.1:5408/assets/geometry.worker.js' }, origin), true);
    assert.equal(matchesTargetOrigin({ type: 'dedicated_worker', url: 'blob:http://127.0.0.1:5408/uuid-1' }, origin), true);
    assert.equal(matchesTargetOrigin({ type: 'page', url: 'http://127.0.0.1:54080/' }, origin), false, 'must reject port-prefix collision');
    assert.equal(matchesTargetOrigin({ type: 'worker', url: 'http://127.0.0.1:54080/w.js' }, origin), false, 'must reject worker port-prefix collision');
    assert.equal(matchesTargetOrigin({ type: 'worker', url: '' }, origin, false), false, 'must reject unrelated blank-URL worker');
    assert.equal(matchesTargetOrigin({ type: 'worker', url: '' }, origin, true), true, 'accepts blank-URL child worker attached to our page');
    assert.equal(matchesTargetOrigin({ type: 'iframe', url: 'http://127.0.0.1:5408/' }, origin), false);
    assert.equal(classifyTargetRole('page', 'http://127.0.0.1:5408/'), 'page');
    assert.equal(classifyTargetRole('worker', 'http://127.0.0.1:5408/assets/geometry.worker-abc.js'), 'geometry-worker');

    // Blackhole TCP socket tests RawCdpClient connect timeout cleanly without hanging.
    const bhSockets = new Set();
    const blackhole = createNetServer((sock) => { bhSockets.add(sock); sock.on('close', () => bhSockets.delete(sock)); });
    await new Promise((r) => blackhole.listen(0, '127.0.0.1', r));
    const bhPort = blackhole.address().port;
    try {
      const client = new RawCdpClient(`ws://127.0.0.1:${bhPort}/devtools/browser/test`);
      await assert.rejects(() => client.connect(80), /timed out/);
      await assert.rejects(() => client.send('Target.getTargets'), /not open/);
    } finally {
      for (const s of bhSockets) s.destroy();
      await new Promise((r) => blackhole.close(r));
    }

    // Immediate TCP close tests non-blank error / closed-before-open rejection.
    const refuser = createNetServer((sock) => sock.destroy());
    await new Promise((r) => refuser.listen(0, '127.0.0.1', r));
    const refPort = refuser.address().port;
    try {
      const client = new RawCdpClient(`ws://127.0.0.1:${refPort}/devtools/browser/test`);
      await assert.rejects(() => client.connect(2000), (err) => {
        assert.match(err.message, /CDP WebSocket (error: \S+|closed before open)/);
        return true;
      });
    } finally {
      await new Promise((r) => refuser.close(r));
    }
  });

  it('collects transitive Chrome descendant PIDs, matches --user-data-dir/--remote-debugging-port, and parses smaps_rollup Private vs PSS vs RSS', async () => {
    assert.ok(existsSync(OS_MEM_PATH), 'os-process-memory.mjs must exist');
    const {
      cmdlineMatchesChromeTarget,
      collectDescendantPids,
      createHwVramTracker,
      parseSmapsRollupBytes,
    } = await import(pathToFileURL(OS_MEM_PATH).href);

    const parentMap = new Map([
      [100, 1],   // browser root
      [101, 100], // zygote
      [102, 100], // gpu-process
      [103, 101], // renderer (grandchild of browser)
      [104, 100], // utility
      [999, 1],   // unrelated process
    ]);
    const tree = collectDescendantPids([100], parentMap).sort((a, b) => a - b);
    assert.deepEqual(tree, [100, 101, 102, 103, 104]);

    // Exact argument-boundary matching for both --user-data-dir and --remote-debugging-port (Linux --cdp-url).
    assert.equal(cmdlineMatchesChromeTarget('chrome\0--remote-debugging-port=9222\0--headless', { cdpPort: '9222' }), true);
    assert.equal(cmdlineMatchesChromeTarget('chrome\0--remote-debugging-port=92220\0--headless', { cdpPort: '9222' }), false);
    assert.equal(cmdlineMatchesChromeTarget('chrome\0--user-data-dir=/tmp/prof\0--headless', { profileDir: '/tmp/prof' }), true);
    assert.equal(cmdlineMatchesChromeTarget('chrome\0--user-data-dir=/tmp/prof2\0--headless', { profileDir: '/tmp/prof' }), false);

    // Private bytes = Private_Clean + Private_Dirty (distinct from Pss and Rss).
    const rollup = [
      'Rss:                8000 kB',
      'Pss:                3000 kB',
      'Private_Clean:       200 kB',
      'Private_Dirty:      1800 kB',
    ].join('\n');
    assert.deepEqual(parseSmapsRollupBytes(rollup), {
      privateBytes: 2000 * 1024,
      pssBytes: 3000 * 1024,
      workingSetBytes: 8000 * 1024,
    });

    // Multi-GPU nvidia-smi tracking must baseline each GPU independently so GPU 1 at 8000 MiB never reads as a +7900 MiB delta.
    const vram = createHwVramTracker();
    assert.equal(vram.ingestLine('0, 100').deltaBytes, 0);
    const s2 = vram.ingestLine('1, 8000');
    assert.equal(s2.deltaBytes, 0, 'baseline reading on second GPU must not inflate delta');
    assert.equal(s2.usedBytes, 8100 * 1048576);
    const s3 = vram.ingestLine('0, 450');
    assert.equal(s3.deltaBytes, 350 * 1048576, 'real GPU 0 allocation delta must be reported accurately');
    vram.clear();
    assert.equal(vram.latest(), null, 'clearing VRAM tracker when nvidia-smi exits must report null');
  });

  it('inspects VERIFY_PROPERTIES without triggering lazy cache map getters and falls back to getProperties', async () => {
    assert.ok(existsSync(PAGE_PATH), 'gigabyte-memory-page.mjs must exist');
    const { VERIFY_PROPERTIES } = await import(pathToFileURL(PAGE_PATH).href);

    let lazyGetterCalls = 0;
    const ds = {
      entityCount: 1,
      entities: {
        count: 1,
        expressId: new Uint32Array([42]),
        getGlobalId: () => '30ZWCgJUDEBg2JHAwBEUZv',
        getTypeName: () => 'IfcWall',
        getName: () => 'Wall 1',
      },
      getEntity: (id) => (id === 42 ? { id: 42 } : null),
      getProperties: (id) => (id === 42 ? [{ name: 'Pset_WallCommon', properties: [] }] : []),
      getQuantities: () => [],
    };
    for (const key of ['onDemandPropertyMap', 'onDemandQuantityMap', 'onDemandMaterialMap']) {
      Object.defineProperty(ds, key, {
        configurable: true,
        enumerable: true,
        get() { lazyGetterCalls++; return new Map(); },
      });
    }
    const prevStore = globalThis.__ifc_lite_viewer_store__;
    globalThis.__ifc_lite_viewer_store__ = { getState: () => ({ models: new Map([['m1', { ifcDataStore: ds }]]) }) };
    try {
      const res = VERIFY_PROPERTIES({ requestedGuids: [], selectedId: 42 });
      assert.equal(lazyGetterCalls, 0, 'VERIFY_PROPERTIES must never invoke lazy cache getters');
      assert.equal(res.ok, true);
      assert.equal(res.samples.length, 1, 'fallback getProperties populates samples when onDemandPropertyMap is absent');
    } finally {
      globalThis.__ifc_lite_viewer_store__ = prevStore;
    }
  });

  it('validates probe options strictly and classifies failure precedence including WebGPU device loss', async () => {
    assert.ok(existsSync(LIB_PATH), 'gigabyte-memory-probe-lib.mjs must exist');
    assert.ok(existsSync(CLI_PATH), 'gigabyte-memory-probe.mjs must exist');
    const { classifyProbeFailure, deviceLossLine, parseStrictNumber, validateProbeOptions } = await import(pathToFileURL(LIB_PATH).href);

    const baseOpts = {
      gl: 'swiftshader', onMemoryDialog: 'continue', port: 0,
      timeoutSec: 60, sampleMs: 250, orbitFrames: 12, deviceMemory: 8, cores: 8, cdpUrl: null,
    };
    assert.doesNotThrow(() => validateProbeOptions(baseOpts));
    assert.doesNotThrow(() => validateProbeOptions({ ...baseOpts, gl: 'vulkan', onMemoryDialog: 'fail', deviceMemory: null, cores: null, cdpUrl: 'http://127.0.0.1:9222' }));
    assert.throws(() => validateProbeOptions({ ...baseOpts, gl: 'hardware' }), /--gl/);
    assert.throws(() => validateProbeOptions({ ...baseOpts, onMemoryDialog: 'cancel' }), /--on-memory-dialog/);
    assert.throws(() => validateProbeOptions({ ...baseOpts, port: parseStrictNumber('') }), /--port/);
    assert.throws(() => validateProbeOptions({ ...baseOpts, cores: 2.5 }), /--cores/);
    assert.throws(() => validateProbeOptions({ ...baseOpts, cdpUrl: 'ws://127.0.0.1:9222' }), /--cdp-url/);
    assert.throws(() => validateProbeOptions({ ...baseOpts, zoomFrames: parseStrictNumber('abc') }), /--zoom-frames/);
    assert.throws(() => validateProbeOptions({ ...baseOpts, zoomFrames: -1 }), /--zoom-frames/);
    assert.throws(() => validateProbeOptions({ ...baseOpts, expectedEntities: 0 }), /--expected-entities/);
    assert.throws(() => validateProbeOptions({ ...baseOpts, sampleIds: [10, Number.NaN] }), /--sample-ids/);
    assert.doesNotThrow(() => validateProbeOptions({ ...baseOpts, zoomFrames: 12, expectedEntities: 500, sampleIds: [10, 42] }));

    const consoleLines = ['[error] [Memory] 120 MiB', '[error] RangeError: Invalid typed array length'];
    const oom = classifyProbeFailure({ crashed: false, deviceLost: null, storeError: null, pageErrors: [], timedOut: null, console: consoleLines });
    assert.equal(oom.kind, 'out-of-memory');
    assert.match(oom.detail, /Invalid typed array length/, 'must extract the OOM line rather than an earlier [Memory] line');

    const lost = deviceLossLine(['[info] ok', '[error] [WebGPU] Device lost: oops (reason: unknown)']);
    assert.ok(lost);
    assert.equal(classifyProbeFailure({ crashed: false, deviceLost: lost, storeError: 'x', pageErrors: [], timedOut: null, console: [] }).kind, 'device-lost');
    assert.equal(classifyProbeFailure({ crashed: true, deviceLost: lost, storeError: null, pageErrors: [], timedOut: null, console: [] }).kind, 'renderer-crash');

    const badCli = spawnSync(process.execPath, [CLI_PATH, '--dist', '.', '--fixture', 'x.ifc', '--port', ''], { encoding: 'utf8' });
    assert.equal(badCli.status, 2, 'CLI must exit 2 on empty --port');
    const emptySampleIds = spawnSync(process.execPath, [CLI_PATH, '--dist', '.', '--fixture', 'x.ifc', '--sample-ids='], { encoding: 'utf8' });
    assert.equal(emptySampleIds.status, 2, 'CLI must exit 2 on explicit empty --sample-ids=');
  });

  it('hardens strict viewer server against malformed URIs, null bytes, traversal, port conflicts, and missing index.html', async () => {
    assert.ok(existsSync(LIB_PATH), 'gigabyte-memory-probe-lib.mjs must exist');
    const { startStrictViewerServer } = await import(pathToFileURL(LIB_PATH).href);

    const dir = mkdtempSync(join(tmpdir(), 'gigabyte-probe-srv-'));
    let server = null;
    try {
      const started = await startStrictViewerServer(dir, 0);
      server = started.server;
      assert.ok(started.port > 0, 'ephemeral port must resolve to actual bound port');

      // Port conflict fails strictly with EADDRINUSE instead of falling back silently.
      await assert.rejects(() => startStrictViewerServer(dir, started.port), /EADDRINUSE/);

      assert.equal((await rawGet(started.port, '/')).status, 404, 'missing index.html returns 404');

      writeFileSync(join(dir, 'index.html'), '<!doctype html>ok');
      const okRes = await rawGet(started.port, '/');
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers['cross-origin-opener-policy'], 'same-origin');
      assert.equal(okRes.headers['cross-origin-embedder-policy'], 'credentialless');
      assert.equal(okRes.body, '<!doctype html>ok');

      assert.equal((await rawGet(started.port, '/%E0%A4%A')).status, 400);
      assert.equal((await rawGet(started.port, '/index.html%00.js')).status, 400);
      assert.equal((await rawGet(started.port, '/..%2fpackage.json')).status, 403);
      assert.equal((await rawGet(started.port, '/missing.wasm')).status, 404);

      if (process.getuid?.() !== 0) {
        const unreadable = join(dir, 'secret.js');
        writeFileSync(unreadable, 'secret');
        chmodSync(unreadable, 0o000);
        try {
          assert.equal((await rawGet(started.port, '/secret.js')).status, 500, 'unreadable file returns 500 before sending 200');
        } finally {
          chmodSync(unreadable, 0o644);
        }
      }
    } finally {
      await new Promise((r) => { server?.closeAllConnections?.(); server?.close(r); });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('tracks workers, updates targetInfoChanged roles, detaches duplicate sessions, and stops cleanly without post-stop writes', async () => {
    assert.ok(existsSync(SAMPLER_PATH), 'cdp-target-sampler.mjs must exist');
    const { startCdpTargetSampler } = await import(pathToFileURL(SAMPLER_PATH).href);
    const mock = createMockCdpServer();
    await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
    const port = mock.server.address().port;
    const dir = mkdtempSync(join(tmpdir(), 'cdp-sampler-test-'));
    const ndjsonPath = join(dir, 'samples.ndjson');
    let sampler = null;
    let stopped = false;
    try {
      sampler = await startCdpTargetSampler({
        cdpHttpUrl: `http://127.0.0.1:${port}`,
        originPrefix: 'http://127.0.0.1:5408',
        intervalMs: 1000,
        ndjsonPath,
      });
      // Blank-URL child worker attached to our page, later resolved via Target.targetInfoChanged.
      mock.sendEvent({
        method: 'Target.attachedToTarget',
        sessionId: 'S-page',
        params: { sessionId: 'S-worker', targetInfo: { targetId: 'worker-1', type: 'worker', url: '' } },
      });
      mock.sendEvent({
        method: 'Target.targetInfoChanged',
        params: { targetInfo: { targetId: 'worker-1', type: 'worker', url: 'http://127.0.0.1:5408/assets/geometry.worker-123.js' } },
      });
      // Racing duplicate session on already-attached page target must be detached, keeping S-page.
      mock.sendEvent({
        method: 'Target.attachedToTarget',
        params: { sessionId: 'S-page-dup', targetInfo: { targetId: 'page-1', type: 'page', url: 'http://127.0.0.1:5408/' } },
      });
      const sample = await sampler.sampleNow();
      assert.equal(sample.workerCount, 1);
      assert.equal(sample.gpuMiB, 50);
      assert.equal(sample.targets.find((t) => t.type === 'worker')?.role, 'geometry-worker');
      assert.ok(mock.detachedRequests.includes('S-page-dup'), 'duplicate session must trigger Target.detachFromTarget');

      stopped = true;
      const summary = await sampler.stop();
      const ndjsonLinesAfterStop = readFileSync(ndjsonPath, 'utf8').trim().split('\n').length;
      assert.equal(ndjsonLinesAfterStop, summary.sampleCount);
      assert.equal(summary.peaks.maxConcurrentWorkers, 1);
      assert.equal(summary.peaks.gpuMiB, 50);
      // Late event after stop must not write or mutate ndjson.
      mock.sendEvent({
        method: 'Target.attachedToTarget',
        params: { sessionId: 'S-late', targetInfo: { targetId: 'worker-2', type: 'worker', url: 'http://127.0.0.1:5408/w.js' } },
      });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(readFileSync(ndjsonPath, 'utf8').trim().split('\n').length, ndjsonLinesAfterStop);
    } finally {
      if (sampler && !stopped) await sampler.stop();
      for (const s of mock.sockets) s.destroy();
      await new Promise((r) => { mock.server.closeAllConnections?.(); mock.server.close(r); });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('VERIFY_PROPERTIES fails when --guids matches an entity whose propertySets and quantitySets are empty', async () => {
    assert.ok(existsSync(PAGE_PATH), 'gigabyte-memory-page.mjs must exist');
    const { VERIFY_PROPERTIES } = await import(pathToFileURL(PAGE_PATH).href);
    const prevStore = globalThis.__ifc_lite_viewer_store__;
    try {
      let propSets = [];
      const mockDs = {
        entityCount: 1,
        entities: {
          count: 1,
          expressId: Uint32Array.of(42),
          getGlobalId: (id) => (id === 42 ? '033Ij_6zrF1A$9VrCZJBVg' : ''),
          getTypeName: (id) => (id === 42 ? 'IfcWall' : ''),
          getName: () => 'W1',
        },
        getEntity: (id) => (id === 42 ? { id: 42 } : null),
        getProperties: () => propSets,
        getQuantities: () => [],
      };
      globalThis.__ifc_lite_viewer_store__ = { getState: () => ({ models: new Map([['m1', { ifcDataStore: mockDs }]]) }) };
      const emptyRes = VERIFY_PROPERTIES({ requestedGuids: ['033Ij_6zrF1A$9VrCZJBVg'], selectedId: 42 });
      assert.equal(emptyRes.samples.length, 1);
      assert.equal(emptyRes.ok, false, 'empty properties/quantities must fail VERIFY_PROPERTIES even with --guids');

      propSets = [{ name: 'Pset_WallCommon', properties: [] }];
      const loadedRes = VERIFY_PROPERTIES({ requestedGuids: ['033Ij_6zrF1A$9VrCZJBVg'], selectedId: 42 });
      assert.equal(loadedRes.ok, true);

      // With multiple --guids or a picked entity having properties, EVERY requested GUID must have props or quantities.
      const mockMulti = {
        entityCount: 2,
        entities: {
          count: 2,
          expressId: Uint32Array.of(42, 43),
          getGlobalId: (id) => (id === 42 ? 'GUID_HAS_PROPS_0000001' : 'GUID_NO_PROPS_00000002'),
          getTypeName: () => 'IfcWall',
          getName: () => 'W',
        },
        getEntity: (id) => (id === 42 || id === 43 ? { id } : null),
        getProperties: (id) => (id === 42 ? [{ name: 'Pset_WallCommon', properties: [] }] : []),
        getQuantities: () => [],
      };
      globalThis.__ifc_lite_viewer_store__ = { getState: () => ({ models: new Map([['m1', { ifcDataStore: mockMulti }]]) }) };
      assert.equal(
        VERIFY_PROPERTIES({ requestedGuids: ['GUID_NO_PROPS_00000002'], selectedId: 42 }).ok,
        false,
        'canvas pick with props must not mask requested GUID without props',
      );
      assert.equal(
        VERIFY_PROPERTIES({ requestedGuids: ['GUID_HAS_PROPS_0000001', 'GUID_NO_PROPS_00000002'], selectedId: 42 }).ok,
        false,
        'one GUID with props must not mask a second requested GUID without props',
      );
    } finally {
      if (prevStore === undefined) delete globalThis.__ifc_lite_viewer_store__;
      else globalThis.__ifc_lite_viewer_store__ = prevStore;
    }
  });

  it('handles worker heap failure without dropping workerCount, detaches off-origin navigation, detects CDP drops, and checks pageHeapSampleCount', async () => {
    assert.ok(existsSync(SAMPLER_PATH), 'cdp-target-sampler.mjs must exist');
    const { startCdpTargetSampler } = await import(pathToFileURL(SAMPLER_PATH).href);
    const mock = createMockCdpServer({ failHeapFor: new Set(['S-worker']), pageHeapBytes: 0 });
    await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
    const port = mock.server.address().port;
    let sampler = null;
    let stopped = false;
    try {
      sampler = await startCdpTargetSampler({
        cdpHttpUrl: `http://127.0.0.1:${port}`,
        originPrefix: 'http://127.0.0.1:5408',
        intervalMs: 1000,
      });
      mock.sendEvent({
        method: 'Target.attachedToTarget',
        sessionId: 'S-page',
        params: { sessionId: 'S-worker', targetInfo: { targetId: 'worker-1', type: 'worker', url: '' } },
      });
      const s1 = await sampler.sampleNow();
      assert.equal(s1.workerCount, 1, 'attached worker whose heap read failed must still count in workerCount');
      assert.equal(s1.targetCount, 2, 'attached worker + page must both appear in targetCount');

      // Navigating page off-origin must detach its session.
      mock.sendEvent({
        method: 'Target.targetInfoChanged',
        params: { targetInfo: { targetId: 'page-1', type: 'page', url: 'https://example.com/' } },
      });
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(mock.detachedRequests.includes('S-page'), 'cross-origin page navigation must trigger detach');

      // Terminal CDP socket drop must stop publishing samples and set disconnectedError.
      const beforeDrop = (await sampler.sampleNow()).tMs;
      mock.dropSocket();
      await new Promise((r) => setTimeout(r, 80));
      const afterDrop = await sampler.sampleNow();
      assert.equal(afterDrop.tMs, beforeDrop, 'post-drop sampleNow must not publish a new sample');
      stopped = true;
      const summary = await sampler.stop();
      assert.ok(summary.pageHeapSampleCount >= 1, 'valid 0-byte page heap reading must count in pageHeapSampleCount');
      assert.match(String(summary.disconnectedError), /closed unexpectedly/);
    } finally {
      if (sampler && !stopped) await sampler.stop();
      for (const s of mock.sockets) s.destroy();
      await new Promise((r) => { mock.server.closeAllConnections?.(); mock.server.close(r); });
    }
  });

  it('selects windowsPaths from browser User-Agent and invalidates stale result.json on failed rerun', async () => {
    assert.ok(existsSync(CLI_PATH), 'gigabyte-memory-probe.mjs must exist');
    const { resolveWindowsPathsMode, runGigabyteProbe } = await import(pathToFileURL(CLI_PATH).href);
    assert.equal(resolveWindowsPathsMode({ cdpUrl: 'http://127.0.0.1:9222', browserUserAgent: 'Chrome/140 (X11; Linux x86_64)', isWsl: true }), false);
    assert.equal(resolveWindowsPathsMode({ cdpUrl: 'http://127.0.0.1:9222', browserUserAgent: 'Chrome/140 (Windows NT 10.0; Win64)', isWsl: true }), true);
    assert.equal(resolveWindowsPathsMode({ cdpUrl: 'http://127.0.0.1:9222', browserUserAgent: 'Chrome/140 (X11; Linux x86_64)', windowsPaths: true, isWsl: true }), true);
    assert.equal(resolveWindowsPathsMode({ cdpUrl: null, browserUserAgent: 'Windows NT 10.0', isWsl: true }), false);

    // Reusing --out with a failing --cdp-url must overwrite stale ok:true result.json with ok:false.
    const badCdp = createHttpServer((_req, res) => { res.writeHead(500).end('unavailable'); });
    await new Promise((r) => badCdp.listen(0, '127.0.0.1', r));
    const badPort = badCdp.address().port;
    const dir = mkdtempSync(join(tmpdir(), 'gigabyte-stale-out-'));
    const dist = join(dir, 'dist');
    const out = join(dir, 'out');
    const fixture = join(dir, 'a.ifc');
    try {
      mkdirSync(dist, { recursive: true });
      mkdirSync(out, { recursive: true });
      writeFileSync(join(dist, 'index.html'), '<!doctype html>');
      writeFileSync(fixture, 'ISO-10303-21;\n');
      writeFileSync(join(out, 'result.json'), JSON.stringify({ ok: true, stale: true }));
      await assert.rejects(() => runGigabyteProbe({
        dist, fixture, port: 0, deviceMemory: 8, cores: 8, query: '', gl: 'swiftshader',
        cdpUrl: `http://127.0.0.1:${badPort}`, timeoutSec: 5, sampleMs: 250, onMemoryDialog: 'continue',
        orbitFrames: 1, guids: [], screenshot: null, cpuProfile: false, out,
      }));
      const written = JSON.parse(readFileSync(join(out, 'result.json'), 'utf8'));
      assert.equal(written.ok, false, 'failed rerun must record ok:false in result.json');
      assert.equal(written.stale, undefined, 'old stale result.json must be replaced');
    } finally {
      await new Promise((r) => { badCdp.closeAllConnections?.(); badCdp.close(r); });
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('VERIFY_PROPERTIES_ASYNC handles 1.5B-entity external-index stores in O(1) without scanning', async () => {
    const { VERIFY_PROPERTIES_ASYNC } = await import(pathToFileURL(PAGE_PATH).href);
    assert.equal(typeof VERIFY_PROPERTIES_ASYNC, 'function', 'VERIFY_PROPERTIES_ASYNC must be exported');
    const prevStore = globalThis.__ifc_lite_viewer_store__;
    const ds = {
      entityCount: 1_500_000_000,
      sourceByteLength: 100 * 1024 ** 3,
      entities: { count: 0 },
      findByGlobalIdAsync: async (g) => (g === '2QuYkH5Hn1oOlgk0OYiOp8' ? 2_500_000_042 : null),
      getEntityAsync: async (id) => ({ id, globalId: '2QuYkH5Hn1oOlgk0OYiOp8', type: 'IfcWall', name: 'DeepWall', byteOffset: 60 * 1024 ** 3 }),
      getPropertiesAsync: async () => [{ name: 'Pset_WallCommon', properties: [{ name: 'IsExternal', value: true }] }],
      getQuantitiesAsync: async () => [],
    };
    globalThis.__ifc_lite_viewer_store__ = { getState: () => ({ models: new Map([['m1', { ifcDataStore: ds }]]) }) };
    try {
      const res = await VERIFY_PROPERTIES_ASYNC({
        requestedGuids: ['2QuYkH5Hn1oOlgk0OYiOp8'],
        requestedIds: [2_500_000_042],
        selectedId: 2_500_000_042,
        expectedEntities: 1_500_000_000,
      });
      assert.equal(res.ok, true);
      assert.equal(res.entityCount, 1_500_000_000);
      assert.equal(res.entityCountMatch, true);
      assert.equal(res.samples.length, 1);
      assert.equal(res.samples[0].byteOffset, 60 * 1024 ** 3);

      // Duplicate ID mapping for a distinct second GUID must fail rather than skipping the GUID check.
      ds.findByGlobalIdAsync = async () => 2_500_000_042;
      const dupRes = await VERIFY_PROPERTIES_ASYNC({
        requestedGuids: ['2QuYkH5Hn1oOlgk0OYiOp8', '3QuYkH5Hn1oOlgk0OYiOp9'],
        requestedIds: [],
        selectedId: 2_500_000_042,
        expectedEntities: 1_500_000_000,
      });
      assert.equal(dupRes.ok, false, 'mismatched second GUID mapped to same ID must fail verification');
      assert.deepEqual(dupRes.missingGuids, ['3QuYkH5Hn1oOlgk0OYiOp9']);

      // Serialized VERIFY_PROPERTIES_ASYNC (as run inside page.evaluate without module imports) must work on a standard sync store,
      // and must also accept external-index entities returning `guid` instead of `globalId`.
      const standaloneVerify = new Function(`return (${VERIFY_PROPERTIES_ASYNC.toString()});`)();
      const guidOnlyDs = {
        entityCount: 1,
        entities: { count: 0 },
        findByGlobalIdAsync: async (g) => (g === '30ZWCgJUDEBg2JHAwBEUZv' ? 42 : null),
        getEntityAsync: async (id) => ({ id, guid: '30ZWCgJUDEBg2JHAwBEUZv', type: 'IfcWall' }),
        getPropertiesAsync: async () => [{ name: 'Pset_WallCommon', properties: [] }],
        getQuantitiesAsync: async () => [],
      };
      globalThis.__ifc_lite_viewer_store__ = { getState: () => ({ models: new Map([['m1', { ifcDataStore: guidOnlyDs }]]) }) };
      assert.equal((await standaloneVerify({ requestedGuids: ['30ZWCgJUDEBg2JHAwBEUZv'], selectedId: 42 })).ok, true);
      const syncDs = {
        entityCount: 1,
        entities: {
          count: 1, expressId: new Uint32Array([42]),
          getGlobalId: () => '30ZWCgJUDEBg2JHAwBEUZv', getTypeName: () => 'IfcWall', getName: () => 'W1',
        },
        getEntity: (id) => (id === 42 ? { id: 42 } : null),
        getProperties: (id) => (id === 42 ? [{ name: 'Pset_WallCommon', properties: [] }] : []),
        getQuantities: () => [],
      };
      globalThis.__ifc_lite_viewer_store__ = { getState: () => ({ models: new Map([['m1', { ifcDataStore: syncDs }]]) }) };
      const syncRes = await standaloneVerify({ requestedGuids: [], requestedIds: [], selectedId: 42 });
      assert.equal(syncRes.ok, true, 'standalone serialized VERIFY_PROPERTIES_ASYNC must not reference outer module bindings');
    } finally {
      if (prevStore === undefined) delete globalThis.__ifc_lite_viewer_store__;
      else globalThis.__ifc_lite_viewer_store__ = prevStore;
    }

    const {
      analyzePngNonBlank,
      captureMultiAngleScreenshots,
      evaluateLateOffsetPick,
      evaluateWarmReopenResult,
      loadManifestSamples,
      runLateOffsetPickCheck,
      waitForUnboundedIndexReady,
    } = await import(pathToFileURL(fileURLToPath(new URL('./gigabyte-memory-probe-unbounded.mjs', import.meta.url))).href);
    const dir = mkdtempSync(join(tmpdir(), 'manifest-samples-'));
    try {
      const mp = join(dir, 'm.json');
      writeFileSync(mp, JSON.stringify({
        tiles: 600, totalEntities: 1_600_000_000,
        samples: [
          { tile: 0, expressId: 10, guid: 'G0', byteOffset: 1000, propSetCount: 2 },
          { tile: 30, expressId: 30000010, guid: 'G45', byteOffset: 5 * 1024 ** 3, propSetCount: 2 },
          { tile: 320, expressId: 320000010, guid: 'G50', byteOffset: 55 * 1024 ** 3, propSetCount: 2 },
        ],
      }));
      const loaded = loadManifestSamples(mp);
      assert.equal(loaded.expectedEntities, 1_600_000_000);
      assert.deepEqual(loaded.sampleIds, [10, 30000010, 320000010]);
      assert.equal(loaded.allSamples.length, 3);

      // A hydrated tile-0 sample must never drop an unhydrated >50 GiB sample (with or without allowNoPsets),
      // while a hydrated sample within the same >50 GiB milestone is still preferred over an unhydrated sibling.
      const mpMixed = join(dir, 'mixed-props.json');
      writeFileSync(mpMixed, JSON.stringify({
        totalEntities: 1000,
        samples: [
          { tile: 0, expressId: 10, guid: 'G0', byteOffset: 1000, propSetCount: 1 },
          { tile: 320, expressId: 320000010, guid: 'G50', byteOffset: 55 * 1024 ** 3, propSetCount: 0 },
        ],
      }));
      assert.deepEqual(loadManifestSamples(mpMixed, null, { allowNoPsets: false }).sampleIds, [10, 320000010], 'hydrated tile-0 sample must not suppress unhydrated >50 GiB sample');
      assert.deepEqual(loadManifestSamples(mpMixed, null, { allowNoPsets: true }).sampleIds, [10, 320000010], 'allowNoPsets must retain >50 GiB sample with propSetCount=0');
      const mpPreferLateHydrated = join(dir, 'prefer-late-hydrated.json');
      writeFileSync(mpPreferLateHydrated, JSON.stringify({
        totalEntities: 1000,
        samples: [
          { tile: 0, expressId: 10, guid: 'G0', byteOffset: 1000, propSetCount: 1 },
          { tile: 320, expressId: 320000010, guid: 'G50A', byteOffset: 55 * 1024 ** 3, propSetCount: 0 },
          { tile: 321, expressId: 321000010, guid: 'G50B', byteOffset: 56 * 1024 ** 3, propSetCount: 2 },
        ],
      }));
      assert.deepEqual(loadManifestSamples(mpPreferLateHydrated).sampleIds, [10, 321000010], 'within >50 GiB milestone, hydrated sample is preferred');

      // Multi-model huge-geometry manifest must select per-file entity count and samples, never totalEntities or totals.entities.
      const mp2 = join(dir, 'federated.json');
      writeFileSync(mp2, JSON.stringify({
        totalEntities: 1100,
        totals: { entities: 1100 },
        models: [
          { file: join(dir, 'campus-m0.ifc'), entities: 500, samples: [{ expressId: 11, guid: 'GM0', byteOffset: 100, propSetCount: 0 }] },
          { file: join(dir, 'campus-m1.ifc'), entities: 600, samples: [{ expressId: 22, guid: 'GM1', byteOffset: 200, propSetCount: 0 }] },
        ],
      }));
      const m0 = loadManifestSamples(mp2, join(dir, 'campus-m0.ifc'));
      assert.equal(m0.expectedEntities, 500);
      assert.deepEqual(m0.sampleIds, [11]);
      const m1 = loadManifestSamples(mp2, join(dir, 'campus-m1.ifc'));
      assert.equal(m1.expectedEntities, 600);
      assert.deepEqual(m1.sampleIds, [22]);
      assert.throws(() => loadManifestSamples(mp2, join(dir, 'other.ifc')), /none matching fixture/);

      // Late-offset pick validation rejects early-tile picks, targetId with wrong byteOffset, far-later unrelated tiles, and unhydrated properties.
      const targetByteOffset = 55 * 1024 ** 3;
      assert.equal(evaluateLateOffsetPick({ id: 10, type: 'IfcWall', byteOffset: 1024, propSetCount: 2, quantitySetCount: 0 }, { targetId: 320000010, targetByteOffset }).ok, false);
      assert.equal(evaluateLateOffsetPick({ id: 320000010, type: 'IfcWall', byteOffset: 1024, propSetCount: 2, quantitySetCount: 0 }, { targetId: 320000010, targetByteOffset }).ok, false, 'matching targetId must not bypass wrong early byteOffset');
      assert.equal(evaluateLateOffsetPick({ id: 900000010, type: 'IfcWall', byteOffset: 95 * 1024 ** 3, propSetCount: 2, quantitySetCount: 0 }, { targetId: 320000010, targetByteOffset }).ok, false, 'far-later unrelated tile past upper bound must fail');
      assert.equal(evaluateLateOffsetPick({ id: 320000099, type: 'IfcWall', byteOffset: targetByteOffset - 1024, propSetCount: 2, quantitySetCount: 0 }, { targetId: 320000010, targetByteOffset, focused: { minExpressId: 320000000, maxExpressId: 320000050 } }).ok, false, 'entity outside focused ID range must fail');
      assert.equal(evaluateLateOffsetPick({ id: 320000015, type: 'IfcWall', byteOffset: targetByteOffset - 1024, propSetCount: 0, quantitySetCount: 0 }, { targetId: 320000010, targetByteOffset, allowNoPsets: false }).ok, false);
      assert.equal(evaluateLateOffsetPick({ id: 320000015, type: 'IfcWall', byteOffset: targetByteOffset - 1024, propSetCount: 1, quantitySetCount: 0 }, { targetId: 320000010, targetByteOffset, allowNoPsets: false }).ok, true);
      assert.equal(evaluateLateOffsetPick({ id: 320000015, type: 'IfcWall', byteOffset: targetByteOffset - 1024, propSetCount: 0, quantitySetCount: 0 }, { targetId: 320000010, targetByteOffset, allowNoPsets: true }).ok, true);
      // Without a manifest byte offset (--sample-ids only), a pick at targetId/2 with byteOffset=1 outside focused range must fail.
      assert.equal(evaluateLateOffsetPick({ id: 160000005, type: 'IfcWall', byteOffset: 1, propSetCount: 1, quantitySetCount: 0 }, { targetId: 320000010, targetByteOffset: null, focused: { minExpressId: 320000000, maxExpressId: 320000050 } }).ok, false, 'out-of-range targetId/2 pick must fail without manifest byte offset');
      assert.equal(evaluateLateOffsetPick({ id: 160000005, type: 'IfcWall', byteOffset: 1, propSetCount: 1, quantitySetCount: 0 }, { targetId: 320000010, targetByteOffset: null }).ok, false, 'targetId/2 pick without focused range must fail');
      assert.equal(evaluateLateOffsetPick({ id: 320000010, type: 'IfcWall', byteOffset: 1, propSetCount: 1, quantitySetCount: 0 }, { targetId: 320000010, targetByteOffset: null }).ok, true, 'exact targetId match passes without manifest byte offset');
      const mockNoHookPage = { evaluate: async () => false };
      assert.equal((await runLateOffsetPickCheck(mockNoHookPage, [320000010], { requireSamples: true }))?.ok, false, 'late-offset pick check must fail when focusEntityForPick hook is absent and samples were requested');
      let focusCalls = 0;
      const failedFocus = { evaluate: async () => {
        if (++focusCalls === 3) throw new Error('Streaming tile 1289 did not become resident for product 34021133');
        return focusCalls === 1 ? true : null;
      } };
      assert.deepEqual(await runLateOffsetPickCheck(failedFocus, [34021133], { requireSamples: true }), {
        ok: false, targetId: 34021133, targetByteOffset: null,
        reason: 'Streaming tile 1289 did not become resident for product 34021133',
      });
      // runLateOffsetPickCheck must resolve the first model's store before state.ifcDataStore (matching VERIFY_PROPERTIES_ASYNC).
      const prevViewerStore = globalThis.__ifc_lite_viewer_store__;
      const prevUnbounded = globalThis.__ifc_lite_unbounded__;
      const staleStore = { getEntityAsync: async () => ({ type: '', byteOffset: 0 }), getPropertiesAsync: async () => [], getQuantitiesAsync: async () => [] };
      const modelStore = {
        getEntityAsync: async () => ({ type: 'IfcWall', globalId: 'LATE_GUID', byteOffset: targetByteOffset }),
        getPropertiesAsync: async () => [{ name: 'Pset_WallCommon', properties: [] }],
        getQuantitiesAsync: async () => [],
      };
      let selectedId = null;
      let isolatedEntities = new Set([7]);
      let released = false;
      globalThis.__ifc_lite_viewer_store__ = {
        getState: () => ({
          selectedEntityId: selectedId,
          isolatedEntities,
          setIsolatedEntities: (ids) => { isolatedEntities = ids; },
          ifcDataStore: staleStore,
          models: new Map([['m0', { ifcDataStore: modelStore }]]),
          setSelectedEntityId: (v) => { selectedId = v; },
          setSelectedEntity: () => {},
        }),
      };
      globalThis.__ifc_lite_unbounded__ = {
        releasePickFocus: () => { released = true; },
        focusEntityForPick: (id) => ({ tileId: 320, screenX: 100, screenY: 100, minExpressId: id, maxExpressId: id + 10 }),
      };
      try {
        const mockPickPage = {
          evaluate: async (fn, arg) => fn(arg),
          locator: () => ({ first: () => ({ boundingBox: async () => ({ x: 0, y: 0, width: 800, height: 600 }) }) }),
          mouse: { click: async () => {
            assert.deepEqual(isolatedEntities, new Set([320000010]));
            selectedId = 320000010;
          } },
          waitForTimeout: async () => {},
        };
        const pickedRes = await runLateOffsetPickCheck(mockPickPage, [320000010], {
          targetSample: { expressId: 320000010, byteOffset: targetByteOffset },
          requireSamples: true,
        });
        assert.equal(pickedRes?.ok, true, 'late-offset pick must read metadata/props from first model store before state.ifcDataStore');
        assert.equal(pickedRes?.pickedGuid, 'LATE_GUID');
        assert.deepEqual(isolatedEntities, new Set([7]));
        assert.equal(released, true);
        mockPickPage.mouse.click = async () => { selectedId = 320000011; };
        const wrongPick = await runLateOffsetPickCheck(mockPickPage, [320000010], {
          targetSample: { expressId: 320000010, byteOffset: targetByteOffset },
          requireSamples: true,
        });
        assert.equal(wrongPick.ok, false);
        assert.equal(wrongPick.lastMismatch.id, 320000011);
        assert.deepEqual(isolatedEntities, new Set([7]));

        // VERIFY_PROPERTIES_ASYNC must reject Unknown sentinel for missing IDs under allowNoPsets=true,
        // and enforce property presence per-sample via propExpectedIds without rejecting unhydrated late samples.
        const { VERIFY_PROPERTIES_ASYNC } = await import(pathToFileURL(PAGE_PATH).href);
        const mixedStore = {
          entityCount: 2,
          entities: {
            count: 2,
            expressId: [11, 42],
            getTypeName: (id) => (id === 11 || id === 42 ? 'IfcWall' : 'Unknown'),
            getGlobalId: (id) => (id === 11 ? 'G11' : id === 42 ? 'G42' : ''),
            getName: () => '',
          },
          getEntity: (id) => (id === 11 || id === 42 ? { type: 'IfcWall', globalId: `G${id}`, name: `W${id}` } : null),
          getProperties: (id) => (id === 11 ? [{ name: 'Pset_WallCommon', properties: [] }] : []),
          getQuantities: () => [],
        };
        globalThis.__ifc_lite_viewer_store__ = {
          getState: () => ({ models: new Map([['m1', { ifcDataStore: mixedStore }]]), ifcDataStore: null }),
        };
        const missingUnknown = await VERIFY_PROPERTIES_ASYNC({
          requestedIds: [999, 42], selectedId: 42, expectedEntities: 2, allowNoPsets: true,
        });
        assert.equal(missingUnknown.ok, false, 'missing ID returning Unknown type sentinel must fail even under allowNoPsets=true');
        assert.deepEqual(missingUnknown.missingIds, [999]);
        const mixedPass = await VERIFY_PROPERTIES_ASYNC({
          requestedIds: [11, 42], propExpectedIds: [11], selectedId: 42, expectedEntities: 2, allowNoPsets: false,
        });
        assert.equal(mixedPass.ok, true, 'mixed manifest passes when hydrated ID has psets and unhydrated late ID resolves cleanly');
        const allUnhydratedFail = await VERIFY_PROPERTIES_ASYNC({
          requestedIds: [42], propExpectedIds: [], selectedId: 42, expectedEntities: 2, allowNoPsets: false,
        });
        assert.equal(allUnhydratedFail.ok, false, 'all-unhydrated fixture must still fail default mode without --allow-no-psets');

        // 20M-row store without findByGlobalId must NOT enter a full table scan.
        let scanned = 0;
        const hugeUnindexed = {
          entityCount: 20_000_000,
          entities: {
            count: 20_000_000,
            expressId: new Proxy([], { get() { scanned++; return 1; } }),
            getTypeName: () => 'IfcWall',
            getGlobalId: () => '',
          },
        };
        globalThis.__ifc_lite_viewer_store__ = {
          getState: () => ({ models: new Map([['m1', { ifcDataStore: hugeUnindexed }]]), ifcDataStore: null }),
        };
        const noScan = await VERIFY_PROPERTIES_ASYNC({
          requestedGuids: ['MISSING_GUID'], selectedId: 1, expectedEntities: 20_000_000,
        });
        assert.equal(scanned, 0, '20M-row store without findByGlobalId must skip linear table scan');
        assert.deepEqual(noScan.missingGuids, ['MISSING_GUID']);
      } finally {
        if (prevViewerStore === undefined) delete globalThis.__ifc_lite_viewer_store__;
        else globalThis.__ifc_lite_viewer_store__ = prevViewerStore;
        if (prevUnbounded === undefined) delete globalThis.__ifc_lite_unbounded__;
        else globalThis.__ifc_lite_unbounded__ = prevUnbounded;
      }

      // loadManifestSamples must keep an independent unhydrated EOF sample at 105 GiB even when 55 GiB is hydrated.
      const eofManifestPath = join(dir, 'eof-mixed-manifest.json');
      const G = 1024 ** 3;
      writeFileSync(eofManifestPath, JSON.stringify({
        totalEntities: 1_000_000,
        samples: [
          { expressId: 10, guid: 'G0', tile: 0, byteOffset: 256, propSetCount: 2 },
          { expressId: 55, guid: 'G55', tile: 50, byteOffset: 55 * G, propSetCount: 2 },
          { expressId: 105, guid: 'G105', tile: 100, byteOffset: 105 * G, propSetCount: 0 },
        ],
      }));
      const eofLoaded = loadManifestSamples(eofManifestPath, null, { allowNoPsets: false });
      assert.deepEqual(eofLoaded.sampleIds, [10, 55, 105], 'EOF sample at 105 GiB must be retained independently of 55 GiB hydrated sample');
      assert.deepEqual(eofLoaded.propExpectedIds, [10, 55], 'propExpectedIds tracks only hydrated samples');

      // Already-selected hydrated EOF sample at 6 GiB must stay last even when an unseen 3.5 GiB hydrated sample is appended.
      const eofOrderPath = join(dir, 'eof-order-manifest.json');
      writeFileSync(eofOrderPath, JSON.stringify({
        totalEntities: 500_000,
        samples: [
          { expressId: 1, guid: 'G1', tile: 0, byteOffset: 256, propSetCount: 1 },
          { expressId: 2, guid: 'G2', tile: 3, byteOffset: 3.5 * G, propSetCount: 1 },
          { expressId: 3, guid: 'G3', tile: 6, byteOffset: 6 * G, propSetCount: 1 },
        ],
      }));
      const eofOrdered = loadManifestSamples(eofOrderPath, null, { allowNoPsets: false });
      assert.deepEqual(eofOrdered.sampleIds, [1, 2, 3], 'EOF sample at 6 GiB must stay last while retaining 3.5 GiB hydrated sample');
      assert.equal(await waitForUnboundedIndexReady(mockNoHookPage, 1000, { required: false }), null, 'non-unbounded load allows absent index hook');
      assert.equal((await waitForUnboundedIndexReady(mockNoHookPage, 1000, { required: true }))?.ok, false, 'perf.unbounded load must fail when index hook is absent');
      const noCamShots = await captureMultiAngleScreenshots(mockNoHookPage, join(dir, 'no-cam'));
      assert.equal(noCamShots.ok, false, 'multi-angle capture must fail when camera callbacks are unavailable');

      // Warm reopen must fail on missing unbounded hook, cache miss, negative/NaN paint, or >= 1000 ms paint.
      const passChecks = { orbit: { ok: true }, pick: { ok: true }, properties: { ok: true } };
      assert.equal(evaluateWarmReopenResult({ checks: passChecks, shots: null, hasUnboundedHook: false, warmStats: null, timings: { firstFrameMs: 200, interactiveMs: 250 } }).ok, false);
      assert.equal(evaluateWarmReopenResult({ checks: passChecks, shots: null, hasUnboundedHook: true, warmStats: { warmHit: false, firstPaintMs: 250 }, timings: { firstFrameMs: 250, interactiveMs: 300 } }).ok, false);
      assert.equal(evaluateWarmReopenResult({ checks: passChecks, shots: null, hasUnboundedHook: true, warmStats: { warmHit: true, firstPaintMs: 1200 }, timings: { firstFrameMs: 1200, interactiveMs: 1300 } }).ok, false);
      const negWarm = evaluateWarmReopenResult({ checks: passChecks, shots: null, hasUnboundedHook: true, warmStats: { warmHit: true, firstPaintMs: -1 }, timings: { firstFrameMs: 1200, interactiveMs: 1300 } });
      assert.equal(negWarm.ok, false, 'negative firstPaintMs must fail warm reopen check');
      assert.equal(negWarm.warmUnder1s, false);
      assert.equal(negWarm.warmPaintMs, null);
      assert.equal(evaluateWarmReopenResult({ checks: passChecks, shots: null, hasUnboundedHook: true, warmStats: { warmHit: true, firstPaintMs: 320 }, timings: { firstFrameMs: 320, interactiveMs: 400 } }).ok, true);

      // Frame pacing must reject identical timestamps, any NaN/backward timestamp, and insufficient frames.
      const { runInteractivityChecks, summarizeFramePacing } = await import(pathToFileURL(PAGE_PATH).href);
      const dupTs = summarizeFramePacing([{ ts: 10, cbMs: 0 }, { ts: 10, cbMs: 0 }]);
      assert.equal(dupTs.ok, false, 'duplicate frame timestamps with fps=null must fail pacing check');
      assert.equal(dupTs.fps, null);
      const nanTs = summarizeFramePacing([{ ts: 0, cbMs: 2 }, { ts: 16, cbMs: 2 }, { ts: Number.NaN, cbMs: 2 }]);
      assert.equal(nanTs.ok, false, 'any NaN frame timestamp must fail pacing check instead of being discarded');
      const backTs = summarizeFramePacing([{ ts: 0, cbMs: 2 }, { ts: 16, cbMs: 2 }, { ts: 16, cbMs: 2 }]);
      assert.equal(backTs.ok, false, 'any non-positive interval must fail pacing check');
      assert.equal(summarizeFramePacing([{ ts: 10, cbMs: 0 }, { ts: 26, cbMs: 4 }]).ok, true);

      // runInteractivityChecks with --guids alone on a 20M-row store exposing sync findByGlobalId must route to VERIFY_PROPERTIES_ASYNC without scanning.
      let syncScanCalls = 0;
      const prevSyncStore = globalThis.__ifc_lite_viewer_store__;
      globalThis.__ifc_lite_viewer_store__ = {
        getState: () => ({
          models: new Map([['m1', {
            ifcDataStore: {
              entityCount: 20_000_000,
              findByGlobalId: (g) => (g === 'GUID_SYNC_INDEXED_0001' ? 777 : null),
              entities: {
                count: 20_000_000,
                expressId: new Proxy([], { get() { syncScanCalls++; return 1; } }),
                getTypeName: () => 'IfcWall',
                getName: () => 'IndexedWall',
                getGlobalId: () => 'GUID_SYNC_INDEXED_0001',
              },
              getProperties: (id) => (id === 777 ? [{ name: 'Pset_WallCommon', properties: [{ name: 'LoadBearing', value: true }] }] : []),
              getQuantities: () => [],
            },
          }]]),
          ifcDataStore: null,
        }),
      };
      try {
        const { ARM_PICK, READ_PICK } = await import(pathToFileURL(fileURLToPath(new URL('./huge-geometry-page.mjs', import.meta.url))).href);
        const mockSyncPage = {
          evaluate: async (fn, arg) => {
            if (arg && typeof arg === 'object' && 'kind' in arg) return [{ ts: 0, cbMs: 2 }, { ts: 16, cbMs: 2 }];
            if (fn === ARM_PICK) return undefined;
            if (fn === READ_PICK) return { hit: true, id: 777, ms: 1 };
            return fn(arg);
          },
          locator: () => ({ first: () => ({ boundingBox: async () => ({ x: 0, y: 0, width: 100, height: 100 }) }) }),
          mouse: { click: async () => {} },
          waitForTimeout: async () => {},
        };
        const res = await runInteractivityChecks(mockSyncPage, { orbitFrames: 2, guids: ['GUID_SYNC_INDEXED_0001'] });
        assert.equal(syncScanCalls, 0, 'store with sync findByGlobalId must route to async verifier and avoid 20M-row scan');
        assert.equal(res.properties?.ok, true);
        assert.equal(res.properties?.samples?.[0]?.id, 777);
      } finally {
        if (prevSyncStore === undefined) delete globalThis.__ifc_lite_viewer_store__;
        else globalThis.__ifc_lite_viewer_store__ = prevSyncStore;
      }

      // Pure smooth sky gradient spanning >6 quantized colors must fail non-blank geometry check, while faceted blocks over it must pass.
      const writeRgbPng = (filePath, w, h, paint) => {
        const raw = Buffer.alloc(h * (1 + w * 3));
        for (let y = 0; y < h; y++) {
          const row = y * (1 + w * 3);
          raw[row] = 0;
          for (let x = 0; x < w; x++) {
            const [r, g, b] = paint(x, y, w, h);
            raw[row + 1 + x * 3] = r; raw[row + 2 + x * 3] = g; raw[row + 3 + x * 3] = b;
          }
        }
        const chunk = (type, data) => {
          const b = Buffer.alloc(12 + data.length);
          b.writeUInt32BE(data.length, 0); b.write(type, 4, 'ascii'); data.copy(b, 8);
          return b;
        };
        const ihdr = Buffer.alloc(13);
        ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
        writeFileSync(filePath, Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
        ]));
      };
      const gradPng = join(dir, 'gradient-blank.png');
      writeRgbPng(gradPng, 320, 180, (_x, y, _w, h) => {
        const v = Math.round((y / (h - 1)) * 120);
        return [130 + v, 135 + v, 140 + v];
      });
      const gradStats = analyzePngNonBlank(gradPng);
      assert.ok(gradStats.uniqueColors >= 6, 'gradient spans >= 6 quantized colors');
      assert.equal(gradStats.ok, false, 'smooth background gradient without geometry edges must fail non-blank check');

      const geomPng = join(dir, 'shaded-geom.png');
      writeRgbPng(geomPng, 320, 180, (x, y, _w, h) => {
        const v = Math.round((y / (h - 1)) * 120);
        if (x >= 100 && x < 220 && y >= 50 && y < 130) {
          const face = ((x >> 4) + (y >> 4)) & 3;
          return [40 + face * 50, 80 + face * 35, 190 - face * 30];
        }
        return [130 + v, 135 + v, 140 + v];
      });
      assert.equal(analyzePngNonBlank(geomPng).ok, true, 'shaded geometry over gradient must pass non-blank check');

      // Pre-samples huge-geometry-gen manifest must regenerate rather than being reused without samples.
      const { generateScenario } = await import(pathToFileURL(fileURLToPath(new URL('./huge-geometry-gen.mjs', import.meta.url))).href);
      const genDir = join(dir, 'gen-reuse');
      const first = generateScenario(genDir, { scenario: 'mixed', elements: 4, layout: 'tower', seed: 1, name: 'tiny' });
      assert.ok(first.models[0].samples.length > 0);
      const stale = structuredClone(first);
      delete stale.models[0].samples;
      writeFileSync(join(genDir, 'tiny.json'), `${JSON.stringify(stale, null, 2)}\n`);
      const regen = generateScenario(genDir, { scenario: 'mixed', elements: 4, layout: 'tower', seed: 1, name: 'tiny' });
      assert.equal(Boolean(regen.reused), false, 'manifest missing samples must not be reused');
      assert.ok(regen.models[0].samples.length > 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
