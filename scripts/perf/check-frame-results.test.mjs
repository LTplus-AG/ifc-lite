/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tsImport } from 'tsx/esm/api';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { CRITERIA } from './frame-ratchet-evidence.mjs';

const { FRAME_FIXTURES, FRAME_SCENARIOS, MAX_ATTEMPTS, requireFrameEvidence } = await tsImport('../../tests/benchmark/frames/frame-evidence.ts', import.meta.url);
const { drivenFrameRows, uploadTrace, FRAME_BUDGET_MS, UPLOAD_BREAKDOWN_METRICS } = await tsImport('../../tests/benchmark/frames/frame-stats.ts', import.meta.url);
const { gpuHealthFrom } = await tsImport('../../tests/benchmark/gpu-health.ts', import.meta.url);
const { installFrameProbe, frameProbeInitScript, prepareFramePipelines, FRAME_PROBE_GLOBAL } = await tsImport('../../tests/benchmark/frames/frame-probe.ts', import.meta.url);

function evidence() {
  // Stated invariant: every fixture/scenario contains the full statistics
  // emitted by the real reducer, with one completed, observed healthy device.
  const frame = { mainThreadMs: 2, scriptMs: 1, skippedSlots: 0,
    page: { presents: 1, cbMs: 1, submits: 1, outsideSubmits: 0, draws: 1, writeBytes: 0, outsideWriteBytes: 0 } };
  return {
    family: 'browser-frames', rig: 'deterministic-begin-frame', schema: 2,
    frameBudgetMs: FRAME_BUDGET_MS, browser: 'chrome-headless-shell invariant',
    samples: FRAME_FIXTURES.map(({ name }) => ({ fixture: name, attempt: 1, completed: true, error: null,
      readinessError: null,
      readiness: { ended: true, done: ['parser.complete', 'geometry.streamComplete', 'scene.finalize'], failed: [] },
      pageErrors: [], gpuHealth: gpuHealthFrom([], { 'gpu.devices': 1 }) })),
    refusedAttempts: [],
    rows: FRAME_FIXTURES.flatMap(({ name }) => FRAME_SCENARIOS.flatMap(scenario => drivenFrameRows(name, scenario, [frame]))),
  };
}

test('#6975 admits complete real-reducer rows without claiming any metric repeatable', () => {
  assert.doesNotThrow(() => requireFrameEvidence(evidence()));
});

function clearViewportHooks(t) {
  for (const key of ['__ifc_lite_prepare_frame_pipelines__', '__ifc_lite_render_frame__']) {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (saved) Object.defineProperty(globalThis, key, saved);
      else delete globalThis[key];
    });
    delete globalThis[key];
  }
}

test('#13694 pipeline preparation polls until mount and rejects an unsuccessful or superseded probe', async (t) => {
  clearViewportHooks(t);
  const key = '__ifc_lite_prepare_frame_pipelines__';
  // Playwright checks the predicate for truthiness before unwrapping promises.
  assert.equal(prepareFramePipelines(), null);
  globalThis[key] = async () => false;
  assert.deepEqual(await prepareFramePipelines(), { ready: false });
  globalThis[key] = async () => true;
  const previous = prepareFramePipelines();
  globalThis[key] = async () => true;
  assert.deepEqual(await previous, { ready: false });
  assert.deepEqual(await prepareFramePipelines(), { ready: true });
});

test('#13694 a mounted viewport without pipeline preparation fails readiness immediately', async (t) => {
  clearViewportHooks(t);
  globalThis.__ifc_lite_render_frame__ = () => ({});
  assert.deepEqual(await prepareFramePipelines(), { ready: false });
});

test('#13694 both fixtures must have validated quantized pipelines before the measured load', () => {
  const result = evidence();
  result.schema = 3;
  for (const sample of result.samples) sample.quantizedReady = true;
  assert.doesNotThrow(() => requireFrameEvidence(result));
  for (const sample of result.samples) {
    for (const status of [false, undefined, 'true']) {
      sample.quantizedReady = status;
      assert.throws(() => requireFrameEvidence(result), /quantized pipeline validation/);
    }
    sample.quantizedReady = true;
  }
});

test('#7655 diagnostic runs cannot enter the performance ratchet even with healthy complete frames', () => {
  for (const marker of [
    { performanceEligible: false },
    { uploadTrace: true },
    { instanceDiagnostics: true },
    { performanceEligible: false, instanceDiagnostics: true },
  ]) {
    assert.throws(() => requireFrameEvidence({ ...evidence(), ...marker }), /diagnostic frame evidence is ineligible/);
  }
});

test('#6975 canonical cache readiness uses cache.storeReady instead of demanding a parser rerun', () => {
  const result = evidence();
  result.samples[0].readiness = { ended: true, loadPath: 'cache',
    done: ['cache.storeReady', 'geometry.streamComplete', 'scene.finalize'], failed: [] };
  assert.doesNotThrow(() => requireFrameEvidence(result));
});

test('#6975 six scenario groups cannot hide missing metrics (the former workflow hole)', () => {
  const result = evidence();
  result.rows = result.rows.filter(row => row.metric === 'frames');
  assert.equal(new Set(result.rows.map(row => `${row.fixture}/${row.scenario}`)).size, 6);
  assert.throws(() => requireFrameEvidence(result), /missing frame metrics/);
});

test('#6975 duplicate rows cannot replace an omitted metric even at the expected row count', () => {
  const result = evidence();
  result.rows[1] = { ...result.rows[0] };
  assert.throws(() => requireFrameEvidence(result), /duplicate frame metric/);
});

test('#6975 a complete list of zero rows does not establish any measured scene', () => {
  const result = evidence();
  result.rows.forEach(row => { row.value = 0; });
  assert.throws(() => requireFrameEvidence(result), /empty or inconsistent/);
});

for (const value of [null, -1, NaN, Infinity, '1']) {
  test(`#6975 rejects nonnumeric/nonfinite/negative metric ${String(value)}`, () => {
    const result = evidence();
    result.rows[0].value = value;
    assert.throws(() => requireFrameEvidence(result), /invalid frame metric/);
  });
}

test('#6975 rejects a full recovered sample from canonical GPU-health witnesses', () => {
  for (const health of [
    gpuHealthFrom(['[WebGPU] Device lost: test (reason: unknown)'], { 'gpu.devices': 1 }),
    gpuHealthFrom([], { 'gpu.devices': 2, 'gpu.deviceReplacements': 1 }),
  ]) {
    const result = evidence();
    result.samples[0].gpuHealth = health;
    assert.throws(() => requireFrameEvidence(result), /GPU-contaminated/);
  }
});

test('#6975 refuses missing health, partial execution, page errors and duplicate fixture receipts', () => {
  for (const mutate of [
    result => { result.samples[0].gpuHealth = null; },
    result => { result.samples[0].gpuHealth = gpuHealthFrom([], null); },
    result => { result.samples[0].completed = false; },
    result => { result.samples[0].readiness.ended = false; },
    result => { result.samples[0].readiness.failed = ['parser.complete']; },
    result => { result.samples[0].readiness.done.pop(); },
    result => { result.samples[0].pageErrors.push('real page failure'); },
    result => { result.samples[1].fixture = result.samples[0].fixture; },
    result => { result.samples.pop(); },
  ]) {
    const result = evidence(); mutate(result);
    assert.throws(() => requireFrameEvidence(result));
  }
});

// A replaced attempt as the spec retains it: a fresh-browser retry after the
// renderer lost and re-created its device (#6993/#7164 hosted SwiftShader).
const contaminatedAttempt = (fixture, attempt) => ({ fixture, attempt, completed: false, error: null,
  readiness: null, readinessError: null, pageErrors: [],
  gpuHealth: gpuHealthFrom(['[WebGPU] Device lost: A valid external Instance reference no longer exists. (reason: unknown)'],
    { 'gpu.devices': 4, 'gpu.deviceReplacements': 3, 'gpu.deviceLost': 3 }) });

test('#6975 a clean fresh-browser attempt is admitted only with every contaminated attempt it replaced retained', () => {
  const result = evidence(), snowdon = result.samples[1];
  snowdon.attempt = MAX_ATTEMPTS;
  result.refusedAttempts = [contaminatedAttempt(snowdon.fixture, 1), contaminatedAttempt(snowdon.fixture, 2)];
  assert.doesNotThrow(() => requireFrameEvidence(result));
});

test('#6975 a retry cannot drop receipts, replace a non-GPU failure, exceed the bound or orphan a refusal', () => {
  for (const [mutate, message] of [
    [result => { result.samples[1].attempt = 2; }, /attempt receipts do not account/],
    [result => { result.samples[1].attempt = 3; result.refusedAttempts = [contaminatedAttempt(result.samples[1].fixture, 2)]; }, /attempt receipts do not account/],
    [result => { result.samples[1].attempt = 2; result.refusedAttempts = [{ ...contaminatedAttempt(result.samples[1].fixture, 1), gpuHealth: gpuHealthFrom([], { 'gpu.devices': 1 }) }]; }, /retained GPU-contaminated/],
    [result => { result.samples[1].attempt = MAX_ATTEMPTS + 1; result.refusedAttempts = [1, 2, 3].map(n => contaminatedAttempt(result.samples[1].fixture, n)); }, /attempt receipts do not account/],
    [result => { result.refusedAttempts = [contaminatedAttempt('Snowdon', 1)]; }, /attempt receipts do not account/],
    [result => { result.refusedAttempts = [contaminatedAttempt('Elsewhere', 1)]; }, /refused attempts for no admitted sample/],
    [result => { delete result.refusedAttempts; }, /missing refused-attempt/],
    [result => { result.samples[0].error = 'Error: orbit rendered frames'; }, /incomplete/],
  ]) {
    const result = evidence(); mutate(result);
    assert.throws(() => requireFrameEvidence(result), message);
  }
});

test('#6975 refuses historical artifacts without health instead of upgrading them to qualified evidence', () => {
  const result = evidence(); result.schema = 1; delete result.samples;
  assert.throws(() => requireFrameEvidence(result), /unsupported/);
});

test('#6975 workflow CLI fails missing and partial evidence and admits full reducer output', () => {
  const directory = mkdtempSync(join(tmpdir(), '6975-frame-admission-'));
  try {
    const path = join(directory, 'frames.json');
    const check = () => spawnSync(process.execPath, [fileURLToPath(new URL('./check-frame-results.mjs', import.meta.url)), path], {
      encoding: 'utf8', timeout: 30_000,
    });
    assert.equal(check().status, 1, 'missing artifact must fail');
    const result = evidence(); result.rows = result.rows.filter(row => row.metric === 'frames');
    writeFileSync(path, JSON.stringify(result));
    assert.equal(check().status, 1, 'the old six-group hole must fail through the actual workflow command');
    writeFileSync(path, JSON.stringify(evidence()));
    const run = check(); assert.equal(run.status, 0, run.stderr);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

// #13350: a delayed calibration reply can shift every presentation into a
// skipped slot. Drive the real collector with a deterministic CDP clock.
async function clockRig(t, replyDelays, present, timestampShift = 0, keepOpen = false) {
  const { BeginFrameDriver } = await tsImport('../../tests/benchmark/frames/begin-frame-driver.ts', import.meta.url);
  let now = 1000;
  t.mock.method(process.hrtime, 'bigint', () => BigInt(now * 1e6));
  const records = [];
  let issued = 0;
  const callbacks = [];
  const page = createContext({
    performance: { now: () => now - 900 },
    window: { addEventListener() {} }, document: { addEventListener() {} },
    requestAnimationFrame: callback => callbacks.push(callback),
    GPUCanvasContext: class { getCurrentTexture() {} },
    GPUQueue: class { writeBuffer() {} submit() {} },
    GPURenderPassEncoder: class { draw() {} },
  });
  if (keepOpen) runInContext(frameProbeInitScript({ workDone: false, traceUploads: true }), page);
  else page[FRAME_PROBE_GLOBAL] = { take: () => records.splice(0), hasPendingWork: () => false };
  const cdp = {
    async send(method, params) {
      if (method === 'Performance.getMetrics') return { metrics: [] };
      if (method === 'HeadlessExperimental.beginFrame') {
        const rendered = present(issued++);
        const ts = params.frameTimeTicks - 900 + timestampShift;
        if (keepOpen && rendered !== null) {
          if (rendered === 'outside-submit') new page.GPUQueue().submit([]);
          page.requestAnimationFrame(() => {
            if (rendered === true) new page.GPUCanvasContext().getCurrentTexture();
            if (rendered === true || rendered === 'upload-only') new page.GPUQueue().writeBuffer({}, 0, new Uint8Array(16));
            if (rendered === 'draw') new page.GPURenderPassEncoder().draw(3);
          });
          callbacks.shift()(ts);
        } else if (rendered !== null) records.push({ ts, presents: Number(rendered) });
        now += 25; // Three slots between issued frames.
      }
    },
  };
  const driver = await BeginFrameDriver.attach({ newCDPSession: async () => cdp }, {
    async evaluate(fn) {
      const sample = runInContext(`(${fn})()`, page);
      if (typeof sample === 'number') now += replyDelays.shift() ?? 0;
      return sample;
    },
  });
  return driver;
}

test('#13350 a delayed clock reply cannot hide a real presentation between skipped slots', async (t) => {
  const driver = await clockRig(t, [12, 1], (i) => i === 0);
  await driver.calibrate();
  const frames = await driver.record({ settleIdleFrames: 30, maxFrames: 50 });
  assert.equal(frames.length, 40);
  assert.equal(frames[0].page?.presents, 1);
  assert.ok(frames.every(frame => frame.page !== null));
});

test('#13694 an idle gap before scene finalization cannot hide a deferred presentation', async (t) => {
  let finished = false;
  const driver = await clockRig(t, [1], i => {
    if (i === 45) finished = true;
    return i === 0 || i === 45;
  });
  await driver.calibrate();
  const frames = await driver.record({ settleIdleFrames: 30, settleReady: async () => finished, maxFrames: 90 });
  assert.equal(frames[45].page.presents, 1);
  assert.equal(frames.length, 80);
});

test('#13694 only idle frames after finalization count, and a late presentation restarts the window', async (t) => {
  let issued = 0;
  const driver = await clockRig(t, [1], i => {
    issued = i + 1;
    return i === 0 || i === 65;
  });
  await driver.calibrate();
  const frames = await driver.record({ settleIdleFrames: 30, settleReady: async () => issued >= 50, maxFrames: 100 });
  assert.equal(frames.length, 100);
  assert.equal(frames[65].page.presents, 1);
});

test('#13694 a presentation on the last open frame restarts the full idle window', async (t) => {
  // Like the browser probe, take() only returns records closed by the next rAF.
  let issued = 0;
  const driver = await clockRig(t, [1], i => {
    issued++;
    return i === 0 || i === 39;
  }, 0, true);
  await driver.calibrate();
  const frames = await driver.record({ settleIdleFrames: 30, settleReady: async () => issued >= 10, maxFrames: 70 });
  assert.equal(frames[39].page.presents, 1);
  assert.equal(frames.length, 70);
  assert.ok(frames.slice(40).every(frame => frame.page?.presents === 0));
  assert.equal(issued, 71, 'only the final closing frame is outside the recording');
});

for (const late of [true, 'upload-only']) {
  test(`#13694 retain a closing callback with ${late === true ? 'a presentation' : 'only an upload'}`, async (t) => {
    let issued = 0;
    const driver = await clockRig(t, [1], i => {
      issued++;
      return i === 40 ? late : i === 0;
    }, 0, true);
    await driver.calibrate();
    const frames = await driver.record({ settleIdleFrames: 30, maxFrames: 80 });
    assert.deepEqual(uploadTrace(frames).writes.map(w => [w.frame, w.bytes]), [[0, 16], [40, 16]]);
    assert.equal(frames[40].page.presents, Number(late === true));
    if (late === true) assert.ok(frames.length - 41 >= 30);
    assert.equal(issued, frames.length + 1);
  });
}

for (const [work, metric] of [['outside-submit', 'gpu_submits'], ['draw', 'gpu_draws']]) {
  test(`#13694 count a closing ${work} without a presentation or an upload`, async (t) => {
    const driver = await clockRig(t, [1], i => i === 40 ? work : i === 0, 0, true);
    await driver.calibrate();
    const frames = await driver.record({ settleIdleFrames: 30, maxFrames: 80 });
    const rows = drivenFrameRows('F', 'streaming-load', frames);
    assert.equal(rows.find(row => row.metric === metric).value, 1);
  });
}

for (const phase of [0, 1]) {
  test(`#13694 alternating rAF callbacks (phase ${phase}) can close the idle window`, async (t) => {
    let issued = 0;
    const driver = await clockRig(t, [1], i => {
      issued++;
      return i % 2 === phase ? i === phase || i === 38 + phase : null;
    }, 0, true);
    await driver.calibrate();
    const frames = await driver.record({ settleIdleFrames: 30, settleReady: async () => issued >= 10, maxFrames: 80 });
    assert.equal(frames[38 + phase].page?.presents, 1);
    assert.ok(frames.length - (39 + phase) >= 30);
    assert.equal(issued, frames.length + 1);
    for (const [i, frame] of frames.entries()) assert.equal(frame.page === null, i % 2 !== phase);
  });
}

test('#13694 waiting for the last callback to close respects the scenario cap', async (t) => {
  let issued = 0;
  const driver = await clockRig(t, [1], i => {
    issued++;
    return i < 40 ? i === 0 || i === 39 : null;
  }, 0, true);
  await driver.calibrate();
  await assert.rejects(driver.record({ settleIdleFrames: 30, maxFrames: 45 }), /within 45 frames/);
  assert.equal(issued, 46, 'at most one closing frame may be issued beyond the cap');
});

test('#13694 a never-finalized load cannot pass on idle frames alone', async (t) => {
  const driver = await clockRig(t, [1], i => i === 0);
  await driver.calibrate();
  await assert.rejects(driver.record({ settleIdleFrames: 30, settleReady: async () => false, maxFrames: 50 }),
    /within 50 frames/);
});

test('#13350 an uncertain clock fails before recording misaligned frames', async (t) => {
  const driver = await clockRig(t, Array(5).fill(15), () => true);
  await assert.rejects(driver.calibrate(), /calibration.*120 Hz/);
});

test('#13350 missing and continuous presentation still refuse the sample with evidence', async (t) => {
  for (const rendering of [false, true]) {
    const driver = await clockRig(t, [1], () => rendering);
    await driver.calibrate();
    await assert.rejects(driver.record({ settleIdleFrames: 30, maxFrames: 40 }),
      new RegExp(`within 40 frames.*joined=40.*presented=${rendering ? 40 : 0}`));
    t.mock.restoreAll();
  }
});

test('#13350 the timeout distinguishes unjoined presentations from a silent viewer', async (t) => {
  const driver = await clockRig(t, [1], () => true, FRAME_BUDGET_MS);
  await driver.calibrate();
  await assert.rejects(driver.record({ settleIdleFrames: 30, maxFrames: 40 }),
    /settled=true, collectedSlots=40, collectedPresented=40, joined=0, presented=0/);
});

test('#13694 artifacts from before the upload split still admit', () => {
  const result = evidence();
  result.rows = result.rows.filter(row => !row.metric.startsWith('gpu_write_') || row.metric === 'gpu_write_kib')
    .filter(row => row.metric !== 'gpu_texture_write_kib');
  assert.equal(result.rows.length, 96);
  assert.doesNotThrow(() => requireFrameEvidence(result));
  const partial = evidence();
  partial.rows = partial.rows.filter(row => row.metric !== 'gpu_write_calls' || row.fixture !== partial.rows[0].fixture);
  assert.throws(() => requireFrameEvidence(partial), /partial upload split/);
  // The evidence keeps the same rows out of the ratchet.
  assert.deepEqual(CRITERIA.diagnostic.metrics, [...UPLOAD_BREAKDOWN_METRICS]);
});

test('#13694 the upload breakdown sums per destination across frames and keeps the largest write', () => {
  const uploads = (vertex, uniform, texture, largest) => ({ vertex, index: 0, uniform, storage: 0, other: 0, texture, writes: 2, largest });
  const frame = (writeBytes, page) => ({ mainThreadMs: 1, scriptMs: 0, skippedSlots: 0,
    page: { presents: 1, cbMs: 1, submits: 0, outsideSubmits: 0, draws: 0, writeBytes, outsideWriteBytes: 0, ...page } });
  const rows = drivenFrameRows('F', 'streaming-load', [
    frame(3072, { uploads: uploads(2048, 1024, 512, 2048) }),
    frame(2048, { uploads: uploads(1024, 1024, 4096, 4096) }),
    { mainThreadMs: 1, scriptMs: 0, skippedSlots: 0, page: null },
  ]);
  const value = Object.fromEntries(rows.map((row) => [row.metric, row.value]));
  assert.equal(value.gpu_write_kib, 5);
  assert.deepEqual([value.gpu_write_vertex_kib, value.gpu_write_uniform_kib, value.gpu_texture_write_kib], [3, 2, 4.5]);
  assert.deepEqual([value.gpu_write_calls, value.gpu_write_largest_kib], [4, 4]);
});

for (const traceUploads of [false, true]) {
  test(`#13694 the probe counts TypedArray elements and texture extents with traceUploads=${traceUploads}`, (t) => {
    checkUploadAccounting(t, traceUploads);
  });
}

function checkUploadAccounting(t, traceUploads) {
  const names = ['window', 'document', 'requestAnimationFrame', 'GPUQueue', FRAME_PROBE_GLOBAL];
  const saved = Object.fromEntries(names.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => {
    for (const name of names) {
      if (saved[name]) Object.defineProperty(globalThis, name, saved[name]);
      else delete globalThis[name];
    }
  });
  class GPUQueue { writeBuffer() {} writeTexture() {} }
  const callbacks = [];
  Object.assign(globalThis, {
    GPUQueue,
    window: { addEventListener() {} },
    document: { addEventListener() {}, visibilityState: 'visible', hasFocus: () => true },
    requestAnimationFrame: (callback) => callbacks.push(callback),
  });
  installFrameProbe({ workDone: false, traceUploads });
  const frame = (ts) => { requestAnimationFrame(() => {}); for (const callback of callbacks.splice(0)) callback(ts); };

  const queue = new GPUQueue();
  queue.writeBuffer({ usage: 0x80 }, 0, new Float32Array(16), 0, 8); // 8 elements = 32 bytes, storage
  queue.writeBuffer({ usage: 0x80 }, 0, new Float32Array(16), 4); // from element 4 to the end = 48 bytes
  queue.writeBuffer({ usage: 0x10 }, 0, new Uint16Array(32), 0, 6); // 6 indices = 12 bytes
  queue.writeBuffer({ usage: 0x40 }, 0, new ArrayBuffer(64), 16); // ArrayBuffer offsets are bytes: 48
  queue.writeTexture({ texture: { format: 'rgba8unorm' } }, new Uint8Array(4096), { bytesPerRow: 256 }, [1, 1]); // 1 texel
  queue.writeTexture({ texture: { format: 'rgba16float' } }, new ArrayBuffer(4096), {}, { width: 2, height: 2 }); // 4 texels
  queue.writeTexture({ texture: { format: 'bc7-rgba-unorm' } }, new Uint8Array(64), {}, [4, 4]); // unknown: bytes passed
  queue.writeTexture({ texture: { format: 'rgba8unorm' } }, new Uint8Array(16384), { bytesPerRow: 256 }, new Uint32Array([64, 64, 1])); // typed-array extent
  frame(1);
  requestAnimationFrame(() => {
    for (let i = 0; i < 2; i++) queue.writeBuffer({ usage: 0x80, label: 'dictionary' }, 0, new Uint16Array(8));
  });
  frame(2);
  frame(3);
  const [record, next] = globalThis[FRAME_PROBE_GLOBAL].take();
  assert.equal(record.outsideWriteBytes, 32 + 48 + 12 + 48, '#13726: the gated count is bytes, like the split');
  assert.deepEqual(record.uploads, { vertex: 0, index: 12, uniform: 48, storage: 32 + 48, other: 0, texture: 4 + 32 + 64 + 16384, writes: 8, largest: 16384 });
  if (!traceUploads) {
    assert.equal(record.bufferWrites, undefined);
    assert.equal(next.bufferWrites, undefined);
    return;
  }
  assert.deepEqual(record.bufferWrites?.map(w => w.bytes), [32, 48, 12, 48]);
  assert.deepEqual(next.bufferWrites?.map(w => w.bytes), [16, 16]);
  const trace = uploadTrace([{ page: record }, { page: null }, { page: next }]);
  assert.equal(trace.writes.length, 6); // writeTexture is outside gpu_write_kib
  assert.deepEqual(trace.writes.map(w => w.frame), [0, 0, 0, 0, 2, 2]);
  const site = trace.sites[trace.writes.at(-1).site];
  assert.equal(site.kind, 'storage');
  assert.equal(site.label, 'dictionary');
  assert.ok(site.caller.includes('check-frame-results.test.mjs'));
  assert.equal(site.writes, 2);
  assert.equal(site.bytes, 32);
  assert.throws(() => uploadTrace([{ page: { ...next, bufferWrites: [] } }]), /Incomplete upload trace/);
}
