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

function retainedFixture(t) {
  const ctx = fixture(t);
  const { write, wasm } = ctx;
  write('LICENSE', 'MPL-2.0\n');
  write('licenses/retained/THIRD_PARTY_NOTICES.txt', 'Third-party notices\n');
  write('scripts/lib/stitch-wasm-extras.mjs', '// fixture stitch ok\n');
  write('bin/rustup', `#!/bin/sh
set -eu
if [ "$3" = "cargo" ]; then echo "CARGO $*"; if [ "\${FAIL_SHRINK:-}" = "1" ]; then exit 1; fi; exit 0; fi
features=""
profile=""
out=""
name="ifc-lite"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --features) features="$2"; shift ;;
    --profile) profile="$2"; shift ;;
    --out-dir) out="\${2#../../}"; shift ;;
    --out-name) name="$2"; shift ;;
  esac
  shift
done
echo "INVOCATION out=$out name=$name profile=$profile features=$features rustflags=\${RUSTFLAGS:-}"
if [ "$out" = "packages/wasm/pkg-retained" ] && [ "\${FAIL_RETAINED:-}" = "1" ]; then exit 1; fi
mkdir -p "$out"
printf '\\000asm\\001\\000\\000\\000' > "$out/\${name}_bg.wasm"
printf 'export default function init() {}\\n' > "$out/\${name}.js"
if [ "$out" = "packages/wasm/pkg-retained" ] && [ "\${OMIT_EXECUTOR:-}" = "1" ]; then
  printf 'export class IfcAPI {}\\n' > "$out/\${name}.d.ts"
elif [ "$out" = "packages/wasm/pkg-retained" ]; then
  printf 'export class RetainedBrowserExecutor {}\\nexport function __wasm_bindgen_func_elem_1(): void;\\n' > "$out/\${name}.d.ts"
else
  printf 'export class IfcAPI {}\\n' > "$out/\${name}.d.ts"
fi
`, { mode: 0o755 });
  // Seed stale retained artifacts to verify build_retained_bundle clears them before compiling.
  write('packages/wasm/pkg-retained/ifc-lite_bg.wasm', Buffer.concat([wasm, Buffer.from('stale')]));
  write('packages/wasm/pkg-retained/ifc-lite.js', '// stale retained js\n');
  return ctx;
}

test('SKIP_WASM_PAYLOADS with BUILD_RETAINED builds pkg, pkg-extras and pkg-retained while skipping independent payloads', (t) => {
  const { root, run, wasm } = retainedFixture(t);
  const result = run('bash', ['scripts/build-wasm.sh'], { BUILD_RETAINED: '1', SKIP_WASM_PAYLOADS: '1' });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  const invocations = result.stdout.split('\n').filter((line) => line.startsWith('INVOCATION '));
  assert.match(result.stdout, /^CARGO .* ifc-lite-wasm-shrink -- (\S+\/pkg\/ifc-lite_bg\.wasm) \1$/m);
  assert.equal(invocations.length, 3, `expected core + extras + retained only, got:\n${invocations.join('\n')}`);
  assert.match(invocations[0], /name=ifc-lite profile=wasm-core .*rustflags=.*--max-memory=4294967296/);
  assert.match(invocations[0], /name=ifc-lite profile=wasm-core .*rustflags=.*-zstack-size=8388608/);
  assert.match(invocations[0], /name=ifc-lite profile=wasm-core .*rustflags=.*target-feature=\+simd128/);
  assert.match(invocations[0], /name=ifc-lite profile=wasm-core .*rustflags=.*--cfg wasm_core_opt_size/);
  assert.match(invocations[1], /name=ifc-lite-extras profile=wasm-extras/);
  assert.doesNotMatch(invocations[1], /wasm_core_opt_size/);
  assert.equal(invocations[2], 'INVOCATION out=packages/wasm/pkg-retained name=ifc-lite profile= features=retained-browser rustflags=');
  assert.deepEqual(readFileSync(join(root, 'packages/wasm/pkg/ifc-lite_bg.wasm')), wasm);
  assert.deepEqual(readFileSync(join(root, 'packages/wasm/pkg-retained/ifc-lite_bg.wasm')), wasm);
  assert.equal(existsSync(join(root, 'packages/wasm/pkg-diff')), false, 'independent payloads must be skipped');
  assert.equal(readFileSync(join(root, 'packages/wasm/pkg-retained/IFC_LITE_LICENSE.txt'), 'utf8'), 'MPL-2.0\n');
  assert.equal(readFileSync(join(root, 'packages/wasm/pkg-retained/THIRD_PARTY_NOTICES.txt'), 'utf8'), 'Third-party notices\n');
  const dts = readFileSync(join(root, 'packages/wasm/pkg-retained/ifc-lite.d.ts'), 'utf8');
  // @source-text-assertion-ok emitted build output in a temporary fixture, not repo source
  assert.match(dts, /class RetainedBrowserExecutor/);
  assert.doesNotMatch(dts, /__wasm_bindgen_func_elem_/);
});

test('a failing shrink step stops the build and keeps the previous engine', (t) => {
  const { root, run, write, wasm } = retainedFixture(t);
  const previous = Buffer.concat([wasm, Buffer.from('previous')]);
  write(core + '_bg.wasm', previous);
  for (const fresh of ['CI', 'IFC_LITE_REQUIRE_FRESH_WASM', 'SKIP_WASM_PAYLOADS']) {
    const build = run('bash', ['scripts/build-wasm.sh'], { [fresh]: '1', FAIL_SHRINK: '1' });
    assert.equal(build.status, 1, `${fresh}: ${build.stdout}\n${build.stderr}`);
    assert.match(build.stdout, /^CARGO .* ifc-lite-wasm-shrink /m);
    assert.match(build.stdout, /Shrinking the engine WASM failed\./);
    assert.doesNotMatch(build.stdout, /using the previous WASM runtime/);
    assert.deepEqual(readFileSync(join(root, core + '_bg.wasm')), previous, `${fresh}: the unshrunk engine was installed`);
  }
});

test('BUILD_RETAINED fails closed and leaves no stale pkg-retained when the retained build breaks', (t) => {
  const { root, run } = retainedFixture(t);
  const failed = run('bash', ['scripts/build-wasm.sh'], { BUILD_RETAINED: '1', SKIP_WASM_PAYLOADS: '1', FAIL_RETAINED: '1' });
  assert.notEqual(failed.status, 0, 'broken retained build must exit non-zero');
  assert.doesNotMatch(failed.stdout, /using the previous WASM runtime/);
  assert.equal(existsSync(join(root, 'packages/wasm/pkg-retained/ifc-lite_bg.wasm')), false,
    'stale pkg-retained wasm must be cleared before compiling');
  assert.equal(existsSync(join(root, 'packages/wasm/pkg-retained/ifc-lite.js')), false,
    'stale pkg-retained js must be cleared before compiling');
});

test('BUILD_RETAINED fails closed and cleans up when RetainedBrowserExecutor is missing', (t) => {
  const { root, run } = retainedFixture(t);
  const missing = run('bash', ['scripts/build-wasm.sh'], { BUILD_RETAINED: '1', SKIP_WASM_PAYLOADS: '1', OMIT_EXECUTOR: '1' });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stdout, /lacks RetainedBrowserExecutor/);
  assert.equal(existsSync(join(root, 'packages/wasm/pkg-retained/ifc-lite_bg.wasm')), false);
  assert.equal(existsSync(join(root, 'packages/wasm/pkg-retained/ifc-lite.js')), false);
});

test('SKIP_WASM_PAYLOADS fails closed when wasm-pack is missing', (t) => {
  const { run, write } = retainedFixture(t);
  write('shell-env', `command() {
    if [ "$1" = "-v" ] && [ "$2" = "wasm-pack" ]; then return 1; fi
    builtin command "$@"
  }\n`);
  const noTool = run('bash', ['scripts/build-wasm.sh'], { SKIP_WASM_PAYLOADS: '1', BASH_ENV: './shell-env' });
  assert.notEqual(noTool.status, 0);
  assert.match(noTool.stdout, /requires fresh WASM output/);
});

test('SKIP_WASM_PAYLOADS is forwarded by turbo.json and keyed by ci-wasm-key-env', async () => {
  const turbo = JSON.parse(readFileSync(join(repo, 'turbo.json'), 'utf8'));
  // @source-text-assertion-ok parsed turbo.json build env config contract
  assert.ok(turbo.tasks['@ifc-lite/wasm#build']?.env?.includes('SKIP_WASM_PAYLOADS'),
    '@ifc-lite/wasm#build must key and forward SKIP_WASM_PAYLOADS');
  const { KEY_ENV_NAMES } = await import('./lib/ci-wasm-key-env.mjs');
  assert.ok(KEY_ENV_NAMES.includes('SKIP_WASM_PAYLOADS'),
    'ci-wasm-key-env KEY_ENV_NAMES must key SKIP_WASM_PAYLOADS');
});
