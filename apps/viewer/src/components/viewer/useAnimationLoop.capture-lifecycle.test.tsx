/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { captureLifecycle } from '@/test/capture-lifecycle';
import { useViewerStore } from '@/store';
import * as viewport from '@/lib/viewport-capture';
import { captureViewportFrame, viewportCaptureOwnsFrame } from '@/lib/viewport-capture';
import { captureEntityViewportFrame } from '@/lib/export/entity-viewport-capture';

it('a shot reads live lighting and clipping only while its own viewport is registered', async () => {
  const h = await captureLifecycle(1);
  try {
    h.params.environmentRef.current = { exposure: 1.7 };
    h.params.terrainClipYRef.current = 0;
    h.step();
    const options = viewport.viewportCaptureOptions?.(h.renderer);
    assert.equal(options?.environment?.exposure, 1.7);
    assert.equal(options?.terrainClipY, 0);
    h.params.terrainClipYRef.current = 4;
    assert.equal(viewport.viewportCaptureOptions(h.renderer)?.terrainClipY, 4);
  } finally {
    await h.dispose();
  }
  assert.equal(viewport.viewportCaptureOptions(h.renderer), undefined);
});

it('preserves the canonical appearance, section and visibility options in an owned frame (#6709)', async () => {
  const h = await captureLifecycle(2);
  try {
    h.params.environmentRef.current = { exposure: 1.7 };
    h.params.visualEnhancementRef.current = { enabled: true, contactShading: { quality: 'high', intensity: 0.7 } };
    h.params.sunShadowsRef.current = { enabled: true, resolution: 2048, sunAngleDeg: 30 };
    h.params.terrainClipYRef.current = 3;
    h.params.hiddenEntitiesRef.current = new Set([99]);
    h.params.isolatedEntitiesRef.current = new Set([7]);
    h.params.ghostExceptEntitiesRef.current = new Set([7]);
    h.params.sectionPlaneRef.current = { ...h.params.sectionPlaneRef.current, axis: 'down', position: 50, enabled: true, flipped: false };
    useViewerStore.setState(state => ({ sceneState: { ...state.sceneState, section: { ...state.sceneState.section, visible: true } } }));
    h.params.isInteractingRef.current = true;
    h.step();
    const ordinary = h.frames.at(-1);
    assert.ok(ordinary?.sectionPlane, 'fixture must exercise an actual section cut');
    h.deferWork();
    const capture = h.bcf.captureSnapshot();
    await h.flush();
    const owned = h.frames.at(-1);
    assert.ok(owned);
    for (const field of ['environment', 'visualEnhancement', 'sunShadows', 'terrainClipY', 'sectionPlane', 'clipBox', 'clearColor'] as const) {
      assert.deepEqual(owned[field], ordinary[field], `capture preserves ${field}`);
    }
    assert.deepEqual([...(owned.hiddenIds ?? [])], [99]);
    assert.deepEqual([...(owned.isolatedIds ?? [])], [7]);
    assert.deepEqual([...(owned.ghostExceptIds ?? [])], [7]);
    assert.equal(owned.isInteracting, false);
    assert.equal(owned.maxPixelRatio, undefined);
    assert.equal(owned.restoreEvictedForCapture, true);
    h.params.hiddenEntitiesRef.current.add(100);
    assert.deepEqual([...(owned.hiddenIds ?? [])], [99], 'the image keeps requested visibility during asynchronous store changes');
    const count = h.frames.length;
    h.step(); h.step();
    assert.equal(h.frames.length, count, 'normal loop cannot render over the owned frame');
    h.finishWork(); await h.flush(); h.step(); await h.flush();
    assert.ok(await capture);
  } finally { await h.dispose(); }
});

it('releases ownership on GPU failure and permits the next capture (#6709)', async () => {
  const h = await captureLifecycle(2);
  const errors = mock.method(console, 'error', () => {});
  try {
    h.params.isInteractingRef.current = true; h.step();
    h.deferWork();
    const failed = h.bcf.captureSnapshot(); await h.flush();
    assert.equal(viewportCaptureOwnsFrame(h.renderer), true);
    h.failWork(new Error('controlled GPU completion failure'));
    assert.equal(await failed, null);
    assert.equal(errors.mock.callCount(), 1, 'failure is reported');
    assert.equal(viewportCaptureOwnsFrame(h.renderer), false);
    h.step(); assert.deepEqual([h.canvas.width, h.canvas.height], [600, 400]);
    const next = h.bcf.captureSnapshot(); await h.flush(); h.step(); await h.flush();
    assert.ok(await next, 'failed work must not poison the capture queue');
    assert.deepEqual([h.captures[0]?.width, h.captures[0]?.height], [1200, 800]);
  } finally { errors.mock.restore(); await h.dispose(); }
});

for (const deferred of [true, false]) {
  it(`cancels active and queued captures on unmount during ${deferred ? 'GPU completion' : 'presentation'} (#6709)`, async () => {
    const h = await captureLifecycle(2);
    try {
      h.step();
      if (deferred) h.deferWork();
      const first = h.bcf.captureSnapshot();
      const queued = h.bcf.captureSnapshot();
      await h.flush();
      assert.equal(viewportCaptureOwnsFrame(h.renderer), true);
      await h.dispose();
      assert.equal(await first, null);
      assert.equal(await queued, null);
      assert.equal(h.captures.length, 1, 'only the active frame was serialized before disposal; queued capture never reads');
      h.finishWork(); await h.flush();
      assert.equal(h.captures.length, 1, 'late completion cannot resurrect a capture');
    } finally { await h.dispose(); }
  });
}

it('restores a framed export camera on readback failure without changing store channels (#6709)', async () => {
  const h = await captureLifecycle(2);
  const errors = mock.method(console, 'error', () => {});
  try {
    h.step();
    const camera = h.renderer.getCamera();
    const before = { ...camera.getPosition() };
    const state = useViewerStore.getState();
    let poseAtRead: { x: number; y: number; z: number } | undefined;
    const readbackFailure = new Error('controlled canvas readback failure');
    h.canvas.toDataURL = () => {
      poseAtRead = { ...camera.getPosition() };
      throw readbackFailure;
    };
    const capture = captureEntityViewportFrame(h.renderer, {
      ids: new Set([7]), mode: 'isolate', clearColor: [0, 0, 0, 1],
      bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 8, z: 4 } },
    });
    await h.flush();
    assert.ok(poseAtRead, 'capture reached the pixel read');
    assert.notDeepEqual(poseAtRead, before, 'the actual canonical immediate framing ran');
    h.step(); await h.flush();
    assert.equal(await capture, null);
    assert.deepEqual(camera.getPosition(), before);
    assert.equal(viewportCaptureOwnsFrame(h.renderer), false);
    assert.strictEqual(useViewerStore.getState().isolatedEntities, state.isolatedEntities);
    assert.strictEqual(useViewerStore.getState().selectedEntityIds, state.selectedEntityIds);
    assert.equal(errors.mock.callCount(), 1);
    assert.strictEqual(errors.mock.calls[0]?.arguments[1], readbackFailure, 'the intended readback error was reported');
  } finally { errors.mock.restore(); await h.dispose(); }
});

it('rejects a canvas from another viewport instead of returning the wrong image (#6709)', async () => {
  const h = await captureLifecycle(2);
  const warnings = mock.method(console, 'warn', () => {});
  try {
    const result = await captureViewportFrame(h.renderer, {
      canvas: document.createElement('canvas'), read: canvas => canvas.toDataURL(),
    });
    assert.equal(result, null);
    assert.equal(h.captures.length, 0);
    assert.equal(warnings.mock.callCount(), 1);
  } finally { warnings.mock.restore(); await h.dispose(); }
});

it('renders report captures without the user\'s per-element transparency (#13179)', async () => {
  const h = await captureLifecycle(2);
  try {
    useViewerStore.setState({ elementOpacity: new Map([[7, 0.3]]) });
    const before = h.frames.length;
    h.renderer.requestRender(); h.step();
    assert.ok(h.frames.length > before, 'an ordinary frame rendered');
    assert.deepEqual(h.frames.at(-1)?.transparencyOverrides, new Map([[7, 0.3]]), 'ordinary frames show it');
    const capture = captureEntityViewportFrame(h.renderer, { ids: new Set([7]), mode: 'ghost', clearColor: [0, 0, 0, 1] });
    await h.flush();
    assert.equal(h.frames.at(-1)?.transparencyOverrides, null, 'the captured ids must not come out faded');
    h.step(); await h.flush();
    await capture;
  } finally {
    useViewerStore.setState({ elementOpacity: new Map() });
    await h.dispose();
  }
});

it('leaves transparency to X-Ray and clash highlights while on (#13179)', async () => {
  const h = await captureLifecycle(2);
  try {
    useViewerStore.setState({ elementOpacity: new Map([[7, 0.9]]) });
    h.params.ghostExceptEntitiesRef.current = new Set([7]);
    h.renderer.requestRender(); h.step();
    assert.equal(h.frames.at(-1)?.transparencyOverrides, null, 'the X-Ray focus stays solid and its context ghosts');
    h.params.ghostExceptEntitiesRef.current = null;
    h.renderer.requestRender(); h.step();
    assert.deepEqual(h.frames.at(-1)?.transparencyOverrides, new Map([[7, 0.9]]), 'back once X-Ray is off');
    useViewerStore.setState({ elementOpacity: new Map([[7, 0.9], [8, 0.5]]) });
    h.params.clashHighlightColorsRef.current = new Map([[7, [1, 0, 0, 1]]]);
    h.renderer.requestRender(); h.step();
    assert.deepEqual(h.frames.at(-1)?.transparencyOverrides, new Map([[8, 0.5]]), 'the clash pair stays solid, other fades stay');
    h.params.clashHighlightColorsRef.current = null;
  } finally {
    useViewerStore.setState({ elementOpacity: new Map() });
    await h.dispose();
  }
});

/**
 * X-Ray on 40,000 elements the scene cannot cut apart (a reopened model):
 * their id list outgrows the table the GPU starts with, so the first frame
 * draws all of them at the faded opacity (#14772).
 */
async function outgrownTable(answer: () => Promise<GPUError | null> = () => Promise.resolve(null)) {
  const h = await captureLifecycle(1);
  const ids = Array.from({ length: 40_000 }, (_, i) => i + 1);
  const device = h.renderer.getGPUDevice()!;
  const scene = h.renderer.getScene();
  scene.appendToBatches(ids.map(expressId => ({
    expressId, positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
    indices: new Uint32Array([0, 1, 2]), color: [0.5, 0.5, 0.5, 1] as [number, number, number, number],
  })), device, h.renderer['pipeline'] as never, false);
  for (const batch of scene.getBatchedMeshes()) batch.bounds = undefined;
  Object.assign(scene, { canPartitionBatch: () => false });
  h.gpu.answerScopes(answer);
  /** Whether each X-Ray frame drew the solid elements apart from the faded ones. */
  const apart: boolean[] = [];
  const render = h.renderer.renderWithResult;
  h.renderer.renderWithResult = options => { const drawn = render(options); if (options?.ghostExceptIds) apart.push(h.renderer.getFrameStats()?.drawCalls === 2); return drawn; };
  return { h, apart, solid: ids.slice(20_000) };
}

it('waits for the X-Ray id table and takes the picture from a frame that has it (#14772)', async () => {
  const { h, apart, solid } = await outgrownTable();
  try {
    const poses: number[] = [];
    let restored = 0, noted = 0;
    const image = captureViewportFrame(h.renderer, {
      options: { ghostExceptIds: new Set(solid) },
      prepare: () => { poses.push(h.captures.length); return () => { restored++; }; },
      afterRender: () => { noted++; },
      read: canvas => { assert.deepEqual(apart, [false, true], 'read right after the frame that has the table'); return canvas.toDataURL('image/png'); },
    });
    for (let i = 0; i < 6; i++) { await h.flush(); h.step(); }
    assert.ok(await image);
    assert.deepEqual(apart, [false, true], 'the frame without the table is drawn again');
    assert.equal(h.captures.length, 1, 'only the complete frame is read');
    assert.deepEqual([poses, restored, noted], [[0, 0], 2, 1], 'the view is set again for the second frame, and restored each time');
  } finally { await h.dispose(); }
});

it('takes no picture when the X-Ray id table never fits (#14772)', async () => {
  const { h, solid } = await outgrownTable(() => Promise.resolve({ message: 'out of memory' } as GPUError));
  const warnings = mock.method(console, 'warn', () => {});
  try {
    const image = captureViewportFrame(h.renderer, { options: { ghostExceptIds: new Set(solid) }, read: canvas => canvas.toDataURL('image/png') });
    for (let i = 0; i < 6; i++) { await h.flush(); h.step(); }
    assert.ok(await image === null);
    assert.equal(h.captures.length, 0);
    assert.ok(warnings.mock.calls.some(call => String(call.arguments[0]).startsWith('[capture] ')), 'and says so');
    assert.equal(viewportCaptureOwnsFrame(h.renderer), false);
  } finally { warnings.mock.restore(); await h.dispose(); }
});

for (const [name, end] of [
  ['stops waiting for the X-Ray id table after the time limit', () => mock.timers.tick(viewport.FRAME_TABLE_WAIT_MS)],
  ['stops waiting for the X-Ray id table when the caller cancels', (cancel: AbortController) => cancel.abort()],
] as const) {
  it(`${name}, without a picture (#14772)`, async () => {
    const { h, solid } = await outgrownTable(() => new Promise(() => {}));
    const warnings = mock.method(console, 'warn', () => {});
    mock.timers.enable({ apis: ['setTimeout'] });
    const cancel = new AbortController();
    try {
      let done = false;
      const image = captureViewportFrame(h.renderer, { options: { ghostExceptIds: new Set(solid) }, signal: cancel.signal, read: canvas => canvas.toDataURL('image/png') });
      void image.then(() => { done = true; });
      for (let i = 0; i < 6; i++) { await h.flush(); h.step(); }
      assert.equal(done, false, 'still waiting');
      assert.equal(viewportCaptureOwnsFrame(h.renderer), true);
      end(cancel);
      assert.ok(await image === null);
      assert.equal(h.captures.length, 0);
      assert.equal(viewportCaptureOwnsFrame(h.renderer), false, 'the live view goes on');
    } finally { mock.timers.reset(); warnings.mock.restore(); await h.dispose(); }
  });
}

it('puts the camera back when the viewport is replaced while a capture waits (#14772)', async () => {
  const { h, solid } = await outgrownTable(() => new Promise(() => {}));
  const warnings = mock.method(console, 'warn', () => {});
  let unregister = () => {};
  try {
    const camera = h.renderer.getCamera();
    const before = { ...camera.getPosition() };
    const waiting = captureEntityViewportFrame(h.renderer, {
      ids: new Set(solid), mode: 'ghost', clearColor: [0, 0, 0, 1], bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 5, z: 5 } },
    });
    await h.flush();
    assert.notDeepEqual(camera.getPosition(), before, 'setup: framed');
    unregister = viewport.registerViewportCapture(h.renderer, h.canvas, () => ({}));
    assert.ok(await waiting === null);
    assert.deepEqual(camera.getPosition(), before);
  } finally { unregister(); warnings.mock.restore(); await h.dispose(); }
});

it('keeps a camera the user moved while a replaced capture waited (#14772)', async () => {
  const { h, solid } = await outgrownTable(() => new Promise(() => {}));
  const warnings = mock.method(console, 'warn', () => {});
  let unregister = () => {};
  try {
    const camera = h.renderer.getCamera();
    const waiting = captureEntityViewportFrame(h.renderer, {
      ids: new Set(solid), mode: 'ghost', clearColor: [0, 0, 0, 1], bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 5, y: 5, z: 5 } },
    });
    await h.flush();
    camera.setPosition(11, 12, 13);
    unregister = viewport.registerViewportCapture(h.renderer, h.canvas, () => ({}));
    assert.ok(await waiting === null);
    assert.deepEqual({ ...camera.getPosition() }, { x: 11, y: 12, z: 13 });
  } finally { unregister(); warnings.mock.restore(); await h.dispose(); }
});
