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
 * timestamp with renderer GPU stats (`__ifc_lite_render_stats__`).
 */

import { appendFileSync } from 'node:fs';
import { withTimeout } from './oom-load-probe-lib.mjs';
import { startOsMemoryMonitor } from './os-process-memory.mjs';
import {
  classifyTargetRole,
  matchesTargetOrigin,
  RawCdpClient,
  resolveBrowserWsUrl,
  WORKER_TYPES,
} from './raw-cdp-client.mjs';

export { classifyTargetRole, matchesTargetOrigin, RawCdpClient, resolveBrowserWsUrl };

const MiB = 2 ** 20;

/**
 * Start sampling every page + worker target over raw CDP, paired by timestamp
 * with renderer GPU stats and OS Chrome process memory (PSS / PrivateBytes).
 */
export async function startCdpTargetSampler({
  cdpHttpUrl, originPrefix, profileDir = null, windowsHost = false, intervalMs = 250, ndjsonPath = null,
}) {
  const expectedOrigin = originPrefix ? new URL(originPrefix).origin : null;
  const wsUrl = await resolveBrowserWsUrl(cdpHttpUrl);
  const cdp = new RawCdpClient(wsUrl);
  await cdp.connect();

  let osMonitor = null;
  let timer = null;
  const targets = new Map();
  const sessionToTarget = new Map();
  const destroyedTargets = new Set();
  const detachedSessions = new Set();
  const attaching = new Set();
  let pageSessionId = null;
  let originTime = Date.now();
  let activeTick = null;
  let stopped = false;
  let disconnectedError = null;
  let sampleCount = 0;
  let pageHeapSampleCount = 0;
  let gpuReadWarned = false;

  const peaks = {
    targetsUsedBytes: 0, targetsBackingBytes: 0, targetsUsedPlusBackingBytes: 0,
    gpuBytes: 0, rendererCpuBytes: 0, combinedUsedBackingPlusGpuBytes: 0,
    osPrivateBytes: 0, osPssBytes: 0, osPrivateWorkingSetBytes: 0, osWorkingSetBytes: 0, hwVramUsedBytes: null, hwVramDeltaBytes: null,
    maxConcurrentTargets: 0, maxConcurrentWorkers: 0, peakTimestampMs: 0, peakBreakdown: null,
  };
  let lastSample = null;

  const markDetached = (rec) => {
    if (rec.sessionId) {
      sessionToTarget.delete(rec.sessionId);
      if (rec.sessionId === pageSessionId) pageSessionId = null;
    }
    rec.detached = true;
    rec.sessionId = null;
  };

  const registerAttached = async (sessionId, targetInfo, isChild = false) => {
    const tid = targetInfo.targetId;
    if (stopped || disconnectedError || !sessionId || destroyedTargets.has(tid) || detachedSessions.has(sessionId)) return;
    const existing = targets.get(tid);
    if (existing) {
      if (isChild) existing.isChild = true;
      if (targetInfo.url && targetInfo.url !== existing.url) {
        existing.url = targetInfo.url;
        existing.role = classifyTargetRole(targetInfo.type, existing.url);
      }
      if (!existing.detached && existing.sessionId) {
        if (existing.sessionId === sessionId) return;
        detachedSessions.add(sessionId);
        await cdp.send('Target.detachFromTarget', { sessionId }, { timeoutMs: 1000 }).catch(() => { /* swallow-ok: redundant session may already have detached */ });
        return;
      }
      if (existing.sessionId && existing.sessionId !== sessionId) {
        sessionToTarget.delete(existing.sessionId);
        if (pageSessionId === existing.sessionId) pageSessionId = sessionId;
      }
      existing.sessionId = sessionId;
      existing.detached = false;
    } else {
      targets.set(tid, {
        targetId: tid, sessionId, type: targetInfo.type, url: targetInfo.url ?? '',
        role: classifyTargetRole(targetInfo.type, targetInfo.url), isChild, lastUsage: null,
        peakUsed: 0, peakBacking: 0, peakTotal: 0, firstSeenMs: Date.now() - originTime, detached: false,
      });
    }
    sessionToTarget.set(sessionId, tid);
    const isPage = targetInfo.type === 'page' && matchesTargetOrigin(targetInfo, expectedOrigin);
    if (isPage || WORKER_TYPES.has(targetInfo.type)) { // workers auto-attach too, so workers they spawn are sampled
      if (isPage) pageSessionId = sessionId;
      try {
        await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, { sessionId, timeoutMs: 2000 });
      } catch (err) {
        if (!stopped) console.warn(`[cdp-sampler] ${targetInfo.type} Target.setAutoAttach failed: ${err?.message ?? err}`);
      }
    }
  };

  async function discoverAndAttach() {
    if (stopped) return;
    let infos = [];
    try {
      const res = await cdp.send('Target.getTargets', {}, { timeoutMs: 2000 });
      infos = res.targetInfos ?? [];
    } catch (err) {
      if (!stopped) console.warn(`[cdp-sampler] Target.getTargets failed: ${err?.message ?? err}`);
      return;
    }
    if (stopped) return;

    const liveIds = new Set(infos.map((t) => t.targetId));
    for (const [tid, rec] of targets) {
      if (rec.type === 'page' && !liveIds.has(tid)) markDetached(rec);
    }

    for (const info of infos) {
      if (stopped || destroyedTargets.has(info.targetId) || !matchesTargetOrigin(info, expectedOrigin)) continue;
      const existing = targets.get(info.targetId);
      if (existing && !existing.detached && existing.sessionId) {
        if (!existing.url && info.url) {
          existing.url = info.url;
          existing.role = classifyTargetRole(info.type, existing.url);
        }
        continue;
      }
      if (attaching.has(info.targetId)) continue;
      attaching.add(info.targetId);
      try {
        const { sessionId } = await cdp.send('Target.attachToTarget', {
          targetId: info.targetId, flatten: true,
        }, { timeoutMs: 1500 });
        if (!sessionId || stopped || destroyedTargets.has(info.targetId) || detachedSessions.has(sessionId)) continue;
        await registerAttached(sessionId, info);
      } catch {
        // swallow-ok: target may have closed or detached mid-attach
      } finally {
        attaching.delete(info.targetId);
      }
    }
  }

  async function readGpuStats() {
    if (!pageSessionId || stopped) return null;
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
    } catch (err) {
      if (!stopped && !gpuReadWarned && !/closed|not open|not found/i.test(String(err))) {
        gpuReadWarned = true;
        console.warn(`[cdp-sampler] readGpuStats failed: ${err?.message ?? err}`);
      }
      return null;
    }
  }

  async function runTickBody() {
    if (stopped || disconnectedError || !cdp.isOpen()) return;
    const tMs = Date.now() - originTime;
    await discoverAndAttach();
    if (stopped || disconnectedError || !cdp.isOpen()) return;
    const live = [...targets.values()].filter((t) => !t.detached && t.sessionId);
    const usageResults = await Promise.allSettled(
      live.map(async (rec) => {
        const sid = rec.sessionId;
        if (!sid || stopped || disconnectedError) return null;
        try {
          const u = await cdp.send('Runtime.getHeapUsage', {}, { sessionId: sid, timeoutMs: 1200 });
          if (stopped || disconnectedError) return null;
          const usedSize = Number(u.usedSize ?? 0);
          const totalSize = Number(u.totalSize ?? 0);
          const embedderHeapUsedSize = Number(u.embedderHeapUsedSize ?? 0);
          const backingStorageSize = Number(u.backingStorageSize ?? 0);
          const sumBytes = usedSize + backingStorageSize;
          rec.lastUsage = { usedSize, totalSize, embedderHeapUsedSize, backingStorageSize, sumBytes, stale: false };
          if (usedSize > rec.peakUsed) rec.peakUsed = usedSize;
          if (backingStorageSize > rec.peakBacking) rec.peakBacking = backingStorageSize;
          if (sumBytes > rec.peakTotal) rec.peakTotal = sumBytes;
          return { rec, usage: rec.lastUsage, fresh: true };
        } catch (err) {
          if (stopped || disconnectedError || !cdp.isOpen()) return null;
          if (/Session with given id not found|Target closed/i.test(String(err))) {
            if (rec.sessionId === sid) markDetached(rec);
            return null;
          }
          // Preserve attached target in workerCount/targetCount even if its first heap poll timed out.
          return { rec, usage: rec.lastUsage ? { ...rec.lastUsage, stale: true } : null, fresh: false };
        }
      }),
    );
    if (stopped || disconnectedError || !cdp.isOpen()) return;

    const gpuRes = await readGpuStats();
    if (stopped || disconnectedError || !cdp.isOpen()) return;
    const osMem = osMonitor.sampleNow() ?? osMonitor.latest();

    let usedBytes = 0, backingBytes = 0, workerCount = 0, sawFreshPageHeap = false;
    const targetSnapshots = [];
    for (const r of usageResults) {
      if (r.status !== 'fulfilled' || !r.value) continue;
      const { rec, usage, fresh } = r.value;
      if (rec.type !== 'page') workerCount++;
      if (rec.type === 'page' && fresh) sawFreshPageHeap = true;
      if (usage) {
        usedBytes += usage.usedSize;
        backingBytes += usage.backingStorageSize;
      }
      targetSnapshots.push({
        targetId: rec.targetId.slice(0, 12), type: rec.type, role: rec.role,
        usedMiB: usage ? +(usage.usedSize / MiB).toFixed(1) : null,
        backingMiB: usage ? +(usage.backingStorageSize / MiB).toFixed(1) : null,
        sumMiB: usage ? +(usage.sumBytes / MiB).toFixed(1) : null,
        stale: usage ? usage.stale : true,
      });
    }

    const gpuSceneBytes = Number(gpuRes?.gpu?.total ?? 0);
    const gpuRenderTargetBytes = Number(gpuRes?.gpu?.renderTargets?.total ?? 0);
    const gpuBytes = gpuSceneBytes + gpuRenderTargetBytes;
    const rendererCpuBytes = Number(typeof gpuRes?.cpuBytes === 'number' ? gpuRes.cpuBytes : (gpuRes?.cpuBytes?.total ?? 0));
    const usedPlusBacking = usedBytes + backingBytes;
    const combined = usedPlusBacking + gpuBytes;
    const toMiB = (bytes) => +(bytes / MiB).toFixed(1);
    const sample = {
      tMs, targetCount: targetSnapshots.length, workerCount,
      usedMiB: toMiB(usedBytes), backingMiB: toMiB(backingBytes),
      targetsUsedPlusBackingMiB: toMiB(usedPlusBacking),
      gpuSceneMiB: toMiB(gpuSceneBytes), gpuRenderTargetMiB: toMiB(gpuRenderTargetBytes),
      gpuMiB: toMiB(gpuBytes), rendererCpuMiB: toMiB(rendererCpuBytes), combinedMiB: toMiB(combined),
    osPrivateMiB: osMem?.privateBytes != null ? toMiB(osMem.privateBytes) : null, osPssMiB: osMem?.pssBytes != null ? toMiB(osMem.pssBytes) : null, osPrivateWorkingSetMiB: osMem?.privateWorkingSetBytes != null ? toMiB(osMem.privateWorkingSetBytes) : null,
      osWorkingSetMiB: osMem?.workingSetBytes != null ? toMiB(osMem.workingSetBytes) : null, osByRoleMiB: osMem?.byRole ?? null, hwVramUsedMiB: osMem?.hwVramUsedBytes != null ? toMiB(osMem.hwVramUsedBytes) : null,
      hwVramDeltaMiB: osMem?.hwVramDeltaBytes != null ? toMiB(osMem.hwVramDeltaBytes) : null, targets: targetSnapshots, gpuBreakdown: gpuRes?.gpu ?? null,
    };
    if (stopped || disconnectedError || !cdp.isOpen()) return;
    lastSample = sample;
    sampleCount++;
    if (sawFreshPageHeap) pageHeapSampleCount++;
    if (ndjsonPath) {
      try { appendFileSync(ndjsonPath, `${JSON.stringify(sample)}\n`); } catch (err) {
        console.warn(`[cdp-sampler] failed to append ndjson sample: ${err?.message ?? err}`);
      }
    }
    peaks.targetsUsedBytes = Math.max(peaks.targetsUsedBytes, usedBytes);
    peaks.targetsBackingBytes = Math.max(peaks.targetsBackingBytes, backingBytes);
    peaks.targetsUsedPlusBackingBytes = Math.max(peaks.targetsUsedPlusBackingBytes, usedPlusBacking);
    peaks.gpuBytes = Math.max(peaks.gpuBytes, gpuBytes);
    peaks.rendererCpuBytes = Math.max(peaks.rendererCpuBytes, rendererCpuBytes);
    if (osMem) {
      if (osMem.privateBytes != null) peaks.osPrivateBytes = Math.max(peaks.osPrivateBytes, osMem.privateBytes);
      if (osMem.pssBytes != null) peaks.osPssBytes = Math.max(peaks.osPssBytes, osMem.pssBytes);
      if (osMem.privateWorkingSetBytes != null) peaks.osPrivateWorkingSetBytes = Math.max(peaks.osPrivateWorkingSetBytes, osMem.privateWorkingSetBytes);
      if (osMem.workingSetBytes != null) peaks.osWorkingSetBytes = Math.max(peaks.osWorkingSetBytes, osMem.workingSetBytes);
      if (osMem.hwVramUsedBytes != null) peaks.hwVramUsedBytes = Math.max(peaks.hwVramUsedBytes ?? -Infinity, osMem.hwVramUsedBytes);
      if (osMem.hwVramDeltaBytes != null) peaks.hwVramDeltaBytes = Math.max(peaks.hwVramDeltaBytes ?? -Infinity, osMem.hwVramDeltaBytes);
    }
    peaks.maxConcurrentTargets = Math.max(peaks.maxConcurrentTargets, targetSnapshots.length);
    peaks.maxConcurrentWorkers = Math.max(peaks.maxConcurrentWorkers, workerCount);
    if (combined > peaks.combinedUsedBackingPlusGpuBytes) {
      peaks.combinedUsedBackingPlusGpuBytes = combined; peaks.peakTimestampMs = tMs; peaks.peakBreakdown = sample;
    }
  }

  function startTick() {
    if (activeTick || stopped) return activeTick;
    const p = runTickBody()
      .catch((err) => { if (!stopped) console.warn(`[cdp-sampler] tick failed: ${err?.message ?? err}`); })
      .finally(() => { if (activeTick === p) activeTick = null; });
    activeTick = p;
    return p;
  }

  try {
    osMonitor = startOsMemoryMonitor({ profileDir, cdpHttpUrl, intervalMs, windowsHost });
    cdp.onClose(() => {
      if (stopped) return;
      disconnectedError = 'CDP sampler WebSocket closed unexpectedly';
      if (timer) clearInterval(timer);
    });
    cdp.on('Target.attachedToTarget', ({ sessionId, targetInfo }, parentSessionId) => {
      if (stopped || disconnectedError || !targetInfo) return;
      const isChild = Boolean(parentSessionId && (parentSessionId === pageSessionId || sessionToTarget.has(parentSessionId))); // nested workers too
      if (!matchesTargetOrigin(targetInfo, expectedOrigin, isChild)) return;
      void registerAttached(sessionId, targetInfo, isChild);
    });
    cdp.on('Target.targetInfoChanged', ({ targetInfo }) => {
      if (stopped || disconnectedError || !targetInfo?.targetId) return;
      const rec = targets.get(targetInfo.targetId);
      if (!rec) return;
      const nextType = targetInfo.type || rec.type;
      const nextUrl = targetInfo.url ?? rec.url;
      if (nextUrl !== rec.url) {
        if (!matchesTargetOrigin({ type: nextType, url: nextUrl }, expectedOrigin, rec.isChild)) {
          const oldSid = rec.sessionId;
          markDetached(rec);
          if (oldSid) {
            detachedSessions.add(oldSid);
            void cdp.send('Target.detachFromTarget', { sessionId: oldSid }, { timeoutMs: 1000 }).catch(() => {
              // swallow-ok: session may already be detached after cross-origin navigation
            });
          }
          return;
        }
        rec.url = nextUrl;
        rec.role = classifyTargetRole(nextType, rec.url);
      }
    });
    cdp.on('Target.detachedFromTarget', ({ sessionId, targetId }) => {
      const tid = targetId ?? sessionToTarget.get(sessionId);
      if (sessionId) {
        detachedSessions.add(sessionId);
        sessionToTarget.delete(sessionId);
        if (sessionId === pageSessionId) pageSessionId = null;
      }
      const rec = tid ? targets.get(tid) : null;
      if (rec && (!sessionId || rec.sessionId === sessionId)) { rec.detached = true; rec.sessionId = null; }
    });
    cdp.on('Target.targetDestroyed', ({ targetId }) => {
      if (!targetId) return;
      destroyedTargets.add(targetId);
      const rec = targets.get(targetId);
      if (rec) markDetached(rec);
    });
    await cdp.send('Target.setDiscoverTargets', { discover: true }).catch((err) => console.warn(`[cdp-sampler] Target.setDiscoverTargets failed: ${err?.message ?? err}`));
    await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).catch((err) => console.warn(`[cdp-sampler] browser Target.setAutoAttach failed: ${err?.message ?? err}`));
    await discoverAndAttach();
    timer = setInterval(() => { void startTick(); }, intervalMs);
    void startTick();
  } catch (err) {
    stopped = true;
    if (timer) clearInterval(timer);
    osMonitor?.stop();
    cdp.close();
    throw err;
  }

  return {
    resetClock() { originTime = Date.now(); },
    peek: () => lastSample,
    async sampleNow() {
      if (stopped) return lastSample;
      if (activeTick) await activeTick;
      if (!stopped) await startTick();
      return lastSample;
    },
    async stop() {
      if (!cdp.isOpen()) disconnectedError ??= 'CDP sampler WebSocket closed unexpectedly';
      stopped = true;
      clearInterval(timer);
      cdp.close();
      if (activeTick) await withTimeout(activeTick, 2000, () => null);
      osMonitor.stop();
    const toMiB = (bytes) => +(bytes / MiB).toFixed(1);
    const perTarget = [...targets.values()].map((t) => ({
      targetId: t.targetId.slice(0, 12), type: t.type, role: t.role, url: t.url.slice(0, 120),
      peakUsedMiB: toMiB(t.peakUsed), peakBackingMiB: toMiB(t.peakBacking),
      peakSumMiB: toMiB(t.peakTotal), firstSeenMs: t.firstSeenMs,
    }));
    return {
      sampleCount, pageHeapSampleCount, disconnectedError,
      peaks: {
        targetsUsedMiB: toMiB(peaks.targetsUsedBytes), targetsBackingMiB: toMiB(peaks.targetsBackingBytes),
        targetsUsedPlusBackingMiB: toMiB(peaks.targetsUsedPlusBackingBytes),
        gpuMiB: toMiB(peaks.gpuBytes), rendererCpuMiB: toMiB(peaks.rendererCpuBytes),
        combinedUsedBackingPlusGpuMiB: toMiB(peaks.combinedUsedBackingPlusGpuBytes),
        osPrivateMiB: peaks.osPrivateBytes ? toMiB(peaks.osPrivateBytes) : null, osPssMiB: peaks.osPssBytes ? toMiB(peaks.osPssBytes) : null, osPrivateWorkingSetMiB: peaks.osPrivateWorkingSetBytes ? toMiB(peaks.osPrivateWorkingSetBytes) : null,
        osWorkingSetMiB: peaks.osWorkingSetBytes ? toMiB(peaks.osWorkingSetBytes) : null,
        hwVramUsedMiB: peaks.hwVramUsedBytes != null ? toMiB(peaks.hwVramUsedBytes) : null, hwVramDeltaMiB: peaks.hwVramDeltaBytes != null ? toMiB(peaks.hwVramDeltaBytes) : null,
        maxConcurrentTargets: peaks.maxConcurrentTargets, maxConcurrentWorkers: peaks.maxConcurrentWorkers,
        peakTimestampMs: peaks.peakTimestampMs, peakBreakdown: peaks.peakBreakdown,
      },
      last: lastSample, allTargetsSeen: perTarget,
    };
    },
  };
}
