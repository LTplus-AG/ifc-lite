/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Behavioral invariants for Turbo build cache scoping (`turbo.json`) and
 * compatibility with `scripts/test-cache.mjs` and `scripts/lib/wasm-build-inputs.mjs`.
 *
 * Run: node --test scripts/turbo-cache-scoping.test.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { contextInputs } from './lib/wasm-build-inputs.mjs';
import { CACHE_SUITES, cachePlan } from './test-cache.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function turboBuildDry(extraArgs = [], envOverrides = {}) {
  const env = { ...process.env };
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  const stdout = execFileSync('pnpm', ['exec', 'turbo', 'build', ...extraArgs, '--dry=json'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    env,
  });
  return JSON.parse(stdout);
}

function buildableTaskMap(plan) {
  const map = new Map();
  for (const task of plan.tasks) {
    if (task.command !== '<NONEXISTENT>') map.set(task.package, task);
  }
  return map;
}

const hasInputSuffix = (task, suffix) =>
  Object.keys(task.inputs ?? {}).some((key) => key === suffix || key.endsWith(`/${suffix}`));

test('changing GITHUB_SHA invalidates only @ifc-lite/viewer#build and keeps all other packages cached', () => {
  const planA = turboBuildDry([], { GITHUB_SHA: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
  const planB = turboBuildDry([], { GITHUB_SHA: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' });
  const tasksA = buildableTaskMap(planA);
  const tasksB = buildableTaskMap(planB);

  assert.ok(tasksA.size >= 80, `expected full workspace build graph, got ${tasksA.size} tasks`);
  const changed = [...tasksA.keys()].filter((pkg) => tasksA.get(pkg).hash !== tasksB.get(pkg)?.hash).sort();
  assert.deepEqual(changed, ['@ifc-lite/viewer']);
});

test('Rust and WASM build inputs are scoped to @ifc-lite/wasm, @ifc-lite/ifcx, and @ifc-lite/tiles3d', () => {
  const plan = turboBuildDry();
  const tasks = buildableTaskMap(plan);
  const globalFiles = Object.keys(plan.globalCacheInputs?.files ?? {});

  for (const scoped of [
    'rust/core/src/lib.rs',
    'rust/python/src/lib.rs',
    'rust/context/src/lib.rs',
    'rust/imported-geometry/src/lib.rs',
    'Cargo.toml',
    'Cargo.lock',
    'rust-toolchain.toml',
    '.cargo/config.toml',
    'scripts/build-wasm.sh',
    'scripts/build-imported-geometry.mjs',
    'README.md',
  ]) {
    assert.ok(!globalFiles.includes(scoped), `${scoped} must not be a globalDependency`);
  }

  // @ifc-lite/wasm#build tracks workspace Rust/WASM inputs, excluding unrelated crates.
  const wasmTask = tasks.get('@ifc-lite/wasm');
  assert.ok(wasmTask, '@ifc-lite/wasm#build must exist');
  for (const required of [
    'rust/core/src/lib.rs',
    'Cargo.toml',
    'Cargo.lock',
    'rust-toolchain.toml',
    '.cargo/config.toml',
    'scripts/build-wasm.sh',
    'pkg/.gitignore',
  ]) {
    assert.ok(hasInputSuffix(wasmTask, required), `@ifc-lite/wasm#build must track ${required}`);
  }
  for (const excluded of ['rust/python/src/lib.rs', 'rust/context/src/lib.rs', 'rust/imported-geometry/src/lib.rs']) {
    assert.ok(!hasInputSuffix(wasmTask, excluded), `@ifc-lite/wasm#build must not track ${excluded}`);
  }

  // @ifc-lite/tiles3d#build must track every path hashed by contextSourcesHash()
  // so copy-metadata-wasm.mjs can never restore a dist/ with a mismatched build record.
  const tilesTask = tasks.get('@ifc-lite/tiles3d');
  assert.ok(tilesTask, '@ifc-lite/tiles3d#build must exist');
  const tilesDir = join(ROOT, 'packages', 'tiles3d');
  const tilesInputFiles = Object.keys(tilesTask.inputs ?? {}).map((file) =>
    relative(ROOT, resolve(tilesDir, file)).split('\\').join('/'),
  );
  for (const inputPath of contextInputs(ROOT)) {
    const covered = tilesInputFiles.some(
      (file) => file === inputPath || file.startsWith(`${inputPath}/`),
    );
    assert.ok(covered, `@ifc-lite/tiles3d#build must cover contextInputs() entry ${inputPath}`);
  }
  for (const required of [
    'rust/context/src/lib.rs',
    'rust/city-model/src/plan_check.rs',
    'rust/core/src/lib.rs',
    'Cargo.toml',
    'Cargo.lock',
    'scripts/lib/wasm-build-inputs.mjs',
  ]) {
    assert.ok(hasInputSuffix(tilesTask, required), `@ifc-lite/tiles3d#build must track ${required}`);
  }

  // @ifc-lite/ifcx#build tracks rust/imported-geometry and its generator scripts only.
  const ifcxTask = tasks.get('@ifc-lite/ifcx');
  assert.ok(ifcxTask, '@ifc-lite/ifcx#build must exist');
  for (const required of ['rust/imported-geometry/src/lib.rs', 'Cargo.toml', 'scripts/build-imported-geometry.mjs']) {
    assert.ok(hasInputSuffix(ifcxTask, required), `@ifc-lite/ifcx#build must track ${required}`);
  }
  for (const excluded of ['rust/core/src/lib.rs', 'rust/python/src/lib.rs']) {
    assert.ok(!hasInputSuffix(ifcxTask, excluded), `@ifc-lite/ifcx#build must not track ${excluded}`);
  }

  // Independent TS packages stay isolated from Rust/WASM inputs and build dependencies.
  for (const independent of ['@ifc-lite/encoding', '@ifc-lite/data', '@ifc-lite/wasm-lifecycle']) {
    const task = tasks.get(independent);
    assert.ok(task, `${independent}#build must exist`);
    assert.ok(!Object.keys(task.inputs ?? {}).some((k) => k.includes('rust/') || k.endsWith('Cargo.toml')), `${independent} must not depend on Rust inputs`);
    assert.ok(!(task.dependencies ?? []).includes('@ifc-lite/wasm#build'), `${independent} must not depend on @ifc-lite/wasm#build`);
  }

  // Transitive WASM consumers remain wired to @ifc-lite/wasm#build.
  assert.ok((tasks.get('@ifc-lite/geometry')?.dependencies ?? []).includes('@ifc-lite/wasm#build'));
});

test('RUSTC_WRAPPER changes Rust build hashes without invalidating independent TS builds', () => {
  // A compiler wrapper can inject rustc flags that change the generated bytes.
  const plain = buildableTaskMap(turboBuildDry([], { RUSTC_WRAPPER: undefined }));
  const wrapped = buildableTaskMap(turboBuildDry([], { RUSTC_WRAPPER: 'sccache' }));
  for (const pkg of ['@ifc-lite/wasm', '@ifc-lite/tiles3d']) {
    assert.notEqual(wrapped.get(pkg).hash, plain.get(pkg).hash, pkg);
  }
  assert.equal(wrapped.get('@ifc-lite/encoding').hash, plain.get('@ifc-lite/encoding').hash);
});

test('Cargo and sccache variables pass through globally without changing task hashes', () => {
  const vars = {
    CARGO_PROFILE_DEV_DEBUG: '0',
    CARGO_PROFILE_TEST_DEBUG: '0',
    CARGO_INCREMENTAL: '0',
    SCCACHE_DIR: '/tmp/ifc-lite-sccache-test',
    SCCACHE_CACHE_SIZE: '2G',
  };
  const unset = Object.fromEntries(Object.keys(vars).map((k) => [k, undefined]));
  const withoutVars = turboBuildDry(['--filter=@ifc-lite/wasm'], unset);
  const withVars = turboBuildDry(['--filter=@ifc-lite/wasm'], vars);

  assert.equal(withVars.tasks[0].hash, withoutVars.tasks[0].hash);
  const passthrough = withVars.globalCacheInputs?.environmentVariables?.passthrough ?? [];
  for (const name of Object.keys(vars)) {
    assert.ok(
      passthrough.some((entry) => entry.startsWith(`${name}=`)),
      `${name} must pass through via globalPassThroughEnv`,
    );
  }
});

test('test-cache cachePlan stays compatible with scoped build tasks', () => {
  const ua = `pnpm/10.8.1 npm/? node/${process.version} ${process.platform} ${process.arch}`;
  // Model a plain pnpm invocation independently of flags inherited from node --test.
  const { version, versions, platform, arch, execPath } = process;
  const runtime = { version, versions, platform, arch, execPath, execArgv: [] };
  const plan = cachePlan(ROOT, [], { npm_config_user_agent: ua, PATH: process.env.PATH ?? '' }, runtime);
  assert.equal(plan.eligible, true);
  for (const suite of CACHE_SUITES) {
    assert.equal(plan.config.tasks[`@ifc-lite/${suite}#test`]?.cache, true);
  }
  assert.ok(plan.config.tasks['@ifc-lite/viewer#build']?.env?.includes('GITHUB_SHA'));
});
