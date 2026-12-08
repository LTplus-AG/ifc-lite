/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Raw CDP multi-target memory + GPU stats sampler.
 *
 * Connects directly over WebSocket to Chrome's browser CDP endpoint, discovers
 * the page and every worker target (`Target.getTargets` + `Target.setAutoAttach`
 * on the page session so dedicated workers are always captured), attaches with
 * `{ flatten: true }`, and polls `Runtime.getHeapUsage` (`usedSize`, `totalSize`,
 * `embedderHeapUsedSize`, `backingStorageSize`) on every target paired by
 * timestamp with the viewer renderer's GPU stats (`__ifc_lite_render_stats__`).
 */

import { appendFileSync } from 'node:fs';
import { startOsMemoryMonitor } from './os-process-memory.mjs';

const MiB = 2 ** 20;

const WORKER_TYPES = new Set(['worker', 'dedicated_worker', 'shared_worker', 'service_worker']);

/** Classify a target URL into a short human-readable role. */
export function classifyTargetRole(type, url) {
  if (type === 'page') return 'page';
  const u = String(url ?? '');
  if (/geometry\.worker/i.test(u)) return 'geometry-worker';
  if (/parser\.worker/i.test(u)) return 'parser-worker';
  if (/source-compression\.worker/i.test(u)) return 'compression-worker';
  if (/backing|opfs/i.test(u)) return 'backing-worker';
  if (/cache/i.test(u)) return 'cache-worker';
  return `${type || 'worker'}`;
}

/** Minimal raw CDP JSON-RPC client over Node's native WebSocket. */
export class RawCdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', (err) => reject(new Error(`CDP WebSocket error: ${err?.message ?? err}`)), { once: true });
      ws.addEventListener('message', (ev) => this.#onMessage(ev.data));
      ws.addEventListener('close', () => {
        for (const [, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error('CDP WebSocket closed'));
        }
        this.pending.clear();
      });
    });
  }

  #onMessage(raw) {
    let msg;
    try { msg = JSON.parse(typeof raw === 'string' ? raw : String(raw)); } catch { return; }
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(`CDP ${p.method}: ${msg.error.message ?? JSON.stringify(msg.error)}`));
      else p.resolve(msg.result ?? {});
      return;
    }
    if (msg.method) {
      const list = this.listeners.get(msg.method);
      if (list) for (const fn of list) fn(msg.params ?? {}, msg.sessionId ?? null);
    }
  }

  on(method, fn) {
    let list = this.listeners.get(method);
    if (!list) { list = []; this.listeners.set(method, list); }
    list.push(fn);
  }

  send(method, params = {}, { sessionId = null, timeoutMs = 2000 } = {}) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('CDP WebSocket not open'));
    }
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout (${timeoutMs}ms): ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      try { this.ws.send(JSON.stringify(payload)); } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  close() {
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}

/** Resolve browser `webSocketDebuggerUrl` from an HTTP CDP URL like `http://127.0.0.1:9222`. */
export async function resolveBrowserWsUrl(httpUrl) {
  const base = httpUrl.replace(/\/$/, '');
  const res = await fetch(`${base}/json/version`);
  if (!res.ok) throw new Error(`CDP /json/version failed: HTTP ${res.status}`);
  const info = await res.json();
  if (!info.webSocketDebuggerUrl) throw new Error('CDP /json/version missing webSocketDebuggerUrl');
  return info.webSocketDebuggerUrl;
}

/**
 * Start sampling every page + worker target over raw CDP, paired by timestamp
 * with renderer GPU stats and OS Chrome process memory (PSS / PrivateBytes).
 */
export async function startCdpTargetSampler({
  cdpHttpUrl,
  originPrefix,
  profileDir = null,
  intervalMs = 250,
  ndjsonPath = null,
}) {
  const wsUrl = await resolveBrowserWsUrl(cdpHttpUrl);
  const cdp = new RawCdpClient(wsUrl);
  await cdp.connect();
  const osMonitor = startOsMemoryMonitor({ profileDir, cdpHttpUrl, intervalMs });

  /** targetId -> { targetId, sessionId, type, url, role, lastUsage, peakUsed, peakBacking, peakTotal, firstSeenMs, detached } */
  const targets = new Map();
  /** sessionId -> targetId */
  const sessionToTarget = new Map();
  let pageSessionId = null;
  let originTime = Date.now();
  let busy = false;
  let stopped = false;
  let sampleCount = 0;

  const peaks = {
    targetsUsedBytes: 0, targetsBackingBytes: 0, targetsUsedPlusBackingBytes: 0,
    gpuBytes: 0, rendererCpuBytes: 0, combinedUsedBackingPlusGpuBytes: 0,
    osPrivateBytes: 0, osWorkingSetBytes: 0, maxConcurrentTargets: 0,
    maxConcurrentWorkers: 0, peakTimestampMs: 0, peakBreakdown: null,
  };
  let lastSample = null;

  const matchesOrigin = (info) => {
    const url = String(info?.url ?? '');
    if (info?.type === 'page') return !originPrefix || url.startsWith(originPrefix);
    if (WORKER_TYPES.has(info?.type)) {
      if (!originPrefix) return true;
      return url.startsWith(originPrefix) || url.startsWith(`blob:${originPrefix}`) || url === '';
    }
    return false;
  };

  const registerAttached = async (sessionId, targetInfo) => {
    const tid = targetInfo.targetId;
    if (targets.has(tid)) {
      const existing = targets.get(tid);
      existing.sessionId = sessionId;
      existing.detached = false;
      existing.url = targetInfo.url || existing.url;
      existing.role = classifyTargetRole(targetInfo.type, existing.url);
    } else {
      targets.set(tid, {
        targetId: tid,
        sessionId,
        type: targetInfo.type,
        url: targetInfo.url ?? '',
        role: classifyTargetRole(targetInfo.type, targetInfo.url),
        lastUsage: null,
        peakUsed: 0,
        peakBacking: 0,
        peakTotal: 0,
        firstSeenMs: Date.now() - originTime,
        detached: false,
      });
    }
    sessionToTarget.set(sessionId, tid);
    if (targetInfo.type === 'page' && matchesOrigin(targetInfo)) {
      pageSessionId = sessionId;
      // Auto-attach dedicated workers spawned by this page target.
      await cdp.send('Target.setAutoAttach', {
        autoAttach: true,
        waitForDebuggerOnStart: false,
        flatten: true,
      }, { sessionId, timeoutMs: 2000 }).catch(() => {});
    }
  };

  cdp.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
    if (!targetInfo || !matchesOrigin(targetInfo)) return;
    void registerAttached(sessionId, targetInfo);
  });

  cdp.on('Target.detachedFromTarget', ({ sessionId, targetId }) => {
    const tid = targetId ?? sessionToTarget.get(sessionId);
    if (sessionId) sessionToTarget.delete(sessionId);
    if (tid && targets.has(tid)) targets.get(tid).detached = true;
  });

  cdp.on('Target.targetDestroyed', ({ targetId }) => {
    if (targetId && targets.has(targetId)) targets.get(targetId).detached = true;
  });

  await cdp.send('Target.setDiscoverTargets', { discover: true }).catch(() => {});
  await cdp.send('Target.setAutoAttach', {
    autoAttach: true,
    waitForDebuggerOnStart: false,
    flatten: true,
  }).catch(() => {});

  async function discoverAndAttach() {
    let infos = [];
    try {
      const res = await cdp.send('Target.getTargets', {}, { timeoutMs: 2000 });
      infos = res.targetInfos ?? [];
    } catch { return; }

    const liveIds = new Set(infos.map((t) => t.targetId));
    for (const [tid, rec] of targets) {
      // Dedicated workers attached via page auto-attach may not always appear in top-level getTargets.
      if (rec.type === 'page' && !liveIds.has(tid)) rec.detached = true;
    }

    for (const info of infos) {
      if (!matchesOrigin(info)) continue;
      const existing = targets.get(info.targetId);
      if (existing && !existing.detached && existing.sessionId) continue;
      try {
        const { sessionId } = await cdp.send('Target.attachToTarget', {
          targetId: info.targetId,
          flatten: true,
        }, { timeoutMs: 1500 });
        if (sessionId) await registerAttached(sessionId, info);
      } catch { /* target may have closed mid-attach */ }
    }
  }

  async function readGpuStats() {
    if (!pageSessionId) return null;
    try {
      const res = await cdp.send('Runtime.evaluate', {
        expression: `(() => {
          const rs = globalThis.__ifc_lite_render_stats__?.();
          if (!rs) return null;
          return { gpu: rs.gpu ?? null, cpuBytes: rs.cpuBytes ?? null, frame: rs.frame ?? null };
        })()`,
        returnByValue: true,
      }, { sessionId: pageSessionId, timeoutMs: 1500 });
      return res?.result?.value ?? null;
    } catch { return null; }
  }

  async function tick() {
    if (busy || stopped) return;
    busy = true;
    const tMs = Date.now() - originTime;
    try {
      await discoverAndAttach();
      const live = [...targets.values()].filter((t) => !t.detached && t.sessionId);
      const usageResults = await Promise.allSettled(
        live.map(async (rec) => {
          try {
            const u = await cdp.send('Runtime.getHeapUsage', {}, { sessionId: rec.sessionId, timeoutMs: 1200 });
            const usedSize = Number(u.usedSize ?? 0);
            const totalSize = Number(u.totalSize ?? 0);
            const embedderHeapUsedSize = Number(u.embedderHeapUsedSize ?? 0);
            const backingStorageSize = Number(u.backingStorageSize ?? 0);
            const sumBytes = usedSize + backingStorageSize;
            rec.lastUsage = { usedSize, totalSize, embedderHeapUsedSize, backingStorageSize, sumBytes, stale: false };
            if (usedSize > rec.peakUsed) rec.peakUsed = usedSize;
            if (backingStorageSize > rec.peakBacking) rec.peakBacking = backingStorageSize;
            if (sumBytes > rec.peakTotal) rec.peakTotal = sumBytes;
            return { rec, usage: rec.lastUsage };
          } catch (err) {
            if (/Session with given id not found|Target closed/i.test(String(err))) {
              rec.detached = true;
              return null;
            }
            if (rec.lastUsage) return { rec, usage: { ...rec.lastUsage, stale: true } };
            return null;
          }
        }),
      );

      const gpuRes = await readGpuStats();
      const osMem = osMonitor.sampleNow() ?? osMonitor.latest();

      let usedBytes = 0, backingBytes = 0, workerCount = 0;
      const targetSnapshots = [];
      for (const r of usageResults) {
        if (r.status !== 'fulfilled' || !r.value) continue;
        const { rec, usage } = r.value;
        usedBytes += usage.usedSize;
        backingBytes += usage.backingStorageSize;
        if (rec.type !== 'page') workerCount++;
        targetSnapshots.push({
          targetId: rec.targetId.slice(0, 12), type: rec.type, role: rec.role,
          usedMiB: +(usage.usedSize / MiB).toFixed(1),
          backingMiB: +(usage.backingStorageSize / MiB).toFixed(1),
          sumMiB: +(usage.sumBytes / MiB).toFixed(1), stale: usage.stale,
        });
      }

      const gpuSceneBytes = Number(gpuRes?.gpu?.total ?? 0);
      const gpuRenderTargetBytes = Number(gpuRes?.gpu?.renderTargets?.total ?? 0);
      const gpuBytes = gpuSceneBytes + gpuRenderTargetBytes;
      const rendererCpuBytes = Number(typeof gpuRes?.cpuBytes === 'number' ? gpuRes.cpuBytes : (gpuRes?.cpuBytes?.total ?? 0));
      const usedPlusBacking = usedBytes + backingBytes;
      const combined = usedPlusBacking + gpuBytes;
      const sample = {
        tMs, targetCount: targetSnapshots.length, workerCount,
        usedMiB: +(usedBytes / MiB).toFixed(1), backingMiB: +(backingBytes / MiB).toFixed(1),
        targetsUsedPlusBackingMiB: +(usedPlusBacking / MiB).toFixed(1),
        gpuSceneMiB: +(gpuSceneBytes / MiB).toFixed(1), gpuRenderTargetMiB: +(gpuRenderTargetBytes / MiB).toFixed(1),
        gpuMiB: +(gpuBytes / MiB).toFixed(1), rendererCpuMiB: +(rendererCpuBytes / MiB).toFixed(1),
        combinedMiB: +(combined / MiB).toFixed(1),
        osPrivateMiB: osMem ? +(osMem.totalBytes / MiB).toFixed(1) : null,
        osWorkingSetMiB: osMem ? +(osMem.workingSetBytes / MiB).toFixed(1) : null,
        targets: targetSnapshots, gpuBreakdown: gpuRes?.gpu ?? null,
      };
      lastSample = sample;
      sampleCount++;
      if (ndjsonPath) appendFileSync(ndjsonPath, `${JSON.stringify(sample)}\n`);

      if (usedBytes > peaks.targetsUsedBytes) peaks.targetsUsedBytes = usedBytes;
      if (backingBytes > peaks.targetsBackingBytes) peaks.targetsBackingBytes = backingBytes;
      if (usedPlusBacking > peaks.targetsUsedPlusBackingBytes) peaks.targetsUsedPlusBackingBytes = usedPlusBacking;
      if (gpuBytes > peaks.gpuBytes) peaks.gpuBytes = gpuBytes;
      if (rendererCpuBytes > peaks.rendererCpuBytes) peaks.rendererCpuBytes = rendererCpuBytes;
      if (osMem && osMem.totalBytes > peaks.osPrivateBytes) peaks.osPrivateBytes = osMem.totalBytes;
      if (osMem && osMem.workingSetBytes > peaks.osWorkingSetBytes) peaks.osWorkingSetBytes = osMem.workingSetBytes;
      if (targetSnapshots.length > peaks.maxConcurrentTargets) peaks.maxConcurrentTargets = targetSnapshots.length;
      if (workerCount > peaks.maxConcurrentWorkers) peaks.maxConcurrentWorkers = workerCount;
      if (combined > peaks.combinedUsedBackingPlusGpuBytes) {
        peaks.combinedUsedBackingPlusGpuBytes = combined;
        peaks.peakTimestampMs = tMs;
        peaks.peakBreakdown = sample;
      }
    } finally {
      busy = false;
    }
  }

  await discoverAndAttach();
  const timer = setInterval(() => { void tick(); }, intervalMs);
  void tick();

  return {
    resetClock() { originTime = Date.now(); },
    peek: () => lastSample,
    async sampleNow() { await tick(); return lastSample; },
    async stop() {
      stopped = true;
      clearInterval(timer);
      // Wait for any in-flight tick to finish cleanly.
      const deadline = Date.now() + 3000;
      while (busy && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
      const perTarget = [...targets.values()].map((t) => ({
        targetId: t.targetId.slice(0, 12), type: t.type, role: t.role, url: t.url.slice(0, 120),
        peakUsedMiB: +(t.peakUsed / MiB).toFixed(1), peakBackingMiB: +(t.peakBacking / MiB).toFixed(1),
        peakSumMiB: +(t.peakTotal / MiB).toFixed(1), firstSeenMs: t.firstSeenMs,
      }));
      osMonitor.stop();
      cdp.close();
      return {
        sampleCount,
        peaks: {
          targetsUsedMiB: +(peaks.targetsUsedBytes / MiB).toFixed(1),
          targetsBackingMiB: +(peaks.targetsBackingBytes / MiB).toFixed(1),
          targetsUsedPlusBackingMiB: +(peaks.targetsUsedPlusBackingBytes / MiB).toFixed(1),
          gpuMiB: +(peaks.gpuBytes / MiB).toFixed(1), rendererCpuMiB: +(peaks.rendererCpuBytes / MiB).toFixed(1),
          combinedUsedBackingPlusGpuMiB: +(peaks.combinedUsedBackingPlusGpuBytes / MiB).toFixed(1),
          osPrivateMiB: peaks.osPrivateBytes ? +(peaks.osPrivateBytes / MiB).toFixed(1) : null,
          osWorkingSetMiB: peaks.osWorkingSetBytes ? +(peaks.osWorkingSetBytes / MiB).toFixed(1) : null,
          maxConcurrentTargets: peaks.maxConcurrentTargets, maxConcurrentWorkers: peaks.maxConcurrentWorkers,
          peakTimestampMs: peaks.peakTimestampMs, peakBreakdown: peaks.peakBreakdown,
        },
        last: lastSample, allTargetsSeen: perTarget,
      };
    },
  };
}
