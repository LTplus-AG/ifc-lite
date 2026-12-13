/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EMPTY_MANIFEST,
  MANIFEST_PATH,
  assignShards,
  parseManifest,
  pathHash,
  selectShard,
} from './viewer-test-shards.mjs';
import { attributeFiles, declaredTitles, parseTapLog } from './lib/viewer-test-durations.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const VIEWER = join(ROOT, 'apps/viewer');
const SCRIPT = join(ROOT, 'scripts/viewer-test-shards.mjs');
const SHARDS = 20;

/** The viewer's test files exactly as its `test` script's `find` sees them. */
function realTestFiles() {
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.test\.tsx?$/.test(e.name)) out.push(relative(VIEWER, p).split('\\').join('/'));
    }
  };
  walk(join(VIEWER, 'src'));
  return out.sort();
}

// Floor for the real viewer suite, so an empty or truncated walk cannot pass.
const MIN_VIEWER_FILES = 1000;

const manifest = parseManifest(readFileSync(MANIFEST_PATH, 'utf8'));
const files = realTestFiles();

test('live CI has concurrency-2 timings for at least 95% of viewer test files (#10279)', () => {
  const measured = files.filter((file) => Object.hasOwn(manifest.concurrentSeconds ?? {}, file)).length;
  const required = Math.ceil(files.length * 0.95);
  assert.ok(files.length >= MIN_VIEWER_FILES, `expected the real viewer suite, got ${files.length} files`);
  assert.ok(measured >= required,
    `${measured}/${files.length} current files have concurrency-2 timings; need ${required}. Refresh with ` +
    'node scripts/refresh-viewer-test-durations.mjs --concurrent-run <id> from a green full run with all timing artifacts');
});

test('serial rollback has positive timings for at least 1,000 current viewer test files (#10279)', () => {
  // Keep a rollback inventory floor independent of parallel suite growth.
  // Counting only positive timings for current files excludes stale or zero-filled entries.
  const measured = files.filter((file) => manifest.seconds[file] > 0);
  assert.ok(measured.length >= MIN_VIEWER_FILES,
    `${measured.length}/${files.length} current files have positive serial timings; refresh with ` +
    'node scripts/refresh-viewer-test-durations.mjs --run <id> from a dedicated full serial run');
});

// 14 is the previous CI matrix (rollback); 16 a spare layout.
const layouts = [[SHARDS, '2'], [SHARDS, ''], [14, '2'], [16, '']];

test('the real test files form an exact partition in the current and rollback layouts', () => {
  // Anti-vacuity: an empty walk would partition trivially.
  assert.ok(files.length >= MIN_VIEWER_FILES, `expected the real viewer suite, got ${files.length} files`);
  assert.equal(manifest.shards, SHARDS, 'the manifest must be packed for the CI matrix size');
  for (const [count, concurrency] of layouts) {
    const layout = { ...manifest, shards: count };
    const seen = new Map();
    for (let shard = 0; shard < count; shard++) {
      const mine = selectShard(files, layout, shard, count, concurrency);
      assert.ok(mine.length > 0, `shard ${shard}/${count} is empty`);
      for (const file of mine) {
        assert.ok(!seen.has(file), `${file} runs in shard ${seen.get(file)} AND shard ${shard} of ${count}`);
        seen.set(file, shard);
      }
    }
    assert.deepEqual([...seen.keys()].sort(), files, `the ${count}-shard layout misses a test file`);
  }
});

for (const [count, concurrency] of layouts) {
  const mode = concurrency === '2' ? 'concurrency 2' : 'serial';
  test(`${count} shards at ${mode} satisfy the LPT bound and beat the path hash`, () => {
    const weights = concurrency === '2' ? manifest.concurrentSeconds : manifest.seconds;
    assert.ok(weights, `expected timings for ${mode}`);
    // The LPT bound uses the full table, including entries kept for assignment stability.
    const packed = assignShards(Object.keys(weights), { ...manifest, shards: count }, count, concurrency);
    const load = new Array(count).fill(0);
    const hashLoad = new Array(count).fill(0);
    for (const [file, shard] of packed) {
      load[shard] += weights[file];
      hashLoad[pathHash(file) % count] += weights[file];
    }
    const mean = load.reduce((a, b) => a + b, 0) / count;
    const max = Math.max(...load);
    const largest = Math.max(...Object.values(weights));
    assert.ok(max <= mean + largest + 1e-9, `max shard ${max}s, mean ${mean}s`);
    assert.ok(max < Math.max(...hashLoad), 'packing must lower the slowest shard');
  });
}

test('two-way concurrency packs the concurrent weights and serial execution keeps the original assignment', () => {
  const fixture = {
    shards: 2,
    seconds: { a: 10, b: 9, c: 6, d: 5, e: 3 },
    concurrentSeconds: { a: 20, b: 4.5, c: 3, d: 10, e: 6 },
  };
  const paths = Object.keys(fixture.seconds);
  assert.deepEqual([...assignShards(paths, fixture, 2, '2')], [
    ['a', 0], ['b', 1], ['c', 0], ['d', 1], ['e', 1],
  ]);
  assert.deepEqual([...assignShards(paths, fixture, 2, '')], [
    ['a', 0], ['b', 1], ['c', 1], ['d', 0], ['e', 0],
  ]);
});

test('the hash fallback is bit-for-bit the awk selector it replaces, over every real path', () => {
  const awk = spawnSync('awk', [
    '-v', `n=${SHARDS}`,
    '{h=0; for(i=1;i<=length($0);i++) h=(h*31+index(" !\\"#$%&()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_abcdefghijklmnopqrstuvwxyz{|}~", substr($0,i,1)))%1000003; print h%n}',
  ], { input: files.join('\n') + '\n', encoding: 'utf8' });
  assert.equal(awk.status, 0, awk.stderr);
  const viaAwk = awk.stdout.trim().split('\n').map(Number);
  assert.deepEqual(files.map((f) => pathHash(f) % SHARDS), viaAwk);
});

test('a file the manifest does not know runs in its hash shard, and moves no other file', () => {
  const added = 'src/a-brand-new-feature.test.ts';
  assert.ok(!(added in manifest.seconds));
  const before = assignShards(files, manifest, SHARDS);
  const after = assignShards([...files, added], manifest, SHARDS);
  assert.equal(after.get(added), pathHash(added) % SHARDS);
  for (const f of files) assert.equal(after.get(f), before.get(f), `${f} moved when an unrelated file was added`);
});

test('a stale manifest entry (file deleted) is never selected and moves no other file', () => {
  const gone = Object.keys(manifest.seconds).find((f) => manifest.seconds[f] > 10);
  const remaining = files.filter((f) => f !== gone);
  const before = assignShards(files, manifest, SHARDS);
  const after = assignShards(remaining, manifest, SHARDS);
  // The shards together select exactly the files on disk: the deleted one in
  // no shard, every remaining one in one.
  const union = [];
  for (let s = 0; s < SHARDS; s++) union.push(...selectShard(remaining, manifest, s, SHARDS));
  assert.deepEqual([...union].sort(), [...remaining].sort());
  for (const f of remaining) assert.equal(after.get(f), before.get(f), `${f} moved when ${gone} was deleted`);
});

test('the assignment is deterministic: independent of input order and of manifest key order', () => {
  const tied = { shards: 3, seconds: { 'src/c.test.ts': 5, 'src/a.test.ts': 5, 'src/b.test.ts': 5, 'src/d.test.ts': 1 } };
  const reordered = { shards: 3, seconds: Object.fromEntries(Object.entries(tied.seconds).reverse()) };
  const paths = Object.keys(tied.seconds);
  const a = assignShards(paths, tied, 3);
  const b = assignShards([...paths].reverse(), reordered, 3);
  assert.deepEqual([...a].sort(), [...b].sort());
  // Ties broken by path, then lowest shard: a, b, c fill 0, 1, 2; d joins 0.
  assert.deepEqual(Object.fromEntries(a), { 'src/a.test.ts': 0, 'src/b.test.ts': 1, 'src/c.test.ts': 2, 'src/d.test.ts': 0 });
  const real = [...assignShards(files, manifest, SHARDS)];
  assert.deepEqual([...assignShards([...files].reverse(), manifest, SHARDS)].sort(), real.sort());
});

test('any other shard count ignores the manifest and uses the hash (keeps the one-file idiom)', () => {
  const one = files[0];
  const h = pathHash(one);
  assert.deepEqual(selectShard(files, manifest, h, 1000003), files.filter((f) => pathHash(f) === h));
  for (const f of files.slice(0, 50)) assert.equal(assignShards([f], manifest, 8).get(f), pathHash(f) % 8);
});

function cli(input, env) {
  const clean = { ...process.env };
  delete clean.TEST_SHARDS;
  delete clean.TEST_SHARD;
  delete clean.VIEWER_TEST_CONCURRENCY;
  return spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8', env: { ...clean, ...env } });
}

test('CLI: without TEST_SHARDS every file is printed (a local `pnpm test` runs everything)', () => {
  const r = cli(files.join('\n') + '\n', {});
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.trim().split('\n'), files);
});

test('CLI: all CI shards together print every real file exactly once', () => {
  const all = [];
  for (let s = 0; s < SHARDS; s++) {
    const r = cli(files.join('\n') + '\n', {
      TEST_SHARDS: String(SHARDS), TEST_SHARD: String(s), VIEWER_TEST_CONCURRENCY: '2',
    });
    assert.equal(r.status, 0, r.stderr);
    const selected = r.stdout.trim().split('\n');
    assert.deepEqual(selected, selectShard(files, manifest, s, SHARDS, '2'));
    all.push(...selected);
  }
  assert.deepEqual(all.sort(), files);
});

test('CLI: refuses an out-of-range shard and an empty selection instead of printing nothing', () => {
  const count = String(SHARDS);
  for (const env of [{ TEST_SHARDS: count, TEST_SHARD: count }, { TEST_SHARDS: '0' }, { TEST_SHARDS: count, TEST_SHARD: 'x' }]) {
    const r = cli(files.join('\n') + '\n', env);
    assert.equal(r.status, 1, `expected refusal for ${JSON.stringify(env)}`);
    assert.equal(r.stdout, '');
  }
  const empty = cli('', {});
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /selected no test files/); // @source-text-assertion-ok subject is the spawned CLI's stderr, not a source file
});

test('a malformed manifest is refused, naming the problem', () => {
  assert.throws(() => parseManifest('{"src/a.test.ts": 3}'), /shards/);
  assert.throws(() => parseManifest('{"shards": 2, "seconds": {"src/a.test.ts": -1}}'), /src\/a\.test\.ts/);
  assert.deepEqual(parseManifest('{"shards": 2, "seconds": {}}'), { shards: 2, seconds: {} });
  assert.deepEqual(assignShards(['src/x.test.ts'], EMPTY_MANIFEST, 4).get('src/x.test.ts'), pathHash('src/x.test.ts') % 4);
});

test('attribution: titles map to files in order, a lingering process is charged to itself, and the sum is the wall', () => {
  const sources = [
    // A template-literal title: its interpolation hole matches any text.
    "test('alpha one', () => {}); test(`alpha $" + "{n} two`, () => {});",
    "describe('beta suite', () => {});",
    "test('gamma', () => {});",
  ];
  const at = (s) => `2026-01-01T00:00:${String(s).padStart(2, '0')}.0000000Z`;
  // a: tests end at 2 s, then its process lingers; b's only test runs
  // 42-43 s; c's runs 45-46 s; the summary lands at 47 s.
  const log = [
    `${at(0)} TAP version 13`,
    `${at(1)} ok 1 - alpha one`, `${at(1)}   duration_ms: 500`,
    `${at(2)} ok 2 - alpha 7 two`, `${at(2)}   duration_ms: 500`,
    `${at(43)} ok 3 - beta suite`, `${at(43)}   duration_ms: 1000`,
    `${at(46)} ok 4 - gamma`, `${at(46)}   duration_ms: 1000`,
    `${at(47)} # duration_ms 47000`,
  ].join('\n');
  const names = ['src/a.test.ts', 'src/b.test.ts', 'src/c.test.ts'];
  const res = attributeFiles(names, sources, parseTapLog(log));
  assert.deepEqual(res.unmatched, []);
  assert.deepEqual(res.silentFiles, []);
  const s = Object.fromEntries(res.seconds);
  // Gaps before a, b, c are 0.5, 40 and 2 s. The median (2 s) caps b's
  // startup, so 38 s of the 40 s gap is a's lingering, not b's import.
  assert.deepEqual(s, { 'src/a.test.ts': 40, 'src/b.test.ts': 3, 'src/c.test.ts': 4 });
  assert.equal(Object.values(s).reduce((x, y) => x + y, 0), res.wall);
  assert.equal(res.wall, 47);
  assert.ok(declaredTitles(sources[0]).some((d) => d instanceof RegExp && d.test('alpha 7 two')));
});

// ------------------------------------ VIEWER_TEST_CONCURRENCY in the gate

test("apps/viewer's test script bounds VIEWER_TEST_CONCURRENCY: only 2 changes anything", (t) => {
  // apps/viewer's real `test` script, with `tsx` replaced by a stub that prints its argv.
  const stubDir = mkdtempSync(join(tmpdir(), 'viewer-concurrency-'));
  t.after(() => rmSync(stubDir, { recursive: true, force: true }));
  writeFileSync(join(stubDir, 'tsx'), '#!/bin/sh\nprintf "%s\\n" "$@"\n');
  chmodSync(join(stubDir, 'tsx'), 0o755);
  const script = JSON.parse(readFileSync(join(VIEWER, 'package.json'), 'utf8')).scripts.test;
  const { VIEWER_TEST_CONCURRENCY: _drop, ...baseEnv } = process.env;
  const concurrencyArgs = (extraEnv) => {
    const r = spawnSync('sh', ['-c', script], {
      cwd: VIEWER,
      encoding: 'utf8',
      env: { ...baseEnv, PATH: `${stubDir}:${baseEnv.PATH}`, TEST_SHARDS: '', TEST_SHARD: '', TEST_PATTERN: '', ...extraEnv },
    });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.split('\n').filter((a) => a.startsWith('--test-concurrency=')); // @source-text-assertion-ok filters the argv a stub tsx received, not a source file
  };
  // 4 is what raced #3060's fixture; 3 is unmeasured. Both stay at 1.
  for (const [v, want] of [[undefined, '1'], ['', '1'], ['1', '1'], ['2', '2'], ['3', '1'], ['4', '1'], ['5', '1'], ['8', '1'], [' 2', '1'], ['2 ', '1'], ['two', '1'], ['0', '1'], ['-1', '1'], ['2;rm', '1']]) {
    const env = v === undefined ? {} : { VIEWER_TEST_CONCURRENCY: v };
    assert.deepEqual(concurrencyArgs(env), [`--test-concurrency=${want}`], JSON.stringify(v));
  }
});

test('the viewer gate uses the concurrency variable and the same duration-packed shards for tests and retries', async () => {
  const { parse } = await import('yaml');
  const viewerJob = parse(readFileSync(join(ROOT, '.github/workflows/test.yml'), 'utf8')).jobs['viewer-tests'];
  const env = viewerJob.steps.find((s) => s.id === 'viewer_tests').env;
  // GitHub Actions expressions, compared as written.
  // eslint-disable-next-line no-template-curly-in-string
  assert.equal(env.VIEWER_TEST_CONCURRENCY, '${{ vars.VIEWER_TEST_CONCURRENCY }}');
  // eslint-disable-next-line no-template-curly-in-string
  assert.equal(viewerJob['timeout-minutes'], "${{ vars.VIEWER_TEST_CONCURRENCY == '2' && 25 || 35 }}");
  const { shards } = manifest;
  assert.deepEqual(viewerJob.strategy.matrix.shard, Array.from({ length: shards }, (_, shard) => shard));
  const retryEnv = viewerJob.steps.find((s) => s.id === 'viewer_retry').env;
  assert.equal(env.TEST_SHARDS, String(shards));
  assert.equal(retryEnv.TEST_SHARDS, env.TEST_SHARDS);
  assert.equal(retryEnv.TEST_SHARD, env.TEST_SHARD);
  assert.equal(retryEnv.VIEWER_TEST_CONCURRENCY, env.VIEWER_TEST_CONCURRENCY);
  // upload-artifact refuses a name two matrix shards share.
  const artifact = viewerJob.steps.find((s) => s.name === 'Upload the retry record');
  // eslint-disable-next-line no-template-curly-in-string
  assert.equal(artifact.with.name, 'shard-retry-viewer-${{ matrix.shard }}');
});
