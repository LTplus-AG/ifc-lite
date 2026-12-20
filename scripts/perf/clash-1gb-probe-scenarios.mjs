/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { join } from 'node:path';
import { withTimeout } from './oom-load-probe-lib.mjs';
import { memDelta, OOM_RE, snapMem, updatePeak } from './clash-1gb-probe-env.mjs';

// Playwright page.evaluate has no timeout. Allow the in-page cancellation loop its full 10 s.
export function evaluateRenderer(page, fn, arg, ms = 15_000) {
  return withTimeout(page.evaluate(fn, arg), ms, () => { throw new Error('Renderer evaluation timed out'); });
}

/** Collect bit-exact IEEE-754 clash result digest, per-rule coverage, and counts inside the page. */
export async function readClashResultSummary(page) {
  return evaluateRenderer(page, () => {
    const s = globalThis.__ifc_lite_viewer_store__?.getState();
    const res = s?.clashRawResult ?? s?.clashResult;
    if (!Array.isArray(res?.clashes)) return { hasResult: false, error: s?.clashError ?? null };
    const clashes = res.clashes ?? [];
    const f64Buf = new ArrayBuffer(8), f64View = new Float64Array(f64Buf), u32View = new Uint32Array(f64Buf);
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    const mix = (v1, v2) => { h1 = Math.imul(h1 ^ v1, 0x01000193) >>> 0; h2 = Math.imul(h2 ^ v2, 0x01000193) >>> 0; };
    const feedStr = (str) => {
      for (let i = 0; i < str.length; i++) mix(str.charCodeAt(i), (str.charCodeAt(i) + i) & 0xff);
      h1 = Math.imul(h1 ^ 124, 0x01000193) >>> 0;
    };
    const feedF64 = (v) => {
      if (v === null || v === undefined) { feedStr('none'); return; }
      f64View[0] = Number(v);
      mix(u32View[0], u32View[1]); mix(u32View[1], u32View[0]);
    };
    const modelOrdinals = new Map();
    const normModel = (m) => {
      const key = m ?? '';
      let ord = modelOrdinals.get(key);
      if (ord === undefined) { ord = `m${modelOrdinals.size}`; modelOrdinals.set(key, ord); }
      return ord;
    };
    for (let i = 0; i < clashes.length; i++) {
      const c = clashes[i];
      feedStr(c.rule ?? ''); feedStr(c.status); feedStr(c.severity); feedStr(c.distanceKind ?? '');
      feedStr(normModel(c.a?.model)); feedStr(c.a?.key ?? ''); feedStr(String(c.a?.ref ?? '')); feedStr(c.a?.tag ?? '');
      feedStr(normModel(c.b?.model)); feedStr(c.b?.key ?? ''); feedStr(String(c.b?.ref ?? '')); feedStr(c.b?.tag ?? '');
      feedF64(c.distance); feedF64(c.depthFloor);
      if (c.point) { feedF64(c.point[0]); feedF64(c.point[1]); feedF64(c.point[2]); } else feedStr('none');
      if (c.bounds?.min && c.bounds?.max) {
        feedF64(c.bounds.min[0]); feedF64(c.bounds.min[1]); feedF64(c.bounds.min[2]);
        feedF64(c.bounds.max[0]); feedF64(c.bounds.max[1]); feedF64(c.bounds.max[2]);
      } else { feedStr('none'); }
    }
    const coverageSummary = (res.ruleCoverage ?? []).map((cov) => ({
      rule: cov.rule, candidatesExamined: cov.candidatesExamined ?? 0,
      matchedA: cov.matchedA ?? 0, matchedB: cov.matchedB ?? null,
    }));
    for (const cov of coverageSummary) feedStr(`COV|${cov.rule}|${cov.candidatesExamined}|${cov.matchedA}|${cov.matchedB ?? 'null'}`);
    return {
      hasResult: true, seq: s.clashRunSeq, error: s?.clashError ?? null, clashCount: clashes.length,
      groupCount: s?.clashGroups?.length ?? 0,
      candidatesExamined: coverageSummary.reduce((a, c) => a + c.candidatesExamined, 0),
      ruleCoverage: coverageSummary, bySeverity: res.summary?.bySeverity ?? null, byRule: res.summary?.byRule ?? null,
      digest: `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`, truncated: res.truncated ?? null,
    };
  }, undefined, 25_000);
}

export function publishedCompleteResult(summary, prevSeq) {
  return summary.hasResult && summary.seq > prevSeq && !summary.error && !summary.truncated;
}

/** Ensure the Clash panel is open and its Detection controls are expanded. */
export async function ensureClashControlsOpen(page) {
  await evaluateRenderer(page, () => {
    const s = globalThis.__ifc_lite_viewer_store__?.getState();
    s?.setClashPanelVisible?.(true); s?.setClashMode?.('hard'); s?.setClashTolerance?.(0.002);
  });
  const detectAllBtn = page.getByRole('button', { name: /Detect all clashes/i }).first();
  const toggle = page.locator('button[aria-expanded="false"]').filter({ hasText: /detection/i }).first();
  for (const deadline = Date.now() + 8000; Date.now() < deadline;) {
    if ((await detectAllBtn.count()) > 0) return;
    if ((await toggle.count()) > 0) { await toggle.click({ timeout: 5000 }); await page.waitForTimeout(200); if ((await detectAllBtn.count()) > 0) return; }
    await page.waitForTimeout(150);
  }
}

/** Run one clash scenario while orbiting live and sampling OS memory. */
export async function runClashScenario(page, memMonitor, events, opts) {
  const { name, buttonRegex, timeoutSec, outDir, captureActiveScreenshot = false, cancelAfterMs = null, settleMs = 1200 } = opts;
  await ensureClashControlsOpen(page);
  await page.waitForTimeout(300);

  const baselineOs = snapMem(memMonitor);
  memMonitor.resetPeak?.(baselineOs);
  const peakOs = { ...baselineOs };
  const prevSeq = await evaluateRenderer(page, () => globalThis.__ifc_lite_viewer_store__?.getState()?.clashRunSeq ?? 0);
  const prevErrCount = events.pageErrors.length;
  const prevUnhandled = await evaluateRenderer(page, () => globalThis.__clashProbeErrors?.length ?? 0);

  const btn = page.getByRole('button', { name: buttonRegex }).first();
  if ((await btn.count()) === 0) return { name, ok: false, reason: `button matching ${buttonRegex} not found` };

  await evaluateRenderer(page, () => globalThis.__clashOrbit?.start?.());
  const t0 = Date.now();
  await btn.evaluate((el) => { setTimeout(() => el.click(), 0); });

  let started = false, finished = false, cancelled = false, activeShotTaken = false, timedOut = false;
  let cancelLatencyMs = null, cancelWorkerSettleMs = null, lastProgress = null;
  const deadline = t0 + timeoutSec * 1000;

  while (Date.now() < deadline) {
    updatePeak(peakOs, snapMem(memMonitor));
    if (memMonitor.getPeak) updatePeak(peakOs, memMonitor.getPeak());
    if (events.crashed || events.closed) break;

    const st = await withTimeout(
      page.evaluate(() => {
        const s = globalThis.__ifc_lite_viewer_store__?.getState();
        return { running: Boolean(s?.clashRunning), seq: s?.clashRunSeq ?? 0, progress: s?.clashProgress ?? null, error: s?.clashError ?? null };
      }).catch(() => null),
      5000,
      () => null,
    );

    if (st) {
      if (st.running) started = true;
      if (st.progress) lastProgress = st.progress;
      if (captureActiveScreenshot && !activeShotTaken && st.running && (st.progress?.phase === 'narrow' || Date.now() - t0 > 1800)) {
        activeShotTaken = true;
        try { await withTimeout(page.screenshot({ path: join(outDir, 'screenshot-active-all.png') }), 5000, () => null); } catch { /* swallow-ok: screenshot failure is non-fatal */ }
      }
      if (cancelAfterMs !== null && !cancelled && st.running && (st.progress?.phase === 'narrow' || Date.now() - t0 >= cancelAfterMs)) {
        cancelled = true;
        const cancelRes = await evaluateRenderer(page, async () => {
          const btnEl = [...document.querySelectorAll('button')].find((b) => /cancel/i.test(b.textContent ?? '') || /cancel/i.test(b.getAttribute('aria-label') ?? ''));
          if (!btnEl) return { cancelLatencyMs: null, cancelWorkerSettleMs: null };
          const clickT0 = performance.now();
          btnEl.click();
          let uiMs = null, settleMsOut = null;
          for (const end = clickT0 + 10_000; performance.now() < end;) {
            const stillRunning = Boolean(globalThis.__ifc_lite_viewer_store__?.getState()?.clashRunning);
            const activeWorkers = globalThis.__ifc_lite_clash_active_workers__;
            if (!stillRunning && uiMs === null) uiMs = +(performance.now() - clickT0).toFixed(1);
            if (!stillRunning && activeWorkers === 0) { settleMsOut = +(performance.now() - clickT0).toFixed(1); break; }
            await new Promise((r) => setTimeout(r, 4));
          }
          return { cancelLatencyMs: uiMs, cancelWorkerSettleMs: settleMsOut };
        }).catch(err => {
          events.diagnosticsError = `Cancel evaluation failed: ${err}`;
          return { cancelLatencyMs: null, cancelWorkerSettleMs: null };
        });
        cancelLatencyMs = cancelRes.cancelLatencyMs;
        cancelWorkerSettleMs = cancelRes.cancelWorkerSettleMs;
        finished = true;
        break;
      }
      if ((started && !st.running) || st.seq > prevSeq || (!started && Date.now() - t0 > 1500 && st.seq > prevSeq)) { finished = true; break; }
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  if (!finished && !events.crashed && !events.closed) timedOut = true;
  const wallMs = Date.now() - t0;
  const alive = () => !events.crashed && !events.closed && !events.diagnosticsError;
  const orbit = alive() ? await withTimeout(page.evaluate(() => globalThis.__clashOrbit?.stop?.()).catch(() => null), 5000, () => null) : null;

  await new Promise((r) => setTimeout(r, settleMs));
  const afterOs = snapMem(memMonitor);
  updatePeak(peakOs, afterOs);
  if (memMonitor.getPeak) updatePeak(peakOs, memMonitor.getPeak());

  const summary = alive() ? await readClashResultSummary(page).catch(() => ({ hasResult: false })) : { hasResult: false };
  const unavailable = reason => ({ profile: null, newUnhandled: [], diagnosticsError: reason });
  const readDiagnostics = () => page.evaluate((prev) => ({
    profile: globalThis.__ifc_lite_clash_last_profile__ ?? null,
    newUnhandled: (globalThis.__clashProbeErrors ?? []).slice(prev),
  }), prevUnhandled).catch(err => unavailable(`Renderer diagnostics failed: ${err}`));
  const { profile, newUnhandled, diagnosticsError } = alive()
    ? await withTimeout(readDiagnostics(), 5000, () => unavailable('Renderer diagnostics timed out'))
    : unavailable(events.diagnosticsError ?? 'Renderer closed');
  if (diagnosticsError) events.diagnosticsError = diagnosticsError;
  const newPageErrors = events.pageErrors.slice(prevErrCount);
  const oom = events.crashed || events.console.some((l) => OOM_RE.test(l)) || newPageErrors.some((e) => OOM_RE.test(e)) || Boolean(summary.error && OOM_RE.test(summary.error));
  const pairs = summary.candidatesExamined || lastProgress?.total || 0;

  return {
    name,
    ok: !diagnosticsError && !oom && !timedOut && alive() && !summary.error && newPageErrors.length === 0 && newUnhandled.length === 0 && (cancelAfterMs !== null ? cancelLatencyMs !== null : publishedCompleteResult(summary, prevSeq)),
    wallMs, timedOut, crashed: events.crashed, oom, cancelLatencyMs, cancelWorkerSettleMs, lastProgress,
    pairsPerSec: wallMs > 0 && pairs > 0 ? Math.round((pairs / wallMs) * 1000) : null,
    orbit, baselineOs, peakOs, peakDeltaMiB: memDelta(peakOs, baselineOs), afterOs, retainedDeltaMiB: memDelta(afterOs, baselineOs),
    summary, profile, diagnosticsError, newPageErrors, newUnhandled,
  };
}

/** Measure post-clash UI smoothness: virtual list scroll, grouping switch, focus, highlight all. */
export async function measurePostClashUx(page, outDir) {
  const result = { scroll: null, groupingSwitchMs: {}, focusMs: null, highlightAllMs: null };
  result.scroll = await evaluateRenderer(page, async () => {
    const scroller = [...document.querySelectorAll('div')].find((el) => {
      const style = getComputedStyle(el);
      return (style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 200;
    });
    if (!scroller) return { ok: false, reason: 'no scrollable clash list found' };
    const frames = [], maxScroll = scroller.scrollHeight - scroller.clientHeight;
    const stepPx = Math.min(260, Math.max(80, Math.floor(maxScroll / 60)));
    let lastTs = performance.now();
    const startTs = lastTs;
    for (let i = 0; i < 60; i++) {
      const t0 = performance.now();
      scroller.scrollTop = Math.min(maxScroll, (i + 1) * stepPx);
      const cbMs = performance.now() - t0;
      const ts = await new Promise((r) => requestAnimationFrame(r));
      frames.push({ dtMs: ts - lastTs, cbMs });
      lastTs = ts;
    }
    scroller.scrollTop = 0;
    const elapsedMs = performance.now() - startTs;
    const cbs = frames.map((f) => f.cbMs).sort((a, b) => a - b), dts = frames.map((f) => f.dtMs).sort((a, b) => a - b);
    const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.floor(arr.length * p))];
    return {
      ok: true, scrollHeight: scroller.scrollHeight, frames: frames.length,
      fps: +(frames.length / Math.max(0.001, elapsedMs / 1000)).toFixed(1),
      medianCbMs: +pct(cbs, 0.5).toFixed(2), maxCbMs: +cbs[cbs.length - 1].toFixed(2), medianDtMs: +pct(dts, 0.5).toFixed(2),
    };
  });

  for (const mode of ['typePair', 'rule', 'severity']) {
    result.groupingSwitchMs[mode] = await evaluateRenderer(page, async (m) => {
      const t0 = performance.now();
      globalThis.__ifc_lite_viewer_store__?.getState()?.setClashGroupBy?.(m);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return +(performance.now() - t0).toFixed(1);
    }, mode);
  }

  const focusT0 = Date.now();
  const clicked = await evaluateRenderer(page, () => {
    const rowBtn = [...document.querySelectorAll('button')].find((b) => b.querySelector('[data-clash-side]') || (/Ifc[A-Z]/.test(b.textContent ?? '') && b.closest('[data-index]')));
    if (!rowBtn) return false;
    rowBtn.click();
    return true;
  });
  if (clicked) { await page.waitForTimeout(400); result.focusMs = Date.now() - focusT0; }

  const hlBtn = page.getByRole('button', { name: /Highlight all/i }).first();
  if ((await hlBtn.count()) > 0) {
    const hlT0 = Date.now();
    await hlBtn.click({ timeout: 5000 });
    await evaluateRenderer(page, () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    result.highlightAllMs = Date.now() - hlT0;
  }
  try { await page.screenshot({ timeout: 5000, path: join(outDir, 'screenshot-post-clash.png') }); } catch { /* swallow-ok: screenshot failure is non-fatal */ }
  const clearHlBtn = page.getByRole('button', { name: /^Clear$/i }).first();
  if ((await clearHlBtn.count()) > 0) {
    await clearHlBtn.click({ timeout: 5000 }).catch(() => { /* swallow-ok: clear highlight cleanup */ });
    await page.waitForTimeout(200);
  }
  return result;
}

/** Evaluate hard-target gates for a completed probe run. */
export function evaluateTargetChecks(result, opts) {
  const primaryMem = (d) => d?.pssMiB ?? d?.privateMiB ?? null;
  const checks = {
    coiMatches: result.env?.crossOriginIsolated === opts.coi,
    nonNullMemory: primaryMem(result.loadedBaselineOs) !== null,
    realGpu: Boolean(result.env?.adapter) && !result.env?.isSoftwareGpu,
    scenariosRunOk: Object.keys(result.scenarios).length > 0 && Object.values(result.scenarios).every((s) => s?.ok),
  };
  const allSc = result.scenarios.all;
  if (allSc) {
    const peakDelta = primaryMem(allSc.peakDeltaMiB);
    checks.peakDeltaLe512MiB = peakDelta !== null && peakDelta <= 512;
    checks.wallLe15s = allSc.wallMs !== undefined && allSc.wallMs <= 15_000;
    const longEnough = (allSc.orbit?.elapsedMs ?? 0) >= 400;
    checks.orbitSmooth = Boolean(allSc.orbit) && allSc.orbit.medianCbMs !== null && allSc.orbit.medianCbMs < 4
      && (longEnough ? allSc.orbit.fps >= 55 : (allSc.orbit.maxDtMs ?? 999) < 50);
  }
  const cancelSc = result.scenarios.cancel;
  if (cancelSc) checks.cancelLt100ms = cancelSc.cancelLatencyMs !== null && cancelSc.cancelLatencyMs < 100 && cancelSc.cancelWorkerSettleMs != null && cancelSc.cancelWorkerSettleMs < 100;
  const leakSc = result.scenarios.leak3;
  if (leakSc) { const leakD = primaryMem(leakSc.run3MinusRun1MiB); checks.leak3Zero = leakD !== null && leakD <= 32; }
  return checks;
}
