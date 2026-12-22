/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { tsImport } from 'tsx/esm/api';
const { browserStaticPath } = await tsImport('./perf/browser-cold-server-path.ts', import.meta.url);

test('#3978 static root rejects encoded traversal into a sibling with the same prefix', () => {
  const root = resolve('fixture/dist');
  assert.equal(browserStaticPath(root, '/%2e%2e/dist-backup/private.json'), null);
  assert.equal(browserStaticPath(root, '/%zz'), null);
  assert.equal(browserStaticPath(root, '/'), resolve(root, 'index.html'));
  assert.equal(browserStaticPath(root, '/assets/app.js?q=1'), resolve(root, 'assets/app.js'));
});
for (const [flag, value, expected] of [['--port', '65536', /port must be an integer/], ['--iters', '1.5', /iters must/], ['--fault-inject-ms', 'abc', /fault-inject-ms must/], ['--timeout-ms', 'abc', /timeout-ms must/], ['--timeout-ms', '-1', /timeout-ms must/], ['--fault-inject-ms', '-1', /fault-inject-ms must/], ['--close-timeout-ms', '2147483648', /close-timeout-ms must not exceed 2147483647/]]) {
  test(`#3978 rejects ${flag} ${value} before opening a browser/server`, () => {
    const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/perf/browser-cold-ab.mts', flag, value], { encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
  });
}

// #4134: Node clamps any setTimeout delay above 2147483647ms (2^31-1, its
// signed 32-bit max) and fires it almost immediately instead of throwing, so
// an oversized --close-timeout-ms would silently invert the user's intent —
// a healthy close reported as a timeout failure. Values within the documented
// range must still pass this validation (and fail later, on the unrelated
// --dist-branch check, proving they cleared --close-timeout-ms cleanly).
for (const value of ['30000', '1', '2147483647']) {
  test(`#4134 accepts --close-timeout-ms ${value} and fails later only on --dist-branch`, () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'browser-cold-inputs-'));
    try {
      const missingDist = join(tempDir, `missing-dist-${value}`);
      const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/perf/browser-cold-ab.mts', '--close-timeout-ms', value, '--dist-branch', missingDist], { encoding: 'utf8' });
      assert.notEqual(result.status, 0);
      assert.doesNotMatch(result.stderr, /close-timeout-ms must/);
      assert.match(result.stderr, /--dist-branch not found/);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
}


test('#3978 shared benchmark setup navigates to the selected server and keeps the CI default', async () => {
  const { ViewerBenchmarkPage } = await tsImport('../tests/benchmark/viewer-benchmark-page.ts', import.meta.url);
  const visits = [];
  const page = {
    on() {}, async addInitScript() {}, async goto(url) { visits.push(url); },
    async waitForSelector() {}, async waitForLoadState() {},
  };
  // Server selection only: `auto` turns off the #6957 worker pin (covered by
  // viewer-benchmark-load-counters.test.mjs) so the visited URL is the bare origin.
  const saved = process.env.VIEWER_BENCHMARK_GEOM_WORKERS;
  process.env.VIEWER_BENCHMARK_GEOM_WORKERS = 'auto';
  try {
    await new ViewerBenchmarkPage(page, 'http://localhost:3162').setup();
    await new ViewerBenchmarkPage(page).setup();
  } finally {
    if (saved === undefined) delete process.env.VIEWER_BENCHMARK_GEOM_WORKERS; else process.env.VIEWER_BENCHMARK_GEOM_WORKERS = saved;
  }
  assert.deepEqual(visits, ['http://localhost:3162', 'http://localhost:3000']);
});


test('#3978 strict manual loading starts observation without the legacy one-second sleep', async () => {
  const { ViewerBenchmarkPage } = await tsImport('../tests/benchmark/viewer-benchmark-page.ts', import.meta.url);
  const events = [];
  const page = {
    locator() { return { first() { return { async setInputFiles(path) { events.push(path); } }; } }; },
    async waitForTimeout(ms) { events.push(ms); },
  };
  const benchmark = new ViewerBenchmarkPage(page);
  await benchmark.loadFile('manual.ifc', false);
  assert.deepEqual(events, ['manual.ifc']);
  await benchmark.loadFile('ci.ifc');
  assert.deepEqual(events, ['manual.ifc', 'ci.ifc', 1000]);
});

test('#3978 separate nested JSONL/report destinations are writable before browser startup', async () => {
  const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { prepareBrowserOutputs } = await tsImport('./perf/browser-cold-outputs.ts', import.meta.url);
  const root = mkdtempSync(resolve(tmpdir(), 'browser-outputs-'));
  try {
    const jsonl = resolve(root, 'new-jsonl/deep/runs.jsonl');
    const report = resolve(root, 'other-report/deep/report.json');
    prepareBrowserOutputs(resolve(root, 'screenshots'), jsonl, report);
    writeFileSync(jsonl, 'retained sample\n');
    writeFileSync(report, '{}');
    assert.equal(readFileSync(jsonl, 'utf8'), 'retained sample\n');
    assert.equal(readFileSync(report, 'utf8'), '{}');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('#3978 explicit corpus failures and colliding fixture labels reject before browser startup', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const root = mkdtempSync(resolve(tmpdir(), 'browser-cohort-'));
  try {
    const a = resolve(root, 'a/same.ifc');
    const b = resolve(root, 'b/same.ifc');
    mkdirSync(resolve(root, 'a')); mkdirSync(resolve(root, 'b'));
    writeFileSync(a, 'fixture'); writeFileSync(b, 'fixture');
    const corpus = resolve(root, 'corpus.json');
    const cases = [
      { entries: [{ name: 'present', path: a }, { name: 'missing', path: resolve(root, 'absent.ifc') }], expected: /Fixture missing/ },
      { entries: [{ name: 'same', path: a }, { name: 'same', path: b }], expected: /Duplicate fixture label/ },
      { entries: [{ name: 'a-b', path: a }, { name: 'a b', path: b }], expected: /Colliding fixture artifact key/ },
    ];
    for (const item of cases) {
      writeFileSync(corpus, JSON.stringify(item.entries));
      const result = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/perf/browser-cold-ab.mts', '--dist-branch', root, '--corpus', corpus], { encoding: 'utf8' });
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, item.expected);
    }
    const positional = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/perf/browser-cold-ab.mts', '--dist-branch', root, a, b], { encoding: 'utf8' });
    assert.notEqual(positional.status, 0);
    assert.match(positional.stderr, /Duplicate fixture label/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('#3978 previous JSONL, report and screenshot evidence is never overwritten', async () => {
  const { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { prepareBrowserOutputs } = await tsImport('./perf/browser-cold-outputs.ts', import.meta.url);
  const root = mkdtempSync(resolve(tmpdir(), 'browser-retained-'));
  try {
    for (const kind of ['jsonl', 'report', 'screenshot']) {
      const folder = resolve(root, kind); mkdirSync(folder);
      const results = resolve(folder, 'runs'); mkdirSync(results);
      const jsonl = resolve(folder, 'old.jsonl');
      const report = resolve(folder, 'report.json');
      const retained = kind === 'jsonl' ? jsonl : kind === 'report' ? report : resolve(results, 'failed.png');
      writeFileSync(retained, 'retained failure');
      assert.throws(() => prepareBrowserOutputs(results, jsonl, report), /Refusing to overwrite/);
      assert.equal(readFileSync(retained, 'utf8'), 'retained failure');
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('#3978 JSONL/report path aliases fail before creating any evidence', async () => {
  const { mkdtempSync, existsSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { prepareBrowserOutputs } = await tsImport('./perf/browser-cold-outputs.ts', import.meta.url);
  const root = mkdtempSync(resolve(tmpdir(), 'browser-path-alias-'));
  try {
    const jsonl = resolve(root, 'runs.jsonl');
    assert.throws(() => prepareBrowserOutputs(resolve(root, 'samples'), jsonl, `${root}/unused/../runs.jsonl`), /distinct paths/);
    assert.equal(existsSync(jsonl), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

for (const [fault, error, count] of [
  ['software', /requires an identifiable hardware WebGPU adapter/, 2],
  ['cleanup', /cleanup failed/, 1],
  ['origin', /did not load the viewer from the harness distribution server/, 2],
  ['index', /did not load the viewer from the harness distribution server/, 2],
  ['capture-script', /fixture capture script failed/, 2],
  ['read-script', /fixture readability script failed/, 2],
  ['unreadable', /could not read the fixture at the expected size/, 2],
  ['none', null, 2],
  ['reset', null, 2],
]) {
  test(`#13791 CDP harness exercises ${fault} with simulated browser transport`, async () => {
    const { existsSync, readFileSync, writeFileSync } = await import('node:fs');
    const { createServer } = await import('node:net');
    const { relative } = await import('node:path');
    const root = mkdtempSync(join(tmpdir(), 'cold-ab-cdp-'));
    try {
      const reservation = createServer();
      await new Promise((done, reject) => reservation.once('error', reject).listen(0, done));
      const { port } = reservation.address();
      await new Promise((done) => reservation.close(done));
      const fixture = join(root, 'test.ifc');
      const corpus = join(root, 'corpus.json');
      const jsonl = join(root, 'runs.jsonl');
      writeFileSync(join(root, 'index.html'), '<!doctype html>');
      writeFileSync(fixture, 'synthetic fixture');
      writeFileSync(corpus, JSON.stringify([{ name: 'test.ifc', path: relative(process.cwd(), fixture) }]));
      const revision = spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
      const run = spawnSync(process.execPath, [
        '--import', 'tsx', '--import', './scripts/test-support/cold-ab/register.mjs', 'scripts/perf/browser-cold-ab.mts',
        '--cdp-url', 'http://browser.invalid:9222', '--dist-branch', root, '--branch-revision', revision,
        '--corpus', corpus, '--port', String(port), '--iters', '1', '--timeout-ms', '1000',
        '--results-dir', join(root, 'samples'), '--jsonl', jsonl,
      ], {
        encoding: 'utf8', timeout: 15_000,
        env: { ...process.env, COLD_AB_CALLS: join(root, 'calls.jsonl'), COLD_AB_CDP_FAULT: fault, COLD_AB_FINALIZE: 'present' },
      });
      assert.ok(existsSync(jsonl), run.stderr || run.error?.message);
      const rows = readFileSync(jsonl, 'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(rows.length, count);
      if (error) {
        assert.equal(run.status, 1);
        for (const row of rows) {
          assert.equal(row.ok, false);
          assert.match(row.error, error);
        }
      } else {
        for (const row of rows) {
          assert.equal(row.ok, true, row.error);
          assert.equal(row.fixtureRead, 'direct');
          assert.equal(row.browserGpuFlags, null);
          assert.match(row.browserGpuFlagsReason, /did not expose/);
        }
      }
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
}

test('#13791 classifies native and mapped UNC fixture reads consistently', async () => {
  let cdpFixture;
  try { cdpFixture = await tsImport('./perf/browser-cold-cdp-fixture.ts', import.meta.url); } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  }
  assert.ok(cdpFixture, 'CDP fixture path mapping is available');
  const { coldAbFixturePath } = cdpFixture;
  const unc = String.raw`\\wsl.localhost\Ubuntu\home\u\a.ifc`;
  const native = coldAbFixturePath(unc, '', 100);
  const mapped = coldAbFixturePath('/home/u/a.ifc', 'Windows', 100, (source, timeout) => {
    assert.equal(source, '/home/u/a.ifc');
    assert.equal(timeout, 100);
    return unc;
  });
  assert.deepEqual(native, { path: unc, fixtureRead: '9p' });
  assert.deepEqual(mapped, native);
  assert.equal(coldAbFixturePath('C:/fixtures/a.ifc', '', 100).fixtureRead, 'direct');
});
