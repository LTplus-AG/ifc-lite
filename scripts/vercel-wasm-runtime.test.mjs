/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure Node/bash regression tests for #15978:
 * - Turbo cache-key separation between wasm-free soft-skip builds and
 *   runtime-requiring builds (`@ifc-lite/wasm#build`, `@ifc-lite/tiles3d#build`).
 * - Fail-closed soft-skip and runtime-artifact completeness guards in
 *   `scripts/run-build-wasm.mjs` and `packages/tiles3d/scripts/copy-metadata-wasm.mjs`.
 * - Vercel build mode propagation (`source` vs `prebuilt`) and post-build
 *   `@ifc-lite/wasm` + `tiles3d` runtime verification in `scripts/vercel-build.sh`
 *   for both `@ifc-lite/viewer...` and `@ifc-lite/viewer-embed...`.
 *
 * Run: node --test scripts/vercel-wasm-runtime.test.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const WASM_HEADER = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);

function seedAllWasmRuntimeArtifacts(root) {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'packages/wasm/package.json'), 'utf8'));
  const writeAsset = (relPath, data) => {
    const full = join(root, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data);
  };
  for (const target of Object.values(pkg.exports ?? {})) {
    const entry = typeof target === 'string'
      ? target
      : (target && typeof target === 'object' ? (target.import ?? target.default) : null);
    if (typeof entry !== 'string' || !entry.startsWith('./pkg')) continue;
    const rel = entry.slice(2);
    if (rel.endsWith('.js')) {
      const dir = posix.dirname(rel);
      const stem = posix.basename(rel, '.js');
      writeAsset(`packages/wasm/${rel}`, 'export default function init() {}\n');
      writeAsset(`packages/wasm/${dir}/${stem}_bg.wasm`, WASM_HEADER);
    } else if (rel.endsWith('.wasm')) {
      writeAsset(`packages/wasm/${rel}`, WASM_HEADER);
    }
  }
}

function makeWorkspaceFixture(t, prefix = 'ifc-vercel-wasm-') {
  const root = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const write = (relPath, data, options) => {
    const full = join(root, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data, options);
  };

  const copy = (relPath) => {
    const full = join(root, relPath);
    mkdirSync(dirname(full), { recursive: true });
    copyFileSync(join(REPO_ROOT, relPath), full);
  };

  const run = (cmd, args, envOverrides = {}) => {
    const env = {
      ...process.env,
      HOME: root,
      PATH: `${join(root, 'bin')}:${dirname(process.execPath)}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    };
    delete env.CI;
    delete env.IFC_LITE_REQUIRE_FRESH_WASM;
    delete env.IFC_LITE_REQUIRE_WASM_RUNTIME;
    delete env.SKIP_WASM_PAYLOADS;
    delete env.POSTHOG_CLI_API_KEY;
    delete env.POSTHOG_CLI_ENV_ID;
    delete env.VERCEL_SOURCEMAPS;
    for (const [key, value] of Object.entries(envOverrides)) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
    return spawnSync(cmd, args, { cwd: root, encoding: 'utf8', env });
  };

  return { root, write, copy, run };
}

test('turbo.json separates soft-skip builds from runtime-requiring builds for @ifc-lite/wasm and @ifc-lite/tiles3d', () => {
  const turbo = JSON.parse(readFileSync(join(REPO_ROOT, 'turbo.json'), 'utf8'));

  for (const taskName of ['@ifc-lite/wasm#build', '@ifc-lite/tiles3d#build']) {
    const task = turbo.tasks?.[taskName];
    assert.ok(task, `${taskName} must exist in turbo.json`);
    const envSet = new Set(task.env ?? []);
    assert.equal(envSet.has('IFC_LITE_REQUIRE_FRESH_WASM'), true, `${taskName} must key IFC_LITE_REQUIRE_FRESH_WASM`);
    assert.equal(envSet.has('IFC_LITE_REQUIRE_WASM_RUNTIME'), true, `${taskName} must key IFC_LITE_REQUIRE_WASM_RUNTIME`);
  }

  const wasmInputs = new Set(turbo.tasks['@ifc-lite/wasm#build'].inputs ?? []);
  assert.equal(wasmInputs.has('$TURBO_ROOT$/scripts/run-build-wasm.mjs'), true,
    '@ifc-lite/wasm#build must track scripts/run-build-wasm.mjs');
  const tilesInputs = new Set(turbo.tasks['@ifc-lite/tiles3d#build'].inputs ?? []);
  assert.equal(tilesInputs.has('scripts/**'), true,
    '@ifc-lite/tiles3d#build must track scripts/**');
});

test('run-build-wasm.mjs rejects soft-skip when runtime is required while preserving wasm-free typecheck and prebuilt fast path', (t) => {
  const { root, write, copy, run } = makeWorkspaceFixture(t, 'ifc-run-wasm-');
  copy('scripts/run-build-wasm.mjs');
  copy('scripts/lib/is-main-entry.mjs');
  copy('packages/wasm/package.json');
  write('packages/wasm/pkg/ifc-lite.d.ts', 'export const ENGINE_BINARY_URL: URL | null;\n');
  // Stub build-wasm.sh simulates the no-wasm-pack soft-skip exit 0 (no runtime emitted).
  write('scripts/build-wasm.sh', '#!/usr/bin/env bash\necho "soft-skip: wasm-pack not found"\nexit 0\n', { mode: 0o755 });

  // 1. Wasm-free typecheck (both env vars unset) still succeeds.
  const typecheckRun = run(process.execPath, ['scripts/run-build-wasm.mjs']);
  assert.equal(typecheckRun.status, 0, `${typecheckRun.stdout}\n${typecheckRun.stderr}`);

  // 2. Runtime-required build refuses the soft-skip and names missing core + solar artifacts.
  const runtimeRequired = run(process.execPath, ['scripts/run-build-wasm.mjs'], {
    IFC_LITE_REQUIRE_WASM_RUNTIME: '1',
  });
  assert.equal(runtimeRequired.status, 1, `${runtimeRequired.stdout}\n${runtimeRequired.stderr}`);
  assert.match(runtimeRequired.stderr, /packages\/wasm\/pkg\/ifc-lite\.js/);
  assert.match(runtimeRequired.stderr, /packages\/wasm\/pkg\/ifc-lite_bg\.wasm/);
  assert.match(runtimeRequired.stderr, /packages\/wasm\/pkg-solar\/ifc-lite-solar\.js/);
  assert.match(runtimeRequired.stderr, /packages\/wasm\/pkg-solar\/ifc-lite-solar_bg\.wasm/);

  // 3. Fresh-build-required mode also refuses missing runtime artifacts.
  const freshRequired = run(process.execPath, ['scripts/run-build-wasm.mjs'], {
    IFC_LITE_REQUIRE_FRESH_WASM: '1',
  });
  assert.equal(freshRequired.status, 1, `${freshRequired.stdout}\n${freshRequired.stderr}`);

  // 4. Complete prebuilt runtime on disk succeeds under IFC_LITE_REQUIRE_WASM_RUNTIME=1.
  seedAllWasmRuntimeArtifacts(root);
  const prebuiltOk = run(process.execPath, ['scripts/run-build-wasm.mjs'], {
    IFC_LITE_REQUIRE_WASM_RUNTIME: '1',
  });
  assert.equal(prebuiltOk.status, 0, `${prebuiltOk.stdout}\n${prebuiltOk.stderr}`);

  const verifyOk = run(process.execPath, ['scripts/run-build-wasm.mjs', '--verify-runtime']);
  assert.equal(verifyOk.status, 0, `${verifyOk.stdout}\n${verifyOk.stderr}`);

  // 5. Missing or empty independent payload (solar) fails closed.
  rmSync(join(root, 'packages/wasm/pkg-solar/ifc-lite-solar.js'));
  const missingSolar = run(process.execPath, ['scripts/run-build-wasm.mjs'], {
    IFC_LITE_REQUIRE_WASM_RUNTIME: '1',
  });
  assert.equal(missingSolar.status, 1);
  assert.match(missingSolar.stderr, /packages\/wasm\/pkg-solar\/ifc-lite-solar\.js/);

  // 6. SKIP_WASM_PAYLOADS=1 validates only the core + extras pair.
  const skipPayloadsOk = run(process.execPath, ['scripts/run-build-wasm.mjs', '--verify-runtime'], {
    SKIP_WASM_PAYLOADS: '1',
  });
  assert.equal(skipPayloadsOk.status, 0, `${skipPayloadsOk.stdout}\n${skipPayloadsOk.stderr}`);

  // 7. Zero-byte binary is rejected even when the file exists.
  write('packages/wasm/pkg/ifc-lite_bg.wasm', Buffer.alloc(0));
  const emptyBinary = run(process.execPath, ['scripts/run-build-wasm.mjs', '--verify-runtime'], {
    SKIP_WASM_PAYLOADS: '1',
  });
  assert.equal(emptyBinary.status, 1);
  assert.match(emptyBinary.stderr, /packages\/wasm\/pkg\/ifc-lite_bg\.wasm/);
});

test('tiles3d copy-metadata-wasm.mjs fails closed when runtime is required even without geometry engine on disk', (t) => {
  const { root, write, copy, run } = makeWorkspaceFixture(t, 'ifc-tiles3d-wasm-');
  copy('packages/tiles3d/scripts/copy-metadata-wasm.mjs');
  copy('scripts/lib/wasm-build-inputs.mjs');
  copy('scripts/wasm-build-inputs.txt');
  write('packages/tiles3d/src/metadata-wasm/ifc_lite_context.js', 'export default function init() {}\n');
  write('packages/tiles3d/src/metadata-wasm/ifc_lite_context.d.ts', 'export default function init(): Promise<void>;\n');

  // 1. Wasm-free typecheck (env unset, no geometry engine) stays green.
  const wasmFree = run(process.execPath, ['packages/tiles3d/scripts/copy-metadata-wasm.mjs']);
  assert.equal(wasmFree.status, 0, `${wasmFree.stdout}\n${wasmFree.stderr}`);

  // 2. Double soft-skip (no geometry engine AND no context WASM) fails when runtime is required.
  const requireRuntime = run(process.execPath, ['packages/tiles3d/scripts/copy-metadata-wasm.mjs'], {
    IFC_LITE_REQUIRE_WASM_RUNTIME: '1',
  });
  assert.equal(requireRuntime.status, 1);
  assert.match(requireRuntime.stderr, /dist\/metadata-wasm\/ifc_lite_context_bg\.wasm/);

  const requireFresh = run(process.execPath, ['packages/tiles3d/scripts/copy-metadata-wasm.mjs'], {
    IFC_LITE_REQUIRE_FRESH_WASM: '1',
  });
  assert.equal(requireFresh.status, 1);

  // 3. Zero-byte context WASM or zero-byte JS glue is rejected.
  write('packages/tiles3d/src/metadata-wasm/ifc_lite_context_bg.wasm', Buffer.alloc(0));
  const emptyBinary = run(process.execPath, ['packages/tiles3d/scripts/copy-metadata-wasm.mjs'], {
    IFC_LITE_REQUIRE_WASM_RUNTIME: '1',
  });
  assert.equal(emptyBinary.status, 1);
  assert.match(emptyBinary.stderr, /dist\/metadata-wasm\/ifc_lite_context_bg\.wasm/);

  write('packages/tiles3d/src/metadata-wasm/ifc_lite_context_bg.wasm', WASM_HEADER);
  write('packages/tiles3d/src/metadata-wasm/ifc_lite_context.js', '');
  const emptyGlue = run(process.execPath, ['packages/tiles3d/scripts/copy-metadata-wasm.mjs'], {
    IFC_LITE_REQUIRE_WASM_RUNTIME: '1',
  });
  assert.equal(emptyGlue.status, 1);
  assert.match(emptyGlue.stderr, /dist\/metadata-wasm\/ifc_lite_context\.js/);

  // 4. Prebuilt non-empty context WASM + JS glue on disk succeeds under IFC_LITE_REQUIRE_WASM_RUNTIME=1.
  write('packages/tiles3d/src/metadata-wasm/ifc_lite_context.js', 'export default function init() {}\n');
  const prebuiltOk = run(process.execPath, ['packages/tiles3d/scripts/copy-metadata-wasm.mjs'], {
    IFC_LITE_REQUIRE_WASM_RUNTIME: '1',
  });
  assert.equal(prebuiltOk.status, 0, `${prebuiltOk.stdout}\n${prebuiltOk.stderr}`);
  assert.deepEqual(
    readFileSync(join(root, 'packages/tiles3d/dist/metadata-wasm/ifc_lite_context_bg.wasm')),
    WASM_HEADER,
  );
  assert.equal(
    readFileSync(join(root, 'packages/tiles3d/dist/metadata-wasm/ifc_lite_context.js'), 'utf8'),
    'export default function init() {}\n',
  );
});

test('vercel-build.sh sets cache-safe WASM env for source and prebuilt modes and verifies all runtime assets for viewer and viewer-embed', (t) => {
  const { root, write, copy, run } = makeWorkspaceFixture(t, 'ifc-vercel-build-');
  copy('scripts/vercel-build.sh');
  copy('scripts/lib/vercel-sourcemaps.sh');
  copy('scripts/lib/vercel-node-heap.sh');
  copy('scripts/run-build-wasm.mjs');
  copy('scripts/lib/is-main-entry.mjs');
  copy('packages/wasm/package.json');

  // Stub npx captures exact turbo invocation and env without compiling Rust.
  write('bin/npx', `#!/usr/bin/env bash
set -euo pipefail
printf 'ARGS=%s\\nREQUIRE_RUNTIME=%s\\nREQUIRE_FRESH=%s\\n' "$*" "\${IFC_LITE_REQUIRE_WASM_RUNTIME:-<unset>}" "\${IFC_LITE_REQUIRE_FRESH_WASM:-<unset>}" > .turbo-env.log
exit 0
`, { mode: 0o755 });

  seedAllWasmRuntimeArtifacts(root);
  write('packages/tiles3d/dist/metadata-wasm/ifc_lite_context_bg.wasm', WASM_HEADER);
  write('packages/tiles3d/dist/metadata-wasm/ifc_lite_context.js', 'export default function init() {}\n');

  // 1. From-source mode for both viewer-embed and main viewer exports BOTH env vars.
  write('.cache/vercel-wasm-mode', 'source\n');
  for (const filter of ['@ifc-lite/viewer-embed...', '@ifc-lite/viewer...']) {
    const res = run('bash', ['scripts/vercel-build.sh', filter]);
    assert.equal(res.status, 0, `${filter}:\n${res.stdout}\n${res.stderr}`);
    const log = readFileSync(join(root, '.turbo-env.log'), 'utf8');
    assert.equal(log, `ARGS=turbo build --filter=${filter}\nREQUIRE_RUNTIME=1\nREQUIRE_FRESH=1\n`);
  }

  // 2. Prebuilt-tag fast path exports IFC_LITE_REQUIRE_WASM_RUNTIME=1 and keeps IFC_LITE_REQUIRE_FRESH_WASM unset.
  write('.cache/vercel-wasm-mode', 'prebuilt\n');
  const prebuiltRes = run('bash', ['scripts/vercel-build.sh', '@ifc-lite/viewer-embed...']);
  assert.equal(prebuiltRes.status, 0, `${prebuiltRes.stdout}\n${prebuiltRes.stderr}`);
  assert.equal(
    readFileSync(join(root, '.turbo-env.log'), 'utf8'),
    'ARGS=turbo build --filter=@ifc-lite/viewer-embed...\nREQUIRE_RUNTIME=1\nREQUIRE_FRESH=<unset>\n',
  );

  // 2b. Without a mode file: wasm-pack on PATH sets BOTH vars; absent wasm-pack still requires runtime.
  rmSync(join(root, '.cache/vercel-wasm-mode'));
  write('bin/wasm-pack', '#!/bin/sh\necho "wasm-pack 0.15.0"\n', { mode: 0o755 });
  const inferredSource = run('bash', ['scripts/vercel-build.sh', '@ifc-lite/viewer-embed...']);
  assert.equal(inferredSource.status, 0, `${inferredSource.stdout}\n${inferredSource.stderr}`);
  assert.equal(
    readFileSync(join(root, '.turbo-env.log'), 'utf8'),
    'ARGS=turbo build --filter=@ifc-lite/viewer-embed...\nREQUIRE_RUNTIME=1\nREQUIRE_FRESH=1\n',
  );

  rmSync(join(root, 'bin/wasm-pack'));
  write('hide-wasm-pack.sh', `command() {
  if [ "$1" = "-v" ] && [ "$2" = "wasm-pack" ]; then return 1; fi
  builtin command "$@"
}\n`);
  const inferredRuntimeOnly = run('bash', ['scripts/vercel-build.sh', '@ifc-lite/viewer-embed...'], {
    BASH_ENV: './hide-wasm-pack.sh',
  });
  assert.equal(inferredRuntimeOnly.status, 0, `${inferredRuntimeOnly.stdout}\n${inferredRuntimeOnly.stderr}`);
  assert.equal(
    readFileSync(join(root, '.turbo-env.log'), 'utf8'),
    'ARGS=turbo build --filter=@ifc-lite/viewer-embed...\nREQUIRE_RUNTIME=1\nREQUIRE_FRESH=<unset>\n',
  );

  // 3. With stubbed turbo exit 0, missing @ifc-lite/wasm runtime (e.g. solar JS) fails the deploy via --verify-runtime.
  write('.cache/vercel-wasm-mode', 'source\n');
  rmSync(join(root, 'packages/wasm/pkg-solar/ifc-lite-solar.js'));
  const missingWasm = run('bash', ['scripts/vercel-build.sh', '@ifc-lite/viewer-embed...']);
  assert.equal(missingWasm.status, 1);
  assert.match(missingWasm.stdout + missingWasm.stderr, /packages\/wasm\/pkg-solar\/ifc-lite-solar\.js/);
  assert.match(missingWasm.stdout, /packages\/wasm is missing required runtime artifacts; refusing to deploy/);

  // 4. Restoring @ifc-lite/wasm and dropping tiles3d context binary alone fails the deploy for both viewer filters.
  seedAllWasmRuntimeArtifacts(root);
  rmSync(join(root, 'packages/tiles3d/dist/metadata-wasm/ifc_lite_context_bg.wasm'));
  for (const filter of ['@ifc-lite/viewer...', '@ifc-lite/viewer-embed...']) {
    const missingTilesBinary = run('bash', ['scripts/vercel-build.sh', filter]);
    assert.equal(missingTilesBinary.status, 1, `${filter} must fail when tiles3d context binary is missing`);
    assert.match(missingTilesBinary.stdout, /missing or empty required tiles3d context runtime asset \(packages\/tiles3d\/dist\/metadata-wasm\/ifc_lite_context_bg\.wasm\); refusing to deploy/);
  }

  // 5. Restoring the context binary and dropping tiles3d JS glue alone fails the deploy for both viewer filters.
  write('packages/tiles3d/dist/metadata-wasm/ifc_lite_context_bg.wasm', WASM_HEADER);
  rmSync(join(root, 'packages/tiles3d/dist/metadata-wasm/ifc_lite_context.js'));
  for (const filter of ['@ifc-lite/viewer...', '@ifc-lite/viewer-embed...']) {
    const missingTilesGlue = run('bash', ['scripts/vercel-build.sh', filter]);
    assert.equal(missingTilesGlue.status, 1, `${filter} must fail when tiles3d context JS glue is missing`);
    assert.match(missingTilesGlue.stdout, /missing or empty required tiles3d context runtime asset \(packages\/tiles3d\/dist\/metadata-wasm\/ifc_lite_context\.js\); refusing to deploy/);
  }

  // 6. Removing the entire packages/tiles3d/dist directory still fails the deploy for both viewer filters.
  rmSync(join(root, 'packages/tiles3d/dist'), { recursive: true, force: true });
  for (const filter of ['@ifc-lite/viewer...', '@ifc-lite/viewer-embed...']) {
    const missingTilesDist = run('bash', ['scripts/vercel-build.sh', filter]);
    assert.equal(missingTilesDist.status, 1, `${filter} must fail when packages/tiles3d/dist is absent`);
    assert.match(missingTilesDist.stdout, /missing or empty required tiles3d context runtime asset \(packages\/tiles3d\/dist\/metadata-wasm\/ifc_lite_context_bg\.wasm\); refusing to deploy/);
  }
});

test('vercel-install.sh records prebuilt vs source WASM mode and clears stale markers on fallback', (t) => {
  const { root, write, copy, run } = makeWorkspaceFixture(t, 'ifc-vercel-install-');
  copy('scripts/vercel-install.sh');
  write('packages/wasm/package.json', JSON.stringify({ name: '@ifc-lite/wasm', version: '19.3.0' }));
  write('rust-toolchain.toml', '[toolchain]\nchannel = "nightly-2025-11-15"\n');
  write('rust/lib.rs', 'pub fn v1() {}\n');
  write('scripts/ci-wasm-cache.mjs', 'console.log("rust");\n');
  write('scripts/context-wasm-prebuilt-eligible.sh', '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
  write('scripts/fetch-prebuilt-wasm.mjs', 'process.exit(process.env.PREBUILT_OK === "1" ? 0 : 1);\n');
  write('bin/pnpm', '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  write('bin/rustup', '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  write('.cargo/bin/wasm-pack', '#!/bin/sh\necho "wasm-pack 0.15.0"\n', { mode: 0o755 });

  const git = (...args) => {
    const res = run('git', args);
    assert.equal(res.status, 0, `git ${args.join(' ')}: ${res.stderr}`);
  };
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  git('tag', '@ifc-lite/wasm@19.3.0');

  // 1. Matching release tag + successful fetch records `prebuilt`.
  const prebuilt = run('bash', ['scripts/vercel-install.sh'], { PREBUILT_OK: '1' });
  assert.equal(prebuilt.status, 0, `${prebuilt.stdout}\n${prebuilt.stderr}`);
  assert.equal(readFileSync(join(root, '.cache/vercel-wasm-mode'), 'utf8').trim(), 'prebuilt');

  // 2. Failed prebuilt fetch falls back to from-source and replaces stale `prebuilt` with `source`.
  const fallback = run('bash', ['scripts/vercel-install.sh'], { PREBUILT_OK: '0' });
  assert.equal(fallback.status, 0, `${fallback.stdout}\n${fallback.stderr}`);
  assert.equal(readFileSync(join(root, '.cache/vercel-wasm-mode'), 'utf8').trim(), 'source');

  // 3. Rust source change after tag also clears any prior `prebuilt` marker and records `source`.
  write('.cache/vercel-wasm-mode', 'prebuilt\n');
  write('rust/lib.rs', 'pub fn v2() {}\n');
  git('add', 'rust/lib.rs');
  git('commit', '-q', '-m', 'rust change');
  const sourceBuild = run('bash', ['scripts/vercel-install.sh'], { PREBUILT_OK: '1' });
  assert.equal(sourceBuild.status, 0, `${sourceBuild.stdout}\n${sourceBuild.stderr}`);
  assert.equal(readFileSync(join(root, '.cache/vercel-wasm-mode'), 'utf8').trim(), 'source');
});

test('all Vercel app configs route turbo viewer builds through vercel-install.sh and vercel-build.sh', () => {
  const viewerVercel = JSON.parse(readFileSync(join(REPO_ROOT, 'vercel.json'), 'utf8'));
  const embedVercel = JSON.parse(readFileSync(join(REPO_ROOT, 'apps/viewer-embed/vercel.json'), 'utf8'));
  const landingVercel = JSON.parse(readFileSync(join(REPO_ROOT, 'apps/landing/vercel.json'), 'utf8'));
  const certifyVercel = JSON.parse(readFileSync(join(REPO_ROOT, 'apps/certify-web/vercel.json'), 'utf8'));

  assert.equal(viewerVercel.installCommand, 'bash scripts/vercel-install.sh');
  assert.equal(viewerVercel.buildCommand, "bash scripts/vercel-build.sh '@ifc-lite/viewer...'");
  assert.equal(embedVercel.installCommand, 'cd ../.. && bash scripts/vercel-install.sh');
  assert.equal(embedVercel.buildCommand, "cd ../.. && bash scripts/vercel-build.sh '@ifc-lite/viewer-embed...'");
  // Landing and certify-web do not run turbo build on @ifc-lite/wasm.
  assert.equal(landingVercel.buildCommand, 'bash build-docs.sh');
  assert.equal(certifyVercel.buildCommand, 'pnpm run build');
});
