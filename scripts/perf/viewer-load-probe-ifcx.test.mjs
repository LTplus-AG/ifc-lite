/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// The IFCX readiness rule (viewer-load-probe-ifcx.mjs), driven in Node through the page globals it reads, and the
// IFCX plan rules (load-scoreboard-ifcx.mjs).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import committedPlan from './ifcx-load-plan.json' with { type: 'json' };
import { IFCX_LANES, ifcxPlan } from './load-scoreboard-ifcx.mjs';
import { browserSample } from './load-scoreboard-browser.mjs';
import { interactiveProbeIfcx, isIfcxOpen } from './viewer-load-probe-ifcx.mjs';
import { openAndWaitInteractive } from './viewer-load-probe.mjs';

const span = (name, start, end) => ({ name, start, end, thread: 'main', id: name, parentId: null });
// Times are ms after the input event (t0); `spans` is what the IFCX branch records on its load.
function page({ spans, settled = true, hook, settleAt = 400 }) {
  const t0 = performance.now() - 20000;
  const at = (ms) => (ms === null ? null : t0 + ms);
  globalThis.__benchT0 = t0;
  globalThis.__benchSettle = { at: at(settleAt), settlePaint: at(settleAt + 10), publish: at(300), publishPaint: at(310), change: t0 };
  // An IFCX load never finishes its trace: end stays null.
  globalThis.__IFC_LITE_LOAD_TRACE__ = { loads: () => [{ loadId: 'm', start: t0 + 1, end: null, attrs: {}, spans: spans.map((s) => ({ ...s, start: at(s.start), end: at(s.end) })) }] };
  globalThis.__ifc_lite_viewer_store__ = { getState: () => ({ loading: !settled, models: new Map([['m', { loadState: settled ? 'complete' : 'loading' }]]) }) };
  if (hook === undefined) delete globalThis.__ifc_lite_scene_settled__; else globalThis.__ifc_lite_scene_settled__ = hook;
  globalThis.__ifc_lite_scene_settled_supported__ = true;
}

test('an IFCX load with no streamComplete or parser.complete is ready at the later of publish, camera.fit and the settle paint', () => {
  page({ spans: [span('finalize.publish', 290, 300), span('camera.fit', 330, 345)], hook: () => true });
  const open = interactiveProbeIfcx(1);
  assert.ok(open, 'ready without the IFC milestones');
  assert.equal(open.propsMs, 300);
  assert.equal(open.geometryMs, 345);
  assert.equal(open.interactiveMs, 410, 'the settle paint (settleAt + 10) is last');
  assert.deepEqual(open.loadPaths, ['ifcx']);
  assert.equal(open.sceneSettledCheck, 'settled');
});

test('not ready until the model is published, the store has settled and the scene hook agrees', () => {
  page({ spans: [span('camera.fit', 330, 345)], hook: () => true });
  assert.equal(interactiveProbeIfcx(1), null, 'no finalize.publish yet');
  page({ spans: [span('finalize.publish', 290, 300), span('camera.fit', 330, 345)], settled: false, hook: () => true });
  assert.equal(interactiveProbeIfcx(1), null, 'store still loading');
  page({ spans: [span('finalize.publish', 290, 300), span('camera.fit', 330, 345)], hook: () => false });
  assert.equal(interactiveProbeIfcx(1), null, 'the viewer reports an unsettled scene (bounded hold)');
});

test('a published, settled load without a camera.fit span is held, then fails with its reason; it never takes a mark from the publish alone', () => {
  page({ spans: [span('finalize.publish', 290, 300)], hook: () => true });
  globalThis.__benchSettle.ifcxReadyAt = undefined;
  assert.equal(interactiveProbeIfcx(1), null, 'inside the cap');
  globalThis.__benchSettle.ifcxReadyAt = performance.now() - 6000;
  const failed = interactiveProbeIfcx(1);
  assert.match(failed.error, /no camera\.fit span/);
  assert.equal(failed.interactiveMs, undefined);
});

// #12753: a failed IFCX parse used to hold the sample until the scoreboard timeout.
test('a model the IFCX branch marked as failed fails the sample at once, with its own reason', () => {
  page({ spans: [], hook: () => true });
  const store = (id) => ({ getState: () => ({ loading: false, models: new Map([[id, { loadState: 'error', loadError: 'IFCX parsing failed: bad json' }]]) }) });
  globalThis.__ifc_lite_viewer_store__ = store('m');
  assert.match(interactiveProbeIfcx(1).error, /IFCX load failed: IFCX parsing failed: bad json/);
  globalThis.__ifc_lite_viewer_store__ = store('older-open');
  assert.match(interactiveProbeIfcx(1).error, /needs a fresh page/, 'an earlier open\'s failure is not reported as this load\'s');
});

// #12758: a model left by an earlier open kept the shared settle clock from firing, so the mark fell back to the poll time.
test('an IFCX sample on a page that still holds an earlier open\'s model fails with its reason', () => {
  page({ spans: [span('finalize.publish', 290, 300), span('camera.fit', 330, 345)], hook: () => true });
  globalThis.__ifc_lite_viewer_store__ = { getState: () => ({ loading: false, models: new Map([
    ['older-open', { loadState: 'error', loadError: 'bad json' }], ['m', { loadState: 'complete' }]]) }) };
  const open = interactiveProbeIfcx(1);
  assert.match(open.error, /needs a fresh page/);
  assert.equal(open.interactiveMs, undefined);
});

// #12758: an earlier load whose trace starts inside the clock's slack window is still a stale model.
test('a model present when the clock was armed is stale even when its trace falls in the window', () => {
  page({ spans: [span('finalize.publish', 290, 300), span('camera.fit', 330, 345)], hook: () => true });
  globalThis.__benchSettle.before = ['m'];
  assert.match(interactiveProbeIfcx(1).error, /needs a fresh page/);
  globalThis.__benchSettle.before = [];
  assert.ok(!interactiveProbeIfcx(1)?.error, 'an empty page accepts one composed load');
});

test('an overlay commit waits while the model it replaces is still open, then takes the recomposed model\'s mark', () => {
  const store = (ids, extra = {}) => ({ getState: () => ({ loading: false, models: new Map(ids.map((id) => [id, { loadState: 'complete' }])), ...extra }) });
  const commit = (spans) => {
    page({ spans, hook: () => true });
    Object.assign(globalThis.__benchSettle, { replaces: true, before: ['old'] });
  };
  commit([]);
  globalThis.__ifc_lite_viewer_store__ = store(['old']);
  assert.equal(interactiveProbeIfcx(1), null, 'before the loader\'s reset the old model is expected');
  // `addIfcxOverlays` can refuse with a store error and no load (a file that is not IFCX): no wait for the timeout.
  globalThis.__ifc_lite_viewer_store__ = store(['old'], { error: 'refused' });
  globalThis.__IFC_LITE_LOAD_TRACE__ = { loads: () => [] };
  assert.match(interactiveProbeIfcx(1).error, /overlay commit failed: refused/);
  commit([span('finalize.publish', 290, 300), span('camera.fit', 330, 345)]);
  assert.equal(interactiveProbeIfcx(1).interactiveMs, 410);
  globalThis.__ifc_lite_viewer_store__ = store(['old', 'm']);
  assert.match(interactiveProbeIfcx(1).error, /needs a fresh page/, 'published, yet the old model was not replaced');
});

// #12753: several .ifcx files open as one composed load (useFileCommands.tsx routeOpenedFiles), not one per file.
test('several IFCX files open as one composed stack: the clock and the rule wait for one load', async () => {
  const counts = [];
  const fake = {
    evaluate: async (fn, arg) => { if (arg !== undefined) counts.push(['arm', arg]); return 0; },
    locator: () => ({ setInputFiles: async () => {} }),
    waitForFunction: async (fn, arg) => { counts.push([fn.name, arg]); return { jsonValue: async () => ({ interactiveMs: 1 }) }; },
  };
  await openAndWaitInteractive(fake, ['a.ifcx', 'b.ifcx']);
  assert.deepEqual(counts, [['arm', { count: 1, replaces: false, inputId: 'file-input-open' }], ['interactiveProbeIfcx', 1]]);
  counts.length = 0;
  await openAndWaitInteractive(fake, ['a.ifc', 'b.ifc']);
  assert.deepEqual(counts, [['arm', { count: 2, replaces: false, inputId: 'file-input-open' }], ['interactiveProbe', 2]]);
});

test('the open picks the IFCX rule only when every file is IFCX', () => {
  assert.equal(isIfcxOpen(['a/Tekla.ifcx']), true);
  assert.equal(isIfcxOpen(['a.ifcx', 'b.ifc']), false);
  assert.equal(isIfcxOpen([]), false);
});

test('the committed plan names the two fixtures and only the cold lanes; other lanes and formats are refused', () => {
  const template = JSON.parse(readFileSync(new URL('./ifcx-load-plan.json', import.meta.url), 'utf8'));
  assert.deepEqual(template.lanes, ['browser-cold']);
  assert.ok(template.lanes.every((l) => IFCX_LANES.includes(l)));
  assert.deepEqual(template.fixtures.map((f) => f.path.split('/').pop()), ['Tekla_House_TeklaHouse.ifcx', 'IFC_Hero_Model_IFC_Hero_Model.ifcx']);
  const plan = ifcxPlan(template, { baseDist: 'dist', branchDist: 'dist', aa: true });
  assert.deepEqual([plan.kind, plan.sides.base.label, plan.sides.branch.label], ['aa', 'main-A', 'main-B']);
  assert.deepEqual(ifcxPlan({ ...template, lanes: IFCX_LANES }, { baseDist: 'dist', branchDist: 'dist', aa: true }).lanes, IFCX_LANES);
  for (const lanes of [['native-cold'], ['browser-warm'], ['browser-cold', 'boot']]) {
    assert.throws(() => ifcxPlan({ ...template, lanes }, { baseDist: 'd', branchDist: 'd' }), /not measurable for IFCX/);
  }
  assert.throws(() => ifcxPlan({ ...template, fixtures: [{ name: 'x', path: 'a.ifc' }] }, { baseDist: 'd', branchDist: 'd' }), /not an \.ifcx/);
  assert.throws(() => ifcxPlan(template, { baseDist: 'd' }), /required/);
});

test('an IFCX comparison without --aa-reference is refused before anything is written, so it cannot print a verdict with no floor (#12758)', async () => {
  const { spawnSync } = await import('node:child_process');
  const { existsSync, mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const script = fileURLToPath(new URL('./load-scoreboard-ifcx.mjs', import.meta.url));
  const out = mkdtempSync(join(tmpdir(), 'ifcx-plan-'));
  try {
    const run = spawnSync(process.execPath, [script, 'run', '--out', out, '--base-dist', out, '--branch-dist', out], { encoding: 'utf8' });
    assert.equal(run.status, 2);
    assert.match(run.stderr, /needs --aa-reference/);
    assert.equal(existsSync(join(out, 'ifcx-plan.json')), false, 'a refused run leaves no plan behind');
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('the IFCX plan refuses warm reopens, which no IFCX lane uses', () => {
  const template = JSON.parse(readFileSync(new URL('./ifcx-load-plan.json', import.meta.url), 'utf8'));
  assert.throws(() => ifcxPlan({ ...template, warmOpens: 2 }, { baseDist: 'a', branchDist: 'b' }), /warmOpens/);
});

test('the IFCX wrapper refuses a resume that would change or lack its saved plan, and an A/A run over two builds (#12758)', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, mkdirSync, readFileSync: read, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const script = fileURLToPath(new URL('./load-scoreboard-ifcx.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'ifcx-resume-'));
  const run = (...args) => spawnSync(process.execPath, [script, 'run', ...args], { encoding: 'utf8' });
  try {
    const fresh = join(dir, 'fresh');
    let r = run('--out', fresh, '--resume');
    assert.equal(r.status, 2);
    assert.match(r.stderr, /--resume needs/);

    const saved = join(dir, 'saved');
    mkdirSync(saved);
    const planPath = join(saved, 'ifcx-plan.json');
    writeFileSync(planPath, '{"kind":"aa","rounds":5}\n');
    r = run('--out', saved, '--resume', '--rounds', '3');
    assert.equal(r.status, 2);
    assert.match(r.stderr, /drop --rounds/);
    r = run('--out', saved, '--aa', '--base-dist', dir, '--branch-dist', dir);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /exists; pass --resume/);
    assert.equal(read(planPath, 'utf8'), '{"kind":"aa","rounds":5}\n', 'a refused run leaves the saved plan untouched');

    r = run('--out', join(dir, 'aa'), '--aa', '--base-dist', join(dir, 'x'), '--branch-dist', join(dir, 'y'));
    assert.match(r.stderr, /same dist twice/);
    const dist = join(dir, 'dist');
    mkdirSync(dist);
    writeFileSync(join(dist, 'index.html'), '');
    const notAReport = fileURLToPath(new URL('./ifcx-load-plan.json', import.meta.url));
    r = run('--out', join(dir, 'cmp'), '--base-dist', dist, '--branch-dist', dist, '--aa-reference', notAReport);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /not an A\/A report with floors/);
    r = run('--out', join(dir, 'aa'), '--out-of-place');
    assert.match(r.stderr, /unknown or incomplete argument/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an A/A over one fixture is a floor for a comparison over that fixture only (#12758)', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const script = fileURLToPath(new URL('./load-scoreboard-ifcx.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'ifcx-subset-'));
  // No DISPLAY or CDP URL: the child stops before any browser launch, even on a benchmark host.
  const env = { ...process.env };
  delete env.DISPLAY;
  delete env.IFC_GPU_CDP_URL;
  const run = (...args) => spawnSync(process.execPath, [script, 'run', ...args], { encoding: 'utf8', env });
  try {
    const [dist, dist2] = ['dist', 'dist2'].map((name) => { const d = join(dir, name); mkdirSync(d); writeFileSync(join(d, 'index.html'), ''); return d; });
    const [one] = committedPlan.fixtures.map((f) => f.name);
    const floor = { interactiveMs: 0.05, frameMs: 0.05 };
    const partial = join(dir, 'aa-one.json');
    writeFileSync(partial, JSON.stringify({ kind: 'aa', host: { timedEvidence: true }, floors: { [one]: Object.fromEntries(committedPlan.lanes.map((l) => [l, floor])) } }));
    const subset = run('--out', join(dir, 'cmp-one'), '--base-dist', dist, '--branch-dist', dist2, '--aa-reference', partial, '--fixtures', one);
    assert.doesNotMatch(subset.stderr, /floor/, 'the selected fixture has its floors');
    const all = run('--out', join(dir, 'cmp-all'), '--base-dist', dist, '--branch-dist', dist2, '--aa-reference', partial);
    assert.match(all.stderr, /no \w+ floor for /, 'the other fixture has none');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('browserSample uses connectOverCDP and DOM.setFileInputFiles when IFC_GPU_CDP_URL is set (#13035)', async () => {
  const { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  // Canonical: the upload sends realpaths, and TMPDIR may be a symlink (macOS /var -> /private/var).
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ifcx-cdp-sample-')));
  const dist = join(dir, 'dist');
  const outDir = join(dir, 'out');
  const fixturePath = join(dir, 'model.ifcx');
  mkdirSync(dist);
  mkdirSync(outDir);
  writeFileSync(join(dist, 'index.html'), '<html></html>');
  writeFileSync(fixturePath, '{}');

  const prevCdp = process.env.IFC_GPU_CDP_URL;
  const prevArgs = process.env.IFC_GPU_CHROME_ARGS;
  const prevWsl = process.env.WSL_DISTRO_NAME;
  process.env.IFC_GPU_CDP_URL = 'http://127.0.0.1:19876';
  process.env.IFC_GPU_CHROME_ARGS = '--enable-unsafe-webgpu --disable-gpu-vsync';
  delete process.env.WSL_DISTRO_NAME;

  const events = { cdpUrls: [], launchedPersistent: false, uploads: [], released: [], waited: [], contextClosed: false, browserClosed: false, detached: false };
  const fakePage = {
    on: () => {},
    goto: async () => {},
    locator: (selector) => ({ waitFor: async (opts) => { events.waited.push([selector, opts?.state]); } }),
    waitForFunction: async (fn) => {
      if (fn.name === 'interactiveProbeIfcx') {
        return {
          jsonValue: async () => ({
            firstFrameMs: 12, completeFrameMs: 12, geometryMs: 12, propsMs: 9, storeSettledMs: 11,
            settleQuantized: false, originAbs: 100, inputDelayMs: 1, clockFrom: 'change event',
            publishPaintMs: 10, settlePaintMs: 12, interactiveMs: 12, interactiveMsOldGate: 12,
            sceneSettledCheck: 'settled', sceneSettleHeldMs: 0, sceneSettleTimedOut: false, settledMs: 13,
            loadPaths: ['ifcx'], cacheTiers: [null], cacheHit: [false], snapshotAdopted: [false],
            spans: [[]], trace: [{ attrs: {}, startMs: 0, endMs: null, spans: [] }],
          }),
        };
      }
      return {};
    },
    evaluate: async (fn, arg) => {
      if (fn.name === 'shellState') return { now: 10, lastLongTaskEnd: 0, longTaskMs: 0, longTasks: 0, rendererReady: true, countersOff: true };
      if (fn.name === 'watchQuietInPage') return { armAbs: 20, timedOut: false, lateTicks: 0 };
      if (fn.name === 'armLoadClock') return 100;
      if (fn.name === 'readBenchLongTasks') return [];
      const src = String(fn);
      if (src.includes('__benchSettle')) return undefined;
      if (src.includes('__benchFrameTimes')) return { frames: [115], gl: { draws: 0, times: [] } };
      if (src.includes('__benchLongTasks')) return { now: 1000, tasks: [] };
      if (src.includes('geometryResult')) return [{ name: 'm', identity: 'elements=1 hashed=0 bytes-hashed=1 unhashed=0 conflicts=0 sig=0000000100000001', elements: { 1: 'd1' }, unhashedIds: [], hashed: 0, dataHashed: 1, unhashed: 0, conflicts: 0, flat: { meshes: 1, triangles: 1, instancedElements: 0, signature: '1' }, entities: 1 }];
      if (src.includes('__ifc_lite_render_stats__')) return { vendor: 'nvidia', architecture: 'blackwell' };
      if (arg === '__IFC_LITE_LOAD_TRACE__') return { 'gpu.devices': 1, 'gpu.deviceLost': 0, 'gpu.deviceReplacements': 0, 'gpu.uncapturedErrors': 0 };
      return null;
    },
  };
  const fakeCdp = {
    send: async (method, params) => {
      if (method === 'Runtime.evaluate') return { result: { objectId: 'input-obj-1' } };
      if (method === 'DOM.setFileInputFiles') events.uploads.push(params);
      if (method === 'Runtime.releaseObject') events.released.push(params.objectId);
      return {};
    },
    detach: async () => { events.detached = true; },
  };
  const fakeContext = {
    addInitScript: async () => {},
    pages: () => [],
    newPage: async () => fakePage,
    newCDPSession: async () => fakeCdp,
    close: async () => { events.contextClosed = true; },
  };
  const fakeChromium = {
    launchPersistentContext: async () => {
      events.launchedPersistent = true;
      throw new Error('unexpected launchPersistentContext in CDP mode');
    },
    connectOverCDP: async (url) => {
      events.cdpUrls.push(url);
      return {
        version: () => 'Chrome/153.0.0.0',
        newContext: async () => fakeContext,
        close: async () => { events.browserClosed = true; },
      };
    },
  };

  try {
    const sample = await browserSample({
      chromium: fakeChromium,
      executablePath: null,
      baseUrl: 'http://127.0.0.1:4173',
      setRoot: () => {},
      side: { label: 'main-A', dist },
      fixture: { name: 'dummy', path: fixturePath },
      warmOpens: 0,
      outDir,
      tag: 'dummy-base-r0',
      pass: 'timing',
      arm: 'quiet',
      instructions: true,
    });
    assert.equal(events.launchedPersistent, false);
    assert.deepEqual(events.cdpUrls, ['http://127.0.0.1:19876']);
    assert.deepEqual(events.uploads, [{ files: [fixturePath], objectId: 'input-obj-1' }]);
    assert.deepEqual(events.released, ['input-obj-1'], 'the input handle is released after the upload');
    assert.ok(events.waited.some(([selector, state]) => selector === '#file-input-open' && state === 'attached'), 'the upload waits for the input like Playwright does');
    assert.equal(events.detached, true);
    assert.equal(events.contextClosed, true);
    assert.equal(events.browserClosed, true);
    assert.equal(sample.lanes['browser-cold'].ok, true);
    assert.equal(sample.meta.cdpUrl, 'http://127.0.0.1:19876');
    assert.deepEqual(sample.meta.chromeArgs, ['--enable-unsafe-webgpu', '--disable-gpu-vsync']);
    // Unknown, never a measured 0: the attached Chrome runs outside this job.
    assert.equal(sample.meta.browserOutside.cpuMs, null);
    assert.equal(sample.meta.browserOutside.pressureUs, null);
    assert.match(sample.meta.browserOutside.reason, /IFC_GPU_CDP_URL/);
    assert.match(sample.meta.instructionsUnavailable, /IFC_GPU_CDP_URL/, 'the counter wraps a local Chrome only');
    assert.equal(sample.meta.vramMiB, null);
  } finally {
    if (prevCdp === undefined) delete process.env.IFC_GPU_CDP_URL; else process.env.IFC_GPU_CDP_URL = prevCdp;
    if (prevArgs === undefined) delete process.env.IFC_GPU_CHROME_ARGS; else process.env.IFC_GPU_CHROME_ARGS = prevArgs;
    if (prevWsl === undefined) delete process.env.WSL_DISTRO_NAME; else process.env.WSL_DISTRO_NAME = prevWsl;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('load-scoreboard-ifcx accepts IFC_GPU_CDP_URL without DISPLAY, skips the memory pass, and refuses the boot lane (#13035)', async () => {
  const { spawn, spawnSync } = await import('node:child_process');
  const { createServer } = await import('node:http');
  const { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const script = fileURLToPath(new URL('./load-scoreboard-ifcx.mjs', import.meta.url));
  const scoreboard = fileURLToPath(new URL('./load-scoreboard.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'ifcx-cdp-cli-'));
  const dist = join(dir, 'dist');
  const dummyIfcx = join(dir, 'dummy.ifcx');
  const planPath = join(dir, 'plan.json');
  const bootPlanPath = join(dir, 'boot-plan.json');
  mkdirSync(dist);
  writeFileSync(join(dist, 'index.html'), '<html></html>');
  writeFileSync(dummyIfcx, '{}');
  writeFileSync(planPath, JSON.stringify({
    name: 'ifcx-cdp-test',
    lanes: ['browser-cold'],
    rounds: 1,
    seed: 1,
    fixtures: [{ name: 'dummy', path: dummyIfcx, set: 'tuning' }],
  }));
  writeFileSync(bootPlanPath, JSON.stringify({
    name: 'boot-cdp-test', lanes: ['boot'], rounds: 1, seed: 1,
    sides: { base: { label: 'A', dist }, branch: { label: 'B', dist } },
    fixtures: [{ name: 'dummy', path: dummyIfcx }],
  }));
  // A CDP endpoint that refuses: each sample's connectOverCDP fails fast, so a contact is counted and the sample fails.
  let cdpRequests = 0;
  const srv = createServer((_req, res) => { cdpRequests++; res.writeHead(404, { Connection: 'close' }).end(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const cdpUrl = `http://127.0.0.1:${srv.address().port}`;
  const runAsync = (args, env) => new Promise((resolveRun, rejectRun) => {
    const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', rejectRun);
    child.on('close', (status) => resolveRun({ status, stdout, stderr }));
  });
  try {
    const baseEnv = { ...process.env, LOAD_SCOREBOARD_QUIET_WAIT_MS: '0' };
    delete baseEnv.DISPLAY;
    delete baseEnv.IFC_GPU_CDP_URL;
    const noDisplay = spawnSync(process.execPath, [script, 'run', '--out', join(dir, 'out-no-cdp'),
      '--base-dist', dist, '--branch-dist', dist, '--aa', '--plan', planPath], { encoding: 'utf8', env: baseEnv });
    assert.equal(noDisplay.status, 1);
    assert.match(noDisplay.stderr, /set DISPLAY to a private Xvfb/);

    const withCdp = await runAsync([script, 'run', '--out', join(dir, 'out-with-cdp'),
      '--base-dist', dist, '--branch-dist', dist, '--aa', '--plan', planPath], { ...baseEnv, IFC_GPU_CDP_URL: cdpUrl });
    assert.doesNotMatch(withCdp.stderr, /set DISPLAY to a private Xvfb/);
    assert.equal(withCdp.status, 0);
    assert.ok(cdpRequests > 0, 'each sample tried the CDP endpoint');
    const traces = readdirSync(join(dir, 'out-with-cdp', 'traces'));
    assert.ok(traces.some((f) => f.endsWith('.console.log')), 'the timed samples ran');
    assert.deepEqual(traces.filter((f) => f.includes('-mem')), [], 'no Linux PSS memory pass over CDP');
    // The settled host record keeps the attached browser's CPU unknown instead of subtracting 0 from foreign CPU.
    const rows = readFileSync(join(dir, 'out-with-cdp', 'samples.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(rows.length > 0);
    for (const row of rows) assert.equal(row.host.foreignCpuMs, null);

    const boot = await runAsync([scoreboard, 'run', '--plan', bootPlanPath, '--out', join(dir, 'out-boot')], { ...baseEnv, IFC_GPU_CDP_URL: cdpUrl });
    assert.equal(boot.status, 1);
    assert.match(boot.stderr, /boot lane launches a local Chrome/);
  } finally {
    srv.closeAllConnections?.();
    await new Promise((r) => srv.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ifcx-commit-cost requires private Xvfb DISPLAY or IFC_GPU_CDP_URL on Linux (#13035)', { skip: process.platform !== 'linux' }, async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const script = fileURLToPath(new URL('./ifcx-commit-cost.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'ifcx-commit-display-'));
  const dist = join(dir, 'dist');
  mkdirSync(dist);
  writeFileSync(join(dist, 'index.html'), '<html></html>');
  try {
    const envNoDisplay = { ...process.env };
    delete envNoDisplay.DISPLAY;
    delete envNoDisplay.IFC_GPU_CDP_URL;
    const r1 = spawnSync(process.execPath, [script, '--dist', dist], { encoding: 'utf8', env: envNoDisplay });
    assert.equal(r1.status, 1);
    assert.match(r1.stderr, /Linux run needs a private Xvfb DISPLAY.*IFC_GPU_CDP_URL/);

    for (const display of [':0', ':1']) {
      const r = spawnSync(process.execPath, [script, '--dist', dist], { encoding: 'utf8', env: { ...envNoDisplay, DISPLAY: display } });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /Linux run needs a private Xvfb DISPLAY.*IFC_GPU_CDP_URL/, `the desktop display ${display} is refused`);
    }

    // With a CDP endpoint the guard passes; an unknown fixture then stops the run before any browser or server starts.
    const cdp = spawnSync(process.execPath, [script, '--dist', dist, '--fixtures', 'not-a-fixture'],
      { encoding: 'utf8', env: { ...envNoDisplay, IFC_GPU_CDP_URL: 'http://127.0.0.1:9' } });
    assert.equal(cdp.status, 1);
    assert.doesNotMatch(cdp.stderr, /private Xvfb DISPLAY/);
    assert.match(cdp.stderr, /not-a-fixture is not in ifcx-load-plan\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
