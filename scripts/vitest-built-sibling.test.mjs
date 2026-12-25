/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT_POSIX = `${REPO_ROOT.replaceAll('\\', '/').replace(/\/+$/, '')}/`;

/**
 * Workspace packages with `@ifc-lite/*` dependencies that intentionally do NOT
 * externalize built sibling `dist/` outputs in their Vitest config:
 *
 * - `packages/create`: tests call `vi.spyOn` on sibling ESM module namespaces
 *   (`@ifc-lite/parser`, `@ifc-lite/export/step-records`); native externalized
 *   ESM namespaces are non-configurable and throw on `vi.spyOn`.
 * - `packages/bcf`, `packages/bcf-api`, `packages/embed-sdk`,
 *   `packages/export`, `packages/query`, `packages/source-fixture`: deliberately
 *   alias workspace siblings to `../<pkg>/src/` via `resolve.alias` so their
 *   suites can run on a clean, unbuilt checkout (e.g. schema-conformance CI).
 */
const EXCLUDED_PACKAGES = new Map([
  ['packages/bcf', 'aliases workspace sibling @ifc-lite/encoding to src/'],
  ['packages/bcf-api', 'aliases workspace siblings to src/'],
  ['packages/create', 'uses vi.spyOn on sibling ESM module namespaces'],
  ['packages/embed-sdk', 'aliases workspace sibling @ifc-lite/embed-protocol to src/'],
  ['packages/export', 'aliases workspace siblings to src/ for unbuilt schema-conformance runs'],
  ['packages/query', 'aliases workspace siblings to src/'],
  ['packages/source-fixture', 'aliases workspace sibling @ifc-lite/plugin-api to src/'],
]);

const LEGACY_PKG_ONLY = new Set([
  'apps/viewer-embed',
  'packages/cli',
  'packages/data',
  'packages/ids',
  'packages/ids-agent',
  'packages/ids-authoring',
  'packages/mcp',
  'packages/parser',
  'packages/sdk',
]);

const CONFIG_CANDIDATES = ['vitest.config.ts', 'vitest.config.mjs', 'vitest.config.js'];

function findVitestConfig(dir) {
  for (const name of CONFIG_CANDIDATES) {
    const full = join(dir, name);
    if (existsSync(full)) return full;
  }
  return null;
}

async function listWorkspaceVitestPackages() {
  const results = [];
  for (const parent of ['packages', 'apps']) {
    const parentDir = join(REPO_ROOT, parent);
    if (!existsSync(parentDir)) continue;
    for (const entry of readdirSync(parentDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const rel = `${parent}/${entry.name}`;
      const dir = join(parentDir, entry.name);
      const pkgJsonPath = join(dir, 'package.json');
      if (!existsSync(pkgJsonPath)) continue;
      const configPath = findVitestConfig(dir);
      if (!configPath) continue;
      const { default: pkg } = await import(pathToFileURL(pkgJsonPath).href, { with: { type: 'json' } });
      const allDeps = {
        ...pkg.dependencies,
        ...pkg.devDependencies,
        ...pkg.peerDependencies,
        ...pkg.optionalDependencies,
      };
      const workspaceDeps = Object.keys(allDeps).filter((dep) => dep.startsWith('@ifc-lite/'));
      if (workspaceDeps.length === 0) continue;
      results.push({ rel, dir, configPath, workspaceDeps });
    }
  }
  return results.sort((a, b) => a.rel.localeCompare(b.rel));
}

function matchesExternal(patterns, id) {
  return patterns.some((pattern) => {
    if (pattern instanceof RegExp) return pattern.test(id);
    if (typeof pattern === 'string') return id.includes(pattern);
    return false;
  });
}

test('exclusion list names only existing workspace packages with vitest configs', () => {
  for (const rel of EXCLUDED_PACKAGES.keys()) {
    const dir = join(REPO_ROOT, rel);
    assert.ok(existsSync(dir), `stale exclusion: ${rel} does not exist`);
    assert.ok(findVitestConfig(dir), `stale exclusion: ${rel} has no vitest.config.*`);
  }
});

test('adopted vitest configs externalize built workspace siblings without externalizing own src/', async () => {
  const packages = await listWorkspaceVitestPackages();
  const adopted = packages.filter((pkg) => !EXCLUDED_PACKAGES.has(pkg.rel));

  assert.ok(
    adopted.length >= 45,
    `expected at least 45 adopted vitest configs, found ${adopted.length}`,
  );

  for (const pkg of adopted) {
    const mod = await import(pathToFileURL(pkg.configPath).href);
    const resolved = typeof mod.default === 'function'
      ? await mod.default({ command: 'serve', mode: 'test' })
      : mod.default;
    const external = resolved?.test?.server?.deps?.external;

    assert.ok(
      Array.isArray(external) && external.length > 0,
      `${pkg.rel}: vitest config must configure test.server.deps.external for built workspace siblings`,
    );

    const otherSibling = pkg.rel === 'packages/data' ? 'encoding' : 'data';
    const siblingDistEntry = `${REPO_ROOT_POSIX}packages/${otherSibling}/dist/index.js`;
    const siblingDistNested = `${REPO_ROOT_POSIX}packages/${otherSibling}/dist/nested/helper.js`;
    const wasmPkgEntry = `${REPO_ROOT_POSIX}packages/wasm/pkg/ifc-lite.js`;
    const wasmPkgDiffEntry = `${REPO_ROOT_POSIX}packages/wasm/pkg-diff/ifc-lite-diff.js`;

    assert.ok(
      matchesExternal(external, siblingDistEntry),
      `${pkg.rel}: external pattern must match built sibling ${siblingDistEntry}`,
    );
    assert.ok(
      matchesExternal(external, siblingDistNested),
      `${pkg.rel}: external pattern must match nested built sibling ${siblingDistNested}`,
    );
    assert.ok(
      matchesExternal(external, wasmPkgEntry),
      `${pkg.rel}: external pattern must match built wasm bundle ${wasmPkgEntry}`,
    );
    if (!LEGACY_PKG_ONLY.has(pkg.rel)) {
      assert.ok(
        matchesExternal(external, wasmPkgDiffEntry),
        `${pkg.rel}: external pattern must match secondary wasm bundle ${wasmPkgDiffEntry}`,
      );
    }

    const ownSrc = `${REPO_ROOT_POSIX}${pkg.rel}/src/index.ts`;
    const ownTest = `${REPO_ROOT_POSIX}${pkg.rel}/test/sample.test.ts`;
    const unanchoredOuter = `/unrelated/packages/${otherSibling}/dist/checkout/${pkg.rel}/src/index.ts`;

    assert.equal(
      matchesExternal(external, ownSrc),
      false,
      `${pkg.rel}: external pattern must NOT match own source file ${ownSrc}`,
    );
    assert.equal(
      matchesExternal(external, ownTest),
      false,
      `${pkg.rel}: external pattern must NOT match own test file ${ownTest}`,
    );
    assert.equal(
      matchesExternal(external, unanchoredOuter),
      false,
      `${pkg.rel}: external pattern must be anchored to repo root (matched ${unanchoredOuter})`,
    );
  }
});
