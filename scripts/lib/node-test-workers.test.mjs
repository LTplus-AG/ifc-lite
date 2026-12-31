/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #15207: `node --test` and `tsx --test` must not exceed a nested cgroup v2 CPU limit. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  buildNodeTestArgs,
  hasExplicitTestConcurrency,
  nodeTestConcurrency,
} from './node-test-workers.mjs';
import { resolveTestRunner, runNodeTest } from '../run-node-test.mjs';

/** A synthetic cgroup v2 tree on disk: `files` maps a cgroup path to its cpu.max text, or null for an unreadable one. */
function tree(t, group, files) {
  const dir = mkdtempSync(join(tmpdir(), 'node-test-cgroup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'fs');
  for (const [path, text] of Object.entries(files)) {
    const file = join(root, path, 'cpu.max');
    mkdirSync(text === null ? file : join(root, path), { recursive: true });
    if (text !== null) writeFileSync(file, text);
  }
  const self = join(dir, 'self');
  writeFileSync(self, `0::${group}\n`);
  return { root, self };
}

test('a nested job limit inside a larger group caps --test-concurrency', (t) => {
  const paths = tree(t, '/host/builds/job', {
    'host/builds/job': '400000 100000\n',
    'host/builds': '1600000 100000\n',
    host: 'max 100000\n',
  });
  assert.equal(nodeTestConcurrency({ available: 12, ...paths }), 3);
  assert.deepEqual(
    buildNodeTestArgs(['--test', 'src/a.test.ts', 'src/b.test.ts'], { available: 12, ...paths }),
    ['--test', '--test-concurrency=3', 'src/a.test.ts', 'src/b.test.ts'],
  );
  assert.deepEqual(
    buildNodeTestArgs(
      ['--tsconfig', 'tests/tsconfig.json', '--test', 'tests/api/**/*.test.ts'],
      { available: 12, ...paths },
    ),
    ['--tsconfig', 'tests/tsconfig.json', '--test', '--test-concurrency=3', 'tests/api/**/*.test.ts'],
  );
  assert.deepEqual(
    buildNodeTestArgs(
      ['--experimental-strip-types', '--test', 'test/a.test.mjs'],
      { available: 12, ...paths },
    ),
    ['--experimental-strip-types', '--test', '--test-concurrency=3', 'test/a.test.mjs'],
  );
});

test('a smaller limit on an outer cgroup decides --test-concurrency', (t) => {
  const paths = tree(t, '/outer/job', {
    'outer/job': '800000 100000\n',
    outer: '200000 100000\n',
  });
  assert.equal(nodeTestConcurrency({ available: 12, ...paths }), 1);
  assert.deepEqual(
    buildNodeTestArgs(['--test', 'src/a.test.ts'], { available: 12, ...paths }),
    ['--test', '--test-concurrency=1', 'src/a.test.ts'],
  );
});

test('part of a CPU still gets concurrency 1', (t) => {
  const paths = tree(t, '/job', { job: '50000 100000\n' });
  assert.equal(nodeTestConcurrency({ available: 12, ...paths }), 1);
  assert.deepEqual(
    buildNodeTestArgs(['--test', 'src/a.test.ts'], { available: 12, ...paths }),
    ['--test', '--test-concurrency=1', 'src/a.test.ts'],
  );
});

test('explicit --test-concurrency from the caller always wins', (t) => {
  const paths = tree(t, '/host/builds/job', {
    'host/builds/job': '400000 100000\n',
    'host/builds': '1600000 100000\n',
  });
  const equalsArgs = ['--test', 'src/a.test.ts', '--test-concurrency=2'];
  const splitArgs = ['--test', '--test-concurrency', '2', 'src/a.test.ts'];
  assert.equal(hasExplicitTestConcurrency(equalsArgs), true);
  assert.equal(hasExplicitTestConcurrency(splitArgs), true);
  assert.deepEqual(buildNodeTestArgs(equalsArgs, { available: 12, ...paths }), equalsArgs);
  assert.deepEqual(buildNodeTestArgs(splitArgs, { available: 12, ...paths }), splitArgs);
});

test('arguments after -- are positional and do not suppress concurrency capping', (t) => {
  const paths = tree(t, '/host/builds/job', {
    'host/builds/job': '400000 100000\n',
    'host/builds': '1600000 100000\n',
  });
  const args = ['--test', 'src/a.test.ts', '--', '--test-concurrency=2'];
  assert.equal(hasExplicitTestConcurrency(args), false);
  assert.deepEqual(
    buildNodeTestArgs(args, { available: 12, ...paths }),
    ['--test', '--test-concurrency=3', 'src/a.test.ts', '--', '--test-concurrency=2'],
  );
});

test('non-Linux hosts, unthrottled cgroups, and matching Node limits keep args unchanged', (t) => {
  const missing = join(tmpdir(), 'no-node-test-cgroups-here');
  const noCgroup = { available: 12, root: missing, self: join(missing, 'self') };
  assert.equal(nodeTestConcurrency(noCgroup), undefined);
  assert.deepEqual(buildNodeTestArgs(['--test', 'src/a.test.ts'], noCgroup), ['--test', 'src/a.test.ts']);

  const unlimited = tree(t, '/job', { job: 'max 100000\n' });
  assert.equal(nodeTestConcurrency({ available: 12, ...unlimited }), undefined);
  assert.deepEqual(
    buildNodeTestArgs(['--test', 'src/a.test.ts'], { available: 12, ...unlimited }),
    ['--test', 'src/a.test.ts'],
  );

  const alreadySeen = tree(t, '/job', { job: '400000 100000\n' });
  assert.equal(nodeTestConcurrency({ available: 4, ...alreadySeen }), undefined);
  assert.deepEqual(
    buildNodeTestArgs(['--test', 'src/a.test.ts'], { available: 4, ...alreadySeen }),
    ['--test', 'src/a.test.ts'],
  );

  assert.deepEqual(
    buildNodeTestArgs(['src/index.ts'], { available: 12, ...alreadySeen }),
    ['src/index.ts'],
  );
});

test('runNodeTest resolves workspace tsx, forwards capped args, and propagates exit codes', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'run-node-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const pkgDir = join(dir, 'packages', 'demo');
  const tsxDir = join(dir, 'node_modules', 'tsx');
  mkdirSync(pkgDir, { recursive: true });
  mkdirSync(tsxDir, { recursive: true });

  const captureFile = join(dir, 'captured-args.json');
  writeFileSync(
    join(tsxDir, 'cli.mjs'),
    `import { writeFileSync } from 'node:fs';\n` +
      `writeFileSync(process.env.CAPTURE_FILE, JSON.stringify(process.argv.slice(2)));\n` +
      `process.exit(Number(process.env.EXIT_CODE ?? '0'));\n`,
  );
  writeFileSync(
    join(tsxDir, 'package.json'),
    JSON.stringify({ name: 'tsx', bin: { tsx: 'cli.mjs' } }),
  );

  const resolved = resolveTestRunner('tsx', pkgDir, dir);
  assert.equal(resolved.bin, process.execPath);
  assert.deepEqual(resolved.prefix, [join(tsxDir, 'cli.mjs')]);
  assert.throws(() => resolveTestRunner('vitest', pkgDir, dir), /unsupported runner/);

  const nestedPaths = tree(t, '/host/builds/job', {
    'host/builds/job': '400000 100000\n',
    'host/builds': '1600000 100000\n',
  });
  const code = await runNodeTest('tsx', ['--test', 'src/a.test.ts'], {
    cwd: pkgDir,
    repoRoot: dir,
    env: { ...process.env, CAPTURE_FILE: captureFile, EXIT_CODE: '0' },
    available: 12,
    ...nestedPaths,
  });
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(readFileSync(captureFile, 'utf8')), [
    '--test',
    '--test-concurrency=3',
    'src/a.test.ts',
  ]);

  const missing = join(dir, 'no-cgroups');
  const failCode = await runNodeTest('tsx', ['--test', 'src/a.test.ts'], {
    cwd: pkgDir,
    repoRoot: dir,
    env: { ...process.env, CAPTURE_FILE: captureFile, EXIT_CODE: '7' },
    available: 12,
    root: missing,
    self: join(missing, 'self'),
  });
  assert.equal(failCode, 7);
  assert.deepEqual(JSON.parse(readFileSync(captureFile, 'utf8')), ['--test', 'src/a.test.ts']);

  const realTest = join(pkgDir, 'pass.test.mjs');
  const ranMarker = join(dir, 'node-test-ran.txt');
  writeFileSync(
    realTest,
    `import { writeFileSync } from 'node:fs';\n` +
      `import { test } from 'node:test';\n` +
      `import assert from 'node:assert/strict';\n` +
      `test('ok', () => {\n` +
      `  writeFileSync(process.env.RAN_MARKER, 'ran');\n` +
      `  assert.equal(1 + 1, 2);\n` +
      `});\n`,
  );
  const cleanEnv = { ...process.env };
  delete cleanEnv.NODE_TEST_CONTEXT;
  const nodeCode = await runNodeTest('node', ['--test', realTest], {
    cwd: pkgDir,
    repoRoot: dir,
    env: { ...cleanEnv, RAN_MARKER: ranMarker },
    available: 12,
    ...nestedPaths,
  });
  assert.equal(nodeCode, 0);
  assert.equal(readFileSync(ranMarker, 'utf8'), 'ran');
});
