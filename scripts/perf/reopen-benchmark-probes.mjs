/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Browser instrumentation helpers for `reopen-benchmark.mjs`:
 * frame hook, load-state observer, pick probe, correctness digest, and pixel diff.
 */

const PROBE_FRACTIONS = [
  [0.5, 0.55], [0.5, 0.45], [0.45, 0.55], [0.55, 0.5],
  [0.5, 0.35], [0.4, 0.5], [0.6, 0.5], [0.45, 0.4], [0.55, 0.6],
];

export const INIT_FRAME_HOOK = () => {
  const proto = globalThis.GPUCanvasContext?.prototype;
  if (proto && !proto.__reopenBenchWrapped) {
    const orig = proto.getCurrentTexture;
    globalThis.__reopenFrameTimes = [];
    proto.getCurrentTexture = function () {
      if (globalThis.__reopenFrameTimes.length < 50_000) globalThis.__reopenFrameTimes.push(performance.now());
      return orig.call(this);
    };
    proto.__reopenBenchWrapped = true;
  }
};

export async function waitShell(page, timeoutMs) {
  await page.waitForFunction(() => Boolean(globalThis.__ifc_lite_viewer_store__), null, { timeout: timeoutMs });
  await page.locator('#file-input-open').waitFor({ state: 'attached', timeout: timeoutMs });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

export async function prepareOfflineReload(page, timeoutMs) {
  await page.waitForFunction(() => Boolean(navigator.serviceWorker?.controller), null, { timeout: timeoutMs });
  // The optional tracer is not part of the app shell. Load it once under
  // Service Worker control so the subsequent offline reload can measure it.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean(globalThis.__IFC_LITE_LOAD_TRACE__), null, { timeout: timeoutMs });
}

export async function armObserver(page, { sampleEntityId = null } = {}) {
  return page.evaluate((targetId) => {
    const store = globalThis.__ifc_lite_viewer_store__;
    globalThis.__reopenObs?.unsub?.();
    const prevStoreRef = store.getState().ifcDataStore ?? null;
    const prevLoadId = globalThis.__IFC_LITE_LOAD_TRACE__?.latest()?.loadId ?? null;
    const obs = {
      armAt: performance.now(),
      originAt: null,
      storeReadyAt: null,
      propertyQueryAt: null,
      propertyQueryCount: 0,
      propertySampleId: targetId,
      pickUnblockedAt: null,
      selectedAt: null,
      selectedGlobalId: null,
      prevLoadId,
      unsub: null,
    };
    const isPickUnblocked = (s) => {
      if (s.geometryStreamingActive) return false;
      for (const m of s.models?.values?.() ?? []) {
        if (m.geometryRestorePending) return false;
      }
      if (s.loading) {
        for (const m of s.models?.values?.() ?? []) {
          if (m.loadState === 'streaming-geometry') return false;
        }
        if (s.progress !== null && s.progress.percent < 100) return false;
      }
      return true;
    };
    const hasModelGeometry = (s) => {
      const trace = globalThis.__IFC_LITE_LOAD_TRACE__?.latest();
      const hasFirstAppend = trace && trace.loadId !== prevLoadId
        && trace.spans.some((sp) => (sp.name === 'geometry.firstAppend' || sp.name === 'scene.snapshotAdopted') && sp.end !== null);
      return Boolean(hasFirstAppend || (s.geometryResult?.meshes?.length ?? 0) > 0);
    };
    obs.tryPropQuery = (ds) => {
      try {
        if (typeof ds.getProperties !== 'function') throw new Error('Missing getProperties for the timed property query');
        let id = obs.propertySampleId;
        if (id === null) {
          const count = ds.entities.count;
          const step = Math.max(1, Math.floor(count / 200));
          for (let i = 0; i < count; i += step) {
            const eid = ds.entities.expressId[i];
            if (ds.getProperties(eid).length > 0) { id = eid; break; }
          }
          id ??= ds.entities.expressId[0];
          obs.propertySampleId = id;
        }
        if (!Number.isInteger(id)) throw new Error('No entity ID for the timed property query');
        const sets = ds.getProperties(id);
        if (!Array.isArray(sets)) throw new Error('The timed property query did not return a property-set array');
        obs.propertyQueryCount = sets.length;
        obs.propertyQueryAt = performance.now();
      } catch (error) {
        // The store subscription must not throw back into the model loader.
        obs.propertyQueryError = error instanceof Error ? error.message : String(error);
      }
    };
    const inspect = (s) => {
      const trace = globalThis.__IFC_LITE_LOAD_TRACE__?.latest();
      const loadStarted = Boolean(trace && trace.loadId !== prevLoadId);
      const ds = s.ifcDataStore;
      if (obs.storeReadyAt === null && loadStarted && ds && ds !== prevStoreRef && ds.entities?.count > 0 && ds.spatialHierarchy?.project) {
        obs.storeReadyAt = performance.now();
        obs.tryPropQuery(ds);
      }
      if (obs.pickUnblockedAt === null && loadStarted && obs.storeReadyAt !== null && hasModelGeometry(s) && isPickUnblocked(s)) {
        const settledHook = globalThis.__ifc_lite_scene_settled__;
        const frame = globalThis.__ifc_lite_render_frame__?.();
        const origin = obs.originAt ?? obs.armAt;
        if (typeof settledHook === 'function' && settledHook() && frame && frame.timestamp >= origin) {
          obs.pickUnblockedAt = performance.now();
        }
      }
      if (obs.pickUnblockedAt !== null && obs.selectedAt === null && s.selectedEntityId !== null) {
        obs.selectedAt = performance.now();
        obs.selectedGlobalId = s.selectedEntityId;
      }
    };
    obs.unsub = store.subscribe(inspect);
    const input = document.getElementById('file-input-open');
    input?.addEventListener('change', () => { obs.originAt ??= performance.now(); }, { capture: true, once: true });
    globalThis.__reopenObs = obs;
    return obs.armAt;
  }, sampleEntityId);
}

export async function waitForPickReady(page, timeoutMs) {
  await page.waitForFunction(() => {
    const obs = globalThis.__reopenObs;
    const s = globalThis.__ifc_lite_viewer_store__?.getState();
    if (!obs || !s) return false;
    const trace = globalThis.__IFC_LITE_LOAD_TRACE__?.latest();
    const loadStarted = Boolean(trace && trace.loadId !== obs.prevLoadId);
    if (!loadStarted) return false;
    const ds = s.ifcDataStore;
    if (obs.storeReadyAt === null && ds && ds.entities?.count > 0 && ds.spatialHierarchy?.project) {
      obs.storeReadyAt = performance.now();
      obs.tryPropQuery(ds);
    }
    if (obs.propertyQueryError) throw new Error(obs.propertyQueryError);
    const streaming = s.geometryStreamingActive || [...(s.models?.values?.() ?? [])].some((m) => m.geometryRestorePending)
      || (s.loading && ([...(s.models?.values?.() ?? [])].some((m) => m.loadState === 'streaming-geometry') || (s.progress !== null && s.progress.percent < 100)));
    const firstVis = trace.spans.some((sp) => (sp.name === 'geometry.firstVisible' || sp.name === 'scene.snapshotAdopted') && sp.end !== null);
    const settledHook = globalThis.__ifc_lite_scene_settled__;
    const frame = globalThis.__ifc_lite_render_frame__?.();
    const origin = obs.originAt ?? obs.armAt;
    const drew = Boolean(frame && frame.timestamp >= origin && ((frame.drawCalls ?? 0) > 0 || (frame.batchesDrawn ?? 0) > 0 || (frame.instancedDrawn ?? 0) > 0));
    const sceneOk = typeof settledHook === 'function' && settledHook() && drew;
    if (obs.propertyQueryAt !== null && firstVis && !streaming && sceneOk) {
      obs.pickUnblockedAt ??= performance.now();
      return true;
    }
    return false;
  }, null, { timeout: timeoutMs, polling: 'raf' });
}

// A coordinate miss discards the whole cold attempt. The next attempt opens a
// fresh browser session, so probe discovery never contributes to measured time.
export async function measureWithColdPickCoordinate(measure) {
  for (const fraction of PROBE_FRACTIONS) {
    const sample = await measure(fraction);
    if (sample !== null) return sample;
  }
  throw new Error('No cold pick coordinate selected an entity');
}

export async function performPick(page, [fx, fy], timeoutMs) {
  const box = await page.evaluate(() => {
    const canvases = [...document.querySelectorAll('canvas')];
    let best = null;
    for (const c of canvases) {
      const r = c.getBoundingClientRect();
      if (r.width > 100 && r.height > 100 && (!best || r.width * r.height > best.width * best.height)) {
        best = { x: r.x, y: r.y, width: r.width, height: r.height };
      }
    }
    return best;
  });
  if (!box) throw new Error('Render canvas not found');
  await page.evaluate(() => {
    globalThis.__reopenObs.selectedAt = null;
    globalThis.__reopenObs.selectedGlobalId = null;
    globalThis.__ifc_lite_viewer_store__.getState().setSelectedEntityId(null);
  });
  await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  const hit = await page.waitForFunction(() => {
    const obs = globalThis.__reopenObs;
    const s = globalThis.__ifc_lite_viewer_store__.getState();
    if (s.selectedEntityId !== null) {
      obs.selectedAt ??= performance.now();
      obs.selectedGlobalId = s.selectedEntityId;
      return s.selectedEntityId;
    }
    return null;
  }, null, { timeout: Math.min(timeoutMs, 25_000), polling: 'raf' }).then(h => h.jsonValue(), error => {
    if (error.name !== 'TimeoutError') throw error;
    return null;
  });
  if (hit === null) return null;
  return page.evaluate(gid => {
    const s = globalThis.__ifc_lite_viewer_store__.getState();
    return s.resolveGlobalIdFromModels?.(gid)?.expressId ?? gid;
  }, hit);
}

export async function readTimingsAndTrace(page) {
  return page.evaluate(() => {
    const obs = globalThis.__reopenObs;
    obs?.unsub?.();
    const trace = globalThis.__IFC_LITE_LOAD_TRACE__?.latest();
    const origin = obs.originAt ?? obs.armAt;
    const spanEnd = (name) => trace?.spans?.find((s) => s.name === name && s.end !== null)?.end ?? null;
    const firstVis = spanEnd('geometry.firstVisible');
    const adoptedAt = spanEnd('scene.snapshotAdopted');
    const visibleFloor = adoptedAt ?? origin;
    const frameAfterVisible = (globalThis.__reopenFrameTimes ?? []).find((t) => t >= visibleFloor) ?? null;
    const firstFrameAt = firstVis ?? frameAfterVisible;
    const ms = (at) => (at !== null && at !== undefined ? Math.round((at - origin) * 10) / 10 : null);
    const firstFrameMs = ms(firstFrameAt);
    const storeReadyMs = ms(obs.storeReadyAt);
    const propertyQueryMs = ms(obs.propertyQueryAt);
    const pickUnblockedMs = ms(obs.pickUnblockedAt);
    const pickDoneMs = ms(obs.selectedAt);
    const candidates = [firstFrameMs, storeReadyMs, propertyQueryMs, pickDoneMs].filter((v) => v !== null);
    const interactiveMs = candidates.length === 4 ? Math.max(...candidates) : null;
    const spans = (trace?.spans ?? []).filter((s) => s.end !== null).map((s) => ({
      name: s.name,
      startMs: Math.round((s.start - origin) * 10) / 10,
      ms: Math.round((s.end - s.start) * 10) / 10,
      milestone: Boolean(s.milestone),
      attrs: s.attrs,
    }));
    return {
      loadId: trace?.loadId ?? null,
      loadPath: trace?.attrs?.loadPath ?? null,
      cacheTier: trace?.attrs?.cacheTier ?? null,
      snapshotAdopted: spans.some((s) => s.name === 'scene.snapshotAdopted'),
      firstFrameMs,
      storeReadyMs,
      propertyQueryMs,
      pickUnblockedMs,
      pickDoneMs,
      interactiveMs,
      propertySampleId: obs.propertySampleId,
      propertyQueryCount: obs.propertyQueryCount,
      spans,
    };
  });
}

export async function captureCanvasPng(page) {
  await page.evaluate(() => globalThis.__ifc_lite_viewer_store__.getState().setSelectedEntityId(null));
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const raw = await page.evaluate(async () => {
    const cap = globalThis.__ifc_lite_capture_color_frame__;
    if (typeof cap !== 'function') return null;
    const png = await cap();
    if (!png) return null;
    if (typeof png === 'string') return png.replace(/^data:image\/png;base64,/, '');
    const bytes = png instanceof Uint8Array ? png : new Uint8Array(png);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }).catch(() => null);
  if (raw) return Buffer.from(raw, 'base64');
  const idx = await page.evaluate(() => {
    const canvases = [...document.querySelectorAll('canvas')];
    let bestIdx = 0;
    let bestArea = -1;
    canvases.forEach((c, i) => {
      const r = c.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > bestArea) { bestArea = area; bestIdx = i; }
    });
    return bestIdx;
  });
  return page.locator('canvas').nth(idx).screenshot({ type: 'png' });
}

export async function comparePngsInPage(page, pngA, pngB) {
  return page.evaluate(async ([b64A, b64B]) => {
    const decode = async (b64) => {
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const bmp = await createImageBitmap(new Blob([arr], { type: 'image/png' }));
      const { width, height } = bmp;
      const c = new OffscreenCanvas(width, height);
      const ctx = c.getContext('2d');
      ctx.drawImage(bmp, 0, 0);
      const data = ctx.getImageData(0, 0, width, height).data;
      bmp.close();
      return { width, height, data };
    };
    const [a, b] = await Promise.all([decode(b64A), decode(b64B)]);
    if (a.width !== b.width || a.height !== b.height) return { sizeMismatch: true, diffPixels: Infinity, diffPct: 100, meanAbsDiff: 255 };
    const pixels = a.width * a.height;
    let diffPixels = 0;
    let sumAbs = 0, sumAlpha = 0;
    for (let i = 0; i < a.data.length; i += 4) {
      const d = Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
      const alpha = Math.abs(a.data[i + 3] - b.data[i + 3]);
      if (d > 0 || alpha > 0) diffPixels++;
      sumAbs += d / 3;
      sumAlpha += alpha;
    }
    return {
      sizeMismatch: false,
      diffPixels,
      diffPct: (diffPixels * 100) / pixels,
      // Keep the RGB error budget and apply it independently to alpha.
      meanAbsDiff: Math.round((Math.max(sumAbs, sumAlpha) / pixels) * 100) / 100,
    };
  }, [pngA.toString('base64'), pngB.toString('base64')]);
}
