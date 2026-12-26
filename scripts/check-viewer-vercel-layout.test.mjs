/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { checkVercelLayout, postBuildChecks, toVercelLayout } from './check-viewer-vercel-layout.mjs';

/** A directory holding `files` (path -> text), removed after the test. */
function tree(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'vercel-layout-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

test('the checks are the steps after vite build, and a step that cannot be run is refused', () => {
  assert.deepEqual(postBuildChecks('node a.mjs && vite build && node ../b.mjs && node scripts/c.mjs'), ['../b.mjs', 'scripts/c.mjs']);
  assert.throws(() => postBuildChecks('vite build && node a.mjs && echo done'), /cannot run `echo done`/);
  assert.throws(() => postBuildChecks('vite build'), /runs no checks/);
  assert.throws(() => postBuildChecks('node a.mjs'), /no `vite build` step/);
});

test('chunks move into the deployment folder and their URLs follow', (t) => {
  const dist = tree(t, {
    'index.html': '<script type="module" src="/assets/main.js"></script><a href="/assets/other.txt">',
    'assets/main.js': 'import"./boot.js";const d=["assets/boot.js"];',
    'assets/boot.js': '',
  });
  toVercelLayout(dist);
  assert.equal(readFileSync(join(dist, 'index.html'), 'utf8'), '<script type="module" src="/assets/dpl_LayoutCheck/main.js"></script><a href="/assets/other.txt">');
  assert.equal(readFileSync(join(dist, 'assets/dpl_LayoutCheck/main.js'), 'utf8'), 'import"./boot.js";const d=["assets/dpl_LayoutCheck/boot.js"];');
  assert.ok(!existsSync(join(dist, 'assets/main.js')));
});

test('a check that reads only dist/assets is reported, and the built dist is left alone', (t) => {
  const deep = "import{readdirSync}from'node:fs';if(!readdirSync(process.argv[2]+'/assets',{recursive:true}).some(n=>n.endsWith('worker.js')))process.exit(1);";
  const root = tree(t, {
    'apps/viewer/package.json': JSON.stringify({ scripts: { build: 'vite build && node flat.mjs && node deep.mjs' } }),
    'apps/viewer/flat.mjs': "import{existsSync}from'node:fs';if(!existsSync(process.argv[2]+'/assets/worker.js'))process.exit(1);",
    'apps/viewer/deep.mjs': deep,
    'apps/viewer/dist/index.html': '',
    'apps/viewer/dist/assets/worker.js': '',
  });
  const dist = join(root, 'apps/viewer/dist');
  assert.deepEqual(checkVercelLayout({ dist, root }), { checks: ['flat.mjs', 'deep.mjs'], failed: ['flat.mjs'] });
  assert.ok(existsSync(join(dist, 'assets/worker.js')));
});
