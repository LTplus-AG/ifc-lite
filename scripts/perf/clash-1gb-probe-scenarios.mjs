/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Clash scenario execution, IEEE-754 parity digest extraction, and post-clash
 * UX benchmarking helpers for `clash-1gb-probe.mjs`.
 */

import { join } from 'node:path';
import { withTimeout } from './oom-load-probe-lib.mjs';
import { memDelta, OOM_RE, snapMem, updatePeak } from './clash-1gb-probe-env.mjs';

/** Collect bit-exact IEEE-754 clash result digest, per-rule coverage, and counts inside the page. */
export async function readClashResultSummary(page) {
  return page.evaluate(() => {
    const s = globalThis.__ifc_lite_viewer_store__?.getState();
    const res = s?.clashRawResult ?? s?.clashResult;
    if (!res) return { hasResult: false, error: s?.clashError ?? null };
    const clashes = res.clashes ?? [];
    const f64Buf = new ArrayBuffer(8);
    const f64View = new Float64Array(f64Buf);
    const u32View = new Uint32Array(f64Buf);
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    const feedStr = (str) => {
      for (let i = 0; i < str.length; i++) {
        const ch = str.charCodeAt(i);
        h1 ^= ch; h1 = Math.imul(h1, 0x01000193) >>> 0;
        h2 ^= (ch + i) & 0xff; h2 = Math.imul(h2, 0x01000193) >>> 0;
      }
      h1 ^= 124; h1 = Math.imul(h1, 0x01000193) >>> 0;
    };
    const feedF64 = (v) => {
      if (v === null || v === undefined) { feedStr('none'); return; }
      f64View[0] = Number(v);
      const lo = u32View[0], hi = u32View[1];
      h1 ^= lo; h1 = Math.imul(h1, 0x01000193) >>> 0;
      h1 ^= hi; h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 ^= hi; h2 = Math.imul(h2, 0x01000193) >>> 0;
      h2 ^= lo; h2 = Math.imul(h2, 0x01000193) >>> 0;
    };
    const modelOrdinals = new Map();
    const normModel = (m) => {
      const key = m ?? '';
      let ord = modelOrdinals.get(key);
      if (ord === undefined) { ord = `m${modelOrdinals.size}`; modelOrdinals.set(key, ord); }
      return ord;
    };
    for (let i = 0; i < clashes.length; i += 1) {
      const c = clashes[i];
      feedStr(c.rule ?? '');
      feedStr(c.status);
      feedStr(c.severity);
      feedStr(c.distanceKind ?? '');
      feedStr(normModel(c.a?.model));
      feedStr(c.a?.key ?? '');
      feedStr(String(c.a?.ref ?? ''));
      feedStr(normModel(c.b?.model));
      feedStr(c.b?.key ?? '');
      feedStr(String(c.b?.ref ?? ''));
      feedF64(c.distance);
      feedF64(c.depthFloor);
      if (c.point) { feedF64(c.point[0]); feedF64(c.point[1]); feedF64(c.point[2]); } else feedStr('none');
      if (c.bounds?.min && c.bounds?.max) {
        feedF64(c.bounds.min[0]); feedF64(c.bounds.min[1]); feedF64(c.bounds.min[2]);
        feedF64(c.bounds.max[0]); feedF64(c.bounds.max[1]); feedF64(c.bounds.max[2]);
      } else {
        feedStr('none');
      }
    }
    const coverageSummary = (res.ruleCoverage ?? []).map((cov) => ({
      rule: cov.rule,
      candidatesExamined: cov.candidatesExamined ?? 0,
      matchedA: cov.matchedA ?? 0,
      matchedB: cov.matchedB ?? null,
    }));
    for (const cov of coverageSummary) {
      feedStr(`COV|${cov.rule}|${cov.candidatesExamined}|${cov.matchedA}|${cov.matchedB ?? 'null'}`);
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
export async function ensureClashControlsOpen(page) {
  await page.evaluate(() => {
    const s = globalThis.__ifc_lite_viewer_store__?.getState();
    s?.setClashPanelVisible?.(true);
    s?.setClashMode?.('hard');
    s?.setClashTolerance?.(0.002);
  });
  const detectAllBtn = page.getByRole('button', { name: /Detect all clashes/i }).first();
  const toggle = page.locator('button[aria-expanded="false"]').filter({ hasText: /detection/i }).first();
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if ((await detectAllBtn.count()) > 0) return;
    if ((await toggle.count()) > 0) {
      await toggle.click({ timeout: 5000 });
      await page.waitForTimeout(200);
      if ((await detectAllBtn.count()) > 0) return;
    }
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
  const prevSeq = await page.evaluate(() => globalThis.__ifc_lite_viewer_store__?.getState()?.clashRunSeq ?? 0);
  const prevErrCount = events.pageErrors.length;
  const prevUnhandled = await page.evaluate(() => globalThis.__clashProbeErrors?.length ?? 0);

  const btn = page.getByRole('button', { name: buttonRegex }).first();
  if ((await btn.count()) === 0) {
    return { name, ok: false, reason: `button matching ${buttonRegex} not found` };
  }

  await page.evaluate(() => globalThis.__clashOrbit?.start?.());
  const t0 = Date.now();
  // Fire the real UI button click asynchronously so a main-thread freeze (e.g.
  // baseline `main` synchronous gather/materialization) cannot time out the
  // click command before OS memory & orbit monitoring starts sampling.
  await btn.evaluate((el) => {
    setTimeout(() => el.click(), 0);
  });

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

      if (captureActiveScreenshot && !activeShotTaken && st.running && (st.progress?.phase === 'narrow' || Date.now() - t0 > 1800)) {
        activeShotTaken = true;
        try {
          await withTimeout(page.screenshot({ path: join(outDir, 'screenshot-active-all.png') }), 5000, () => null);
        } catch { /* swallow-ok: screenshot failure is non-fatal */ }
      }

      if (cancelAfterMs !== null && !cancelled && st.running && (st.progress?.phase === 'narrow' || Date.now() - t0 >= cancelAfterMs)) {
        cancelled = true;
        // Click the real Cancel UI button directly in-page and measure exact click-to-cancelled
        // + worker-teardown latency without Playwright's full-DOM ARIA tree walk overhead.
        const cancelRes = await page.evaluate(async () => {
          const btns = [...document.querySelectorAll('button')];
          const btn = btns.find((b) => /cancel/i.test(b.textContent ?? '') || /cancel/i.test(b.getAttribute('aria-label') ?? ''));
          if (!btn) return { found: false, cancelLatencyMs: null, cancelWorkerSettleMs: null };
          const t0 = performance.now();
          btn.click();
          let cancelLatencyMs = null;
          let cancelWorkerSettleMs = null;
          const deadline = t0 + 10_000;
          while (performance.now() < deadline) {
            const stillRunning = Boolean(globalThis.__ifc_lite_viewer_store__?.getState()?.clashRunning);
            const activeWorkers = typeof globalThis.__ifc_lite_clash_active_workers__ === 'number'
              ? globalThis.__ifc_lite_clash_active_workers__
              : 0;
            if (!stillRunning && cancelLatencyMs === null) cancelLatencyMs = +(performance.now() - t0).toFixed(1);
            if (!stillRunning && activeWorkers === 0) {
              cancelWorkerSettleMs = +(performance.now() - t0).toFixed(1);
              break;
            }
            await new Promise((r) => setTimeout(r, 4));
          }
          return { found: true, cancelLatencyMs, cancelWorkerSettleMs };
        }).catch(() => ({ found: false, cancelLatencyMs: null, cancelWorkerSettleMs: null }));
        cancelLatencyMs = cancelRes.cancelLatencyMs;
        cancelWorkerSettleMs = cancelRes.cancelWorkerSettleMs;
        finished = true;
        break;
      }

      if ((started && !st.running) || st.seq > prevSeq) {
        finished = true;
        break;
      }
      if (!started && Date.now() - t0 > 1500 && st.seq > prevSeq) {
        finished = true;
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 150));
  }

  if (!finished && !events.crashed && !events.closed) timedOut = true;

  const wallMs = Date.now() - t0;
  let orbit = null;
  if (!events.crashed && !events.closed) {
    orbit = await withTimeout(
      page.evaluate(() => globalThis.__clashOrbit?.stop?.()).catch(() => null),
      5000,
      () => null,
    );
  }

  await new Promise((r) => setTimeout(r, settleMs));
  const afterOs = snapMem(memMonitor);
  updatePeak(peakOs, afterOs);
  if (memMonitor.getPeak) updatePeak(peakOs, memMonitor.getPeak());

  const summary = (!events.crashed && !events.closed)
    ? await withTimeout(readClashResultSummary(page).catch(() => ({ hasResult: false })), 25_000, () => ({ hasResult: false }))
    : { hasResult: false };
  const profile = (!events.crashed && !events.closed)
    ? await page.evaluate(() => globalThis.__ifc_lite_clash_last_profile__ ?? null).catch(() => null)
    : null;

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
    wallMs, timedOut, crashed: events.crashed, oom,
    cancelLatencyMs, cancelWorkerSettleMs, lastProgress, pairsPerSec,
    orbit, baselineOs, peakOs,
    peakDeltaMiB: memDelta(peakOs, baselineOs),
    afterOs,
    retainedDeltaMiB: memDelta(afterOs, baselineOs),
    summary, profile, newPageErrors, newUnhandled,
  };
}

/** Measure post-clash UI smoothness: virtual list scroll, grouping switch, focus, highlight all. */
export async function measurePostClashUx(page, outDir) {
  const result = { scroll: null, groupingSwitchMs: {}, focusMs: null, highlightAllMs: null };
  result.scroll = await page.evaluate(async () => {
    const scroller = [...document.querySelectorAll('div')].find((el) => {
      const style = getComputedStyle(el);
      return (style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 200;
    });
    if (!scroller) return { ok: false, reason: 'no scrollable clash list found' };
    const frames = [];
    const maxScroll = scroller.scrollHeight - scroller.clientHeight;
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

  for (const mode of ['typePair', 'rule', 'severity']) {
    const ms = await page.evaluate(async (m) => {
      const t0 = performance.now();
      globalThis.__ifc_lite_viewer_store__?.getState()?.setClashGroupBy?.(m);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return +(performance.now() - t0).toFixed(1);
    }, mode);
    result.groupingSwitchMs[mode] = ms;
  }

  const focusT0 = Date.now();
  const clicked = await page.evaluate(() => {
    const rowBtn = [...document.querySelectorAll('button')].find(
      (b) => b.querySelector('[data-clash-side]') || (/Ifc[A-Z]/.test(b.textContent ?? '') && b.closest('[data-index]')),
    );
    if (!rowBtn) return false;
    rowBtn.click();
    return true;
  });
  if (clicked) {
    await page.waitForTimeout(400);
    result.focusMs = Date.now() - focusT0;
  }
  const hlBtn = page.getByRole('button', { name: /Highlight all/i }).first();
  if ((await hlBtn.count()) > 0) {
    const hlT0 = Date.now();
    await hlBtn.click({ timeout: 5000 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    result.highlightAllMs = Date.now() - hlT0;
  }
  try {
    await page.screenshot({ path: join(outDir, 'screenshot-post-clash.png') });
  } catch { /* swallow-ok: screenshot failure is non-fatal */ }
  const clearHlBtn = page.getByRole('button', { name: /^Clear$/i }).first();
  if ((await clearHlBtn.count()) > 0) {
    await clearHlBtn.click({ timeout: 5000 }).catch(() => { /* swallow-ok: clear highlight cleanup */ });
    await page.waitForTimeout(200);
  }

  return result;
}

/** Evaluate hard-target gates (Finding #13) for a completed probe run. */
export function evaluateTargetChecks(result, opts) {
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
    checks.leak3Zero = leakD !== null && leakD <= 32;
  }
  return checks;
}
