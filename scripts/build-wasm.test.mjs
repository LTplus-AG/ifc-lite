/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const core = 'packages/wasm/pkg/ifc-lite';
const extras = 'packages/wasm/pkg-extras/ifc-lite-extras';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'ifc-wasm-fallback-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, data, options) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data, options);
  };
  const copy = (file) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    copyFileSync(join(repo, file), path);
  };
  copy('scripts/build-wasm.sh');
  write('scripts/lib/wasm-runtime-assets.mjs',
    `export { wasmRuntimeAssets } from ${JSON.stringify(new URL('./lib/wasm-runtime-assets.mjs', import.meta.url))};\n`);
  write('scripts/lib/stitch-wasm-extras.mjs', 'throw new Error("stitch fixture failure");\n');
  write(core + '.js', 'export function initExtras() {}\nexport const ENGINE_BINARY_URL = null;\n');
  write(extras + '.js', 'export function initSync() {}\n');
  const wasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
  write(core + '_bg.wasm', wasm);
  write(extras + '_bg.wasm', wasm);
  write('bin/wasm-pack', '#!/bin/sh\necho "wasm-pack 0.14.0"\n', { mode: 0o755 });
  write('bin/rustup', `#!/bin/sh
set -eu
while [ "$#" -gt 0 ]; do
  case "$1" in
    --features) features="$2"; shift ;;
    --profile) profile="$2"; shift ;;
    --out-dir) out="\${2#../../}"; shift ;;
  esac
  shift
done
echo "FEATURES $profile $features"
if [ "$profile" = "wasm-extras" ] && [ "\${FAIL_EXTRAS:-}" = "1" ]; then exit 1; fi
mkdir -p "$out"
`, { mode: 0o755 });
  const run = (cmd, args, env = {}) => spawnSync(cmd, args, {
    cwd: root,
    encoding: 'utf8',
    env: { PATH: `${join(root, 'bin')}:${process.env.PATH}`, HOME: root, ...env },
  });
  return { root, run, copy, write, wasm };
}

test('#12992 MCP release fails a stitch error even with a working local runtime', (t) => {
  const { root, run, copy, write, wasm } = fixture(t);
  const ordinary = run('bash', ['scripts/build-wasm.sh']);
  assert.equal(ordinary.status, 0, ordinary.stderr);
  assert.match(ordinary.stdout, /using the previous WASM runtime/);

  copy('packages/mcp/release/build.mjs');
  copy('packages/mcp/release/patch-postimage.mjs');
  write('packages/mcp/package.json', JSON.stringify({ name: '@ifc-lite/mcp', version: '0.0.0-test' }));
  // Exercise the release entry point and forward its build environment to the
  // shell build, without running the deploy or contacting npm.
  write('bin/pnpm', '#!/bin/sh\nexec bash scripts/build-wasm.sh\n', { mode: 0o755 });
  const release = run(process.execPath, ['packages/mcp/release/build.mjs'], {
    npm_lifecycle_event: 'release:manifests',
  });
  assert.equal(release.status, 1, release.stderr);
  assert.match(release.stdout, /WASM runtime stitching failed\./);
  assert.doesNotMatch(release.stdout, /using the previous WASM runtime/);
  assert.equal(existsSync(join(root, 'packages/mcp/release-out/server.json')), false);
  assert.deepEqual(readFileSync(join(root, extras + '_bg.wasm')), wasm);
});

test('#12992 requested WASM variants reject the default-pair fallback after a staged extras failure', (t) => {
  const { run } = fixture(t);
  const ordinary = run('bash', ['scripts/build-wasm.sh'], { FAIL_EXTRAS: '1' });
  assert.equal(ordinary.status, 0, ordinary.stderr);
  assert.match(ordinary.stdout, /using the previous WASM runtime/);
  for (const flag of ['BUILD_CORE', 'BUILD_THREADED', 'BUILD_RETAINED', 'DEBUG_GEOMETRY']) {
    const build = run('bash', ['scripts/build-wasm.sh'], { FAIL_EXTRAS: '1', [flag]: '1' });
    assert.equal(build.status, 1, `${flag}: ${build.stdout}\n${build.stderr}`);
    assert.match(build.stdout, /Extras WASM build failed\./);
    assert.doesNotMatch(build.stdout, /using the previous WASM runtime/);
  }
});

test('#12992 an absent TypeScript validator is diagnosed separately from missing WASM assets', (t) => {
  const { run, copy, write } = fixture(t);
  copy('scripts/lib/wasm-runtime-assets.mjs');
  // Shell fixture with no wasm-pack or node_modules. Only executable discovery
  // is overridden so the real no-toolchain preflight still checks the full pair.
  write('shell-env', `command() {
    if [ "$1" = "-v" ] && [ "$2" = "wasm-pack" ]; then return 1; fi
    builtin command "$@"
  }\n`);
  const build = run('bash', ['scripts/build-wasm.sh'], { BASH_ENV: './shell-env' });
  assert.equal(build.status, 1, build.stderr);
  assert.match(build.stderr, /Cannot validate the on-disk WASM runtime.*pnpm install/);
  assert.doesNotMatch(build.stdout, /on-disk WASM runtime is incomplete/);
});

test('#12992 geometry-core rejects extras requests instead of claiming exporters are ready', async (t) => {
  const { root, copy, write } = fixture(t);
  copy('packages/wasm/core.js');
  write('packages/wasm/package.json', '{"type":"module"}');
  write('packages/wasm/pkg-core/ifc-lite.js', 'export default function init() {}');
  const runtime = await import(pathToFileURL(join(root, 'packages/wasm/core.js')).href);
  await assert.rejects(runtime.initExtras(), /extras.*unavailable.*@ifc-lite\/wasm\/core/i);
});

test('#12992 DEBUG_GEOMETRY instruments both halves of the split build', (t) => {
  const { run } = fixture(t);
  for (const debug of ['0', '1']) {
    const result = run('bash', ['scripts/build-wasm.sh'], { DEBUG_GEOMETRY: debug, FAIL_EXTRAS: '1' });
    assert.match(result.stdout, /Extras WASM build failed/);
    for (const profile of ['wasm-core', 'wasm-extras']) {
      const line = result.stdout.split('\n').find((entry) => entry.startsWith(`FEATURES ${profile} `));
      assert.ok(line, `missing build invocation for ${profile}`);
      assert.equal(line.split(' ')[2].split(',').includes('debug_geometry'), debug === '1', profile);
    }
  }
});
