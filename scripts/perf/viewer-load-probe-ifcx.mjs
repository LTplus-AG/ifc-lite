/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Readiness rule for IFCX loads, a sibling of `interactiveProbe` in viewer-load-probe.mjs.
 *
 * `interactiveProbe` waits for `geometry.streamComplete` and `parser.complete`. The IFCX branch of
 * `loadFile` (useIfcLoader.ts, `format === 'ifcx'`) emits neither: it parses client-side, commits the
 * model in one step and returns before the cache lookup and the WASM stream. It never calls
 * `trace.finish`, so its load keeps `end === null`. What it does emit on the load trace:
 *
 * - `finalize.publish` (useIfcLoader.ts, `finalizeModel`, primary branch): the span around
 *   `updateModel`, which stores the data store, the meshes and `loadState: 'complete'`.
 *   `finalizeModel` is called from the IFCX branch after `parseIfcxViewerModel` returned, so the
 *   metadata (`dataStore`) is complete when this span ends.
 * - `camera.fit` (useGeometryStreaming.ts, `tracePhaseOnce(activeLoadTrace(), 'camera.fit')`): recorded
 *   in the same effect pass as the non-streaming upload (`scene.appendToBatches(..., false)`, which
 *   runs earlier in that pass), once per load, on the load published by `publishLoadTrace`. An IFCX
 *   model has no queue, no drain and no async finalize, so this span's end is "the upload pass ran
 *   and the camera is fitted". The fit also runs when that upload failed (no pipeline, a GPU
 *   allocation error), so it does not prove the upload succeeded; the scene-settled gate is the
 *   only further check.
 *
 * The mark is the latest of: `finalize.publish` end (metadata), `camera.fit` end (geometry), and the
 * paint after the store settled (`armLoadClock`'s `settlePaint`), under the same viewer settled gate
 * as the IFC rule (`__ifc_lite_scene_settled__`, bounded). A load that publishes and settles but
 * records no `camera.fit` (a session camera, or no usable bounds) is a failed sample after
 * MISSING_UPLOAD_CAP_MS, never a mark taken from the publish alone.
 *
 * The settle-paint and scene-settled gates are copied from `interactiveProbe` (an in-page function cannot
 * import): a change to either gate there belongs here too.
 */

export const isIfcxPath = (path) => /\.ifcx$/i.test(String(path ?? ''));

/** True when every picked file is an IFCX (the probe the open uses, viewer-load-probe.mjs). */
export function isIfcxOpen(files) {
  return files.length > 0 && files.every(isIfcxPath);
}

/** In page, polled by `page.waitForFunction`: null until ready, else timings relative to the input event. */
export function interactiveProbeIfcx(count) {
  const SCENE_SETTLE_CAP_MS = 15000, MISSING_UPLOAD_CAP_MS = 5000;
  const trace = globalThis.__IFC_LITE_LOAD_TRACE__;
  const s = globalThis.__ifc_lite_viewer_store__?.getState();
  if (!trace || !s) return null;
  const st = (globalThis.__benchSettle ??= {});
  const t0 = globalThis.__benchT0;
  const t = st.change ?? t0;
  // A refused overlay commit (`st.replaces`) may start no load at all: its store error is the only reason there is.
  if (st.replaces && s.error && s.error !== st.errorAtArm) return { error: `IFCX overlay commit failed: ${s.error}` };
  const loads = trace.loads().filter((l) => l.start >= t0 - 50);
  if (loads.length < count) return null;
  const end = (l, name) => l.spans.find((sp) => sp.name === name && sp.end !== null)?.end ?? null;
  const published = loads.map((l) => end(l, 'finalize.publish'));
  // Only this load's models (trace loadId = model id): an earlier open's failed model may still be in the store.
  const mine = loads.map((l) => s.models?.get?.(l.loadId));
  // Models present when the clock was armed (st.before) are stale even if their trace falls in the window.
  const stale = [...(s.models?.keys?.() ?? [])].filter((id) => (st.before ?? []).includes(id) || !loads.some((l) => l.loadId === id));
  // A failed parse or composition marks this load's model `error` (useIfcLoader.ts, IFCX catch): fail now, not at the timeout.
  const failed = mine.find((m) => m?.loadState === 'error');
  if (failed) return { error: `IFCX load failed: ${failed.loadError ?? 'no reason recorded'}` };
  // Outside a commit, armLoadClock (shared with the IFC rule) judges settle over every model, so a model left by an
  // earlier open would keep its settle paint unset and the mark would fall back to the poll time. The scoreboard opens
  // each sample in a fresh context; anything else is a failed sample, not a quietly worse mark.
  // An overlay commit's load starts with the old model still open, until the loader's reset (useIfcLoader.ts,
  // `initializeModel`): wait for that, but not past the publish.
  const replacing = st.replaces && published.includes(null);
  if (stale.length) return replacing ? null : { error: `IFCX probe needs a fresh page: the store still holds ${stale.length} model(s) from an earlier open` };
  const settled = !s.loading && mine.every((m) => m && (m.loadState === 'complete' || m.loadState === undefined));
  if (published.some((v) => v === null) || !settled) return null;
  const now = performance.now();
  const fitted = loads.map((l) => end(l, 'camera.fit'));
  // First time the load was otherwise ready: the clock of the missing camera.fit wait. Never restarted, so the cap
  // stays a hard bound even when after-load work flips the store's loading state.
  st.ifcxReadyAt ??= now;
  if (fitted.some((v) => v === null)) {
    if (now - st.ifcxReadyAt < MISSING_UPLOAD_CAP_MS) return null;
    return { error: `IFCX load published and settled but recorded no camera.fit span ${Math.round(now - st.ifcxReadyAt)} ms later: no witness that its meshes reached the scene` };
  }
  // The frames after the publish and the settle must be real paints; a stalled rAF (hidden page) keeps the milestone null after 2 s.
  if (st.at != null && st.settlePaint == null && now - st.at < 2000) return null;
  if (st.publish != null && st.publishPaint == null && now - st.publish < 2000) return null;
  const settledHook = globalThis.__ifc_lite_scene_settled__;
  const sceneSettled = typeof settledHook === 'function' ? Boolean(settledHook())
    : globalThis.__ifc_lite_scene_settled_supported__ === true ? false : null;
  const geometryMs = Math.max(...fitted) - t;
  const propsMs = Math.max(...published) - t;
  const storeSettledMs = (st.at ?? now) - t;
  const interactiveMs = Math.max(geometryMs, propsMs, (st.settlePaint ?? st.at ?? now) - t);
  st.oldGate ??= { at: now, interactiveMs };
  const heldMs = now - st.oldGate.at;
  if (sceneSettled === false && heldMs < SCENE_SETTLE_CAP_MS) return null;
  const rel = (v) => (v == null ? null : v - t);
  const changeSeen = st.change != null;
  return {
    // One committing step: nothing is visible before the upload, so the first mark is the upload's.
    firstFrameMs: geometryMs,
    completeFrameMs: geometryMs,
    snapshotAdopted: loads.map(() => false),
    geometryMs, propsMs, storeSettledMs,
    settleQuantized: st.at == null,
    originAbs: t,
    inputDelayMs: changeSeen ? st.change - t0 : null,
    clockFrom: changeSeen ? 'change event' : 'arm (change event not observed)',
    publishPaintMs: rel(st.publishPaint), settlePaintMs: rel(st.settlePaint),
    interactiveMs,
    interactiveMsOldGate: st.oldGate.interactiveMs,
    sceneSettledCheck: sceneSettled === null ? 'unavailable' : sceneSettled ? 'settled' : 'never settled',
    sceneSettleHeldMs: Math.round(heldMs),
    sceneSettleTimedOut: sceneSettled === false,
    settledMs: now - t,
    // The IFCX branch never sets a load path or cache tier (it returns before the cache lookup): say what it is.
    loadPaths: loads.map(() => 'ifcx'),
    cacheTiers: loads.map(() => null),
    cacheHit: loads.map(() => false),
    spans: loads.map((l) => l.spans.filter((sp) => sp.end !== null && sp.end - sp.start > 50)
      .map((sp) => ({ name: sp.name, startMs: Math.round(sp.start - t), ms: Math.round(sp.end - sp.start) }))),
    trace: loads.map((l) => ({ attrs: l.attrs ?? {}, startMs: l.start - t, endMs: l.end === null ? null : l.end - t,
      spans: l.spans.filter((sp) => sp.end !== null)
        .map((sp) => [sp.name, sp.thread, +(sp.start - t).toFixed(2), +(sp.end - sp.start).toFixed(2), sp.milestone ? 1 : 0, sp.id, sp.parentId]) })),
  };
}
