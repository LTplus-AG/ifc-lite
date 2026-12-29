/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The tiles3d context WASM in the CI build cache. A run that uses a cache hit
 * installs no wasm-pack, so tiles3d's own build skips the context WASM and the
 * tests that need it fail. These cases run the real CI build script, cache CLI
 * and tiles3d build scripts in a temp repo; only the compilers are stand-ins.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { REQUIRED_OUTPUTS } from './ci-wasm-cache.mjs';
import { INPUTS_FILE } from './lib/wasm-build-inputs.mjs';
import { BASE_ENV, REPO_ENV, REPO_ROOT, git, makeScriptRepo } from './lib/ci-wasm-cache-fixture.mjs';

const CONTEXT = 'packages/tiles3d/src/metadata-wasm';
const CONTEXT_WASM = `${CONTEXT}/ifc_lite_context_bg.wasm`;
const DIST_WASM = 'packages/tiles3d/dist/metadata-wasm/ifc_lite_context_bg.wasm';

function fixture(t) {
  const root = makeScriptRepo();
  const aside = mkdtempSync(join(tmpdir(), 'wasm-cache-context-'));
  t.after(() => { for (const dir of [root, aside]) rmSync(dir, { recursive: true, force: true }); });
  const write = (path, text) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  for (const file of [
    'scripts/ci-wasm-build.sh', 'scripts/lib/license-header.mjs', `${CONTEXT}/.gitignore`,
    'packages/tiles3d/scripts/build-metadata-wasm.mjs', 'packages/tiles3d/scripts/copy-metadata-wasm.mjs',
  ]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    copyFileSync(join(REPO_ROOT, file), join(root, file));
  }
  for (const name of ['ifc_lite_context.js', 'ifc_lite_context.d.ts']) write(join(root, CONTEXT, name), 'committed\n');
  // Stand-ins for the two engine builds: they write every engine output.
  const engine = REQUIRED_OUTPUTS.filter((path) => path.startsWith('packages/wasm/'));
  write(join(root, 'scripts/build-wasm.sh'), engine.map((path) => `mkdir -p ${dirname(path)}\necho built > ${path}\n`).join(''));
  write(join(root, 'scripts/test-diff-decode-leaks.sh'), 'exit 0\n');
  write(join(root, INPUTS_FILE), 'rust\nCargo.lock\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'context');

  // Stand-in for the context crate's build. It exists only on `withPack`'s PATH.
  const pack = join(aside, 'pack/wasm-pack');
  write(pack, `#!/bin/sh
[ "$1" = build ] || exit 0
cd ${CONTEXT} || exit 1
for f in ifc_lite_context.js ifc_lite_context.d.ts ifc_lite_context_bg.wasm.d.ts ifc_lite_context_bg.wasm; do echo built > "$f"; done
`);
  chmodSync(pack, 0o755);
  mkdirSync(join(aside, 'node'));
  symlinkSync(process.execPath, join(aside, 'node/node'));
  const bare = `${join(aside, 'node')}:/usr/bin:/bin`;
  const withPack = `${dirname(pack)}:${bare}`;
  const env = { ...REPO_ENV, ...BASE_ENV, RUNNER_TEMP: aside, CI_WASM_CACHE: 'on', GITHUB_EVENT_NAME: 'pull_request' };
  const run = (path, cmd, args, extra = {}) => spawnSync(cmd, args, { cwd: root, encoding: 'utf-8', env: { ...env, PATH: path, ...extra } });
  const cache = (command, extra) => run(bare, 'node', ['scripts/ci-wasm-cache.mjs', command], extra);
  return { root, aside, bare, withPack, run, cache };
}

test('a cache hit without wasm-pack still gives tiles3d its context WASM', (t) => {
  const { root, aside, bare, withPack, run, cache } = fixture(t);
  const plan = cache('plan').stdout;
  const key = plan.match(/^key=(.+)$/m)?.[1];
  const paths = plan.match(/^paths<<(\S+)\n([\s\S]*?)\n\1$/m)?.[2].split('\n');
  assert.ok(key && paths, plan);

  // main: build from source, record, save exactly the planned paths.
  const built = run(withPack, 'bash', ['scripts/ci-wasm-build.sh']);
  assert.equal(built.status, 0, built.stdout + built.stderr);
  const recorded = cache('record', { WASM_CACHE_KEY: key });
  assert.equal(recorded.status, 0, recorded.stdout + recorded.stderr);
  for (const path of paths) cpSync(join(root, path), join(aside, 'entry', path), { recursive: true });

  // A pull request: a fresh checkout, the entry, and no wasm-pack.
  git(root, 'clean', '-fdxq');
  git(root, 'checkout', '-q', '--', '.');
  assert.equal(existsSync(join(root, CONTEXT_WASM)), false, 'the checkout itself has no context WASM');
  cpSync(join(aside, 'entry'), root, { recursive: true });
  const resolved = cache('resolve', { WASM_CACHE_MODE: 'on', WASM_CACHE_VERIFY: 'false', WASM_CACHE_HIT: 'true', WASM_CACHE_KEY: key });
  assert.match(resolved.stdout, /^build=false$/m, resolved.stdout + resolved.stderr);
  for (const script of ['build-metadata-wasm', 'copy-metadata-wasm']) {
    const step = run(bare, 'node', [`packages/tiles3d/scripts/${script}.mjs`]);
    assert.equal(step.status, 0, step.stdout + step.stderr);
  }
  assert.ok(existsSync(join(root, DIST_WASM)), 'the build output the test jobs download has no context WASM');
  assert.equal(readFileSync(join(root, DIST_WASM), 'utf-8'), 'built\n');
  // The entry also carries what it was built from, so a job that gets only dist can build on it.
  rmSync(join(root, CONTEXT_WASM));
  const rebuilt = run(bare, 'node', ['packages/tiles3d/scripts/copy-metadata-wasm.mjs'], { CI: '1' });
  assert.equal(rebuilt.status, 0, rebuilt.stdout + rebuilt.stderr);
  assert.ok(existsSync(join(root, DIST_WASM)), 'the finished build was not recognised as built from these sources');
});

test('the cached build fails without wasm-pack, and a build without the context WASM is not recorded', (t) => {
  const { root, bare, withPack, run, cache } = fixture(t);
  const key = cache('plan').stdout.match(/^key=(.+)$/m)?.[1];
  const skipped = run(bare, 'bash', ['scripts/ci-wasm-build.sh']);
  assert.notEqual(skipped.status, 0, 'a build that skipped the context WASM must not pass');
  assert.match(skipped.stderr, /wasm-pack not found/);

  assert.equal(run(withPack, 'bash', ['scripts/ci-wasm-build.sh']).status, 0);
  rmSync(join(root, CONTEXT_WASM));
  const refused = cache('record', { WASM_CACHE_KEY: key });
  assert.equal(refused.status, 1, refused.stdout);
  assert.ok(refused.stdout.includes(`build output is missing ${CONTEXT_WASM}`), refused.stdout);
});

test('without wasm-pack tiles3d still builds, unless a fresh WASM is required', (t) => {
  const { bare, run } = fixture(t);
  const script = ['packages/tiles3d/scripts/build-metadata-wasm.mjs'];
  assert.equal(run(bare, 'node', script).status, 0);
  assert.equal(run(bare, 'node', script, { IFC_LITE_REQUIRE_FRESH_WASM: '1' }).status, 1);
});
