/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Bounded regression tests for #15067: a test in one workspace package that
 * loads another workspace package from built `dist/` must not stay falsely
 * green when the dependency's production source is reverted.
 *
 * Covers control rebuild, unbuildable stale dist, reverted build failure,
 * genuine UNOBSERVED, plus B1 (new branch dep), B2 (preserve valid own-src
 * witness alongside unbuildable dep), B3 (transitive topological build order),
 * B4 (unreverted bundling intermediate), B5 (restore hooks run on git restore
 * failure without leaking backups), and stale `tsconfig.tsbuildinfo` cleanup.
 *
 * Drives `scripts/check-test-revert-oracle.mjs` through its CLI so the test
 * stays loadable when the revert oracle reverts this change itself.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const ORACLE = resolve(import.meta.dirname, '..', 'check-test-revert-oracle.mjs');

const COPY_BUILD = "node -e \"const fs=require('node:fs');fs.mkdirSync('dist',{recursive:true});fs.writeFileSync('dist/index.js',fs.readFileSync('src/calc.js','utf8'))\"";
const BUNDLE_BUILD = "node -e \"const fs=require('node:fs');fs.mkdirSync('dist',{recursive:true});fs.writeFileSync('dist/index.js',fs.readFileSync('../'+process.argv[1]+'/dist/index.js','utf8')+fs.readFileSync('src/calc.js','utf8'))\" ";
const BUGGY = '// BUGGY\nexport function compute(x) { return x; }\n';
const FIXED = '// FIXED\nexport function compute(x) { return x * 2; }\n';

const pkgManifest = (name, deps = {}, build = COPY_BUILD) => ({
  name: `@fixture/${name}`,
  version: '1.0.0',
  type: 'module',
  main: './dist/index.js',
  exports: { '.': './dist/index.js' },
  ...(build ? { scripts: { build, test: 'node --test' } } : { scripts: { test: 'node --test' } }),
  ...(Object.keys(deps).length ? { dependencies: deps } : {}),
});

const consumerTest = (dep) =>
  `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { compute } from '@fixture/${dep}';\ntest('observes fix via dist', () => { assert.equal(compute(21), 42); });\n`;

function createFixtureRepo(t, { before, after, links, buildAtHead = [], seed = null }) {
  const dir = mkdtempSync(join(tmpdir(), 'revert-oracle-cross-dist-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout;
  };
  const writeFiles = (map) => {
    for (const [rel, content] of Object.entries(map)) {
      const full = join(dir, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
    }
  };

  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'oracle@example.invalid');
  git('config', 'user.name', 'oracle');
  writeFiles({
    '.gitignore': 'dist/\nnode_modules/\n*.tsbuildinfo\n',
    'pnpm-workspace.yaml': "packages:\n  - 'packages/*'\n",
    'package.json': { name: 'fixture-root', private: true },
    ...before,
  });
  mkdirSync(join(dir, 'node_modules', '@fixture'), { recursive: true });
  for (const name of links) {
    symlinkSync(join(dir, 'packages', name), join(dir, 'node_modules', '@fixture', name), 'dir');
  }
  git('add', '.');
  git('commit', '-qm', 'base');
  git('checkout', '-qb', 'feature');
  writeFiles(after);
  git('add', '.');
  git('commit', '-qm', 'head');

  for (const name of buildAtHead) {
    const r = spawnSync('pnpm', ['run', 'build'], { cwd: join(dir, 'packages', name), encoding: 'utf8' });
    assert.equal(r.status, 0, `seed build ${name} failed: ${r.stderr}`);
  }
  if (seed) seed(dir);
  return { dir, git };
}

function runOracle(repoDir, extraEnv = null) {
  const env = { ...process.env, ...extraEnv };
  delete env.NODE_TEST_CONTEXT;
  const res = spawnSync(
    process.execPath,
    [ORACLE, '--root', repoDir, '--base', 'main', '--head', 'HEAD', '--ci', '--json'],
    { cwd: repoDir, env, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  );
  const out = res.stdout ?? '';
  const idx = out.lastIndexOf('\n{\n');
  assert.notEqual(idx, -1, `oracle emitted no JSON record:\nSTDOUT:\n${out}\nSTDERR:\n${res.stderr}`);
  return { status: res.status, stdout: out, stderr: res.stderr ?? '', record: JSON.parse(out.slice(idx + 1)) };
}

test('#15067: rebuilds reverted workspace dependency dist so cross-package test observes the revert and restores dist', (t) => {
  const headDist = `${FIXED}// head-marker\n`;
  const repo = createFixtureRepo(t, {
    before: {
      'packages/producer/package.json': pkgManifest('producer'),
      'packages/producer/src/calc.js': BUGGY,
      'packages/consumer/package.json': pkgManifest('consumer', { '@fixture/producer': 'workspace:*' }),
    },
    after: {
      'packages/producer/src/calc.js': FIXED,
      'packages/consumer/test/calc.test.mjs': consumerTest('producer'),
    },
    links: ['producer'],
    seed: (dir) => {
      mkdirSync(join(dir, 'packages/producer/dist'), { recursive: true });
      writeFileSync(join(dir, 'packages/producer/dist/index.js'), headDist);
    },
  });
  const run = runOracle(repo.dir);
  assert.equal(run.status, 0, `${run.record.verdict}: ${run.record.reason}`);
  assert.equal(run.record.verdict, 'OBSERVED');
  assert.equal(readFileSync(join(repo.dir, 'packages/producer/dist/index.js'), 'utf8'), headDist);
  assert.equal(repo.git('status', '--porcelain').trim(), '');
});

test('#15067: reports INCONCLUSIVE capability gap naming test and package when stale dist cannot be rebuilt', (t) => {
  const repo = createFixtureRepo(t, {
    before: {
      'packages/producer/package.json': pkgManifest('producer', {}, null),
      'packages/producer/src/calc.js': BUGGY,
      'packages/consumer/package.json': pkgManifest('consumer', { '@fixture/producer': 'workspace:*' }),
    },
    after: {
      'packages/producer/src/calc.js': FIXED,
      'packages/consumer/test/calc.test.mjs': consumerTest('producer'),
    },
    links: ['producer'],
    seed: (dir) => {
      mkdirSync(join(dir, 'packages/producer/dist'), { recursive: true });
      writeFileSync(join(dir, 'packages/producer/dist/index.js'), FIXED);
    },
  });
  const run = runOracle(repo.dir);
  assert.equal(run.status, 3);
  assert.equal(run.record.verdict, 'INCONCLUSIVE');
  assert.match(run.record.reason, /packages\/consumer\/test\/calc\.test\.mjs/);
  assert.match(run.record.reason, /@fixture\/producer/);
  assert.equal(readFileSync(join(repo.dir, 'packages/producer/dist/index.js'), 'utf8'), FIXED);
});

test('#15067: reports REVERT-BROKE-BUILD when reverted dependency build fails and restores dist', (t) => {
  const failOnBuggy = "node -e \"const fs=require('node:fs');const s=fs.readFileSync('src/calc.js','utf8');if(s.includes('BUGGY'))process.exit(1);fs.mkdirSync('dist',{recursive:true});fs.writeFileSync('dist/index.js',s);\"";
  const repo = createFixtureRepo(t, {
    before: {
      'packages/producer/package.json': pkgManifest('producer', {}, failOnBuggy),
      'packages/producer/src/calc.js': BUGGY,
      'packages/consumer/package.json': pkgManifest('consumer', { '@fixture/producer': 'workspace:*' }),
    },
    after: {
      'packages/producer/src/calc.js': FIXED,
      'packages/consumer/test/calc.test.mjs': consumerTest('producer'),
    },
    links: ['producer'],
    buildAtHead: ['producer'],
  });
  const run = runOracle(repo.dir);
  assert.equal(run.status, 3);
  assert.equal(run.record.verdict, 'REVERT-BROKE-BUILD');
  assert.equal(readFileSync(join(repo.dir, 'packages/producer/dist/index.js'), 'utf8'), FIXED);
});

test('#15067: genuine UNOBSERVED cross-package test still reports UNOBSERVED after dependency rebuild', (t) => {
  const repo = createFixtureRepo(t, {
    before: {
      'packages/producer/package.json': pkgManifest('producer'),
      'packages/producer/src/calc.js': BUGGY,
      'packages/consumer/package.json': pkgManifest('consumer', { '@fixture/producer': 'workspace:*' }),
    },
    after: {
      'packages/producer/src/calc.js': FIXED,
      'packages/consumer/test/calc.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { compute } from '@fixture/producer';\ntest('trivial', () => { assert.equal(typeof compute, 'function'); });\n",
    },
    links: ['producer'],
    buildAtHead: ['producer'],
  });
  const run = runOracle(repo.dir);
  assert.equal(run.status, 1);
  assert.equal(run.record.verdict, 'UNOBSERVED');
});

test('#15067 B1: uses union of HEAD and reverted manifests so a newly-added branch dependency is still rebuilt', (t) => {
  const repo = createFixtureRepo(t, {
    before: {
      'packages/producer/package.json': pkgManifest('producer'),
      'packages/producer/src/calc.js': BUGGY,
      'packages/consumer/package.json': pkgManifest('consumer'),
    },
    after: {
      'packages/producer/src/calc.js': FIXED,
      'packages/consumer/package.json': pkgManifest('consumer', { '@fixture/producer': 'workspace:*' }),
      'packages/consumer/test/calc.test.mjs': consumerTest('producer'),
    },
    links: ['producer'],
    buildAtHead: ['producer'],
  });
  const run = runOracle(repo.dir);
  assert.equal(run.status, 0, `${run.record.verdict}: ${run.record.reason}`);
  assert.equal(run.record.verdict, 'OBSERVED');
});

test('#15067 B2: preserves a valid witness on consumer own src even when a reverted transitive dep is unbuildable', (t) => {
  const ownTest = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { localCompute } from '../src/calc.js';\ntest('own src', () => { assert.equal(localCompute(21), 42); });\n";
  const repo = createFixtureRepo(t, {
    before: {
      'packages/producer/package.json': pkgManifest('producer', {}, null),
      'packages/producer/src/calc.js': BUGGY,
      'packages/consumer/package.json': pkgManifest('consumer', { '@fixture/producer': 'workspace:*' }),
      'packages/consumer/src/calc.js': BUGGY.replace('compute', 'localCompute'),
    },
    after: {
      'packages/producer/src/calc.js': FIXED,
      'packages/consumer/src/calc.js': FIXED.replace('compute', 'localCompute'),
      'packages/consumer/test/calc.test.mjs': ownTest,
    },
    links: ['producer'],
    seed: (dir) => {
      mkdirSync(join(dir, 'packages/producer/dist'), { recursive: true });
      writeFileSync(join(dir, 'packages/producer/dist/index.js'), FIXED);
    },
  });
  const run = runOracle(repo.dir);
  assert.equal(run.status, 0, `${run.record.verdict}: ${run.record.reason}`);
  assert.equal(run.record.verdict, 'OBSERVED');
});

test('#15067 B3: builds reverted packages in full transitive topological order across unreverted intermediates', (t) => {
  const checkOrderBuild = "node -e \"import('@fixture/mid').then(m=>{const fs=require('node:fs');const s=fs.readFileSync('src/calc.js','utf8');if(s.includes('OLD')&&m.compute(1)!==1){console.error('a built before z');process.exit(1)}fs.mkdirSync('dist',{recursive:true});fs.writeFileSync('dist/index.js',s)})\"";
  const repo = createFixtureRepo(t, {
    before: {
      'packages/z/package.json': pkgManifest('z'),
      'packages/z/src/calc.js': BUGGY,
      'packages/mid/package.json': pkgManifest('mid', { '@fixture/z': 'workspace:*' }),
      'packages/mid/src/calc.js': "export * from '@fixture/z';\n",
      'packages/a/package.json': pkgManifest('a', { '@fixture/mid': 'workspace:*' }, checkOrderBuild),
      'packages/a/src/calc.js': "// OLD\nexport { compute } from '@fixture/mid';\n",
      'packages/c/package.json': pkgManifest('c', { '@fixture/a': 'workspace:*' }),
    },
    after: {
      'packages/z/src/calc.js': FIXED,
      'packages/a/src/calc.js': "// NEW\nexport { compute } from '@fixture/mid';\n",
      'packages/c/test/calc.test.mjs': consumerTest('a'),
    },
    links: ['z', 'mid', 'a'],
    buildAtHead: ['z', 'mid', 'a'],
  });
  const run = runOracle(repo.dir);
  assert.equal(run.status, 0, `${run.record.verdict}: ${run.record.reason}`);
  assert.equal(run.record.verdict, 'OBSERVED');
});

test('#15067 B4: rebuilds unreverted intermediate packages that bundle a reverted leaf dependency', (t) => {
  const repo = createFixtureRepo(t, {
    before: {
      'packages/producer/package.json': pkgManifest('producer'),
      'packages/producer/src/calc.js': BUGGY,
      'packages/mid/package.json': pkgManifest('mid', { '@fixture/producer': 'workspace:*' }, `${BUNDLE_BUILD}producer`),
      'packages/mid/src/calc.js': '\n',
      'packages/consumer/package.json': pkgManifest('consumer', { '@fixture/mid': 'workspace:*' }),
    },
    after: {
      'packages/producer/src/calc.js': FIXED,
      'packages/consumer/test/calc.test.mjs': consumerTest('mid'),
    },
    links: ['producer', 'mid'],
    buildAtHead: ['producer', 'mid'],
  });
  const run = runOracle(repo.dir);
  assert.equal(run.status, 0, `${run.record.verdict}: ${run.record.reason}`);
  assert.equal(run.record.verdict, 'OBSERVED');
});

test('#15067 B5 & tsbuildinfo: restores dist without leaking backup dirs on git restore failure, and clears/restores *.tsbuildinfo', (t) => {
  const dirtyBuild = "node -e \"const fs=require('node:fs');fs.mkdirSync('dist',{recursive:true});const s=fs.readFileSync('src/calc.js','utf8');fs.writeFileSync('dist/index.js',s);if(s.includes('BUGGY'))fs.writeFileSync('src/calc.js','DIRTY');\"";
  const beforeBackups = readdirSync(tmpdir()).filter((n) => n.startsWith('revert-oracle-dist-')).length;
  const repo1 = createFixtureRepo(t, {
    before: {
      'packages/producer/package.json': pkgManifest('producer', {}, dirtyBuild),
      'packages/producer/src/calc.js': BUGGY,
      'packages/consumer/package.json': pkgManifest('consumer', { '@fixture/producer': 'workspace:*' }),
    },
    after: {
      'packages/producer/src/calc.js': FIXED,
      'packages/consumer/test/calc.test.mjs': consumerTest('producer'),
    },
    links: ['producer'],
    buildAtHead: ['producer'],
  });
  const run1 = runOracle(repo1.dir);
  assert.equal(run1.status, 5);
  assert.equal(run1.record.verdict, 'RESTORE-FAILED');
  assert.equal(readFileSync(join(repo1.dir, 'packages/producer/dist/index.js'), 'utf8'), FIXED, 'dist must still be restored even when git restore fails');
  const afterBackups = readdirSync(tmpdir()).filter((n) => n.startsWith('revert-oracle-dist-')).length;
  assert.equal(afterBackups, beforeBackups, 'backup temp dirs must not leak on git restore failure');

  // Verify untracked *.tsbuildinfo is cleared before reverted build and restored afterward.
  const tsBuildInfoBuild = "node -e \"const fs=require('node:fs');if(fs.existsSync('tsconfig.tsbuildinfo'))process.exit(0);fs.mkdirSync('dist',{recursive:true});fs.writeFileSync('dist/index.js',fs.readFileSync('src/calc.js','utf8'));fs.writeFileSync('tsconfig.tsbuildinfo','reverted-cache');\"";
  const repo2 = createFixtureRepo(t, {
    before: {
      'packages/producer/package.json': pkgManifest('producer', {}, tsBuildInfoBuild),
      'packages/producer/src/calc.js': BUGGY,
      'packages/consumer/package.json': pkgManifest('consumer', { '@fixture/producer': 'workspace:*' }),
    },
    after: {
      'packages/producer/src/calc.js': FIXED,
      'packages/consumer/test/calc.test.mjs': consumerTest('producer'),
    },
    links: ['producer'],
    seed: (dir) => {
      mkdirSync(join(dir, 'packages/producer/dist'), { recursive: true });
      writeFileSync(join(dir, 'packages/producer/dist/index.js'), FIXED);
      writeFileSync(join(dir, 'packages/producer/tsconfig.tsbuildinfo'), 'head-cache');
    },
  });
  const run2 = runOracle(repo2.dir);
  assert.equal(run2.status, 0, `${run2.record.verdict}: ${run2.record.reason}`);
  assert.equal(run2.record.verdict, 'OBSERVED');
  assert.equal(readFileSync(join(repo2.dir, 'packages/producer/tsconfig.tsbuildinfo'), 'utf8'), 'head-cache');
  assert.ok(existsSync(join(repo2.dir, 'packages/producer/dist/index.js')));
});

test('#15067 R1: refuses mixed HEAD+reverted failure as OBSERVED when run loads an unbuildable stale dependency', (t) => {
  const producerSrc = (field) => `export function compute(x) { return { ${field}: x }; }\n`;
  const unbuildableSrc = (field) => `import { compute as inner } from '@fixture/p';\nexport const compute = (x) => inner(x).${field} * 2;\n`;
  const repo = createFixtureRepo(t, {
    before: {
      'packages/p/package.json': pkgManifest('p'),
      'packages/p/src/calc.js': producerSrc('value'),
      'packages/u/package.json': pkgManifest('u', { '@fixture/p': 'workspace:*' }, null),
      'packages/u/src/calc.js': unbuildableSrc('value'),
      'packages/c/package.json': pkgManifest('c', { '@fixture/u': 'workspace:*' }),
    },
    after: {
      'packages/p/src/calc.js': producerSrc('v'),
      'packages/u/src/calc.js': unbuildableSrc('v'),
      'packages/c/test/calc.test.mjs': consumerTest('u'),
    },
    links: ['p', 'u'],
    buildAtHead: ['p'],
    seed: (dir) => {
      mkdirSync(join(dir, 'packages/u/dist'), { recursive: true });
      writeFileSync(join(dir, 'packages/u/dist/index.js'), unbuildableSrc('v'));
    },
  });
  const run = runOracle(repo.dir);
  assert.equal(run.status, 3, `expected INCONCLUSIVE (exit 3), got exit ${run.status} (${run.record.verdict}): ${run.record.reason}`);
  assert.equal(run.record.verdict, 'INCONCLUSIVE');
  assert.match(run.record.reason, /packages\/c\/test\/calc\.test\.mjs/);
  assert.match(run.record.reason, /@fixture\/u/);
});

test('#15067 R1b: checks baseline executionFiles too when a stale dep fails at link time in reverted run', (t) => {
  const producerSrc = (fn) => `export function ${fn}(x) { return x; }\n`;
  const unbuildableSrc = (fn) => `import { ${fn} } from '@fixture/p';\nexport const compute = (x) => ${fn}(x) * 2;\n`;
  const childLinkTest = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { spawnSync } from 'node:child_process';\ntest('child link', () => { const r = spawnSync(process.execPath, ['--input-type=module', '-e', \"import { compute } from '@fixture/u'; console.log(compute(21))\"], { encoding: 'utf8', cwd: import.meta.dirname }); assert.equal(r.stdout.trim(), '42'); });\n";
  const repo = createFixtureRepo(t, {
    before: {
      'packages/p/package.json': pkgManifest('p'),
      'packages/p/src/calc.js': producerSrc('value'),
      'packages/u/package.json': pkgManifest('u', { '@fixture/p': 'workspace:*' }, null),
      'packages/u/src/calc.js': unbuildableSrc('value'),
      'packages/c/package.json': pkgManifest('c', { '@fixture/u': 'workspace:*' }),
    },
    after: {
      'packages/p/src/calc.js': producerSrc('v'),
      'packages/u/src/calc.js': unbuildableSrc('v'),
      'packages/c/test/calc.test.mjs': childLinkTest,
    },
    links: ['p', 'u'],
    buildAtHead: ['p'],
    seed: (dir) => {
      mkdirSync(join(dir, 'packages/u/dist'), { recursive: true });
      writeFileSync(join(dir, 'packages/u/dist/index.js'), unbuildableSrc('v'));
    },
  });
  const run = runOracle(repo.dir);
  assert.equal(run.status, 3, `expected INCONCLUSIVE (exit 3), got exit ${run.status} (${run.record.verdict}): ${run.record.reason}`);
  assert.equal(run.record.verdict, 'INCONCLUSIVE');
  assert.match(run.record.reason, /packages\/c\/test\/calc\.test\.mjs/);
  assert.match(run.record.reason, /@fixture\/u/);
});

function makeFilteredPath(t, bins) {
  const dir = mkdtempSync(join(tmpdir(), 'revert-oracle-path-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of bins) {
    const which = spawnSync('which', [name], { encoding: 'utf8' });
    assert.equal(which.status, 0, `expected ${name} on PATH`);
    const target = which.stdout.trim().split('\n')[0];
    symlinkSync(target, join(dir, name));
  }
  return dir;
}

test('#15067 G1a: root test discovers workspace dist loaded dynamically through a local helper via baseline executionFiles', (t) => {
  const helperSrc = [
    "import { join } from 'node:path';",
    "import { pathToFileURL } from 'node:url';",
    "export async function loadPkg(root, name) {",
    "  return import(pathToFileURL(join(root, 'packages', name, 'dist/index.js')).href);",
    '}',
  ].join('\n') + '\n';
  const rootTestSrc = [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { loadPkg } from '../tests/lib/load-pkg.mjs';",
    "test('observes via helper', async () => {",
    "  const mod = await loadPkg(new URL('../', import.meta.url).pathname, 'p');",
    '  assert.equal(mod.compute(21), 42);',
    '});',
  ].join('\n') + '\n';
  const repo = createFixtureRepo(t, {
    before: {
      'packages/p/package.json': pkgManifest('p'),
      'packages/p/src/calc.js': BUGGY,
      'tests/lib/load-pkg.mjs': helperSrc,
    },
    after: {
      'packages/p/src/calc.js': FIXED,
      'scripts/helper-probe.test.mjs': rootTestSrc,
    },
    links: ['p'],
    buildAtHead: ['p'],
  });
  const run = runOracle(repo.dir);
  assert.equal(run.status, 0, `expected OBSERVED (exit 0), got exit ${run.status} (${run.record.verdict}): ${run.record.reason}`);
  assert.equal(run.record.verdict, 'OBSERVED');
});

test('#15067 G1b: root test discovers workspace dep statically through a local helper even when baseline executionFiles omits it', (t) => {
  const helperSrc = "import { compute } from '@fixture/p';\nif (process.env.RUN_CHECK === '1') console.log(compute(21));\n";
  const rootTestSrc = [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { spawnSync } from 'node:child_process';",
    "import { resolve } from 'node:path';",
    "const loadRef = () => import('../tests/helpers/static-load.mjs');",
    "test('observes via clean-env helper', () => {",
    "  assert.equal(typeof loadRef, 'function');",
    "  const helper = resolve(import.meta.dirname, '../tests/helpers/static-load.mjs');",
    "  const r = spawnSync(process.execPath, [helper], { encoding: 'utf8', env: { PATH: process.env.PATH, RUN_CHECK: '1' } });",
    "  assert.equal(r.stdout.trim(), '42');",
    '});',
  ].join('\n') + '\n';
  const repo = createFixtureRepo(t, {
    before: {
      'packages/p/package.json': pkgManifest('p'),
      'packages/p/src/calc.js': BUGGY,
      'tests/helpers/static-load.mjs': helperSrc,
    },
    after: {
      'packages/p/src/calc.js': FIXED,
      'scripts/helper-static.test.mjs': rootTestSrc,
    },
    links: ['p'],
    buildAtHead: ['p'],
  });
  const run = runOracle(repo.dir);
  assert.equal(run.status, 0, `expected OBSERVED (exit 0), got exit ${run.status} (${run.record.verdict}): ${run.record.reason}`);
  assert.equal(run.record.verdict, 'OBSERVED');
});

test('#15067 G1c: root test with incomplete helper dependency search reports INCONCLUSIVE, never UNOBSERVED', (t) => {
  const helperSrc = [
    "import { readFileSync } from 'node:fs';",
    "import { join } from 'node:path';",
    "export async function loadOptional(spec) { return import(spec); }",
    "export function readBuilt(root, name) {",
    "  return readFileSync(join(root, 'packages', name, 'dist/index.js'), 'utf8');",
    '}',
  ].join('\n') + '\n';
  const rootTestSrc = [
    "import { test } from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import { loadOptional, readBuilt } from '../tests/helpers/dynamic-load.mjs';",
    "test('reads built dist via helper with dynamic loader', () => {",
    "  assert.equal(typeof loadOptional, 'function');",
    "  const text = readBuilt(new URL('../', import.meta.url).pathname, 'p');",
    "  assert.match(text, /FIXED/);",
    '});',
  ].join('\n') + '\n';
  const repo = createFixtureRepo(t, {
    before: {
      'packages/p/package.json': pkgManifest('p'),
      'packages/p/src/calc.js': BUGGY,
      'tests/helpers/dynamic-load.mjs': helperSrc,
    },
    after: {
      'packages/p/src/calc.js': FIXED,
      'scripts/helper-dynamic.test.mjs': rootTestSrc,
    },
    links: ['p'],
    buildAtHead: ['p'],
  });
  const run = runOracle(repo.dir);
  assert.equal(run.status, 3, `expected INCONCLUSIVE (exit 3), got exit ${run.status} (${run.record.verdict}): ${run.record.reason}`);
  assert.equal(run.record.verdict, 'INCONCLUSIVE');
  assert.match(run.record.reason, /scripts\/helper-dynamic\.test\.mjs/);
  assert.match(run.record.reason, /dynamic import/);
});

test('#15067 G2a: falls back to npm when pnpm is missing from PATH (wrapper status 127)', (t) => {
  const repo = createFixtureRepo(t, {
    before: {
      'packages/p/package.json': pkgManifest('p'),
      'packages/p/src/calc.js': BUGGY,
      'packages/c/package.json': pkgManifest('c', { '@fixture/p': 'workspace:*' }),
    },
    after: {
      'packages/p/src/calc.js': FIXED,
      'packages/c/test/calc.test.mjs': consumerTest('p'),
    },
    links: ['p'],
    buildAtHead: ['p'],
  });
  const npmOnlyPath = makeFilteredPath(t, ['node', 'npm', 'git', 'sh']);
  const run = runOracle(repo.dir, { PATH: npmOnlyPath });
  assert.equal(run.status, 0, `expected OBSERVED (exit 0) via npm fallback, got exit ${run.status} (${run.record.verdict}): ${run.record.reason}`);
  assert.equal(run.record.verdict, 'OBSERVED');
});

test('#15067 G2b: reports INCONCLUSIVE when both pnpm and npm are missing from PATH', (t) => {
  const repo = createFixtureRepo(t, {
    before: {
      'packages/p/package.json': pkgManifest('p'),
      'packages/p/src/calc.js': BUGGY,
      'packages/c/package.json': pkgManifest('c', { '@fixture/p': 'workspace:*' }),
    },
    after: {
      'packages/p/src/calc.js': FIXED,
      'packages/c/test/calc.test.mjs': consumerTest('p'),
    },
    links: ['p'],
    buildAtHead: ['p'],
  });
  const noPkgMgrPath = makeFilteredPath(t, ['node', 'git', 'sh']);
  const run = runOracle(repo.dir, { PATH: noPkgMgrPath });
  assert.equal(run.status, 3, `expected INCONCLUSIVE (exit 3) when no package manager exists, got exit ${run.status} (${run.record.verdict}): ${run.record.reason}`);
  assert.equal(run.record.verdict, 'INCONCLUSIVE');
  assert.match(run.record.reason, /package manager.*unavailable/);
});

test('#15067 G3: failed cleanup of newly created *.tsbuildinfo reports RESTORE-FAILED and preserves backup', (t) => {
  const buildWithDirBuildInfo = "node -e \"const fs=require('node:fs');fs.mkdirSync('dist',{recursive:true});fs.writeFileSync('dist/index.js',fs.readFileSync('src/calc.js','utf8'));fs.mkdirSync('extra.tsbuildinfo',{recursive:true})\"";
  const repo = createFixtureRepo(t, {
    before: {
      'packages/p/package.json': pkgManifest('p', {}, buildWithDirBuildInfo),
      'packages/p/src/calc.js': BUGGY,
      'packages/c/package.json': pkgManifest('c', { '@fixture/p': 'workspace:*' }),
    },
    after: {
      'packages/p/src/calc.js': FIXED,
      'packages/c/test/calc.test.mjs': consumerTest('p'),
    },
    links: ['p'],
    seed: (dir) => {
      mkdirSync(join(dir, 'packages/p/dist'), { recursive: true });
      writeFileSync(join(dir, 'packages/p/dist/index.js'), FIXED);
    },
  });
  const run = runOracle(repo.dir);
  const match = run.stderr.match(/original built outputs preserved at: (\S+)/);
  try {
    assert.equal(run.status, 5, `expected RESTORE-FAILED (exit 5), got exit ${run.status} (${run.record.verdict}): ${run.record.reason}`);
    assert.equal(run.record.verdict, 'RESTORE-FAILED');
    assert.ok(match && existsSync(match[1]), `expected backup dir preserved and reported in stderr:\n${run.stderr}`);
  } finally {
    if (match) rmSync(match[1], { recursive: true, force: true });
  }
});

function writeFakePlaywright(repoDir, specFile) {
  const binDir = join(repoDir, 'node_modules', '.bin');
  mkdirSync(binDir, { recursive: true });
  const binPath = join(binDir, 'playwright');
  writeFileSync(
    binPath,
    `#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('Version 1.63.0'); process.exit(0); }
const spec = ${JSON.stringify(specFile)};
const makeReport = (status, errors = []) => ({
  config: { rootDir: process.cwd() },
  errors: [],
  suites: [{ title: spec, file: spec, specs: [{ title: 'observes fix', file: spec, tests: [{ projectName: 'viewer-e2e-ci', status, annotations: [], results: [{ status: status === 'expected' ? 'passed' : 'failed', errors }] }] }] }],
});
if (args.includes('--list')) { console.log(JSON.stringify(makeReport('expected'))); process.exit(0); }
const built = readFileSync(join(process.cwd(), 'packages/p/dist/index.js'), 'utf8');
const ok = built.includes('FIXED');
const report = ok ? makeReport('expected') : makeReport('unexpected', [{ message: 'Error: expect(received).toBe(expected)\\nExpected: FIXED\\nReceived: BUGGY' }]);
writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, JSON.stringify(report));
process.exit(ok ? 0 : 1);
`,
  );
  chmodSync(binPath, 0o755);
}

test('#15067 G4: browser plan with runner.build is not gapped or redundantly rebuilt; browser plan without runner.build still flags incomplete helper discovery', (t) => {
  const specFile = 'tests/e2e/sample.e2e.spec.ts';
  const helperSrc = 'export async function loadOptional(s) { return import(s); }\n';
  const specSrc = "import { test, expect } from '@playwright/test';\nimport { loadOptional } from './helper.mjs';\nvoid test; void expect; void loadOptional;\n";
  const buildE2e = "import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';\nmkdirSync('packages/p/dist', { recursive: true });\nwriteFileSync('packages/p/dist/index.js', readFileSync('packages/p/src/calc.js', 'utf8'));\n";

  const withBuild = createFixtureRepo(t, {
    before: {
      'package.json': { name: 'fixture-root', private: true, scripts: { 'test:e2e:ci': 'playwright test', 'build:e2e': 'node build-e2e.mjs' } },
      'build-e2e.mjs': buildE2e,
      'packages/p/package.json': pkgManifest('p'),
      'packages/p/src/calc.js': BUGGY,
      'tests/e2e/helper.mjs': helperSrc,
    },
    after: {
      'packages/p/src/calc.js': FIXED,
      [specFile]: specSrc,
    },
    links: ['p'],
    buildAtHead: ['p'],
    seed: (dir) => writeFakePlaywright(dir, specFile),
  });
  const runWithBuild = runOracle(withBuild.dir);
  assert.equal(runWithBuild.status, 0, `expected OBSERVED (exit 0) for browser plan with build:e2e, got exit ${runWithBuild.status} (${runWithBuild.record.verdict}): ${runWithBuild.record.reason}`);
  assert.equal(runWithBuild.record.verdict, 'OBSERVED');
  assert.ok(!runWithBuild.stdout.includes('[dist] rebuilt'), `expected no redundant [dist] rebuild when build:e2e runs:\n${runWithBuild.stdout}`);

  const withoutBuild = createFixtureRepo(t, {
    before: {
      'package.json': { name: 'fixture-root', private: true, scripts: { 'test:e2e:ci': 'playwright test' } },
      'packages/p/package.json': pkgManifest('p'),
      'packages/p/src/calc.js': BUGGY,
      'tests/e2e/helper.mjs': helperSrc,
    },
    after: {
      'packages/p/src/calc.js': FIXED,
      [specFile]: specSrc,
    },
    links: ['p'],
    buildAtHead: ['p'],
    seed: (dir) => writeFakePlaywright(dir, specFile),
  });
  const runWithoutBuild = runOracle(withoutBuild.dir);
  assert.equal(runWithoutBuild.status, 3, `expected INCONCLUSIVE (exit 3) for browser plan without build:e2e, got exit ${runWithoutBuild.status} (${runWithoutBuild.record.verdict}): ${runWithoutBuild.record.reason}`);
  assert.equal(runWithoutBuild.record.verdict, 'INCONCLUSIVE');
  assert.match(runWithoutBuild.record.reason, /tests\/e2e\/sample\.e2e\.spec\.ts/);
  assert.match(runWithoutBuild.record.reason, /dynamic import/);
});
