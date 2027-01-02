/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Cross-platform launcher for scripts/build-wasm.sh.
 *
 * On Windows, `bash` often resolves to WSL (which may be uninstalled).
 * This script prefers Git Bash when available.
 *
 * Also enforces runtime completeness when `IFC_LITE_REQUIRE_WASM_RUNTIME=1` or
 * `IFC_LITE_REQUIRE_FRESH_WASM=1` is set so a no-`wasm-pack` soft-skip can
 * never exit 0 and poison Turbo Remote Cache (#15978). Pass `--verify-runtime`
 * to check required `@ifc-lite/wasm` runtime artifacts without rebuilding.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainEntry } from './lib/is-main-entry.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const script = resolve(rootDir, 'scripts/build-wasm.sh');

const CORE_BUNDLE_DIRS = new Set(['pkg', 'pkg-extras']);

/**
 * Derive required `@ifc-lite/wasm` runtime JS and `.wasm` paths from
 * `packages/wasm/package.json#exports`. Optional wrappers (`./core`, `./retained`)
 * live outside `./pkg*` and are excluded; independent `pkg-*` payloads are
 * skipped only when `skipPayloads` is true (`SKIP_WASM_PAYLOADS=1`).
 */
export function requiredWasmRuntimeArtifacts(root = rootDir, { skipPayloads = false } = {}) {
  const pkgPath = resolve(root, 'packages/wasm/package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  const exportsMap = pkg.exports ?? {};
  const required = new Set();

  const includeDir = (dir) => !skipPayloads || CORE_BUNDLE_DIRS.has(dir);

  for (const target of Object.values(exportsMap)) {
    const entry = typeof target === 'string'
      ? target
      : (target && typeof target === 'object' ? (target.import ?? target.default) : null);
    if (typeof entry !== 'string' || !entry.startsWith('./pkg')) continue;

    const relFromPkg = entry.slice(2);
    const dir = posix.dirname(relFromPkg);
    if (!includeDir(dir)) continue;

    if (relFromPkg.endsWith('.js')) {
      const stem = posix.basename(relFromPkg, '.js');
      required.add(`packages/wasm/${relFromPkg}`);
      required.add(`packages/wasm/${dir}/${stem}_bg.wasm`);
    } else if (relFromPkg.endsWith('.wasm')) {
      required.add(`packages/wasm/${relFromPkg}`);
    }
  }

  return [...required].sort();
}

export function findMissingWasmRuntimeArtifacts(root = rootDir, options = {}) {
  const required = requiredWasmRuntimeArtifacts(root, options);
  return required.filter((relPath) => {
    const info = statSync(resolve(root, relPath), { throwIfNoEntry: false });
    return !info?.isFile() || info.size === 0;
  });
}

export function verifyWasmRuntime(root = rootDir, options = {}) {
  const required = requiredWasmRuntimeArtifacts(root, options);
  if (required.length === 0) {
    throw new Error('packages/wasm/package.json exports declared no pkg* runtime artifacts');
  }
  const missing = required.filter((relPath) => {
    const info = statSync(resolve(root, relPath), { throwIfNoEntry: false });
    return !info?.isFile() || info.size === 0;
  });
  return { ok: missing.length === 0, required, missing };
}

function findBash() {
  if (process.platform === 'win32') {
    const candidates = [
      process.env.BASH_PATH,
      'C:\\Program Files\\Git\\bin\\bash.exe',
      'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return 'bash';
}

function checkRuntimeOrExit(root = rootDir, env = process.env) {
  const skipPayloads = env.SKIP_WASM_PAYLOADS === '1';
  const result = verifyWasmRuntime(root, { skipPayloads });
  if (!result.ok) {
    console.error(
      `❌ @ifc-lite/wasm runtime is incomplete (${result.missing.length}/${result.required.length} missing or empty):\n`
      + result.missing.map((file) => `   - ${file}`).join('\n')
      + '\n   Soft-skipping without emitted WASM runtime assets is disallowed when '
      + 'IFC_LITE_REQUIRE_WASM_RUNTIME=1 or IFC_LITE_REQUIRE_FRESH_WASM=1.',
    );
    process.exit(1);
  }
  return result;
}

if (isMainEntry(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes('--verify-runtime')) {
    const result = checkRuntimeOrExit(rootDir, process.env);
    console.log(`✅ Verified ${result.required.length} required @ifc-lite/wasm runtime artifacts.`);
    process.exit(0);
  }

  const bash = findBash();
  const result = spawnSync(bash, [script], {
    cwd: rootDir,
    env: { ...process.env },
    stdio: 'inherit',
    shell: false,
  });

  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }

  if (
    process.env.IFC_LITE_REQUIRE_WASM_RUNTIME === '1'
    || process.env.IFC_LITE_REQUIRE_FRESH_WASM === '1'
  ) {
    checkRuntimeOrExit(rootDir, process.env);
  }

  process.exit(0);
}
