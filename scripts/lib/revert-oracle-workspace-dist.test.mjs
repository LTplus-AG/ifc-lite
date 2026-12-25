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
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

function runOracle(repoDir) {
  const env = { ...process.env };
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
