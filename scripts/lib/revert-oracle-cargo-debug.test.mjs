/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { tmpdir } from 'node:os';

import { runPlan } from './revert-oracle-run-plan.mjs';

/**
 * Stand-in `cargo` executable that records the profile debug env vars passed by
 * `runPlan()` and emits a valid Rust test transcript for both integration
 * targets and `--list` + `--exact` module-filter runs.
 */
function withFakeCargo(envOverrides, run) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'oracle-cargo-debug-')));
  const captureFile = join(dir, 'captured-env.json');
  const binPath = join(dir, process.platform === 'win32' ? 'cargo.cmd' : 'cargo');
  const script = [
    `#!${process.execPath}`,
    `import { writeFileSync } from 'node:fs';`,
    `const args = process.argv.slice(2);`,
    `if (args[0] === '--version') { console.log('cargo 1.90.0'); process.exit(0); }`,
    `writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({`,
    `  dev: process.env.CARGO_PROFILE_DEV_DEBUG ?? null,`,
    `  test: process.env.CARGO_PROFILE_TEST_DEBUG ?? null,`,
    `}));`,
    `if (args.includes('--list')) {`,
    `  console.log('mod_a::smoke: test');`,
    `  console.log('1 test, 0 benchmarks');`,
    `  process.exit(0);`,
    `}`,
    `console.log('running 1 test');`,
    `console.log('test mod_a::smoke ... ok');`,
    `console.log('test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s');`,
  ].join('\n');
  writeFileSync(binPath, script);
  if (process.platform !== 'win32') chmodSync(binPath, 0o755);

  const saved = {
    PATH: process.env.PATH,
    CARGO_PROFILE_DEV_DEBUG: process.env.CARGO_PROFILE_DEV_DEBUG,
    CARGO_PROFILE_TEST_DEBUG: process.env.CARGO_PROFILE_TEST_DEBUG,
  };
  try {
    process.env.PATH = `${dir}${delimiter}${saved.PATH ?? ''}`;
    for (const key of ['CARGO_PROFILE_DEV_DEBUG', 'CARGO_PROFILE_TEST_DEBUG']) {
      if (Object.hasOwn(envOverrides, key) && envOverrides[key] !== undefined) {
        process.env[key] = envOverrides[key];
      } else {
        delete process.env[key];
      }
    }
    return run(dir, () => JSON.parse(readFileSync(captureFile, 'utf8')));
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

test('cargo plans default CARGO_PROFILE_DEV_DEBUG and CARGO_PROFILE_TEST_DEBUG to 0 when unset', { skip: process.platform === 'win32' }, () => {
  withFakeCargo({}, (root, readCaptured) => {
    const integration = runPlan({
      dir: root,
      file: 'rust/demo/tests/smoke.rs',
      files: ['rust/demo/tests/smoke.rs'],
      crate: 'demo',
      integrationTarget: 'smoke',
      runner: { family: 'cargo', bin: 'cargo', args: ['test', '--no-fail-fast', '-p', 'demo', '--test', 'smoke'] },
    }, root, 'baseline', () => {});
    assert.equal(integration.kind, 'pass');
    assert.equal(integration.attributed, true);
    assert.deepEqual(readCaptured(), { dev: '0', test: '0' });

    const moduleRun = runPlan({
      dir: root,
      file: 'rust/demo/src/mod_a.rs',
      files: ['rust/demo/src/mod_a.rs'],
      crate: 'demo',
      moduleFilter: 'mod_a',
      runner: { family: 'cargo', bin: 'cargo', args: ['test', '--no-fail-fast', '-p', 'demo', '--lib', '--', 'mod_a::'] },
    }, root, 'baseline', () => {});
    assert.equal(moduleRun.kind, 'pass');
    assert.equal(moduleRun.attributed, true);
    assert.deepEqual(readCaptured(), { dev: '0', test: '0' });
  });
});

test('cargo plans preserve caller-provided CARGO_PROFILE_*_DEBUG overrides', { skip: process.platform === 'win32' }, () => {
  withFakeCargo(
    { CARGO_PROFILE_DEV_DEBUG: 'line-tables-only', CARGO_PROFILE_TEST_DEBUG: '2' },
    (root, readCaptured) => {
      const parsed = runPlan({
        dir: root,
        file: 'rust/demo/tests/smoke.rs',
        files: ['rust/demo/tests/smoke.rs'],
        crate: 'demo',
        integrationTarget: 'smoke',
        runner: { family: 'cargo', bin: 'cargo', args: ['test', '--no-fail-fast', '-p', 'demo', '--test', 'smoke'] },
      }, root, 'baseline', () => {});
      assert.equal(parsed.kind, 'pass');
      assert.deepEqual(readCaptured(), { dev: 'line-tables-only', test: '2' });
    },
  );
});

test('cargo plans treat empty CARGO_PROFILE_*_DEBUG strings as unset', { skip: process.platform === 'win32' }, () => {
  withFakeCargo(
    { CARGO_PROFILE_DEV_DEBUG: '', CARGO_PROFILE_TEST_DEBUG: '' },
    (root, readCaptured) => {
      const parsed = runPlan({
        dir: root,
        file: 'rust/demo/tests/smoke.rs',
        files: ['rust/demo/tests/smoke.rs'],
        crate: 'demo',
        integrationTarget: 'smoke',
        runner: { family: 'cargo', bin: 'cargo', args: ['test', '--no-fail-fast', '-p', 'demo', '--test', 'smoke'] },
      }, root, 'baseline', () => {});
      assert.equal(parsed.kind, 'pass');
      assert.deepEqual(readCaptured(), { dev: '0', test: '0' });
    },
  );
});

test('non-cargo plans do not receive CARGO_PROFILE_*_DEBUG defaults', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'oracle-vitest-no-cargo-debug-')));
  const captureFile = join(root, 'vitest-env.json');
  const bin = join(root, 'node_modules', 'vitest');
  const savedDev = process.env.CARGO_PROFILE_DEV_DEBUG;
  const savedTest = process.env.CARGO_PROFILE_TEST_DEBUG;
  try {
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'package.json'), JSON.stringify({ name: 'vitest', bin: { vitest: 'cli.mjs' } }));
    writeFileSync(join(bin, 'cli.mjs'), [
      `import { writeFileSync } from 'node:fs';`,
      `if (process.argv[2] === '--version') console.log('vitest/5.1.2');`,
      `else if (process.argv[2] === 'list') console.log('src/a.test.ts');`,
      `else {`,
      `  writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({`,
      `    dev: process.env.CARGO_PROFILE_DEV_DEBUG ?? null,`,
      `    test: process.env.CARGO_PROFILE_TEST_DEBUG ?? null,`,
      `  }));`,
      `  console.log(' Test Files  1 passed (1)\\n      Tests  1 passed (1)');`,
      `}`,
    ].join('\n'));
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'a.test.ts'), '');
    delete process.env.CARGO_PROFILE_DEV_DEBUG;
    delete process.env.CARGO_PROFILE_TEST_DEBUG;
    const parsed = runPlan({
      dir: root,
      file: 'src/a.test.ts',
      relFiles: ['src/a.test.ts'],
      files: ['src/a.test.ts'],
      runner: { family: 'vitest', bin: 'vitest', args: ['run', '--reporter=default', 'src/a.test.ts'] },
    }, root, 'baseline', () => {});
    assert.equal(parsed.kind, 'pass');
    assert.equal(parsed.attributed, true);
    assert.deepEqual(JSON.parse(readFileSync(captureFile, 'utf8')), { dev: null, test: null });
  } finally {
    if (savedDev === undefined) delete process.env.CARGO_PROFILE_DEV_DEBUG;
    else process.env.CARGO_PROFILE_DEV_DEBUG = savedDev;
    if (savedTest === undefined) delete process.env.CARGO_PROFILE_TEST_DEBUG;
    else process.env.CARGO_PROFILE_TEST_DEBUG = savedTest;
    rmSync(root, { recursive: true, force: true });
  }
});
