/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import assert from 'node:assert/strict';
import { createContext, runInContext } from 'node:vm';
import { collectCorrectnessDigest, compareCorrectness, evaluateSamplePass } from './reopen-benchmark-correctness.mjs';
import { armObserver, comparePngsInPage, measureWithColdPickCoordinate, performPick, readTimingsAndTrace, waitForPickReady } from './reopen-benchmark-probes.mjs';
import { createLocalProfile, parseArgs, waitForBackgroundCacheWrites } from './reopen-benchmark.mjs';

describe('reopen-benchmark CLI argument parser', () => {
  it('parses dist, fixture list, runs, offline mode, and query flags', () => {
    const { dist, iters, offline, query, fixtures, out } = parseArgs(['--dist', '/tmp/custom-viewer-dist', '--iters', '5',
      '--offline', '--query', 'perf.opfsCache=0', '--fixtures', 'tests/models/ara3d/AC20-FZK-Haus.ifc', '--out', '/tmp/report.json']);
    assert.deepEqual([dist, iters, offline, query, fixtures, out],
      ['/tmp/custom-viewer-dist', 5, true, 'perf.opfsCache=0', ['tests/models/ara3d/AC20-FZK-Haus.ifc'], '/tmp/report.json']);
  });

  it('rejects unknown CLI flags and invalid numeric bounds', () => {
    assert.throws(() => parseArgs(['--bogus']), /Unknown argument/);
    for (const value of ['NaN', '0', '-2', '1.5']) assert.throws(() => parseArgs(['--iters', value]), /Invalid --iters/);
    assert.throws(() => parseArgs(['--port', 'abc']), /Invalid --port/);
    assert.throws(() => parseArgs(['--timeout-ms', '0']), /Invalid --timeout-ms/);
    assert.throws(() => parseArgs(['--dist-a', '/tmp/a']), /both --dist-a and --dist-b/);
    assert.throws(() => parseArgs(['--dist-b', '/tmp/b']), /both --dist-a and --dist-b/);
    assert.throws(() => parseArgs(['--max-pixel-diff-pct', '-1']), /Invalid --max-pixel-diff-pct/);
    assert.equal(parseArgs(['--max-pixel-diff-pct', '0.05']).maxPixelDiffPct, 0.05);
  });

  it('#12981 rejects fixture lists that would run zero samples', () => {
    for (const fixtures of ['', ' ', ', ,']) assert.throws(() => parseArgs(['--fixtures', fixtures]), /Invalid --fixtures/);
  });

  it('#12981 requires an operand for every value-taking option', () => {
    for (const flag of ['--fixtures', '--iters', '--dist', '--dist-a', '--dist-b',
      '--port', '--out', '--timeout-ms', '--query', '--max-pixel-diff-pct']) {
      for (const rest of [[], ['--offline'], ['--unknown'], ['-h']])
        assert.throws(() => parseArgs([flag, ...rest]), { message: new RegExp(flag) });
    }
    assert.equal(parseArgs(['--out', '-report.json', '--offline']).out, '-report.json');
    assert.equal(parseArgs(['--out', './--report.json', '--offline']).offline, true);
  });
});

function passingSample() {
  return {
    cold: { interactiveMs: 500 },
    reopen: { interactiveMs: 120, loadPath: 'cache', cacheTier: 'opfs', snapshotAdopted: true },
    correctness: {
      entityCountMatch: true, spatialNodeCountMatch: true, spatialHierarchyMatch: true, storeysMatch: true, pickMatch: true,
      sampledEntitiesChecked: 20, propMismatches: 0, pixelDiffCount: 0, pixelDiffPct: 0,
      pixelMeanAbsDiff: 0, projectionMaxAbsDiff: 0, reopenCrossOriginIsolated: true,
    },
  };
}

function evaluateInPage(globals) {
  const context = createContext({ crypto, TextEncoder, ...globals });
  return { evaluate: (fn, arg) => runInContext(`(${fn})`, context)(arg) };
}

it('#12981 creates the Chromium profile under the configured temporary directory', t => {
  const parent = createLocalProfile();
  const key = process.platform === 'win32' ? 'TEMP' : 'TMPDIR';
  const previous = process.env[key];
  let profile;
  t.after(() => {
    if (previous === undefined) delete process.env[key]; else process.env[key] = previous;
    for (const path of [profile, parent]) if (path) rmSync(path, { recursive: true, force: true });
  });
  process.env[key] = parent;
  profile = createLocalProfile();
  assert.equal(dirname(profile), parent);
});

it('#12981 rejects an unsettled cache before reload on either benchmark side', async () => {
  const load = { end: 0, attrs: { cacheTier: 'none' }, spans: [] };
  const cw = { name: 'cache.write', start: 10_000, end: 11_000 };
  const sw = { name: 'cache.writeSceneSnapshot', start: 11_500, end: null, attrs: { outcome: 'written' } };
  let now = 11_000, query = '';
  const page = evaluateInPage({ __IFC_LITE_LOAD_TRACE__: { latest: () => load }, performance: { now: () => now } });
  page.url = () => `http://localhost/?${query}`;
  page.waitForFunction = async (poll, arg, { timeout }) => {
    assert.equal(timeout, 180_000);
    const result = page.evaluate(poll, arg);
    if (!result) throw Object.assign(new Error('poll deadline'), { name: 'TimeoutError' });
    return { jsonValue: () => result };
  };
  const wait = (required = false) => waitForBackgroundCacheWrites(page, 180_000, required);
  const pending = (required = false) => assert.rejects(wait(required), /before reload/);
  await pending(true);
  assert.equal((await wait()).snapshotOutcome, 'uncached');
  load.spans.push(cw);
  await pending();
  query = 'perf.sceneSnapshot=0';
  assert.equal((await wait()).settled, true);
  query = 'perf.opfsCache=0';
  await pending(); // IndexedDB can still write its scene.
  load.spans.push(sw);
  now = 21_000;
  await pending();
  sw.end = now;
  assert.equal((await wait()).snapshotOutcome, 'written');
  load.spans.pop();
  assert.equal((await wait()).settled, true); // Source-only baseline.
  await pending(true);
  cw.end = null;
  await assert.rejects(wait(), /background cache writes before reload/);
});

it('#12981 picks become ready only after a post-adoption model draw', async () => {
  const adoption = { name: 'scene.snapshotAdopted', start: 11, end: 12 }, spans = [], state = {};
  let frame = { timestamp: 0, drawCalls: 0 }, listener;
  const page = evaluateInPage({
    __ifc_lite_viewer_store__: { getState: () => state, subscribe: callback => { listener = callback; } },
    __ifc_lite_scene_settled__: () => true, __ifc_lite_render_frame__: () => frame,
    performance: { now: () => frame.timestamp }, document: { getElementById: () => null },
    __IFC_LITE_LOAD_TRACE__: { latest: () => spans.length ? { loadId: 'reopen', spans } : null },
  });
  await armObserver(page);
  state.ifcDataStore = { entities: { count: 1, expressId: [20] }, spatialHierarchy: { project: {} }, getProperties: () => [] };
  spans.push({ name: 'geometry.firstVisible', start: 10, end: 10 }, adoption);
  frame = { timestamp: 15, drawCalls: 0 };
  listener(state);
  assert.equal((await readTimingsAndTrace(page)).pickUnblockedMs, null);
  page.waitForFunction = async fn => {
    assert.equal(page.evaluate(fn), false); // Blank frame after adoption.
    frame = { timestamp: 11, batchesDrawn: 1 };
    assert.equal(page.evaluate(fn), false); // Geometry drawn before adoption.
    frame = { timestamp: 22, instancedDrawn: 1 };
    assert.equal(page.evaluate(fn), true);
    frame = { timestamp: 30, drawCalls: 1 };
    assert.equal(page.evaluate(fn), true);
  };
  await waitForPickReady(page, 100);
  const { firstFrameMs, pickUnblockedMs } = await readTimingsAndTrace(page);
  assert.deepEqual([firstFrameMs, pickUnblockedMs], [22, 22]);
});

it('#12981 a visibility span alone cannot time a cold frame', async () => {
  const page = evaluateInPage({ __reopenObs: { originAt: 0 },
    __IFC_LITE_LOAD_TRACE__: { latest: () => ({ spans: [{ name: 'geometry.firstVisible', start: 10, end: 10 }] }) } });
  assert.equal((await readTimingsAndTrace(page)).firstFrameMs, null);
});

function compareDecodedFrames(width, height, cold, reopen) {
  const page = evaluateInPage({
    atob, Blob,
    createImageBitmap: async blob => ({
      width, height, data: new Uint8Array(await blob.arrayBuffer())[0] === 0 ? cold : reopen,
      close() {},
    }),
    OffscreenCanvas: class {
      getContext() {
        let data;
        return { drawImage: image => { data = image.data; }, getImageData: () => ({ data }) };
      }
    },
  });
  return comparePngsInPage(page, Buffer.of(0), Buffer.of(1));
}

describe('reopen-benchmark correctness parity', () => {
  it('requires at least one sampled property entity to be checked before passing parity', () => {
    const opts = { query: '', maxPixelDiffPct: 0, offline: false };
    const sample = passingSample();
    assert.equal(evaluateSamplePass(sample, opts), true);
    sample.correctness.sampledEntitiesChecked = 0;
    assert.equal(evaluateSamplePass(sample, opts), false);
  });

  it('#12981 requires OPFS only when the parsed viewer flags enable it', () => {
    const sample = passingSample();
    Object.assign(sample.reopen, { loadPath: 'wasm', cacheTier: 'none', snapshotAdopted: false });
    const passes = query => evaluateSamplePass(sample, { query, maxPixelDiffPct: 0, offline: false });
    for (const query of ['perf.opfsCache=0', 'perf.opfsCache=%30', '?perf.opfsCache=%20FALSE%20', 'perf.opfsCache=off',
      'perf.sceneSnapshot=false', 'perf.sceneSnapshot=0.0', 'perf.sceneSnapshot=off']) assert.equal(passes(query), true, query);
    for (const query of ['', 'note=perf.opfsCache=0', 'opfsCache=0', 'perf.opfsCache=0.0', 'perf.opfsCache=1&perf.opfsCache=0',
      'perf.sceneSnapshot=true', 'perf.sceneSnapshot=1.0', 'perf.sceneSnapshot=%5B']) assert.equal(passes(query), false, query);
  });

  it('#12981 requires exact finite storey elevations for reopen parity', async () => {
    const storeyElevations = new Map([[2, 0]]);
    const spatialHierarchy = { storeyElevations, project: { expressId: 1, elements: [], children: [] } };
    const ds = { entities: { count: 1, expressId: [2], globalId: [1] }, strings: new Map([[1, 'storey']]),
      getProperties: () => [], spatialHierarchy };
    const page = evaluateInPage({ __ifc_lite_viewer_store__: { getState: () => ({ ifcDataStore: ds }) } });
    const compare = async (a, b) => {
      storeyElevations.set(2, a);
      const coldDigest = await collectCorrectnessDigest(page);
      storeyElevations.set(2, b);
      const reopenDigest = await collectCorrectnessDigest(page, coldDigest.sampledEntities);
      const projection = Array(16).fill(0);
      return compareCorrectness({ coldDigest, reopenDigest, coldProjection: projection, reopenProjection: projection,
        coldPick: 2, reopenPick: 2, pixelCompare: { diffPixels: 0, diffPct: 0, meanAbsDiff: 0 } });
    };
    const passes = correctness => evaluateSamplePass({ ...passingSample(), correctness }, { query: '', maxPixelDiffPct: 0 });
    assert.equal(passes(await compare(0.0004, 0.0004)), true);
    const mismatch = await compare(0, 0.0004);
    assert.equal(mismatch.storeysMatch, false);
    assert.equal(passes(mismatch), false);
    for (const invalid of [NaN, Infinity]) assert.equal((await compare(invalid, invalid)).storeysMatch, false);
  });

  it('#12981 lets the A/B baseline omit OPFS while still checking parity', () => {
    const sample = passingSample();
    Object.assign(sample.reopen, { loadPath: 'cache', cacheTier: 'source', snapshotAdopted: false });
    const opts = { query: '', maxPixelDiffPct: 0, offline: false };
    assert.equal(evaluateSamplePass(sample, opts, 'A'), true);
    assert.equal(evaluateSamplePass(sample, opts, 'B'), false);
    assert.equal(evaluateSamplePass(sample, opts), false);
    sample.correctness.propMismatches = 1;
    assert.equal(evaluateSamplePass(sample, opts, 'A'), false);
  });

  it('#12981 rejects missing property queries and accepts a real empty property-set result', async () => {
    const ds = { entities: { count: 1, expressId: [20], globalId: [1] }, strings: new Map([[1, 'wall']]) };
    const page = evaluateInPage({ __ifc_lite_viewer_store__: { getState: () => ({ ifcDataStore: ds }) } });
    await assert.rejects(collectCorrectnessDigest(page), /getProperties/);
    ds.getProperties = () => [];
    assert.equal((await collectCorrectnessDigest(page)).sampledEntities.length, 1);
    await assert.rejects(collectCorrectnessDigest(page, [[20, 'missing']]), /No property query ran/);
    await assert.rejects(collectCorrectnessDigest(page, []), /No property query ran/);
  });

  it('#12981 rejects alpha-only changes under exact pixel identity', async () => {
    const diff = await compareDecodedFrames(2, 1,
      new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255]),
      new Uint8ClampedArray([0, 0, 0, 254, 0, 0, 0, 255]));
    const sample = passingSample();
    Object.assign(sample.correctness, { pixelDiffCount: diff.diffPixels, pixelDiffPct: diff.diffPct });
    assert.equal(diff.diffPixels, 1);
    assert.equal(diff.diffPct, 50);
    assert.equal(evaluateSamplePass(sample, { query: '', maxPixelDiffPct: 0, offline: false }), false);
  });

  it('#12981 samples a populated property set even on the last of 120 GUIDs', async () => {
    const ids = Array.from({ length: 120 }, (_, index) => index + 1);
    let status = 'Opened';
    const page = evaluateInPage({
      __ifc_lite_viewer_store__: { getState: () => ({
        ifcDataStore: {
          entities: { count: ids.length, globalId: ids, expressId: ids },
          strings: new Map(ids.map(id => [id, `guid-${id}`])),
          getProperties: id => id === 120 ? [{ name: 'Pset', properties: [{ name: 'Status', value: status }] }] : [],
        },
      }) },
    });
    const cold = await collectCorrectnessDigest(page);
    assert.deepEqual(Array.from(cold.sampledEntities, pair => Array.from(pair)), [[120, 'guid-120']]);

    status = 'Changed';
    const reopen = await collectCorrectnessDigest(page, cold.sampledEntities);
    assert.notEqual(reopen.propHashes[0], cold.propHashes[0]);
  });

  it('#12981 rejects raw mean pixel error above the budget', async () => {
    const cold = new Uint8ClampedArray(400).fill(255), reopen = cold.slice();
    for (let i = 0; i < 16; i++) reopen[i * 4]--;
    const diff = await compareDecodedFrames(10, 10, cold, reopen);
    const sample = passingSample();
    Object.assign(sample.correctness, { pixelDiffPct: diff.diffPct, pixelMeanAbsDiff: diff.meanAbsDiff });
    assert.equal(diff.diffPct, 16);
    assert.equal(evaluateSamplePass(sample, { query: '', maxPixelDiffPct: 16, offline: false }), false);
  });

  it('#12981 gates on the unrounded percentage of changed pixels', async () => {
    const width = 1280, height = 720;
    const cold = new Uint8ClampedArray(width * height * 4), reopen = cold.slice();
    for (let i = 0; i < 40; i++) reopen[i * 4] = 1;
    const diff = await compareDecodedFrames(width, height, cold, reopen);
    const sample = passingSample();
    Object.assign(sample.correctness, { pixelDiffCount: diff.diffPixels,
      pixelDiffPct: diff.diffPct, pixelMeanAbsDiff: diff.meanAbsDiff });
    const opts = { query: '', offline: false };
    assert.equal(diff.diffPixels, 40);
    assert.equal(evaluateSamplePass(sample, { ...opts, maxPixelDiffPct: 0.001 }), false);
    assert.equal(evaluateSamplePass(sample, { ...opts, maxPixelDiffPct: 0.005 }), true);
  });
});

it('#12981 the timed property probe runs one query and reports a missing API safely', async () => {
  for (const subscribeFirst of [true, false]) {
    const state = { ifcDataStore: null };
    let listener, trace;
    const page = evaluateInPage({
      __ifc_lite_viewer_store__: { getState: () => state, subscribe: callback => { listener = callback; } },
      __IFC_LITE_LOAD_TRACE__: { latest: () => trace },
      document: { getElementById: () => null },
      performance: { now: () => 100 },
    });
    page.waitForFunction = async fn => page.evaluate(fn);
    await armObserver(page);
    trace = { loadId: 'model', spans: [] };
    state.ifcDataStore = { entities: { count: 1, expressId: [20] }, spatialHierarchy: { project: {} } };
    if (subscribeFirst) assert.doesNotThrow(() => listener(state));
    await assert.rejects(waitForPickReady(page, 100), /Missing getProperties for the timed property query/);

    const queried = [];
    await armObserver(page, { sampleEntityId: subscribeFirst ? null : 20 });
    trace = { loadId: 'next', spans: [] };
    state.ifcDataStore = {
      entities: { count: 2, expressId: [20, 21] }, spatialHierarchy: { project: {} },
      getProperties: id => { queried.push(id); return []; },
    };
    if (subscribeFirst) listener(state);
    await waitForPickReady(page, 100);
    assert.deepEqual(queried, [20]);
  }
});

it('#12981 retries a missed cold coordinate from a fresh start and measures both opens at the next coordinate', async () => {
  let clock = 0;
  const clicks = [];
  function startOpen(hit) {
    const state = { selectedEntityId: null, setSelectedEntityId(id) { this.selectedEntityId = id; } };
    const origin = clock;
    const page = evaluateInPage({
      __ifc_lite_viewer_store__: { getState: () => state },
      __reopenObs: { originAt: origin, firstDrawnAt: origin + 15, storeReadyAt: origin + 20, propertyQueryAt: origin + 25 },
      document: { querySelectorAll: () => [{ getBoundingClientRect: () => ({ x: 0, y: 0, width: 200, height: 200 }) }] },
      performance: { now: () => clock },
    });
    return {
      ...page,
      mouse: { click: (x, y) => { clicks.push([x, y]); state.selectedEntityId = hit; clock += 100; } },
      async waitForFunction(fn, arg, options) {
        const result = page.evaluate(fn, arg);
        if (result !== null) return { jsonValue: () => result };
        clock += options.timeout;
        throw Object.assign(new Error('No hit'), { name: 'TimeoutError' });
      },
    };
  }

  let coldOpens = 0;
  const sample = await measureWithColdPickCoordinate(async fraction => {
    const cold = startOpen(++coldOpens === 1 ? null : 42);
    if (await performPick(cold, fraction, 30_000) === null) return null;
    const reopen = startOpen(42);
    assert.equal(await performPick(reopen, fraction, 30_000), 42);
    return { cold: await readTimingsAndTrace(cold), reopen: await readTimingsAndTrace(reopen) };
  });
  assert.equal(coldOpens, 2);
  assert.notDeepEqual(clicks[0], clicks[1]);
  assert.deepEqual(clicks[1], clicks[2]);
  assert.deepEqual([sample.cold.interactiveMs, sample.reopen.interactiveMs], [100, 100]);
});

it('#12981 rejects typed property changes with duplicate GUIDs and moved containment', async () => {
  let value = 1;
  const low = { expressId: 2, children: [], elements: [20] };
  const high = { expressId: 3, children: [], elements: [] };
  const project = { expressId: 1, children: [low, high], elements: [] };
  const spatialHierarchy = {
    project, storeyElevations: new Map([[2, 0], [3, 3]]),
    byStorey: new Map([[2, [20]], [3, []]]), elementToStorey: new Map([[20, 2]]),
  };
  const page = evaluateInPage({
    __ifc_lite_viewer_store__: { getState: () => ({ ifcDataStore: {
      entities: { count: 2, expressId: [20, 21], globalId: [1, 1] },
      strings: new Map([[1, 'wall']]),
      getProperties: id => [{ name: 'Pset', properties: [{ name: 'Status', value: id === 20 ? value : 1 }] }],
      spatialHierarchy,
    } }) },
  });
  const coldDigest = await collectCorrectnessDigest(page);
  assert.equal(coldDigest.sampledEntities.length, 2);
  const projection = Array(16).fill(0);
  const compare = async () => compareCorrectness({
    coldDigest, reopenDigest: await collectCorrectnessDigest(page, coldDigest.sampledEntities),
    coldProjection: projection, reopenProjection: projection, coldPick: 20, reopenPick: 20,
    pixelCompare: { diffPixels: 0, diffPct: 0, meanAbsDiff: 0 },
  });
  const passes = correctness => evaluateSamplePass({ ...passingSample(), correctness },
    { query: '', maxPixelDiffPct: 0, offline: false });

  project.children.reverse();
  assert.equal(passes(await compare()), true);
  value = '1';
  const wrongType = await compare();
  assert.equal(wrongType.propMismatches, 1);
  assert.equal(passes(wrongType), false);

  value = 1;
  low.elements = [];
  high.elements = [20];
  spatialHierarchy.byStorey.set(2, []);
  spatialHierarchy.byStorey.set(3, [20]);
  spatialHierarchy.elementToStorey.set(20, 3);
  const wrongStorey = await compare();
  assert.equal(wrongStorey.spatialNodeCountMatch, true);
  assert.equal(wrongStorey.storeysMatch, true);
  assert.equal(wrongStorey.spatialHierarchyMatch, false);
  assert.equal(passes(wrongStorey), false);
});
