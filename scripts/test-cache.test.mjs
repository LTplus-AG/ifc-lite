/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CACHE_SUITES, cachePlan } from './test-cache.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

const EXPECTED_CACHED_SUITES = [
  'brand',
  'embed-protocol',
  'host-protocol',
  'load-trace',
  'oauth-pkce',
  'opencde-foundation',
  'provenance',
  'regex-guard',
  'report-contract',
  'solar',
  'timing-ladder',
  'wasm-lifecycle',
];

const EXCLUDED_ZERO_DEP_SUITES = [
  'encoding',
  'oci',
  'plugin-api',
];

function eligibleEnvAndRuntime() {
  const runtime = {
    version: process.version,
    versions: process.versions,
    platform: process.platform,
    arch: process.arch,
    execPath: process.execPath,
    execArgv: [],
  };
  const env = {
    PATH: process.env.PATH ?? '',
    npm_config_user_agent: `pnpm/10.8.1 npm/? node/${runtime.version} ${runtime.platform} ${runtime.arch}`,
  };
  return { env, runtime };
}

test('cachePlan enables deterministic caching for all audited zero-dep local suites', () => {
  const { env, runtime } = eligibleEnvAndRuntime();
  const plan = cachePlan(repoRoot, ['--filter=@ifc-lite/solar'], env, runtime);

  assert.equal(plan.eligible, true);
  assert.match(plan.env.IFC_LITE_TEST_CACHE_IDENTITY, /^[0-9a-f]{64}$/);
  assert.deepEqual(CACHE_SUITES, [...CACHE_SUITES].sort());
  assert.deepEqual(CACHE_SUITES, EXPECTED_CACHED_SUITES);

  for (const suite of EXPECTED_CACHED_SUITES) {
    const task = plan.config.tasks[`@ifc-lite/${suite}#test`];
    assert.ok(task, `expected @ifc-lite/${suite}#test to be configured for caching`);
    assert.equal(task.cache, true);
    assert.deepEqual(task.outputs, []);
    assert.ok(task.inputs.includes('$TURBO_DEFAULT$'));
    assert.ok(task.inputs.includes('$TURBO_ROOT$/scripts/test-cache.mjs'));
    assert.ok(task.env.includes('IFC_LITE_TEST_CACHE_IDENTITY'));
  }
});

test('cachePlan keeps excluded zero-dep suites uncached', () => {
  const { env, runtime } = eligibleEnvAndRuntime();
  const plan = cachePlan(repoRoot, [], env, runtime);

  assert.equal(plan.eligible, true);
  for (const suite of EXCLUDED_ZERO_DEP_SUITES) {
    assert.equal(
      plan.config.tasks[`@ifc-lite/${suite}#test`],
      undefined,
      `expected @ifc-lite/${suite}#test to remain uncached`,
    );
  }
});

test('cachePlan refuses caching an audited suite if its manifest gains dependencies or changes runner', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'ifc-test-cache-guard-'));
  try {
    cpSync(join(repoRoot, 'turbo.json'), join(scratch, 'turbo.json'));
    for (const suite of CACHE_SUITES) {
      cpSync(
        join(repoRoot, 'packages', suite, 'package.json'),
        join(scratch, 'packages', suite, 'package.json'),
      );
    }

    const mutatePkg = (suite, mutate) => {
      const pkgPath = join(scratch, 'packages', suite, 'package.json');
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      mutate(pkg);
      writeFileSync(pkgPath, JSON.stringify(pkg, null, 2));
    };

    mutatePkg('solar', (pkg) => { pkg.dependencies = { '@ifc-lite/encoding': 'workspace:*' }; });
    mutatePkg('brand', (pkg) => { pkg.devDependencies = { ...pkg.devDependencies, '@ifc-lite/data': 'workspace:*' }; });
    mutatePkg('regex-guard', (pkg) => { pkg.scripts.test = 'vitest run --typecheck'; });

    const { env, runtime } = eligibleEnvAndRuntime();
    const plan = cachePlan(scratch, [], env, runtime);

    assert.equal(plan.eligible, true);
    assert.equal(plan.config.tasks['@ifc-lite/solar#test'], undefined);
    assert.equal(plan.config.tasks['@ifc-lite/brand#test'], undefined);
    assert.equal(plan.config.tasks['@ifc-lite/regex-guard#test'], undefined);
    assert.equal(plan.config.tasks['@ifc-lite/host-protocol#test']?.cache, true);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('cachePlan fails closed when NODE_OPTIONS or unsafe flags are passed', () => {
  const { env, runtime } = eligibleEnvAndRuntime();

  const withNodeOptions = cachePlan(repoRoot, [], { ...env, NODE_OPTIONS: '--max-old-space-size=4096' }, runtime);
  assert.equal(withNodeOptions.eligible, false);
  assert.equal(withNodeOptions.config.tasks['@ifc-lite/solar#test'], undefined);

  const withRunnerFlags = cachePlan(repoRoot, ['--', '--reporter=verbose'], env, runtime);
  assert.equal(withRunnerFlags.eligible, false);
  assert.equal(withRunnerFlags.config.tasks['@ifc-lite/solar#test'], undefined);
});
