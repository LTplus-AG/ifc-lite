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


// A /proc/self/mountinfo text from [id, parent id, mount point, fstype, super options] entries; ROOT is the namespace `/`.
const ROOT = ['1', '0', '/', 'ext4'];
// Whitespace in a mount point is written octal-escaped (\\040), as the kernel does, so a TMPDIR with a space still parses.
const mountinfo = (...entries) => entries.map(([id, parent, at, type, opts = 'rw']) =>
  `${id} ${parent} 0:${id} / ${at.replace(/[ \t\n]/g, (c) => `\\${c.charCodeAt(0).toString(8).padStart(3, '0')}`)} rw - ${type} src ${opts}`).join('\n');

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

test('an A/A reference floors only runs of its own launch mode, refused before the run writes anything (#13035)', async () => {
  const { spawnSync } = await import('node:child_process');
  const { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const script = fileURLToPath(new URL('./load-scoreboard.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'ifcx-ref-mode-'));
  const env = { ...process.env };
  delete env.DISPLAY;
  delete env.IFC_GPU_CDP_URL;
  delete env.WSL_DISTRO_NAME; // no Windows temp dir: a CDP run here reads its fixtures where they are
  try {
    const dist = join(dir, 'dist'), planPath = join(dir, 'plan.json'), fixturePath = join(dir, 'model.ifcx');
    mkdirSync(dist);
    writeFileSync(join(dist, 'index.html'), '');
    writeFileSync(fixturePath, '{}');
    writeFileSync(planPath, JSON.stringify({ name: 'ref-mode', lanes: ['browser-cold'], rounds: 1, seed: 1,
      sides: { base: { label: 'A', dist }, branch: { label: 'B', dist } }, fixtures: [{ name: 'model', path: fixturePath }] }));
    const writeRef = (path, host) => writeFileSync(path, JSON.stringify({ kind: 'aa', host: { timedEvidence: true, ...host }, floors: {} }));
    let runs = 0;
    const compare = (reference, extraEnv) => {
      const out = join(dir, `cmp-${++runs}`);
      const result = spawnSync(process.execPath, [script, 'run', '--plan', planPath, '--out', out, '--aa-reference', reference],
        { encoding: 'utf8', env: { ...env, ...extraEnv } });
      assert.equal(existsSync(join(out, 'host.json')) || existsSync(join(out, 'plan.json')), false, 'refused before the run writes anything');
      return result;
    };

    const cdpRef = join(dir, 'aa-cdp.json');
    writeRef(cdpRef, { launchMode: 'cdp', fixtureRead: 'direct', segments: [{ launchMode: 'cdp', fixtureRead: 'direct' }] });
    const local = compare(cdpRef, {});
    assert.equal(local.status, 1);
    assert.match(local.stderr, /measured with launch mode cdp, this run is local/);

    // A reference from before launch modes were recorded was a local launch.
    const legacyRef = join(dir, 'aa-legacy.json');
    writeRef(legacyRef, {});
    const overCdp = compare(legacyRef, { IFC_GPU_CDP_URL: 'http://127.0.0.1:9' });
    assert.equal(overCdp.status, 1);
    assert.match(overCdp.stderr, /measured with launch mode local, this run is cdp/);

    // A CDP A/A whose fixtures were staged in Windows' temp dir is no floor for a CDP run reading them through 9P.
    const stagedRef = join(dir, 'aa-cdp-staged.json');
    writeRef(stagedRef, { launchMode: 'cdp', fixturesStaged: true, segments: [{ launchMode: 'cdp', fixturesStaged: true }] });
    const unstaged = compare(stagedRef, { IFC_GPU_CDP_URL: 'http://127.0.0.1:9' });
    assert.equal(unstaged.status, 1);
    assert.match(unstaged.stderr, /measured with launch mode cdp\+staged, this run is cdp \(/);

    // The IFCX wrapper refuses it before its plan lands, so the out dir stays usable for a run with the right reference.
    const wrapper = fileURLToPath(new URL('./load-scoreboard-ifcx.mjs', import.meta.url));
    const ifcxOut = join(dir, 'ifcx-out');
    const viaWrapper = spawnSync(process.execPath, [wrapper, 'run', '--out', ifcxOut, '--base-dist', dist, '--branch-dist', dist,
      '--aa-reference', cdpRef], { encoding: 'utf8', env });
    assert.equal(viaWrapper.status, 2);
    assert.match(viaWrapper.stderr, /measured with launch mode cdp, this run is local/);
    assert.equal(existsSync(join(ifcxOut, 'ifcx-plan.json')), false, 'no plan landed');

    // A run whose own read is mixed (one fixture on a Windows drive, one in WSL) or unknown (no drive mount, e.g. CI)
    // could never be resumed or compared: the wrapper refuses it before its plan lands, new or resumed.
    const { symlinkSync } = await import('node:fs');
    const inWsl = join(dir, 'in-wsl.ifcx'), onDrive = join(dir, 'on-drive.ifcx');
    writeFileSync(inWsl, '{}');
    if (existsSync('/mnt/c/Windows/win.ini')) symlinkSync('/mnt/c/Windows/win.ini', onDrive); else writeFileSync(onDrive, '{}');
    // Mixed where C: holds win.ini, unknown where no drive is mounted (CI); any other host cannot be split this way.
    const { unstagedRead, windowsDriveMounts } = await import('./load-scoreboard-launch.mjs');
    const splittable = ['mixed', 'unknown'].includes(unstagedRead([inWsl, onDrive], windowsDriveMounts()));
    if (!splittable) console.log('# skipped the mixed-read wrapper case: this host cannot split a plan across a drive and WSL');
    const splitPlan = join(dir, 'split-plan.json');
    writeFileSync(splitPlan, JSON.stringify({ name: 'split', lanes: ['browser-cold'], rounds: 1, seed: 1,
      fixtures: [{ name: 'wsl', path: inWsl }, { name: 'drive', path: onDrive }] }));
    const inPlace = { ...env, IFC_GPU_CDP_URL: 'http://127.0.0.1:9', WSL_DISTRO_NAME: 'Ubuntu', IFC_GPU_CDP_STAGE: '0' };
    const splitOut = join(dir, 'ifcx-split');
    if (splittable) {
      const split = spawnSync(process.execPath, [wrapper, 'run', '--aa', '--out', splitOut, '--plan', splitPlan, '--base-dist', dist, '--branch-dist', dist],
        { encoding: 'utf8', env: inPlace });
      assert.equal(split.status, 2);
      assert.match(split.stderr, /this run's fixture read is (mixed|unknown)/);
      assert.equal(existsSync(join(splitOut, 'ifcx-plan.json')), false, 'no plan landed');
      const resumedOut = join(dir, 'ifcx-split-resumed');
      mkdirSync(resumedOut);
      writeFileSync(join(resumedOut, 'ifcx-plan.json'), JSON.stringify({ fixtures: [{ name: 'wsl', path: inWsl }, { name: 'drive', path: onDrive }] }));
      const resumed = spawnSync(process.execPath, [wrapper, 'run', '--out', resumedOut, '--resume'], { encoding: 'utf8', env: inPlace });
      assert.equal(resumed.status, 2);
      assert.match(resumed.stderr, /this run's fixture read is (mixed|unknown)/);
      assert.equal(existsSync(join(resumedOut, 'samples.jsonl')), false, 'no child ran');
    }

    // An IFC_SCOREBOARD_STAGE_DIR inherited from an earlier shell is not the wrapper's: it resolves its own launch.
    const inherited = spawnSync(process.execPath, [wrapper, 'run', '--out', join(dir, 'ifcx-out-2'), '--base-dist', dist, '--branch-dist', dist,
      '--aa-reference', stagedRef], { encoding: 'utf8', env: { ...env, IFC_GPU_CDP_URL: 'http://127.0.0.1:9', IFC_SCOREBOARD_STAGE_DIR: '/nonexistent/stale-stage' } });
    assert.equal(inherited.status, 2);
    assert.doesNotMatch(inherited.stderr, /names a missing dir/);
    assert.match(inherited.stderr, /measured with launch mode cdp\+staged, this run is cdp \(/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * A browserSample rig with a fake Playwright Chrome reached over CDP (IFC_GPU_CDP_URL set for the sample's duration).
 * `hang` makes the file upload, the failure screenshot, the GPU-health read, the CDP detach and both closes never
 * answer, as a stalled remote Chrome would.
 * `hangGpu` makes only the GPU-health read never answer, after a clean cold open; `hangArm` the open's clock arm;
 * `hangPaint` the first-paint arm's rAF read; the other `hang*` options the read they name.
 * `cdp: false` runs the local launch instead (a fresh persistent profile), with IFC_GPU_CDP_URL unset.
 * `events.sequence` logs the arm, every input wait and every CDP send in order.
 */
async function cdpSampleRig({ hang = false, hangGpu = false, hangArm = false, hangAdapter = false, hangCounters = false, hangLongTasks = false, hangUiQuiet = false, hangShell = false, hangPaint = false, hangReadback = false, hangMark = false, cdp = true } = {}) {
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

  const saved = Object.fromEntries(['IFC_GPU_CDP_URL', 'IFC_GPU_CHROME_ARGS', 'WSL_DISTRO_NAME'].map((k) => [k, process.env[k]]));
  process.env.IFC_GPU_CDP_URL = 'http://127.0.0.1:19876';
  process.env.IFC_GPU_CHROME_ARGS = '--enable-unsafe-webgpu --disable-gpu-vsync';
  delete process.env.WSL_DISTRO_NAME;
  if (!cdp) delete process.env.IFC_GPU_CDP_URL;
  // `release` answers every held read and every later one (undefined), so a pending sample can end.
  const held = [];
  let released = false;
  const never = () => (released ? Promise.resolve(undefined) : new Promise((done) => held.push(done)));

  const events = { gpuReads: 0, cdpUrls: [], launchedPersistent: false, launchOptions: null, uploads: [], localPicks: [], released: [], waited: [], sequence: [], quietCaps: [], contextClosed: false, browserClosed: false, detached: false };
  const fakePage = {
    on: () => {},
    goto: async () => {},
    screenshot: async () => { if (hang) return never(); },
    locator: (selector) => ({ waitFor: async (opts) => { events.waited.push([selector, opts?.state]); events.sequence.push(`wait ${selector}`); },
      setInputFiles: async (files) => { events.localPicks.push(files); } }),
    waitForFunction: async (fn) => {
      if (fn.name === 'interactiveProbeIfcx') {
        return {
          jsonValue: async () => (hangReadback ? never() : {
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
      if (fn.name === 'readBootSignal') return { kind: 'absent' };
      if (fn.name === 'shellState') return hangShell ? never() : { now: 10, lastLongTaskEnd: 0, longTaskMs: 0, longTasks: 0, rendererReady: true, countersOff: true };
      if (fn.name === 'watchQuietInPage') { events.quietCaps.push(arg.timeoutMs); return { armAbs: 20, timedOut: false, lateTicks: 0 }; }
      if (fn.name === 'armLoadClock') { if (hangArm) return never(); events.sequence.push('arm'); return 100; }
      if (fn.name === 'readBenchLongTasks') return hangLongTasks ? never() : [];
      const src = String(fn);
      if (hangPaint && src.includes('requestAnimationFrame')) return never();
      if (hangMark && src.includes('scoreboard:input')) return never();
      if (src.includes('__benchSettle')) return undefined;
      if (src.includes('__benchFrameTimes')) return hangCounters ? never() : { frames: [115], gl: { draws: 0, times: [] } };
      if (src.includes('__benchLongTasks')) return hangUiQuiet ? never() : { now: 1000, tasks: [] };
      if (src.includes('geometryResult')) return [{ name: 'm', identity: 'elements=1 hashed=0 bytes-hashed=1 unhashed=0 conflicts=0 sig=0000000100000001', elements: { 1: 'd1' }, unhashedIds: [], hashed: 0, dataHashed: 1, unhashed: 0, conflicts: 0, flat: { meshes: 1, triangles: 1, instancedElements: 0, signature: '1' }, entities: 1 }];
      if (src.includes('__ifc_lite_render_stats__')) return hangAdapter ? never() : { vendor: 'nvidia', architecture: 'blackwell' };
      if (arg === '__IFC_LITE_LOAD_TRACE__' && ++events.gpuReads && (hang || hangGpu)) return never();
      if (arg === '__IFC_LITE_LOAD_TRACE__') return { 'gpu.devices': 1, 'gpu.deviceLost': 0, 'gpu.deviceReplacements': 0, 'gpu.uncapturedErrors': 0 };
      return null;
    },
  };
  const fakeCdp = {
    send: async (method, params) => {
      events.sequence.push(`cdp ${method}`);
      if (method === 'Runtime.evaluate') return { result: { objectId: 'input-obj-1' } };
      if (method === 'DOM.setFileInputFiles') { if (hang) return never(); events.uploads.push(params); }
      if (method === 'Runtime.releaseObject') { if (hang) return never(); events.released.push(params.objectId); }
      return {};
    },
    detach: async () => { if (hang) return never(); events.detached = true; },
  };
  const fakeContext = {
    addInitScript: async () => {},
    pages: () => [],
    newPage: async () => fakePage,
    newCDPSession: async () => fakeCdp,
    browser: () => ({ version: () => 'Chrome/local' }),
    close: async () => { if (hang) return never(); events.contextClosed = true; },
  };
  const fakeChromium = {
    launchPersistentContext: async (profileDir, options) => {
      events.launchedPersistent = true;
      if (cdp) throw new Error('unexpected launchPersistentContext in CDP mode');
      events.launchOptions = { profileDir, ...options };
      return fakeContext;
    },
    connectOverCDP: async (url) => {
      events.cdpUrls.push(url);
      return {
        version: () => 'Chrome/153.0.0.0',
        newContext: async () => fakeContext,
        close: async () => { if (hang) return never(); events.browserClosed = true; },
      };
    },
  };
  const sampleArgs = { chromium: fakeChromium, executablePath: null, baseUrl: 'http://127.0.0.1:4173', setRoot: () => {},
    side: { label: 'main-A', dist }, fixture: { name: 'dummy', path: fixturePath }, warmOpens: 0, outDir, tag: 'dummy-base-r0',
    pass: 'timing', arm: 'quiet' };
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    rmSync(dir, { recursive: true, force: true });
  };
  return { events, dir, fixturePath, sampleArgs, restore, release: () => { released = true; held.splice(0).forEach((done) => done(undefined)); } };
}

test('browserSample uses connectOverCDP and DOM.setFileInputFiles when IFC_GPU_CDP_URL is set (#13035)', async () => {
  const { events, fixturePath, sampleArgs, restore } = await cdpSampleRig();
  try {
    const sample = await browserSample({ ...sampleArgs, instructions: true });
    assert.equal(events.launchedPersistent, false);
    assert.deepEqual(events.cdpUrls, ['http://127.0.0.1:19876']);
    assert.deepEqual(events.uploads, [{ files: [fixturePath], objectId: 'input-obj-1' }]);
    assert.deepEqual(events.released, ['input-obj-1'], 'the input handle is released after the upload');
    // openViewerPage already waited for the input once at boot; the upload must wait again right before it resolves it.
    const lookup = events.sequence.indexOf('cdp Runtime.evaluate');
    assert.deepEqual(events.sequence.slice(lookup - 2, lookup + 1), ['arm', 'wait #file-input-open', 'cdp Runtime.evaluate']);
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
    restore();
  }
});

test('a resume checks the recorded rows, and a standalone report refuses floors of another launch (#13035)', async () => {
  const { spawnSync } = await import('node:child_process');
  const { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const scoreboard = fileURLToPath(new URL('./load-scoreboard.mjs', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'ifcx-rows-launch-'));
  const env = { ...process.env, LOAD_SCOREBOARD_QUIET_WAIT_MS: '0' };
  delete env.DISPLAY;
  delete env.IFC_GPU_CDP_URL;
  delete env.WSL_DISTRO_NAME;
  try {
    const dist = join(dir, 'dist'), planPath = join(dir, 'plan.json'), fixturePath = join(dir, 'model.ifcx');
    mkdirSync(dist);
    writeFileSync(join(dist, 'index.html'), '');
    writeFileSync(fixturePath, '{}');
    writeFileSync(planPath, JSON.stringify({ name: 'rows-launch', lanes: ['browser-cold'], rounds: 1, seed: 1,
      sides: { base: { label: 'A', dist }, branch: { label: 'B', dist } }, fixtures: [{ name: 'model', path: fixturePath }] }));
    const browserRow = (extra) => JSON.stringify({ fixture: 'model', lane: 'browser-cold', side: 'base', round: 1, ok: true, interactiveMs: 100, ...extra }) + '\n';

    // Samples from a local launch but no host.json (lost, or from before it was written): a CDP resume is refused.
    const localOut = join(dir, 'local-out');
    mkdirSync(localOut);
    writeFileSync(join(localOut, 'samples.jsonl'), browserRow({}));
    const resumed = spawnSync(process.execPath, [scoreboard, 'run', '--plan', planPath, '--out', localOut, '--resume'],
      { encoding: 'utf8', env: { ...env, IFC_GPU_CDP_URL: 'http://127.0.0.1:9' } });
    assert.equal(resumed.status, 1);
    assert.match(resumed.stderr, /--resume would mix launch modes: an earlier segment or row ran local, this one is cdp/);
    assert.equal(existsSync(join(localOut, 'plan.json')), false, 'refused before plan.json and order.json are rewritten');

    // A staged CDP run re-reported against a local A/A: its floors would hide a real slowdown, so they are refused.
    const cdpOut = join(dir, 'cdp-out');
    mkdirSync(cdpOut);
    writeFileSync(join(cdpOut, 'samples.jsonl'), browserRow({ launchMode: 'cdp', fixturesStaged: true }));
    const localAa = join(dir, 'aa-local.json');
    writeFileSync(localAa, JSON.stringify({ kind: 'aa', host: { launchMode: 'local', timedEvidence: true }, floors: { model: { 'browser-cold': { interactiveMs: 0.9187 } } } }));
    const reported = spawnSync(process.execPath, [scoreboard, 'report', '--plan', planPath, '--out', cdpOut, '--aa-reference', localAa], { encoding: 'utf8', env });
    assert.equal(reported.status, 1);
    assert.match(reported.stderr, /measured with launch mode local, this run is cdp\+staged/);

    // With no reference at all, an A/A report's own floors still need one launch: mixed rows publish nothing.
    const mixedOut = join(dir, 'mixed-out');
    mkdirSync(mixedOut);
    writeFileSync(join(mixedOut, 'samples.jsonl'), browserRow({}) + browserRow({ side: 'branch', launchMode: 'cdp', fixtureRead: 'direct' }));
    const mixed = spawnSync(process.execPath, [scoreboard, 'report', '--plan', planPath, '--out', mixedOut], { encoding: 'utf8', env });
    assert.equal(mixed.status, 1);
    assert.match(mixed.stderr, /the rows mix launch modes \(local, cdp\)/);
    assert.equal(existsSync(join(mixedOut, 'report.json')), false, 'no floors published');

    // Rows of one launch that host.json says ran another: not one run.
    const hostOut = join(dir, 'host-out');
    mkdirSync(hostOut);
    writeFileSync(join(hostOut, 'samples.jsonl'), browserRow({}));
    writeFileSync(join(hostOut, 'host.json'), JSON.stringify({ launchMode: 'cdp', fixtureRead: 'direct', segments: [{ launchMode: 'cdp', fixtureRead: 'direct' }] }));
    const hostMismatch = spawnSync(process.execPath, [scoreboard, 'report', '--plan', planPath, '--out', hostOut], { encoding: 'utf8', env });
    assert.equal(hostMismatch.status, 1);
    assert.match(hostMismatch.stderr, /the rows ran launch mode local, but host\.json records cdp/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Playwright's CDPSession.send has no timeout: a stalled remote Chrome must fail the sample, not hang it.
test('a CDP sample whose upload, failure diagnostics, detach and closes never answer fails within its bound (#13035)', async () => {
  const { sampleArgs, restore } = await cdpSampleRig({ hang: true });
  let timer;
  try {
    // Unbounded, the sample would never return: fail as an assertion at 5 s rather than hang the runner.
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new assert.AssertionError({ message: 'the CDP sample did not return within 5 s' })), 5000); });
    const sample = await Promise.race([browserSample({ ...sampleArgs, cdpTimeoutMs: 100 }), deadline]);
    assert.equal(sample.lanes['browser-cold'].ok, false);
    assert.match(sample.lanes['browser-cold'].error, /CDP DOM\.setFileInputFiles did not answer within 100 ms/);
  } finally {
    clearTimeout(timer);
    restore();
  }
});

test('a CDP sample whose open reads never answer fails within its bound (#13035)', async () => {
  const { sampleArgs, restore } = await cdpSampleRig({ hangArm: true });
  let timer;
  try {
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new assert.AssertionError({ message: 'the CDP sample did not return within 5 s' })), 5000); });
    const sample = await Promise.race([browserSample({ ...sampleArgs, cdpTimeoutMs: 100 }), deadline]);
    assert.equal(sample.lanes['browser-cold'].ok, false);
    assert.match(sample.lanes['browser-cold'].error, /CDP page evaluate did not answer within 100 ms/);
  } finally {
    clearTimeout(timer);
    restore();
  }
});

test('a CDP sample whose GPU-health read never answers after a clean open fails within its bound (#13035)', async () => {
  const { events, sampleArgs, restore } = await cdpSampleRig({ hangGpu: true });
  let timer;
  try {
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new assert.AssertionError({ message: 'the CDP sample did not return within 5 s' })), 5000); });
    const sample = await Promise.race([browserSample({ ...sampleArgs, cdpTimeoutMs: 100 }), deadline]);
    assert.match(String(sample.meta.gpuHealthCold?.error), /CDP GPU health did not answer within 100 ms/);
    assert.equal(events.gpuReads, 1, 'the failed cold read is reused, not waited on a second time');
    assert.equal(sample.meta.gpuHealth, sample.meta.gpuHealthCold);
  } finally {
    clearTimeout(timer);
    restore();
  }
});

test('a CDP sample whose post-open counter, long-task or UI-quiet read never answers fails within its bound (#13035)', async () => {
  for (const [hangAt, error] of [['hangCounters', /CDP page evaluate did not answer within 100 ms/], ['hangLongTasks', /CDP page evaluate did not answer within 100 ms/],
    ['hangUiQuiet', /CDP UI-quiet wait did not answer within 200 ms/], ['hangShell', /CDP shell-quiet wait did not answer within 200 ms/],
    ['hangReadback', /CDP readiness readback did not answer within 100 ms/]]) {
    const { sampleArgs, restore } = await cdpSampleRig({ [hangAt]: true });
    let timer;
    try {
      const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new assert.AssertionError({ message: `${hangAt}: the CDP sample did not return within 5 s` })), 5000); });
      const sample = await Promise.race([browserSample({ ...sampleArgs, cdpTimeoutMs: 100, uiQuietCapMs: 100, shellQuietCapMs: 100 }), deadline]);
      assert.equal(sample.lanes['browser-cold'].ok, false, hangAt);
      assert.match(sample.lanes['browser-cold'].error, error);
    } finally {
      clearTimeout(timer);
      restore();
    }
  }
});

test('a CDP sample on the boot-settled arm whose shell-quiet read never answers fails within its bound (#13035)', async () => {
  const { sampleArgs, restore } = await cdpSampleRig({ hangShell: true });
  let timer;
  try {
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new assert.AssertionError({ message: 'the CDP sample did not return within 5 s' })), 5000); });
    const sample = await Promise.race([browserSample({ ...sampleArgs, arm: 'boot-settled', side: { ...sampleArgs.side, bootSignal: false },
      cdpTimeoutMs: 100, shellQuietCapMs: 100, bootSettleCapMs: 100 }), deadline]);
    assert.match(JSON.stringify(sample.lanes), /CDP boot-settled arm did not answer within 300 ms/);
  } finally {
    clearTimeout(timer);
    restore();
  }
});

test('a CDP sample on the first-paint arm whose rAF read never answers fails within its bound (#13035)', async () => {
  const { sampleArgs, restore } = await cdpSampleRig({ hangPaint: true });
  let timer;
  try {
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new assert.AssertionError({ message: 'the CDP sample did not return within 5 s' })), 5000); });
    const sample = await Promise.race([browserSample({ ...sampleArgs, arm: 'first-paint', cdpTimeoutMs: 100 }), deadline]);
    assert.match(JSON.stringify(sample.lanes), /CDP first-paint arm did not answer within 100 ms/);
  } finally {
    clearTimeout(timer);
    restore();
  }
});

// ifcx-commit-cost.mjs waits through this helper: over CDP a hung shell read rejects, locally the wait is left alone.
test('boundedShellQuiet ends a hung wait over CDP at its cap plus the CDP bound, and only over CDP (#13035)', async () => {
  const { boundedShellQuiet } = await import('./load-scoreboard-browser.mjs'); // added here: a static import would not load on main
  const hung = { evaluate: () => new Promise(() => {}) };
  const outcome = (wait) => Promise.race([wait.then(() => 'answered', (error) => error.message),
    new Promise((done) => setTimeout(() => done('still waiting'), 300))]);
  assert.match(await outcome(boundedShellQuiet(hung, { cdp: true, capMs: 50, cdpTimeoutMs: 50 })), /CDP shell-quiet wait did not answer within 100 ms/);
  assert.equal(await outcome(boundedShellQuiet(hung, { cdp: false, capMs: 50, cdpTimeoutMs: 50 })), 'still waiting');
});

test('a local sample leaves the first-paint and boot-settled arms unbounded, and the boot-settled arm keeps its shell cap (#13035)', async () => {
  const { existsSync } = await import('node:fs');
  const still = (sample) => Promise.race([sample.then(() => 'returned', () => 'rejected'), new Promise((done) => setTimeout(() => done('still waiting'), 300))]);
  for (const [hangAt, arm] of [['hangPaint', 'first-paint'], ['hangShell', 'boot-settled']]) {
    const { events, sampleArgs, restore, release } = await cdpSampleRig({ [hangAt]: true, cdp: false });
    try {
      const sample = browserSample({ ...sampleArgs, arm, side: { ...sampleArgs.side, bootSignal: false }, cdpTimeoutMs: 50,
        shellQuietCapMs: 50, bootSettleCapMs: 50 });
      assert.equal(await still(sample), 'still waiting', arm);
      release(); // let the held read answer, so the sample ends and removes its profile dir
      await sample;
      assert.equal(existsSync(events.launchOptions.profileDir), false, `${arm}: the local profile dir is removed`);
    } finally {
      restore();
    }
  }
  const { events, sampleArgs, restore } = await cdpSampleRig({ cdp: false });
  try {
    await browserSample({ ...sampleArgs, arm: 'boot-settled', side: { ...sampleArgs.side, bootSignal: false }, shellQuietCapMs: 1234 });
    assert.ok(events.quietCaps.length > 0 && events.quietCaps.every((cap) => cap === 1234), JSON.stringify(events.quietCaps));
  } finally {
    restore();
  }
});

test('a CDP sample whose trace-mark read never answers keeps its timing and records the CPU time as failed (#13035)', async () => {
  const { sampleArgs, restore } = await cdpSampleRig({ hangMark: true });
  let timer;
  try {
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new assert.AssertionError({ message: 'the CDP sample did not return within 5 s' })), 5000); });
    const sample = await Promise.race([browserSample({ ...sampleArgs, cpuTrace: true, cdpTimeoutMs: 100 }), deadline]);
    assert.match(JSON.stringify(sample.lanes['browser-cold']), /trace marks failed: CDP page evaluate did not answer within 100 ms/);
  } finally {
    clearTimeout(timer);
    restore();
  }
});

test('a CDP sample whose adapter read never answers fails within its bound (#13035)', async () => {
  const { sampleArgs, restore } = await cdpSampleRig({ hangAdapter: true });
  let timer;
  try {
    const deadline = new Promise((_, reject) => { timer = setTimeout(() => reject(new assert.AssertionError({ message: 'the CDP sample did not return within 5 s' })), 5000); });
    const sample = await Promise.race([browserSample({ ...sampleArgs, cdpTimeoutMs: 100 }), deadline]);
    assert.match(String(sample.meta.adapter?.error), /CDP adapter read did not answer within 100 ms/);
    assert.equal(sample.lanes['browser-cold'].ok, true, 'adapter metadata does not fail a clean open');
  } finally {
    clearTimeout(timer);
    restore();
  }
});

// Over CDP from WSL, Windows Chrome would read the fixture through \\wsl.localhost (9P) inside the timed open.
test('a CDP sample uploads a staged copy of the fixture and removes it afterwards (#13035)', async () => {
  const { mkdirSync, readdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { events, dir, fixturePath, sampleArgs, restore } = await cdpSampleRig();
  try {
    const stageRoot = join(dir, 'windows-temp');
    mkdirSync(stageRoot);
    const sample = await browserSample({ ...sampleArgs, cdpStageDir: stageRoot });
    assert.equal(sample.lanes['browser-cold'].ok, true);
    const [uploaded] = events.uploads[0].files;
    assert.notEqual(uploaded, fixturePath);
    assert.ok(uploaded.startsWith(`${stageRoot}/`), `the upload reads the staged copy, got ${uploaded}`);
    assert.ok(uploaded.endsWith('/model.ifcx'), 'the copy keeps the .ifcx name the IFCX rule selects on');
    assert.deepEqual(readdirSync(stageRoot), [], 'the staged copy is removed after the sample');
  } finally {
    restore();
  }
});

test('a scoreboard run resolves its launch once: no browser row is local, a CDP run stages in one dir and says so (#13035)', async () => {
  const { measuredFixturePaths, runLaunch, stageHandDown, visibleMount, windowsDriveMounts } = await import('./load-scoreboard-launch.mjs');
  const env = { IFC_GPU_CDP_URL: 'http://127.0.0.1:9' };
  let lookups = 0;
  const tempDir = () => { lookups++; return '/mnt/c/Temp'; };
  // A native-only run attaches no Chrome, so an exported IFC_GPU_CDP_URL neither tags it cdp nor blocks its resume.
  assert.deepEqual([runLaunch(false, env, tempDir).provenance.launchMode, lookups], ['local', 0]);
  const { windowsTempDir } = await import('./load-scoreboard-launch.mjs');
  const calls = [];
  const exec = (cmd) => { calls.push(cmd); return cmd === 'wslpath' ? '/tmp' : 'C:\\Temp\\'; };
  const wslCdp = { IFC_GPU_CDP_URL: 'http://127.0.0.1:9', WSL_DISTRO_NAME: 'Ubuntu' };
  assert.equal(windowsTempDir({ ...wslCdp, IFC_GPU_CDP_STAGE: '0' }, exec), null, 'IFC_GPU_CDP_STAGE=0 reads in place');
  assert.deepEqual(calls, [], 'opted out: Windows is not even asked for its temp dir');
  assert.equal(windowsTempDir(wslCdp, exec), '/tmp', 'without the opt-out the same lookup stages');
  const cdp = runLaunch(true, env, tempDir);
  assert.deepEqual([cdp.stageDir, cdp.provenance.launchMode, cdp.provenance.fixturesStaged, lookups], ['/mnt/c/Temp', 'cdp', true, 1]);
  const unstaged = runLaunch(true, env, () => null);
  assert.deepEqual([unstaged.stageDir, unstaged.provenance.fixturesStaged, unstaged.provenance.fixtureRead], [null, false, 'direct'], 'off WSL: read directly');
  // From WSL with no stage dir, the fixture paths decide: under a Windows drive mount Windows reads its own disk, else 9P.
  const { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const wsl = { ...env, WSL_DISTRO_NAME: 'Ubuntu' }, noStage = () => null;
  const linux = mkdtempSync(join(tmpdir(), 'ifcx-read-'));
  try {
    writeFileSync(join(linux, 'a.ifcx'), '{}');
    // The mount tree is injected, so any host runs this: drives at /mnt/c and /mnt/d, as WSL mounts them by default.
    const mountsOf = (...entries) => () => windowsDriveMounts(() => mountinfo(...entries));
    const driveMounts = mountsOf(ROOT, ['2', '1', '/mnt/c', '9p', 'rw,aname=drvfs;path=C:\\'], ['3', '1', '/mnt/d', 'drvfs']);
    const readOf = (paths, mounts = driveMounts) => runLaunch(true, wsl, noStage, paths, mounts).provenance.fixtureRead;
    assert.equal(readOf([join(linux, 'a.ifcx')]), '9p');
    assert.deepEqual([runLaunch(true, wsl, noStage, [], driveMounts).provenance.harness, runLaunch(true, env, noStage).provenance.harness], ['wsl', 'native'],
      'where the harness ran is recorded: from WSL the dist goes over the localhost relay');
    assert.equal(readOf(['/mnt/c/models/a.ifcx', '/mnt/d/b.ifcx']), 'direct');
    assert.equal(readOf([join(linux, 'a.ifcx'), '/mnt/c/models/a.ifcx']), 'mixed');
    assert.equal(readOf([]), 'unknown', 'no paths: nothing to classify');
    // A custom automount root (root=/ gives /c): the mount tree decides, not a fixed /mnt/ prefix.
    const rootSlash = mountsOf(ROOT, ['2', '1', '/c', 'drvfs']);
    assert.equal(readOf(['/c/model.ifcx'], rootSlash), 'direct');
    assert.equal(readOf(['/home/user/model.ifcx'], rootSlash), '9p');
    assert.equal(readOf(['/mnt/c/model.ifcx'], rootSlash), '9p', '/mnt/c is no drive mount under root=/');
    // A Linux mount nested under a drive owns its paths.
    for (const [at, type] of [['/mnt/c/linux', 'ext4'], ['/mnt/c/scratch', 'tmpfs']]) {
      const table = mountsOf(ROOT, ['2', '1', '/mnt/c', 'drvfs'], ['3', '2', at, type]);
      assert.equal(readOf([`${at}/model.ifcx`], table), '9p', `${type} nested under the drive`);
      assert.equal(readOf(['/mnt/c/models/model.ifcx'], table), 'direct', type);
      assert.equal(readOf([`${at}ish/model.ifcx`], table), 'direct', 'a sibling of the nested mount is still the drive');
    }
    // A drive mounted under a Linux mount is the drive again.
    assert.equal(readOf(['/data/win/model.ifcx'], mountsOf(ROOT, ['2', '1', '/data', 'ext4'], ['3', '2', '/data/win', 'drvfs'])), 'direct');
    // Stacked on the drive (same mount point, a child of it): the tmpfs on top owns the paths.
    assert.equal(readOf(['/mnt/c/model.ifcx'], mountsOf(ROOT, ['2', '1', '/mnt/c', 'drvfs'], ['3', '2', '/mnt/c', 'tmpfs'])), '9p');
    // Mounted over an ancestor of the drive (tmpfs on /mnt): /mnt/c is now on the tmpfs; a drive mounted on it after is visible.
    const overAncestor = mountsOf(ROOT, ['2', '1', '/mnt/c', 'drvfs'], ['3', '1', '/mnt', 'tmpfs'], ['4', '3', '/mnt/d', 'drvfs']);
    assert.equal(readOf(['/mnt/c/model.ifcx'], overAncestor), '9p');
    assert.equal(readOf(['/mnt/d/model.ifcx'], overAncestor), 'direct');
    // `mount --move` keeps a mount's old place in the table: an older tmpfs moved over /mnt, or onto /mnt/c itself,
    // is listed before the drive it hides. The tree (ids), not the order, decides.
    // Two mounts on one point under one parent: since Linux 4.11 propagation tucks a new mount under the old one instead,
    // so this is no table the kernel writes; which would hide the other is not in it, so unknown.
    assert.equal(readOf(['/mnt/c/model.ifcx'], mountsOf(ROOT, ['7', '1', '/mnt/c', 'tmpfs'], ['2', '1', '/mnt/c', 'drvfs'])), 'unknown');
    const movedOverMnt = mountsOf(ROOT, ['5', '1', '/mnt', 'tmpfs'], ['2', '1', '/mnt/c', 'drvfs'], ['4', '5', '/mnt/d', 'drvfs']);
    assert.equal(readOf(['/mnt/c/model.ifcx'], movedOverMnt), '9p');
    assert.equal(readOf(['/mnt/d/model.ifcx'], movedOverMnt), 'direct');
    assert.equal(readOf(['/mnt/c/model.ifcx'], mountsOf(ROOT, ['5', '2', '/mnt/c', 'tmpfs'], ['2', '1', '/mnt/c', 'drvfs'])), '9p');
    // WSL lists `/` after some of its own mounts (/mnt/wsl): its children stay where the tree puts them.
    const wslOrder = mountsOf(['82', '92', '/mnt/wsl', 'tmpfs'], ['92', '71', '/', 'ext4'], ['141', '92', '/mnt/c', '9p', 'rw,aname=drvfs']);
    assert.equal(readOf(['/mnt/wsl/model.ifcx'], wslOrder), '9p');
    assert.equal(readOf(['/mnt/c/model.ifcx'], wslOrder), 'direct');
    assert.equal(readOf(['/mnt/cdrom/x.ifcx']), '9p', 'a sibling of a drive mount is not on it');
    assert.equal(readOf(['/mnt/c/model.ifcx'], () => null), 'unknown', 'no mount tree: the read kind is unknown');
    const mountTable = mountinfo(ROOT, ['2', '1', '/c', '9p', 'rw,noatime,aname=drvfs;path=C:\\;uid=1000'], ['3', '1', '/my\\040drive', 'drvfs'],
      ['4', '1', '/y', '9p', 'rw,aname=other']);
    assert.deepEqual(windowsDriveMounts(() => mountTable).filter((mount) => mount.drive).map((mount) => mount.at), ['/c', '/my drive']);
    assert.deepEqual(windowsDriveMounts(() => mountTable).filter((mount) => !mount.drive).map((mount) => mount.at), ['/', '/y']);
    assert.equal(windowsDriveMounts(() => mountinfo(ROOT, ['2', '1', '/mnt/c', 'virtiofs'])), null, 'no drvfs mount found: unknown, not all 9P');
    assert.equal(windowsDriveMounts(() => mountinfo(ROOT, ['2', '9', '/', 'ext4'], ['3', '1', '/mnt/c', 'drvfs'])), null, 'two namespace roots');
    assert.equal(windowsDriveMounts(() => 'rootfs / ext4 rw 0 0\nC: /mnt/c drvfs rw 0 0'), null, 'a /proc/mounts text is no mountinfo');
    assert.equal(windowsDriveMounts(() => `${mountinfo(ROOT, ['2', '1', '/mnt/c', 'drvfs'])}\ngarbled line`), null, 'one unparsable line: unknown');
    assert.equal(windowsDriveMounts(() => { throw new Error('no /proc'); }), null);
    // A mount stacked or moved onto `/` is not where absolute paths resolve: the kernel starts at the process root and
    // never climbs into it, so C: under the root is still read directly, and Linux /tmp is not a drive.
    const driveC = ['2', '1', '/mnt/c', 'drvfs'];
    assert.equal(visibleMount('/mnt/c/a.ifcx', windowsDriveMounts(() => mountinfo(ROOT, driveC, ['5', '1', '/', 'tmpfs']))).drive, true);
    assert.equal(visibleMount('/tmp/a.ifcx', windowsDriveMounts(() => mountinfo(ROOT, driveC, ['5', '1', '/', 'drvfs']))).drive, false);
    // A drive under the mount stacked on `/` is not reached either: the root's own /mnt/c (a tmpfs) is.
    const underStacked = windowsDriveMounts(() => mountinfo(ROOT, ['2', '1', '/mnt/c', 'tmpfs'], ['5', '1', '/', 'tmpfs'], ['6', '5', '/mnt/c', 'drvfs']));
    assert.equal(visibleMount('/mnt/c/a.ifcx', underStacked).id, '2');
    // Malformed records are unknown, not guessed: a truncated `- tmpfs` record, non-numeric ids, a bad device, no
    // separator, a repeated id, or an orphan (its parent is not in the table, so the walk cannot place it).
    const good = mountinfo(ROOT, driveC);
    for (const [why, line] of [['truncated', '3 1 0:3 / /mnt/c/x rw - tmpfs'], ['ids', 'x3 1 0:3 / /mnt/c/x rw - tmpfs src rw'],
      ['device', '3 1 dev / /mnt/c/x rw - tmpfs src rw'], ['separator', '3 1 0:3 / /mnt/c/x rw tmpfs src rw'],
      ['repeated id', '2 1 0:3 / /mnt/c/x rw - tmpfs src rw'], ['orphan', '3 9 0:3 / /mnt/c/x rw - tmpfs src rw']]) {
      assert.equal(windowsDriveMounts(() => `${good}\n${line}`), null, why);
    }
    assert.notEqual(windowsDriveMounts(() => `${good}\n3 1 0:3 / /mnt/c/x rw shared:1 - tmpfs src rw`), null, 'optional fields parse');
    assert.notEqual(windowsDriveMounts(() => `${good}\n3 1 0:3 / /mnt/c/x rw - tmpfs  rw`), null, 'an empty source parses');
    // Review #13688: an optional field never fills a missing fixed one, and the super options may not be empty.
    for (const [why, line] of [['optional field in the options slot', '3 2 0:3 / /mnt/c/x shared:1 - tmpfs src rw'],
      ['empty root', '3 2 0:3  /mnt/c/x rw - tmpfs src rw'], ['empty super options', '3 2 0:3 / /mnt/c/x rw - tmpfs src '],
      ['no super options', '3 2 0:3 / /mnt/c/x rw - tmpfs src'], ['source missing: options shift into its slot', '3 2 0:3 / /mnt/c/x rw - 9p rw,aname=drvfs;path=C:\\a - b'],
      ['blank super options', '3 2 0:3 / /mnt/c/x rw - tmpfs src  '], ['empty optional field', '3 2 0:3 / /mnt/c/x rw  shared:1 - tmpfs src rw']]) {
      assert.equal(windowsDriveMounts(() => `${good}\n${line}`), null, why);
    }
    // Review #13688: real records still parse: an nsfs root (`ip netns add`, Docker), open-ended optional tags, a self-parented root.
    for (const [why, table] of [['nsfs root', `${good}\n500 1 0:4 net:[4026532288] /run/netns/x rw shared:600 - nsfs nsfs rw`],
      ['other tags', `${good}\n3 1 0:3 / /mnt/c/x rw master:2 propagate_from:5 unbindable newtag:a - tmpfs src rw`],
      ['self-parented root', mountinfo(['1', '1', '/', 'rootfs'], driveC)]]) {
      assert.equal(visibleMount('/mnt/c/a.ifcx', windowsDriveMounts(() => table))?.drive, true, why);
    }
    // Review #13688: a parent cycle off the root is never reached from it: unknown, though it has no orphan.
    assert.equal(windowsDriveMounts(() => `${good}\n3 4 0:3 / /mnt/c/x rw - tmpfs src rw\n4 3 0:4 / /mnt/c/x rw - tmpfs src rw`), null, 'cycle');
    // Review #13688: super options run to the end of the line, so an unescaped ` - ` in them still parses, and a drive stays a drive.
    const dashInOptions = windowsDriveMounts(() => mountinfo(ROOT, ['2', '1', '/mnt/c', '9p', 'rw,aname=drvfs;path=C:\\a - b']));
    assert.equal(visibleMount('/mnt/c/a.ifcx', dashInOptions)?.drive, true);
    // The one root (its parent unlisted or itself) must be at `/`: a loop through the root leaves only an orphan elsewhere.
    assert.equal(windowsDriveMounts(() => mountinfo(['1', '3', '/', 'ext4'], driveC, ['3', '7', '/mnt/x', 'tmpfs'])), null, 'orphan off /');
    // Only the fixtures a run measures decide: a --fixtures subset on the Windows disk is a direct read.
    const plan = [{ name: 'win', path: '/mnt/c/models/a.ifcx' }, { name: 'wsl', path: 'a.ifcx' }];
    assert.deepEqual(measuredFixturePaths(plan, ['win'], linux), ['/mnt/c/models/a.ifcx']);
    assert.equal(readOf(measuredFixturePaths(plan, ['win'], linux)), 'direct');
    assert.equal(readOf(measuredFixturePaths(plan, undefined, linux)), 'mixed');
    // A symlink is classified by where it resolves: a link in WSL to a file on the Windows disk is a direct read.
    const onWindowsDisk = '/mnt/c/Windows/win.ini';
    if (existsSync(onWindowsDisk)) {
      symlinkSync(onWindowsDisk, join(linux, 'link.ifcx'));
      assert.equal(readOf([join(linux, 'link.ifcx')], windowsDriveMounts), 'direct');
    }
    assert.equal(runLaunch(true, env, noStage, [join(linux, 'a.ifcx')]).provenance.fixtureRead, 'direct', 'off WSL: Chrome reads its own disk');
  } finally {
    rmSync(linux, { recursive: true, force: true });
  }
  assert.equal(cdp.provenance.fixtureRead, 'staged');
  assert.deepEqual([runLaunch(true, {}, tempDir).provenance.fixturesStaged, lookups], [false, 1], 'a local run looks up no Windows temp dir');
  // The IFCX wrapper resolved it already and hands its stage dir down (empty: none): the child does not look again.
  const { realpathSync } = await import('node:fs');
  const tmpAsDrive = () => windowsDriveMounts(() => mountinfo(ROOT, ['2', '1', realpathSync(tmpdir()), 'drvfs'])); // stand-in: a stage dir must be on a drive
  const onlyC = () => windowsDriveMounts(() => mountinfo(ROOT, ['2', '1', '/mnt/c', 'drvfs']));
  assert.deepEqual([runLaunch(true, { ...env, IFC_SCOREBOARD_STAGE_DIR: tmpdir() }, tempDir, [], tmpAsDrive).stageDir, lookups], [tmpdir(), 1]);
  // A handed dir off the Windows drives would be labelled staged without being staged: refused.
  assert.throws(() => runLaunch(true, { ...env, IFC_SCOREBOARD_STAGE_DIR: tmpdir() }, tempDir, [], onlyC),
    /the stage dir .* is not on a Windows drive mount/);
  // A looked-up Windows temp dir off the drives is refused the same way. With no mount tree only the dir wslpath
  // itself returned is trusted; a handed-down one that cannot be checked is refused.
  assert.throws(() => runLaunch(true, env, () => tmpdir(), [], onlyC), /the stage dir .* is not on a Windows drive mount/);
  assert.equal(runLaunch(true, env, () => tmpdir(), [], () => null).stageDir, tmpdir());
  assert.throws(() => runLaunch(true, { ...env, IFC_SCOREBOARD_STAGE_DIR: tmpdir() }, tempDir, [], () => null), /IFC_SCOREBOARD_STAGE_DIR cannot be checked/);
  // The IFCX wrapper hands down the dir wslpath returned to it, named again as such: accepted with no second lookup.
  const wrapperHandDown = { ...env, ...stageHandDown(tmpdir()) };
  const noLookup = () => { throw new Error('looked up again'); };
  assert.equal(runLaunch(true, wrapperHandDown, noLookup, [], () => null).stageDir, tmpdir());
  assert.throws(() => runLaunch(true, { ...wrapperHandDown, IFC_SCOREBOARD_STAGE_WSLPATH: '/mnt/c/Temp' }, noLookup, [], () => null),
    /IFC_SCOREBOARD_STAGE_DIR cannot be checked/);
  // IFC_GPU_CDP_STAGE=0 wins over a handed-down dir, so a direct call never stages after opting out.
  const optedOut = runLaunch(true, { ...env, IFC_GPU_CDP_STAGE: '0', IFC_SCOREBOARD_STAGE_DIR: tmpdir() }, tempDir, [], tmpAsDrive);
  assert.deepEqual([optedOut.stageDir, optedOut.provenance.fixturesStaged, lookups], [null, false, 1]);
  // A handed dir that is gone would make the child another launch than the one the wrapper checked: refused.
  assert.throws(() => runLaunch(true, { ...env, IFC_SCOREBOARD_STAGE_DIR: '/nonexistent/ifcx-stage' }, tempDir), /names a missing dir/);
  assert.deepEqual([runLaunch(true, { ...env, IFC_SCOREBOARD_STAGE_DIR: '' }, tempDir).provenance.fixturesStaged, lookups], [false, 1]);
});

test('a resume or reference never mixes staged and 9P-read CDP rows, and the report names the 9P rows (#13035)', async () => {
  const { checkReferenceLaunchMode, checkResumeLaunchMode, launchSection, referenceFloors } = await import('./load-scoreboard-launch.mjs');
  const staged = { launchMode: 'cdp', fixturesStaged: true, fixtureRead: 'staged' };
  const viaNinep = { launchMode: 'cdp', fixturesStaged: false, fixtureRead: '9p' }, direct = { launchMode: 'cdp', fixturesStaged: false, fixtureRead: 'direct' };
  assert.doesNotThrow(() => checkResumeLaunchMode([staged], staged));
  assert.throws(() => checkResumeLaunchMode([staged], viaNinep), /an earlier segment or row ran cdp\+staged, this one is cdp\+9p/);
  // A CDP harness on Chrome's own host reads no fixture through 9P: its own launch, neither staged nor 9P.
  assert.throws(() => checkResumeLaunchMode([viaNinep], direct), /an earlier segment or row ran cdp\+9p, this one is cdp \(/);
  assert.throws(() => checkResumeLaunchMode([viaNinep], staged), /an earlier segment or row ran cdp\+9p, this one is cdp\+staged/);
  // An unstaged CDP record from before fixtureRead was recorded may have read through 9P or directly: matches nothing.
  const unrecorded = { launchMode: 'cdp', fixturesStaged: false };
  assert.throws(() => checkResumeLaunchMode([{ launchMode: 'cdp', fixtureRead: 'mixed' }], viaNinep), /ran cdp\+mixed, this one is cdp\+9p/);
  assert.throws(() => checkResumeLaunchMode([{ launchMode: 'cdp', fixtureRead: 'unknown' }], viaNinep), /ran cdp\+unrecorded, this one is cdp\+9p/, 'an earlier unknown read is no launch to resume');
  // A run whose own read is unknown or mixed could never be resumed or compared: refused before it starts.
  assert.throws(() => checkResumeLaunchMode([], { launchMode: 'cdp', fixtureRead: 'unknown' }), /this run's fixture read is unknown \(cdp\+unrecorded\).*--fixtures names a fixture.*WSL automount/);
  assert.throws(() => checkResumeLaunchMode([], { launchMode: 'cdp', fixtureRead: 'mixed' }), /this run's fixture read is mixed \(cdp\+mixed\).*Keep the measured fixtures on one side/);
  // Two mixed plans may read different fixtures over 9P (the /mnt/c and /home fixtures swapped): never one launch.
  const mixedRead = { launchMode: 'cdp', fixturesStaged: false, fixtureRead: 'mixed' };
  assert.throws(() => checkResumeLaunchMode([mixedRead], viaNinep), /ran cdp\+mixed, this one is cdp\+9p/);
  assert.throws(() => checkReferenceLaunchMode({ ...mixedRead, segments: [mixedRead] }, mixedRead, 'ref.json'), /launch mode cdp\+mixed, this run is cdp\+mixed/);
  assert.throws(() => checkReferenceLaunchMode({ launchMode: 'cdp' }, { launchMode: 'cdp' }, 'ref.json'), /launch mode cdp\+unrecorded, this run is cdp\+unrecorded/);
  assert.throws(() => checkResumeLaunchMode([unrecorded], direct), /ran cdp\+unrecorded, this one is cdp \(/);
  assert.throws(() => checkReferenceLaunchMode({ ...unrecorded, segments: [unrecorded] }, viaNinep, 'aa/report.json'), /cdp\+unrecorded/);
  assert.doesNotThrow(() => checkReferenceLaunchMode({ ...staged, segments: [staged] }, staged, 'aa/report.json'));
  assert.throws(() => checkReferenceLaunchMode({ ...staged, segments: [staged, viaNinep] }, staged, 'aa/report.json'), /cdp\+staged\+cdp\+9p/);
  // A report with no host record says nothing about its launch: never assumed local.
  assert.throws(() => checkReferenceLaunchMode(undefined, { launchMode: 'local' }, 'aa/report.json'), /has no host record/);
  const cdpRow = (fixtureRead) => ({ lane: 'browser-cold', launchMode: 'cdp', fixturesStaged: fixtureRead === 'staged', fixtureRead });
  const sectionOf = (cdpRows) => launchSection(cdpRows).join('\n');
  // host.json's own launch counts as much as its segments'.
  const directRow = cdpRow('direct');
  assert.equal(referenceFloors(null, [directRow], { ...directRow, segments: [directRow] }), null);
  assert.throws(() => referenceFloors(null, [directRow], { launchMode: 'local', segments: [directRow] }), /host\.json records cdp\+local|host\.json records local\+cdp/);
  assert.match(sectionOf([cdpRow('staged'), cdpRow('9p'), cdpRow('direct')]), /1 of the CDP rows ran a plan whose fixtures \(all or some\) were read through \\\\wsl\.localhost \(9P\)/);
  assert.match(sectionOf([cdpRow('mixed'), cdpRow('9p')]), /2 of the CDP rows ran a plan/, 'a plan that reads some fixtures over 9P is named too');
  assert.doesNotMatch(sectionOf([cdpRow('staged'), cdpRow('direct')]), /9P/, 'a direct read is not named a 9P read');
});

test('exitAfterDrain lets a slow stdout reader get every byte, and exits 1 on output it could not deliver (#13035)', { skip: process.platform === 'win32' }, async () => {
  const { spawn } = await import('node:child_process');
  const { closeSync, openSync } = await import('node:fs');
  const launchModule = new URL('./load-scoreboard-launch.mjs', import.meta.url).href;
  // Each child stays alive on a listening socket, as on a Chrome socket that never closed, and logs 2 MB.
  const childOf = (tail, stdout = 'pipe', hold = true) => spawn(process.execPath, ['--input-type=module', '-e',
    `import { exitAfterDrain } from ${JSON.stringify(launchModule)}; import { createServer } from 'node:net';
    ${hold ? 'createServer().listen(0);' : ''} console.log('x'.repeat(2_000_000)); ${tail}`], { stdio: ['ignore', stdout, 'pipe'] });
  const outcomeOf = async (child) => {
    let stderr = '', timer;
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const closed = new Promise((done) => child.on('close', (code) => done(code)));
    const deadline = new Promise((done) => { timer = setTimeout(() => done('still running after 5 s'), 5000); });
    const code = await Promise.race([closed, deadline]);
    clearTimeout(timer);
    child.kill();
    return { code, stderr };
  };

  const slow = childOf('process.exitCode = 3; exitAfterDrain({ graceMs: 100, fallbackMs: 20000 });');
  slow.stdout.pause();
  const slowOutcome = outcomeOf(slow); // 'close' comes after its stdout ended: every byte counted.
  await new Promise((done) => setTimeout(done, 600)); // longer than graceMs: a timer armed before the drain would exit here.
  let bytes = 0;
  slow.stdout.on('data', (chunk) => { bytes += chunk.length; });
  slow.stdout.resume();
  assert.deepEqual([(await slowOutcome).code, bytes], [3, 2_000_001], 'every byte, and the exit code already set');

  // A drain that lands just before the bound: the bound no longer applies, so complete output exits 0.
  const late = childOf('exitAfterDrain({ graceMs: 3500, fallbackMs: 3000 });'); // ~2.7 s of margin for the drain
  late.stdout.pause();
  const lateOutcome = outcomeOf(late);
  await new Promise((done) => setTimeout(done, 300));
  late.stdout.resume();
  assert.deepEqual(await lateOutcome, { code: 0, stderr: '' });

  // A reader that never drains: the bounded exit still comes, as a failure that says why.
  const stalled = childOf('exitAfterDrain({ graceMs: 100, fallbackMs: 300 });');
  stalled.stdout.pause();
  const stalledOutcome = await outcomeOf(stalled);
  assert.equal(stalledOutcome.code, 1);
  const verdict = await outcomeOf(childOf('process.exitCode = 3; exitAfterDrain({ graceMs: 100, fallbackMs: 300 });'));
  assert.equal(verdict.code, 3, 'a verdict code already set survives a stalled reader');
  // A failed write keeps a verdict already set, and a later exitCode = 0 does not hide it.
  for (const [tail, want, hold] of [['process.exitCode = 3;', 3, true], ['setTimeout(() => { process.exitCode = 0; }, 50);', 1, true],
    ['setTimeout(() => { process.exitCode = 0; }, 50);', 1, false]]) {
    const child = childOf(`${tail} exitAfterDrain({ graceMs: 300, fallbackMs: 20000 });`, 'pipe', hold);
    child.stdout.destroy();
    assert.equal((await outcomeOf(child)).code, want, tail);
  }
  assert.match(stalledOutcome.stderr, /stdout did not drain within 300 ms: the output is incomplete/);

  // A reader that closed its end: console.log swallows the EPIPE, the exit does not, with or without a handle open.
  for (const hold of [true, false]) {
    const closed = childOf('exitAfterDrain({ graceMs: 100, fallbackMs: 20000 });', 'pipe', hold);
    closed.stdout.destroy();
    const closedOutcome = await outcomeOf(closed);
    assert.equal(closedOutcome.code, 1, `a closed reader, handle open: ${hold}`);
    assert.match(closedOutcome.stderr, /stdout failed \(EPIPE\): the output is incomplete/);
  }

  if (process.platform === 'linux') { // a full disk: /dev/full refuses every write
    const full = openSync('/dev/full', 'w');
    try {
      for (const hold of [true, false]) {
        const fullOutcome = await outcomeOf(childOf('exitAfterDrain({ graceMs: 100, fallbackMs: 20000 });', full, hold));
        assert.equal(fullOutcome.code, 1, `a full disk, handle open: ${hold}`);
        assert.match(fullOutcome.stderr, /stdout failed \(ENOSPC\): the output is incomplete/);
      }
    } finally {
      closeSync(full);
    }
  }
});

test('privateDisplay takes 2..65535 with any host form libxcb parses, and refuses the desktop and wrapped numbers (#13035)', async () => {
  const { privateDisplay } = await import('./load-scoreboard-launch.mjs');
  for (const display of [':97', 'unix:97.0', '[::1]:97.0', 'tcp/[::1]:97.0', 'inet6/[::1]:97.0', ':65535']) assert.equal(privateDisplay(display), true, display);
  for (const display of [':0', ':1', ':0.0', 'unix:0', ':65536', ':4294967296', '[::1]:0', 'tcp/[::1]:0', '', undefined]) assert.equal(privateDisplay(display), false, String(display));
});

test('stageFile removes its dir when the copy fails, and its cleanup never throws (#13035)', async () => {
  const { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { dirname, join } = await import('node:path');
  const { stageFile } = await import('./load-scoreboard-launch.mjs');
  const base = mkdtempSync(join(tmpdir(), 'ifcx-stagefile-'));
  const root = join(base, 'windows-temp'), model = join(base, 'model.ifcx');
  mkdirSync(root);
  writeFileSync(model, '{}');
  try {
    assert.throws(() => stageFile(join(base, 'missing.ifcx'), root), /ENOENT/);
    assert.deepEqual(readdirSync(root), [], 'a failed copy leaves no stage dir behind');
    const staged = stageFile(model, root);
    // A copy Windows still holds cannot be removed (here: its dir is read-only); the sample's finally must go on.
    chmodSync(dirname(staged.path), 0o500);
    try {
      if (process.getuid?.() !== 0) assert.equal(staged.cleanup(), dirname(staged.path), 'the path left behind is reported');
    } finally {
      chmodSync(dirname(staged.path), 0o700);
    }
    assert.equal(staged.cleanup(), null, 'nothing left behind');
    assert.deepEqual(readdirSync(root), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a local sample launches a fresh headed profile with the scoreboard flags (#13035)', async () => {
  const { events, sampleArgs, restore } = await cdpSampleRig({ cdp: false });
  try {
    const sample = await browserSample({ ...sampleArgs, executablePath: '/opt/chrome' });
    assert.equal(sample.lanes['browser-cold'].ok, true);
    assert.deepEqual(events.cdpUrls, [], 'no CDP attach without IFC_GPU_CDP_URL');
    const { profileDir, headless, viewport, args, executablePath, env } = events.launchOptions;
    assert.ok(profileDir, 'a fresh profile directory');
    assert.deepEqual([headless, viewport, executablePath], [false, { width: 1920, height: 1080 }, '/opt/chrome']);
    assert.ok(args.includes('--use-angle=vulkan') && args.includes('--enable-unsafe-webgpu'));
    assert.equal(env.VK_ICD_FILENAMES, '/usr/share/vulkan/icd.d/nvidia_icd.json');
    assert.deepEqual(events.uploads, [], 'a local open picks through Playwright, not CDP');
    assert.equal(events.localPicks.length, 1);
  } finally {
    restore();
  }
});

// hostQuiet reads /proc, so the scoreboard child only runs on Linux (as the bench hosts are).
test('load-scoreboard-ifcx accepts IFC_GPU_CDP_URL without DISPLAY, records the CDP launch per row, skips the memory pass, and refuses the boot lane (#13035)', { skip: process.platform !== 'linux' }, async () => {
  const { spawn, spawnSync } = await import('node:child_process');
  const { createServer } = await import('node:http');
  const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = await import('node:fs');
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
    delete baseEnv.WSL_DISTRO_NAME; // no Windows temp dir: the same run on WSL and elsewhere
    const noDisplay = spawnSync(process.execPath, [script, 'run', '--out', join(dir, 'out-no-cdp'),
      '--base-dist', dist, '--branch-dist', dist, '--aa', '--plan', planPath], { encoding: 'utf8', env: baseEnv });
    assert.equal(noDisplay.status, 1);
    assert.match(noDisplay.stderr, /set DISPLAY to a private Xvfb/);

    const withCdp = await runAsync([script, 'run', '--out', join(dir, 'out-with-cdp'),
      '--base-dist', dist, '--branch-dist', dist, '--aa', '--plan', planPath], { ...baseEnv, IFC_GPU_CDP_URL: cdpUrl, IFC_GPU_CHROME_ARGS: '--cdp-test-flag' });
    assert.doesNotMatch(withCdp.stderr, /set DISPLAY to a private Xvfb/);
    assert.equal(withCdp.status, 0);
    assert.ok(cdpRequests > 0, 'each sample tried the CDP endpoint');
    // One timed row per side (A/A, 1 round, 1 lane): no memory pass was taken for it, and the settled host record keeps
    // the attached browser's CPU unknown instead of subtracting 0 from foreign CPU.
    const rows = readFileSync(join(dir, 'out-with-cdp', 'samples.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.deepEqual(rows.map((entry) => [entry.lane, entry.side]).sort(), [['browser-cold', 'base'], ['browser-cold', 'branch']]);
    for (const row of rows) {
      assert.equal(row.memoryPass, null, 'no Linux PSS memory pass over CDP');
      assert.equal(row.host.foreignCpuMs, null);
      // A fresh context in a running Chrome: storage isolated, browser and GPU processes warm, so not a fully cold open.
      assert.deepEqual([row.launchMode, row.isolation, row.fullyCold], ['cdp', 'context', false]);
      assert.deepEqual([row.cdpUrl, row.chromeArgs], [cdpUrl, ['--cdp-test-flag']], 'the attached Chrome is identifiable afterwards');
      assert.equal(row.fixturesStaged, false, 'no Windows temp dir: the row says its fixture was read where it is');
    }
    const hostJson = JSON.parse(readFileSync(join(dir, 'out-with-cdp', 'host.json'), 'utf8'));
    assert.deepEqual([hostJson.launchMode, hostJson.cdpUrl, hostJson.fixturesStaged], ['cdp', cdpUrl, false], 'the host record carries the launch too');
    assert.deepEqual(hostJson.segments.map((seg) => [seg.launchMode, seg.cdpUrl, seg.fixturesStaged]), [['cdp', cdpUrl, false]]);
    const reportMd = readFileSync(join(dir, 'out-with-cdp', 'report.md'), 'utf8');
    // @source-text-assertion-ok subject is the generated report, not a source file
    assert.match(reportMd, /## Launch mode[\s\S]*not fully cold/);

    // Resuming that run as a local launch would mix incomparable rows: refused before any browser starts.
    const mixed = await runAsync([script, 'run', '--out', join(dir, 'out-with-cdp'), '--resume'], { ...baseEnv, DISPLAY: ':97' });
    assert.equal(mixed.status, 1);
    assert.match(mixed.stderr, /--resume would mix launch modes: an earlier segment or row ran cdp, this one is local/);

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

    // :4294967296 and :65536 wrap in libxcb (display 0); the number is capped at 65535.
    for (const display of [':0', ':1', ':0.0', 'unix:0', ':1.0', 'localhost:0', ':4294967296', ':65536', '[::1]:0', 'tcp/[::1]:0']) {
      const r = spawnSync(process.execPath, [script, '--dist', dist, '--fixtures', 'not-a-fixture'], { encoding: 'utf8', env: { ...envNoDisplay, DISPLAY: display } });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /Linux run needs a private Xvfb DISPLAY.*IFC_GPU_CDP_URL/, `the desktop display ${display} is refused`);
    }
    // A private display parses past the guard; the unknown fixture then stops the run before any browser starts.
    for (const display of [':97', 'unix:97.0', '[::1]:97.0', ':65535', 'tcp/[::1]:97.0', 'inet6/[::1]:97.0']) {
      const r = spawnSync(process.execPath, [script, '--dist', dist, '--fixtures', 'not-a-fixture'], { encoding: 'utf8', env: { ...envNoDisplay, DISPLAY: display } });
      assert.equal(r.status, 1);
      assert.match(r.stderr, /not-a-fixture is not in ifcx-load-plan\.json/, `the private display ${display} is accepted`);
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
