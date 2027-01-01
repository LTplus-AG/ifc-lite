/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import * as packed from './consumer/packed-packages.mjs';

function withCommandFixture(action) {
  const root = mkdtempSync(join(tmpdir(), 'ifclite-packed-required-'));
  try {
    mkdirSync(join(root, 'scripts/consumer'), { recursive: true });
    // Execute the real command/helper; assertions inspect runtime output.
    for (const path of ['check-packed-workflows.mjs', 'consumer/packed-packages.mjs']) {
      copyFileSync(new URL(path, import.meta.url), join(root, 'scripts', path));
    }
    action(root);
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const invoke = (root, script, env = process.env) => spawnSync(process.execPath, [join(root, script)], {
  cwd: root, env, encoding: 'utf8', timeout: 10000,
});

test('packed command refuses a missing committed wall even with an optional fixture present (PR #7648)', () => {
  withCommandFixture(root => {
    const optional = join(root, 'tests/models/ara3d/AC20-FZK-Haus.ifc');
    mkdirSync(join(root, 'tests/models/ara3d'), { recursive: true });
    // Its existence is the condition under test; its bytes must never be read.
    writeFileSync(optional, 'optional fixture placeholder');
    const result = invoke(root, 'scripts/check-packed-workflows.mjs');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Required committed fixture .*hello-wall\.ifc is missing/);
    assert.equal(result.stdout, '');
  });
});

test('#16104 CI refuses a missing five-door fixture', () => {
  withCommandFixture(root => {
    mkdirSync(join(root, 'apps/viewer/public/samples'), { recursive: true });
    writeFileSync(join(root, 'apps/viewer/public/samples/hello-wall.ifc'), 'present');
    const result = invoke(root, 'scripts/check-packed-workflows.mjs', { ...process.env, CI: '1' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Required CI fixture .*AC20-FZK-Haus\.ifc is missing/);
  });
});

for (const fixture of [
  { label: 'runtime', name: '@fixture/unbuilt', built: [], missing: 'dist/index.js', remedy: /Run pnpm build/ },
  { label: 'declaration', name: '@fixture/unbuilt', built: ['dist/index.js'], missing: 'dist/index.d.ts', remedy: /Run pnpm build/ },
  { label: 'WASM', name: '@ifc-lite/wasm', built: ['dist/index.js', 'dist/index.d.ts'], missing: 'pkg/ifc-lite_bg.wasm', remedy: /pnpm build:wasm:fetch/ },
]) {
  test(`packing names a missing ${fixture.label} entry and its build remedy before writing tarballs (PR #7648)`, () => {
    withCommandFixture(root => {
      const pkg = join(root, 'packages/unbuilt');
      mkdirSync(pkg, { recursive: true });
      mkdirSync(join(root, 'tarballs'));
      writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: fixture.name, version: '1.0.0', type: 'module',
        main: './dist/index.js', types: './dist/index.d.ts', files: ['dist', 'pkg'],
        exports: { '.': { types: './dist/index.d.ts', import: './dist/index.js' },
          ...(fixture.label === 'WASM' ? { './ifc-lite_bg.wasm': './pkg/ifc-lite_bg.wasm' } : {}) } }));
      for (const file of fixture.built) {
        mkdirSync(join(pkg, 'dist'), { recursive: true });
        writeFileSync(join(pkg, file), 'export {};\n');
      }
      writeFileSync(join(root, 'pack.mjs'), `import { packClosure } from './scripts/consumer/packed-packages.mjs';
packClosure(process.cwd(), ${JSON.stringify(join(root, 'tarballs'))}, [${JSON.stringify(fixture.name)}]);\n`);
      const result = invoke(root, 'pack.mjs');
      assert.notEqual(result.status, 0, result.stderr);
      assert.match(result.stderr, /Missing built entry point/);
      assert.ok(result.stderr.includes(fixture.name));
      assert.ok(result.stderr.includes(fixture.missing));
      assert.match(result.stderr, fixture.remedy);
      assert.deepEqual(readdirSync(join(root, 'tarballs')), []);
    });
  });
}

// Node guards already runs the full pnpm test:packed command, including
// the installed SDK checks. Do not launch Chromium again in scripts-tests.
test('#16104 the packed command rejects a bundle-only, partial or failed browser run', () => {
  assert.throws(() => packed.verifyBrowserReceipt({ files: ['geometry.worker.js', 'geometry.wasm'] }), /Missing Chromium/);
  const browser = { chromium: 'test', controls: { packed: 1 }, cases: [] };
  assert.throws(() => packed.verifyBrowserReceipt(browser), /Incomplete published example/);
  browser.cases.push({ example: 'readme', model: 'doors', passed: false });
  assert.throws(() => packed.verifyBrowserReceipt(browser), /readme\/doors failed/);
});

test('#16104 a stuck child fails with its last diagnostic', () => {
  const child = "process.stderr.write('waiting for WebGPU'); setInterval(() => {}, 5000)";
  assert.throws(() => packed.run(process.execPath, ['-e', child], process.cwd(),
    { timeout: 5000, killSignal: 'SIGKILL' }), /timed out after 5s\nwaiting for WebGPU/);
});
