/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * In page: arm the clock and its explicit readiness witnesses. Returns t0 (the arm).
 * - `change`: the file input's change event, in a capture listener. The load
 *   clock starts there, so a busy boot tail delaying the event's dispatch is
 *   reported as input delay instead of being counted as load time (H2).
 * - `publishPaint`: the next frame after the store first holds every model's
 *   populated data store; `settle`/`settlePaint`: the store leaving its
 *   loading state with every model complete, and the next frame after it (H7).
 * With `replaces` (an overlay commit) the pick replaces the open model, so the
 * clock only judges models that were not there at the arm.
 */
export function armLoadClock({ count, replaces, inputId }) {
  const store = globalThis.__ifc_lite_viewer_store__;
  globalThis.__benchSettle?.unsub?.();
  const before = [...(store.getState().models?.keys?.() ?? [])];
  const modelsOf = (s) => [...(s.models?.entries?.() ?? [])].filter(([id]) => !replaces || !before.includes(id)).map(([, m]) => m);
  const isSettled = (s) => {
    const models = modelsOf(s);
    return !s.loading && models.length >= count && models.every((m) => m.loadState === 'complete' || m.loadState === undefined);
  };
  const isPublished = (s) => { const models = modelsOf(s); return models.length >= count && models.every((m) => m.ifcDataStore); };
  const frame = (key) => requestAnimationFrame(() => { st[key] = performance.now(); });
  const st = { at: null, prev: isSettled(store.getState()), unsub: null, change: null, publish: null, publishPaint: null, settlePaint: null, before, replaces, errorAtArm: store.getState().error };
  // A warm preview can be discarded even after it paints. Keep one observer
  // alive until the probe consumes the current session's first visible frame.
  const streamingId = ({ models }) => {
    if (count !== 1 || models?.size !== 1) return;
    const [id, model] = models.entries().next().value;
    if (model.isUnboundedStreaming && model.ifcDataStore && (!replaces || !before.includes(id))) return id;
  };
  let observing = false;
  const streamingFrame = () => {
    if (globalThis.__benchSettle !== st || !st.unsub) return;
    const modelId = streamingId(store.getState());
    const session = modelId === undefined ? undefined : globalThis.__ifc_lite_unbounded__;
    if (session !== st.streamSession || modelId !== st.streamModelId) {
      st.streamSession = session;
      st.streamModelId = modelId;
      st.streamPaint = undefined;
    }
    if (session && st.streamPaint === undefined && session.getStats().renderer.visibleTriangles > 0) {
      st.streamPaint = performance.now();
    }
    requestAnimationFrame(streamingFrame);
  };
  const unsubscribe = store.subscribe((s) => {
    const ok = isSettled(s);
    if (ok && !st.prev) { st.at = performance.now(); st.settlePaint = null; frame('settlePaint'); }
    if (!ok) { st.at = null; st.settlePaint = null; }
    st.prev = ok;
    if (st.publish === null && isPublished(s)) {
      st.publish = performance.now();
      frame('publishPaint');
    }
    // Preflight can publish the old, non-streaming model before replacement.
    if (!observing && streamingId(s) !== undefined) {
      observing = true;
      requestAnimationFrame(streamingFrame);
    }
  });
  st.unsub = () => {
    st.unsub = null;
    st.streamSession = undefined;
    unsubscribe?.();
  };
  const input = document.getElementById(inputId);
  input?.addEventListener('change', () => { st.change ??= performance.now(); }, { capture: true, once: true });
  globalThis.__benchSettle = st;
  return (globalThis.__benchT0 = performance.now());
}
