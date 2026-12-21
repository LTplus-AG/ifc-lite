/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SHARD_COUNT, PINNED, ShardError, filesForShard, parseArgs } from './ci-scripts-test-shards.mjs';
import { buildCodegen } from './check-codegen-sync.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const SHARD_SCRIPT = join(REPO_ROOT, 'scripts/ci-scripts-test-shards.mjs');
const ALL_FILES = [...PINNED, 'scripts/other.test.mjs'];

function withTempDir(prefix, fn) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function writeStubTests(root, bodies) {
  for (const [rel, content] of Object.entries(bodies)) {
    const file = join(root, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}

test('filesForShard and parseArgs preserve two-way shard split and reject invalid flags', () => {
  assert.equal(SHARD_COUNT, 2);
  const shard1 = filesForShard(ALL_FILES, 1, 2);
  const shard2 = filesForShard(ALL_FILES, 2, 2);
  assert.deepEqual(shard1, { files: [...PINNED], stale: [] });
  assert.deepEqual(shard2, { files: ['scripts/other.test.mjs'], stale: [] });
  assert.throws(() => filesForShard(ALL_FILES, 1, 3), ShardError);
  assert.deepEqual(parseArgs(['--shard=1', '--of=2', '--test-reporter=tap', ...ALL_FILES]), {
    shard: 1,
    total: 2,
    flags: ['--test-reporter=tap'],
    files: ALL_FILES,
  });
  assert.throws(() => parseArgs(['--shard=1', '--of=2', '--test-only', ...ALL_FILES]), ShardError);
});

test('PINNED isolates check-ci-path-coverage and DIST_WRITERS on shard 1 while routing the remaining heavy suites to shard 2', () => {
  for (const rel of PINNED) {
    assert.equal(existsSync(join(REPO_ROOT, rel)), true, `stale pin does not exist: ${rel}`);
  }
  const full = [
    ...new Set([
      ...PINNED,
      'scripts/check-ci-path-coverage.test.mjs',
      'scripts/check-unused-locals-baseline.test.mjs',
      'scripts/check-packed-workflows.test.mjs',
      'scripts/structural-capability-probes.test.mjs',
      'scripts/docs/build-api-reference.test.mjs',
      'scripts/check-codegen-sync.test.mjs',
    ]),
  ];
  const shard1 = filesForShard(full, 1, 2);
  const shard2 = filesForShard(full, 2, 2);
  assert.deepEqual(shard1.stale, []);
  assert.equal(shard1.files.length + shard2.files.length, full.length);
  assert.ok(shard1.files.includes('scripts/check-ci-path-coverage.test.mjs'));
  assert.ok(shard1.files.includes('scripts/docs/build-api-reference.test.mjs'));
  assert.ok(shard1.files.includes('scripts/check-codegen-sync.test.mjs'));
  assert.ok(shard2.files.includes('scripts/check-unused-locals-baseline.test.mjs'));
  assert.ok(shard2.files.includes('scripts/check-packed-workflows.test.mjs'));
  assert.ok(shard2.files.includes('scripts/structural-capability-probes.test.mjs'));
});

test('CI shard 1 sets IFCLITE_USE_PREBUILT_DIST=1 for child tests', () => {
  withTempDir('ifclite-shard-prebuilt-', (root) => {
    const envLog = join(root, 'seen-env.json');
    const stubBody = (rel) => `
      import { test } from 'node:test';
      import { appendFileSync } from 'node:fs';
      test(${JSON.stringify(rel)}, () => {
        appendFileSync(${JSON.stringify(envLog)}, JSON.stringify({ file: ${JSON.stringify(rel)}, val: process.env.IFCLITE_USE_PREBUILT_DIST ?? null }) + '\\n');
      });
    `;
    const files = Object.fromEntries(ALL_FILES.map((rel) => [rel, stubBody(rel)]));
    writeStubTests(root, files);
    const run = spawnSync(process.execPath, [SHARD_SCRIPT, '--shard=1', '--of=2', ...ALL_FILES], {
      cwd: root,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: process.env.HOME, CI: 'true' },
    });
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
    const records = readFileSync(envLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(records.length, PINNED.length);
    for (const rec of records) assert.equal(rec.val, '1', `expected IFCLITE_USE_PREBUILT_DIST=1 in ${rec.file}`);
  });
});

test('local shard 1 and CI override IFCLITE_USE_PREBUILT_DIST=0 serialize dist-writing tests', () => {
  for (const [label, extraEnv] of [
    ['local (CI unset)', { CI: '' }],
    ['CI with IFCLITE_USE_PREBUILT_DIST=0', { CI: 'true', IFCLITE_USE_PREBUILT_DIST: '0' }],
  ]) {
    withTempDir('ifclite-shard-serial-', (root) => {
      const lockFile = join(root, 'active.lock');
      const overlapStub = (rel) => `
        import { test } from 'node:test';
        import { writeFileSync, rmSync } from 'node:fs';
        test(${JSON.stringify(rel)}, () => {
          writeFileSync(${JSON.stringify(lockFile)}, ${JSON.stringify(rel)}, { flag: 'wx' });
          try {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
          } finally {
            rmSync(${JSON.stringify(lockFile)});
          }
        });
      `;
      const pair = ['scripts/docs/build-api-reference.test.mjs', 'scripts/check-ci-path-coverage.test.mjs'];
      writeStubTests(root, Object.fromEntries(pair.map((rel) => [rel, overlapStub(rel)])));
      const run = spawnSync(process.execPath, [SHARD_SCRIPT, '--shard=1', '--of=2', ...pair], {
        cwd: root,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: process.env.HOME, ...extraEnv },
      });
      assert.equal(run.status, 0, `${label} overlapped concurrently:\n${run.stdout}\n${run.stderr}`);
      assert.equal(existsSync(lockFile), false);
    });
  }
});

test('buildCodegen honors IFCLITE_USE_PREBUILT_DIST=1 and fails closed when prebuilt files are missing', () => {
  const prevFlag = process.env.IFCLITE_USE_PREBUILT_DIST;
  const prevPath = process.env.PATH;
  process.env.IFCLITE_USE_PREBUILT_DIST = '1';
  try {
    withTempDir('ifclite-codegen-prebuilt-', (root) => {
      const binDir = join(root, 'bin');
      mkdirSync(binDir, { recursive: true });
      const fakePnpm = join(binDir, 'pnpm');
      writeFileSync(fakePnpm, '#!/bin/sh\necho fake-pnpm-invoked >&2\nexit 99\n');
      chmodSync(fakePnpm, 0o755);
      process.env.PATH = `${binDir}:${prevPath ?? ''}`;
      assert.throws(() => buildCodegen(root), /Missing prebuilt packages\/codegen\/dist\/cli\.js/);
      mkdirSync(join(root, 'packages/codegen/dist'), { recursive: true });
      writeFileSync(join(root, 'packages/codegen/dist/cli.js'), '');
      assert.throws(() => buildCodegen(root), /Missing prebuilt packages\/data\/dist\/index\.js/);
      mkdirSync(join(root, 'packages/data/dist'), { recursive: true });
      writeFileSync(join(root, 'packages/data/dist/index.js'), '');
      assert.throws(() => buildCodegen(root), /Missing prebuilt packages\/encoding\/dist\/index\.js/);
      mkdirSync(join(root, 'packages/encoding/dist'), { recursive: true });
      writeFileSync(join(root, 'packages/encoding/dist/index.js'), '');
      // Fake pnpm exits 99, so this succeeds only if prebuilt dists bypass pnpm.
      assert.doesNotThrow(() => buildCodegen(root));
    });
  } finally {
    if (prevFlag === undefined) delete process.env.IFCLITE_USE_PREBUILT_DIST;
    else process.env.IFCLITE_USE_PREBUILT_DIST = prevFlag;
    if (prevPath === undefined) delete process.env.PATH;
    else process.env.PATH = prevPath;
  }
});

test('build-api-reference skips turbo build only on --no-build / IFCLITE_USE_PREBUILT_DIST=1 and rejects unknown flags', () => {
  withTempDir('ifclite-api-ref-flags-', (root) => {
    for (const rel of [
      'scripts/docs/build-api-reference.mjs',
      'scripts/lib/public-entrypoints.mjs',
      'scripts/consumer/packed-packages.mjs',
    ]) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      copyFileSync(join(REPO_ROOT, rel), join(root, rel));
    }
    symlinkSync(join(REPO_ROOT, 'node_modules'), join(root, 'node_modules'));
    mkdirSync(join(root, 'packages/sample'), { recursive: true });
    writeFileSync(join(root, 'packages/sample/package.json'), JSON.stringify({
      name: '@ifc-lite/sample',
      version: '0.0.0',
      exports: { '.': './dist/index.js' },
    }));
    const binDir = join(root, 'bin');
    const marker = join(root, 'pnpm-ran');
    mkdirSync(binDir, { recursive: true });
    const fakePnpm = join(binDir, 'pnpm');
    writeFileSync(fakePnpm, `#!/bin/sh\necho ran > ${JSON.stringify(marker)}\nexit 99\n`);
    chmodSync(fakePnpm, 0o755);

    const runScript = (args, extraEnv = {}) => {
      rmSync(marker, { force: true });
      return spawnSync(process.execPath, [join(root, 'scripts/docs/build-api-reference.mjs'), ...args], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, IFCLITE_USE_PREBUILT_DIST: '', ...extraEnv },
      });
    };

    const noBuild = runScript(['--no-build']);
    assert.notEqual(noBuild.status, 0);
    assert.equal(existsSync(marker), false, '--no-build must skip pnpm build');
    assert.match(`${noBuild.stdout}${noBuild.stderr}`, /@ifc-lite\/sample/);

    const envPrebuilt = runScript([], { IFCLITE_USE_PREBUILT_DIST: '1' });
    assert.notEqual(envPrebuilt.status, 0);
    assert.equal(existsSync(marker), false, 'IFCLITE_USE_PREBUILT_DIST=1 must skip pnpm build');
    assert.match(`${envPrebuilt.stdout}${envPrebuilt.stderr}`, /@ifc-lite\/sample/);

    const control = runScript([]);
    assert.notEqual(control.status, 0);
    assert.equal(existsSync(marker), true, 'positive control: default run must invoke pnpm build');
    assert.match(`${control.stdout}${control.stderr}`, /pnpm failed \(99\)/);

    const bogus = runScript(['--bogus']);
    assert.notEqual(bogus.status, 0);
    assert.equal(existsSync(marker), false, 'unknown flag must fail before pnpm build');
    assert.match(`${bogus.stdout}${bogus.stderr}`, /Unknown option\(s\): --bogus/);
  });
});
