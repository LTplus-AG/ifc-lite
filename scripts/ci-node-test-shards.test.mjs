/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  CATCH_ALL,
  OWN_JOB,
  PINNED,
  ShardError,
  assertNamesResolve,
  assignment,
  shardFilters,
  workspacePackageNames,
} from './ci-node-test-shards.mjs';
import recordedDurations from './node-test-durations.json' with { type: 'json' };

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = join(ROOT, 'scripts/ci-node-test-shards.mjs');

test('the REAL workspace is partitioned: every package outside the own-job lanes runs on exactly one shard', () => {
  const names = workspacePackageNames(ROOT);
  // Anti-vacuity: an empty walk would partition trivially.
  assert.ok(names.length >= 40, `expected the real workspace, got ${names.length} packages`);
  for (const [name, shards] of assignment(names)) {
    if (OWN_JOB.includes(name)) {
      assert.deepEqual(shards, [], `${name} has its own job and must not run in any Node tests shard`);
    } else {
      assert.equal(shards.length, 1, `${name} runs on shards [${shards}], expected exactly one`);
    }
  }
});

test('a package nobody pinned lands on the catch-all shard', () => {
  const map = assignment(['@ifc-lite/brand-new-package']);
  assert.deepEqual(map.get('@ifc-lite/brand-new-package'), [CATCH_ALL]);
});

test('the catch-all excludes every pinned and own-job package, and nothing else', () => {
  const excluded = shardFilters(CATCH_ALL).map((f) => {
    assert.ok(f.startsWith('--filter=!'), `catch-all filter ${f} must be an exclusion`);
    return f.slice('--filter=!'.length);
  });
  assert.deepEqual(new Set(excluded), new Set([...OWN_JOB, ...Object.values(PINNED).flat()]));
});

test('a pinned name that is not a workspace package is refused, naming it', () => {
  const real = workspacePackageNames(ROOT).filter((n) => n !== PINNED[1][0]);
  assert.throws(
    () => assertNamesResolve(real),
    (e) => e instanceof ShardError && e.message.includes(PINNED[1][0]),
  );
  assert.doesNotThrow(() => assertNamesResolve(workspacePackageNames(ROOT)));
});

test('an unknown shard number is refused rather than running nothing', () => {
  for (const bad of [0, 5, NaN]) {
    assert.throws(() => shardFilters(bad), ShardError);
  }
});

test('the CLI prints one filter per line and exits non-zero on a bad shard', () => {
  const ok = spawnSync(process.execPath, [SCRIPT, '--shard', '1'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.deepEqual(ok.stdout.trim().split('\n'), PINNED[1].map((p) => `--filter=${p}`));

  const bad = spawnSync(process.execPath, [SCRIPT, '--shard', '9'], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /unknown shard/);
  assert.equal(bad.stdout, '');
});

/**
 * Create a minimal git repo with a two-parent PR merge commit whose diff
 * against the base parent contains exactly `prFiles`, then run
 * `ci-node-test-shards.mjs` against it.
 */
function packageSpec(entry) {
  return typeof entry === 'string'
    ? { key: entry, dir: join('packages', entry), name: `@ifc-lite/${entry}` }
    : { key: entry.key ?? entry.name, dir: entry.dir ?? join('packages', entry.name), name: entry.name };
}

// `dependencies`: a list every other package depends on, or `{ package: [its dependencies] }`.
function withShadowRepo(prFiles, fn, { packages = ['collab', 'diff', 'wasm'], baseFiles = {}, dependencies = [], turboConfig = { globalDependencies: ['rust/**', 'scripts/build-wasm.sh', 'pnpm-lock.yaml'] } } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'ci-node-shadow-'));
  try {
    const git = (args) => execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      },
    }).trim();

    git(['init', '-q', '-b', 'main']);
    const specs = packages.map(packageSpec);
    const nameByKey = new Map(specs.map((spec) => [spec.key, spec.name]));
    for (const spec of specs) {
      const dir = join(root, spec.dir);
      mkdirSync(dir, { recursive: true });
      const rawDeps = Array.isArray(dependencies) ? dependencies : dependencies[spec.key] ?? [];
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({
          name: spec.name,
          version: '0.0.0',
          scripts: { test: 'echo ok' },
          dependencies: Object.fromEntries(rawDeps.filter((d) => d !== spec.key).map((d) => [nameByKey.get(d) ?? `@ifc-lite/${d}`, '0.0.0'])),
        }, null, 2) + '\n',
      );
    }
    if (turboConfig === 'real') {
      copyFileSync(join(ROOT, 'turbo.json'), join(root, 'turbo.json'));
    } else {
      writeFileSync(join(root, 'turbo.json'), JSON.stringify(turboConfig));
    }
    for (const [relPath, content] of Object.entries(baseFiles)) {
      mkdirSync(dirname(join(root, relPath)), { recursive: true });
      writeFileSync(join(root, relPath), content);
    }
    git(['add', '.']);
    git(['commit', '-q', '-m', 'base']);

    git(['checkout', '-q', '-b', 'pr-branch']);
    for (const [relPath, content] of Object.entries(prFiles)) {
      const full = join(root, relPath);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
    git(['add', '-A']);
    git(['commit', '-q', '--allow-empty', '-m', 'pr change']);
    const headSha = git(['rev-parse', 'HEAD']);

    git(['checkout', '-q', 'main']);
    git(['merge', '-q', '--no-ff', 'pr-branch', '-m', 'merge pr']);

    const eventPath = join(root, '.github-event.json');
    const outputPath = join(root, '.github-output');
    const summaryPath = join(root, '.github-summary');
    writeFileSync(eventPath, JSON.stringify({ pull_request: { head: { ref: 'pr-branch', sha: headSha } } }));
    writeFileSync(outputPath, '');
    writeFileSync(summaryPath, '');

    return fn({
      root,
      outputPath,
      env: {
        ...process.env,
        GITHUB_EVENT_NAME: 'pull_request',
        GITHUB_EVENT_PATH: eventPath,
        GITHUB_OUTPUT: outputPath,
        GITHUB_STEP_SUMMARY: summaryPath,
      },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function assertGithubOutput(outputPath, expected, message) {
  assert.equal(readFileSync(outputPath, 'utf8').trim(), expected, message);
}

function runPreflight(prFiles, expectedEligible, opts) {
  return withShadowRepo(prFiles, ({ root, outputPath, env }) => {
    const res = spawnSync(process.execPath, [SCRIPT, '--shadow-preflight'], {
      cwd: root,
      encoding: 'utf8',
      env,
    });
    assert.equal(res.status, 0, res.stderr);
    assertGithubOutput(outputPath, `eligible=${expectedEligible}`, res.stdout);
    return { stdout: res.stdout, stderr: res.stderr };
  }, opts);
}

/** What the latest `--shadow-run` wrote to its step summary; the temp repo that held the file is gone by then. */
let lastStepSummary;

// Kept apart from the run's result, so check-source-text-assertions.mjs does not take stdout for file text.
function keepStepSummary(env) {
  lastStepSummary = readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8');
}

function runShadowWithStubPnpm(prFiles, { allPackages, affectedPackages, testExit = 0, failOnPackage = null }, opts) {
  return withShadowRepo(prFiles, ({ root, env }) => {
    const binDir = join(root, '.stub-bin');
    mkdirSync(binDir, { recursive: true });
    const stub = join(binDir, 'pnpm');
    writeFileSync(
      stub,
      `#!${process.execPath}
'use strict';
const args = process.argv.slice(2);
const all = ${JSON.stringify(allPackages)};
const affected = ${JSON.stringify(affectedPackages)};
const failOnPackage = ${JSON.stringify(failOnPackage)};
if (args.includes('--dry=json')) {
  let pkgs;
  if (args.some((a) => a.startsWith('--filter=...'))) {
    process.stderr.write('__STUB_PLAN__=' + JSON.stringify(args.filter((a) => a.startsWith('--filter='))) + '\\n');
  }
  if (args.includes('--filter=!@ifc-lite/viewer')) {
    pkgs = all;
  } else if (args.some((a) => a.startsWith('--filter=...'))) {
    pkgs = affected;
  } else {
    pkgs = args.filter((a) => a.startsWith('--filter=')).map((a) => a.slice('--filter='.length));
  }
  const tasks = pkgs
    .filter((name) => name !== '//')
    .map((name) => ({ task: 'test', package: name, command: 'vitest run' }));
  process.stdout.write(JSON.stringify({ packages: pkgs, tasks }));
} else if (args.includes('--summarize')) {
  process.stdout.write('__STUB_EXEC__=' + JSON.stringify(args) + '\\n');
  process.stderr.write('__STUB_RECORD__=' + JSON.stringify(require(process.cwd() + '/.turbo/runs/node-selection.json')) + '\\n');
  const filters = args.filter((a) => a.startsWith('--filter=')).map((a) => a.slice('--filter='.length));
  process.exitCode = failOnPackage ? (filters.includes(failOnPackage) ? ${testExit} : 0) : ${testExit};
}
`,
    );
    chmodSync(stub, 0o755);

    const res = spawnSync(process.execPath, [SCRIPT, '--shadow-run'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...env, PATH: `${binDir}:${env.PATH ?? ''}` },
    });
    const execCalls = res.stdout
      .split('\n')
      .filter((line) => line.startsWith('__STUB_EXEC__='))
      .map((line) => JSON.parse(line.slice('__STUB_EXEC__='.length)));
    const execArgs = execCalls.length ? execCalls.flat() : null;
    const planLine = res.stderr.split('\n').find((line) => line.startsWith('__STUB_PLAN__='));
    const planFilters = planLine ? JSON.parse(planLine.slice('__STUB_PLAN__='.length)) : null;
    const recordLine = res.stderr.split('\n').find((line) => line.startsWith('__STUB_RECORD__='));
    const record = recordLine ? JSON.parse(recordLine.slice('__STUB_RECORD__='.length)) : null;
    keepStepSummary(env);
    return { status: res.status, stdout: res.stdout, stderr: res.stderr, execArgs, execCalls, planFilters, record };
  }, opts);
}

function callPackages(args) {
  return args.filter((a) => a.startsWith('--filter=')).map((a) => a.slice('--filter='.length));
}

test('shadow preflight & run: packages/<pkg>/src/** + .changeset/<name>.md is eligible and selects <pkg>', () => {
  const files = {
    'packages/collab/src/foo.ts': 'export const foo = 1;\n',
    '.changeset/bar.md': '---\n"@ifc-lite/collab": patch\n---\n\nfix\n',
  };
  runPreflight(files, true);

  const run = runShadowWithStubPnpm(files, {
    allPackages: ['@ifc-lite/collab', '@ifc-lite/diff'],
    affectedPackages: ['//', '@ifc-lite/collab'],
  });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Selected: 1\/2 package test tasks/);
  assert.match(run.stdout, /- `@ifc-lite\/collab`/);
  assert.ok(run.execArgs, 'expected turbo execution call');
  assert.ok(run.execArgs.includes('--filter=@ifc-lite/collab'));
  assert.ok(!run.execArgs.includes('--filter=@ifc-lite/diff'));
});

test('shadow preflight & run: packages/<pkg>/test/**, tests/**, and top-level *.test.*/*.spec.* are eligible and select <pkg>', () => {
  for (const relPath of [
    'packages/collab/test/foo.test.ts',
    'packages/collab/tests/foo.test.ts',
    'packages/collab/foo.test.ts',
    'packages/collab/foo.spec.mjs',
  ]) {
    const files = { [relPath]: 'export {};\n' };
    runPreflight(files, true);

    const run = runShadowWithStubPnpm(files, {
      allPackages: ['@ifc-lite/collab', '@ifc-lite/diff'],
      affectedPackages: ['@ifc-lite/collab'],
    });
    assert.equal(run.status, 0, `${relPath}: ${run.stderr}`);
    assert.match(run.stdout, /- `@ifc-lite\/collab`/);
    assert.ok(run.execArgs?.includes('--filter=@ifc-lite/collab'));
  }
});

test('shadow run verifies every mapped package dir against turbo affected packages', () => {
  const files = {
    'packages/collab/src/foo.ts': 'export const a = 1;\n',
    'packages/diff/test/bar.test.ts': 'export const b = 2;\n',
    '.changeset/combined.md': '---\n"@ifc-lite/collab": patch\n---\n\nfix\n',
  };
  runPreflight(files, true);

  // If turbo fails to report one of the mapped package dirs as affected, --shadow-run must refuse.
  const missing = runShadowWithStubPnpm(files, {
    allPackages: ['@ifc-lite/collab', '@ifc-lite/diff'],
    affectedPackages: ['//', '@ifc-lite/collab'],
  });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /Turbo did not resolve a changed workspace package: packages\/diff/);

  // When both are affected, both are selected.
  const ok = runShadowWithStubPnpm(files, {
    allPackages: ['@ifc-lite/collab', '@ifc-lite/diff'],
    affectedPackages: ['//', '@ifc-lite/collab', '@ifc-lite/diff'],
  });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /Selected: 2\/2 package test tasks/);
  assert.match(ok.stdout, /- `@ifc-lite\/collab`/);
  assert.match(ok.stdout, /- `@ifc-lite\/diff`/);
});

test('shadow preflight declines .changeset/<name>.md alone (no mapped package paths)', () => {
  const pre = runPreflight({
    '.changeset/bar.md': '---\n"@ifc-lite/collab": patch\n---\n\nnotes\n',
  }, false);
  assert.match(pre.stdout, /Package Node shadow declined: no mapped package paths/);
});

test('shadow preflight declines non-changeset files under .changeset/ as unmapped', () => {
  const configAlone = runPreflight({ '.changeset/config.json': '{}\n' }, false);
  assert.match(configAlone.stdout, /unmapped paths:/);
  assert.ok(configAlone.stdout.includes('.changeset/config.json'));

  for (const relPath of [
    '.changeset/config.json',
    '.changeset/changelog-resilient.cjs',
    '.changeset/README.md',
    '.changeset/AGENTS.md',
    '.changeset/pre/bar.md',
    '.changeset/.hidden.md',
  ]) {
    const pre = runPreflight({
      'packages/collab/src/foo.ts': 'export const foo = 1;\n',
      [relPath]: 'changed\n',
    }, false);
    assert.match(pre.stdout, /unmapped paths:/, `${relPath} must report unmapped paths`);
    assert.ok(pre.stdout.includes(relPath), `${relPath} must be named in decline output`);
  }
});

test('shadow preflight still declines package manifests, configs, workflows, global build inputs, and unknown files', () => {
  const unmappedCases = [
    'packages/collab/package.json',
    'packages/collab/tsconfig.json',
    'packages/collab/tsconfig.build.json',
    'packages/collab/tsconfig.test.json',
    'packages/collab/vitest.config.ts',
    'apps/viewer/package.json',
    'apps/server/src/shadow-fixture.rs',
    'rust/core/Cargo.toml',
    'scripts/build-wasm.sh',
    'tests/shadow-fixture.json',
    'mkdocs.yml',
    '.github/workflows/shadow-fixture.yml',
    'package.json',
    'pnpm-lock.yaml',
  ];
  for (const relPath of unmappedCases) {
    const pre = runPreflight({
      'packages/collab/src/foo.ts': 'export const foo = 1;\n',
      [relPath]: 'changed\n',
    }, false);
    assert.match(pre.stdout, /unmapped paths:/, `${relPath} must report unmapped paths`);
    assert.ok(pre.stdout.includes(relPath), `${relPath} must be named in decline output`);
  }
});

test('shadow run: docs, viewer source, scripts and Rust do not stop the selection; a package that names one runs (#14587)', () => {
  const all = ['@ifc-lite/collab', '@ifc-lite/diff', '@ifc-lite/wasm'];
  const run = runShadowWithStubPnpm({
    'packages/collab/src/foo.ts': 'export const foo = 2;\n',
    'docs/guide/x.md': 'changed\n',
    'apps/viewer/src/helper.ts': 'export const h = 2;\n',
    'rust/export/src/test_support.rs': '// changed\n',
  }, { allPackages: all, affectedPackages: all }, {
    baseFiles: { 'packages/diff/src/a.test.ts': "import { h } from '../../../apps/viewer/src/helper.js';\n", 'apps/server/src/a.rs': '#[path = "../../../rust/export/src/test_support.rs"]\n' },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(run.planFilters, ['--filter=...@ifc-lite/collab', '--filter=...@ifc-lite/wasm', '--filter=@ifc-lite/diff']);
  assert.match(run.stdout, /`docs\/guide\/x\.md`: none/);
  assert.match(run.stdout, /`apps\/viewer\/src\/helper\.ts`: packages\/diff/);
  assert.match(run.stdout, /`rust\/export\/src\/test_support\.rs`: packages\/wasm$/m, 'apps/server is a Rust crate, not a package to test');
});

/** `lists` changed, and every other package with a recorded time depends on it: far past the direct cap. */
function runDirectOverflow(testExit) {
  const affected = Object.keys(recordedDurations).filter((name) => name.startsWith('@ifc-lite/'));
  const run = runShadowWithStubPnpm({ 'packages/lists/src/foo.ts': 'export const foo = 2;\n' }, { allPackages: affected, affectedPackages: affected, testExit }, {
    packages: affected.map((name) => name.slice('@ifc-lite/'.length)), dependencies: ['lists'],
  });
  return { ...run, affected };
}

test('shadow run: direct dependents past 950 s fail the check, by name, though every selected test passes', () => {
  const { affected, ...run } = runDirectOverflow(0);
  assert.equal(run.status, 1, run.stderr);
  const [ran, leftOut] = [true, false].map((ok) => affected.filter((name) => run.execArgs.includes('--filter=' + name) === ok));
  assert.ok(leftOut.length > 0 && ran.includes('@ifc-lite/lists'), `ran ${ran}`);
  assert.deepEqual([run.record.budgetSeconds, run.record.directBudgetSeconds], [600, 950]);
  assert.ok(run.record.estimatedSeconds > 600 && run.record.estimatedSeconds <= 950, `about ${run.record.estimatedSeconds} s`);
  assert.ok(run.stdout.includes('left out by the budget: ' + run.record.leftOut.join(', ')), run.stdout);
  assert.deepEqual([...run.record.leftOut].sort(), leftOut.sort(), 'the uploaded record names them');
  assert.deepEqual(run.record.directLeftOut, run.record.leftOut);
  const names = run.record.leftOut.join(', ');
  assert.match(run.stdout, /^Turbo test wall time: .*\(exit 0\)$/m, 'the packages that fit still ran, and passed');
  assert.ok(run.stdout.split('\n').some((line) => line.startsWith('::error title=') && line.includes(names)), run.stdout);
  // @source-text-assertion-ok step summary the script under test wrote, not source text
  assert.ok(lastStepSummary.includes('**Direct dependents of a changed package were NOT tested (950 s budget): ' + names + '**'), lastStepSummary);
  // @source-text-assertion-ok step summary the script under test wrote, not source text
  assert.ok(lastStepSummary.indexOf('NOT TESTED') < lastStepSummary.indexOf('Selected: '), 'above the selection details');
});

test('shadow run: a failing test keeps its own exit code when direct dependents are left out too', () => {
  const run = runDirectOverflow(7);
  assert.equal(run.status, 7, run.stderr);
  assert.ok(run.record.directLeftOut.length > 0);
});

test('shadow run: a transitive dependent that does not fit is a warning on the check, not a failure (#14587)', () => {
  const affected = ['lists', 'create', 'cli', 'mcp', 'export'].map((name) => `@ifc-lite/${name}`);
  const run = runShadowWithStubPnpm({ 'packages/lists/src/foo.ts': 'export const foo = 2;\n' }, { allPackages: affected, affectedPackages: affected }, {
    packages: ['lists', 'create', 'cli', 'mcp', 'export'],
    dependencies: { create: ['lists'], cli: ['create'], mcp: ['create'], export: ['create'] },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(run.record.leftOut.length > 0, 'the five together exceed 600 s');
  assert.deepEqual(run.record.directLeftOut, []);
  assert.ok(run.record.estimatedSeconds <= 600, 'transitive dependents do not get the direct cap');
  const names = run.record.leftOut.join(', ');
  assert.ok(run.stdout.split('\n').some((line) => line.startsWith('::warning title=') && line.includes(names)), run.stdout);
  assert.doesNotMatch(run.stdout, /^::error/m);
  // @source-text-assertion-ok step summary the script under test wrote, not source text
  assert.ok(lastStepSummary.includes('Other affected packages not tested (600 s budget): ' + names), lastStepSummary);
});

test('shadow run: nothing left out prints no annotation', () => {
  const affected = ['@ifc-lite/lists'];
  const run = runShadowWithStubPnpm({ 'packages/lists/src/foo.ts': 'export const foo = 2;\n' }, { allPackages: affected, affectedPackages: affected }, { packages: ['lists'] });
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stdout, /^::(?:error|warning)|NOT TESTED/m);
});

test('shadow run: #15995, packages/ifcx plus rust/imported-geometry tests all 12 direct dependents and passes; what only Rust reaches stays under 600 s', () => {
  const direct = ['autodesk-service', 'viewer-embed', 'clash', 'cli', 'collab', 'collab-server', 'create', 'export', 'mcp', 'merge', 'param-runtime', 'parser'];
  const wasmOnly = ['diff', 'geometry', 'sdk', 'semantic', 'rhino3dm', 'viewer-core'];
  const packages = ['ifcx', 'wasm', ...direct, ...wasmOnly];
  const affected = packages.map((name) => `@ifc-lite/${name}`);
  const run = runShadowWithStubPnpm({
    'packages/ifcx/src/imported-graph.ts': 'export const a = 2;\n',
    'rust/imported-geometry/src/math.rs': '// changed\n',
  }, { allPackages: affected, affectedPackages: affected }, {
    packages,
    dependencies: Object.fromEntries([...direct.map((name) => [name, ['ifcx', 'wasm']]), ...wasmOnly.map((name) => [name, ['wasm']])]),
  });
  assert.deepEqual(run.planFilters, ['--filter=...@ifc-lite/ifcx', '--filter=...@ifc-lite/wasm']);
  assert.equal(direct.length, 12);
  for (const name of direct) assert.ok(run.execArgs.includes('--filter=@ifc-lite/' + name), `${name} must run; ran ${run.execArgs}`);
  assert.deepEqual(run.record.directLeftOut, []);
  assert.ok(run.record.estimatedSeconds <= 950, `about ${run.record.estimatedSeconds} s`);
  assert.equal(run.status, 0, run.stderr);
  assert.doesNotMatch(run.stdout, /^::error/m);
  // The direct dependents alone pass 600 s, so nothing else is added.
  assert.ok(run.stdout.split('\n').some((line) => line.startsWith('::warning title=') && line.includes('@ifc-lite/sdk')), run.stdout);
});

test('shadow run: executes changed packages first, then direct dependents and readers, then transitive dependents, with fail-fast', () => {
  // Choose a changed package (`sdk`) that sorts alphabetically AFTER every dependent (`ai`, `brand`, `cache`, `charts`).
  const packages = ['ai', 'brand', 'cache', 'charts', 'sdk'];
  const all = packages.map((name) => `@ifc-lite/${name}`);
  const prFiles = {
    'packages/sdk/src/api.ts': 'export const api = 2;\n',
    'docs/guide/sdk.md': 'updated\n',
  };
  const repoOpts = {
    packages,
    dependencies: { cache: ['sdk'], charts: ['sdk'], brand: ['cache'] },
    baseFiles: { 'packages/ai/src/doc.test.ts': "const ref = 'docs/guide/sdk.md';\n" },
  };

  const ok = runShadowWithStubPnpm(prFiles, { allPackages: all, affectedPackages: all }, repoOpts);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.execCalls.length, 3, `expected 3 ordered tier invocations, got ${JSON.stringify(ok.execCalls)}`);
  assert.deepEqual(callPackages(ok.execCalls[0]), ['@ifc-lite/sdk'], 'changed package must execute in tier 1');
  assert.deepEqual(
    callPackages(ok.execCalls[1]).sort(),
    ['@ifc-lite/ai', '@ifc-lite/cache', '@ifc-lite/charts'],
    'direct dependents and direct readers must execute in tier 2',
  );
  assert.deepEqual(callPackages(ok.execCalls[2]), ['@ifc-lite/brand'], 'transitive dependents must execute in tier 3');

  // Fail-fast: a failure in tier 1 stops before tier 2 or tier 3 starts, preserving exit code.
  const failTier1 = runShadowWithStubPnpm(prFiles, { allPackages: all, affectedPackages: all, testExit: 3, failOnPackage: '@ifc-lite/sdk' }, repoOpts);
  assert.equal(failTier1.status, 3, failTier1.stderr);
  assert.equal(failTier1.execCalls.length, 1, 'tier 2 must not run after a tier 1 failure');
  assert.deepEqual(callPackages(failTier1.execCalls[0]), ['@ifc-lite/sdk']);

  // Fail-fast: a failure in tier 2 stops before tier 3 starts, preserving exit code.
  const failTier2 = runShadowWithStubPnpm(prFiles, { allPackages: all, affectedPackages: all, testExit: 5, failOnPackage: '@ifc-lite/cache' }, repoOpts);
  assert.equal(failTier2.status, 5, failTier2.stderr);
  assert.equal(failTier2.execCalls.length, 2, 'tier 3 must not run after a tier 2 failure');
  assert.deepEqual(callPackages(failTier2.execCalls[0]), ['@ifc-lite/sdk']);
});

test('shadow run: direct readers execute in the direct tier while transitive readers execute in the transitive tier', () => {
  const packages = ['ai', 'cache', 'ifcx', 'sdk'];
  const all = packages.map((name) => `@ifc-lite/${name}`);
  const run = runShadowWithStubPnpm({
    'packages/sdk/src/api.ts': 'export const api = 2;\n',
    'scripts/lib/vitest-workers.mjs': 'export function cgroupCpuLimit() { return 2; }\n',
  }, { allPackages: all, affectedPackages: all }, {
    packages,
    dependencies: { cache: ['sdk'] },
    baseFiles: {
      'packages/ai/vitest.config.ts': "import { cgroupWorkerLimit } from '../../scripts/lib/vitest-workers.mjs';\n",
      'packages/ifcx/package.json': JSON.stringify({
        name: '@ifc-lite/ifcx',
        version: '0.0.0',
        scripts: { test: 'node ../../scripts/run-node-test.mjs tsx --test src/*.test.ts' },
      }, null, 2) + '\n',
      'scripts/run-node-test.mjs': "import { buildNodeTestArgs } from './lib/node-test-workers.mjs';\n",
      'scripts/lib/node-test-workers.mjs': "import { cgroupCpuLimit } from './vitest-workers.mjs';\n",
      'scripts/lib/vitest-workers.mjs': 'export function cgroupCpuLimit() { return undefined; }\n',
    },
  });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.execCalls.length, 3, `expected 3 ordered tier invocations, got ${JSON.stringify(run.execCalls)}`);
  assert.deepEqual(callPackages(run.execCalls[0]), ['@ifc-lite/sdk'], 'changed package runs in tier 1');
  assert.deepEqual(
    callPackages(run.execCalls[1]).sort(),
    ['@ifc-lite/ai', '@ifc-lite/cache'],
    'direct dependent and direct reader run in tier 2, without transitive readers',
  );
  assert.deepEqual(
    callPackages(run.execCalls[2]),
    ['@ifc-lite/ifcx'],
    'transitive reader reached via run-node-test -> node-test-workers -> vitest-workers runs in tier 3',
  );
  assert.deepEqual(run.record.tiers, [
    { name: 'changed', packages: ['@ifc-lite/sdk'] },
    { name: 'direct', packages: ['@ifc-lite/cache', '@ifc-lite/ai'] },
    { name: 'transitive', packages: ['@ifc-lite/ifcx'] },
  ]);
});

test('shadow run: #16253 and #16255 fit safely inside the 25-minute job limit with updated timings, run changed packages first, and report overflowing direct dependents', () => {
  const cases = [
    {
      label: '#16253 (export + parser + query)',
      prFiles: {
        'packages/export/src/a.ts': 'export const a = 2;\n',
        'packages/parser/src/b.ts': 'export const b = 2;\n',
        'packages/query/src/c.ts': 'export const c = 2;\n',
      },
      changed: ['export', 'parser', 'query'],
      direct: ['ai', 'cache', 'charts', 'clash', 'cli', 'create', 'flood-check', 'flow-nodes', 'georef-check', 'ids', 'ids-authoring', 'landing', 'mcp', 'rules', 'sandbox', 'sdk', 'validate', 'viewer-embed'],
      transitive: ['certify-service', 'ids-agent', 'lens', 'lists', 'semantic', 'viewer-core'],
      expectedEstimatedSeconds: 869,
      expectedDirectOverflow: '@ifc-lite/cli',
    },
    {
      label: '#16255 (cli + parser + sdk)',
      prFiles: {
        'packages/cli/src/a.ts': 'export const a = 2;\n',
        'packages/parser/src/b.ts': 'export const b = 2;\n',
        'packages/sdk/src/c.ts': 'export const c = 2;\n',
      },
      changed: ['cli', 'parser', 'sdk'],
      direct: [
        'cache', 'charts', 'clash', 'create', 'export', 'flood-check', 'flow-nodes', 'georef-check',
        'ids', 'ids-authoring', 'landing', 'mcp', 'query', 'rules', 'sandbox', 'validate', 'viewer-core', 'viewer-embed',
        { dir: 'examples/headless-workflows', name: 'ifc-lite-headless-workflows', deps: ['sdk'] },
      ],
      transitive: ['ai', 'certify-service', 'ids-agent', 'lens', 'lists', 'semantic'],
      expectedEstimatedSeconds: 900,
      expectedDirectRan: ['ifc-lite-headless-workflows'],
      expectedDirectOverflow: '@ifc-lite/create',
    },
  ];

  for (const scenario of cases) {
    const packages = [...scenario.changed, ...scenario.direct, ...scenario.transitive];
    const affected = packages.map((entry) => packageSpec(entry).name);
    const dependencies = Object.fromEntries([
      ...scenario.direct.map((entry) => {
        const spec = packageSpec(entry);
        return [spec.key, typeof entry === 'string' ? ['parser'] : entry.deps];
      }),
      ...scenario.transitive.map((entry) => [packageSpec(entry).key, ['ids']]),
    ]);
    const run = runShadowWithStubPnpm(scenario.prFiles, { allPackages: affected, affectedPackages: affected }, { packages, dependencies });
    assert.equal(run.status, 1, `${scenario.label}: overflowing direct dependent must fail the check`);
    assert.deepEqual(run.record.untimed, [], `${scenario.label}: every incident package must have a recorded duration`);
    assert.equal(run.record.estimatedSeconds, scenario.expectedEstimatedSeconds, `${scenario.label}: replay estimate must match recorded durations`);
    assert.ok(run.record.directBudgetSeconds <= 950, `${scenario.label}: direct cap ${run.record.directBudgetSeconds} s must leave slow-runner + setup headroom under 1500 s`);
    assert.ok(
      run.record.estimatedSeconds * 1.4 + 100 <= 1500,
      `${scenario.label}: estimated ${run.record.estimatedSeconds} s * 1.4 + 100 s setup must stay inside 1500 s (25 min)`,
    );
    assert.equal(run.execCalls.length, 2, `${scenario.label}: expected changed tier then direct tier`);
    assert.deepEqual(
      callPackages(run.execCalls[0]).sort(),
      scenario.changed.map((entry) => packageSpec(entry).name).sort(),
      `${scenario.label}: all directly changed packages must run first and never be dropped`,
    );
    for (const name of scenario.expectedDirectRan ?? []) {
      assert.ok(callPackages(run.execCalls[1]).includes(name), `${scenario.label}: expected ${name} in direct tier`);
    }
    assert.ok(run.record.directLeftOut.includes(scenario.expectedDirectOverflow), `${scenario.label}: expected ${scenario.expectedDirectOverflow} in directLeftOut, got ${run.record.directLeftOut}`);
    assert.ok(run.record.leftOut.includes(scenario.expectedDirectOverflow), `${scenario.label}: leftOut must name ${scenario.expectedDirectOverflow}`);
    assert.ok(run.stdout.includes('NOT TESTED'), `${scenario.label}: summary must list left-out packages`);
  }
});

test('shadow preflight declines a PR without package code, even when a package reads the file', () => {
  const pre = runPreflight({ 'rust/core/src/lib.rs': '// changed\n', 'docs/guide/x.md': 'changed\n' }, false);
  assert.match(pre.stdout, /declined: no mapped package paths/);
});

test('only the advisory job may skip tests for a missing context WASM; the merge batch must run them (#14364)', () => {
  const variable = 'IFC_LITE_ALLOW_MISSING_CONTEXT_WASM';
  const dir = join(ROOT, '.github/workflows');
  const setters = [];
  for (const file of readdirSync(dir).filter((entry) => ['.yml', '.yaml'].some((ext) => entry.endsWith(ext)))) {
    const workflow = parse(readFileSync(join(dir, file), 'utf8'));
    if (workflow.env?.[variable] !== undefined) setters.push(file);
    for (const [id, job] of Object.entries(workflow.jobs ?? {})) {
      for (const holder of [job, ...(job.steps ?? [])]) {
        if (holder.env?.[variable] !== undefined || holder.run?.includes(variable)) {
          setters.push(`${file}:${id}=${holder.env?.[variable]}`);
        }
      }
    }
  }
  assert.deepEqual(setters, ['test.yml:node-tests-selected=1']);

  // Turbo drops undeclared variables, so without this the advisory job would still fail.
  const turbo = JSON.parse(readFileSync(join(ROOT, 'turbo.json'), 'utf8'));
  assert.equal(turbo.tasks.test.passThroughEnv.filter((declared) => declared === variable).length, 1);

  // The CLI suite runs in `node-tests`, which the required aggregate waits for.
  const { jobs } = parse(readFileSync(join(dir, 'test.yml'), 'utf8'));
  assert.equal(jobs.test.needs.filter((needed) => needed === 'node-tests').length, 1);
  assert.equal(assignment(['@ifc-lite/cli']).get('@ifc-lite/cli').length, 1);
});

test('shadow preflight declines repo-root build scripts declared in package-scoped $TURBO_ROOT$/ task inputs', () => {
  const scopedTurbo = {
    globalDependencies: ['pnpm-lock.yaml'],
    tasks: {
      '@ifc-lite/wasm#build': {
        inputs: ['$TURBO_DEFAULT$', '$TURBO_ROOT$/rust/**', '$TURBO_ROOT$/scripts/build-wasm.sh'],
      },
    },
  };
  const scopedPre = runPreflight({
    'packages/collab/src/foo.ts': 'export const foo = 1;\n',
    'scripts/build-wasm.sh': 'changed\n',
  }, false, { turboConfig: scopedTurbo });
  assert.match(scopedPre.stdout, /unmapped paths:/);
  assert.ok(scopedPre.stdout.includes('scripts/build-wasm.sh'));

  for (const relPath of ['scripts/build-wasm.sh', 'scripts/build-imported-geometry.mjs', 'scripts/lib/wasm-build-inputs.mjs']) {
    const pre = runPreflight({
      'packages/collab/src/foo.ts': 'export const foo = 1;\n',
      [relPath]: 'changed\n',
    }, false, { turboConfig: 'real' });
    assert.match(pre.stdout, /unmapped paths:/, `${relPath} must still decline as unmapped`);
    assert.ok(pre.stdout.includes(relPath), `${relPath} must be named in decline output`);
  }

  // Rust source changes remain eligible when paired with package code, mapping to packages/wasm.
  const rustPre = runPreflight({
    'packages/collab/src/foo.ts': 'export const foo = 1;\n',
    'rust/core/src/lib.rs': '// changed\n',
  }, true, { turboConfig: 'real' });
  assert.equal(rustPre.stdout.trim(), '');
});
