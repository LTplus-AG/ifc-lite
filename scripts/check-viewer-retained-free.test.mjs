/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkRetainedFree, checkRetainedLazy } from './check-viewer-retained-free.mjs';

async function viewer(t) {
  const dir = await mkdtemp(join(tmpdir(), 'viewer-chunk-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, 'assets'));
  await writeFile(join(dir, 'index.html'), '<script type="module" src="/assets/CkaSmlIb.js"></script>');
  return dir;
}

test('a Vite hash containing SmlIb still gets the complete byte scan (#14324)', async t => {
  const dir = await viewer(t);
  for (const subdir of ['assets', 'assets/dpl_123a']) {
    const assets = join(dir, subdir);
    await mkdir(assets, { recursive: true });
    const chunk = join(assets, 'CkaSmlIb.js');
    await writeFile(chunk, 'export const value = 1;');
    await assert.doesNotReject(async () => {
      assert.equal(await checkRetainedFree(dir), 2);
    });
    for (const code of ['api.RetainedModelSession', '"/smlib/worker.mjs"', '"/smlib/client.mjs"']) {
      await writeFile(chunk, code);
      await assert.rejects(checkRetainedFree(dir), /Default dist contains .*CkaSmlIb\.js/);
    }
    await rm(chunk);
  }
});

test('named engine files and folders remain forbidden even with harmless bytes (#14324)', async t => {
  const dir = await viewer(t);
  for (const path of ['assets/retained.js', 'assets/smlib.js', 'assets/SMLibApi.js',
    'assets/my-smlib.js', 'assets/CkaSmlIb.wasm', 'CkaSmlIb.js']) {
    const file = join(dir, path);
    await writeFile(file, '');
    await assert.rejects(checkRetainedFree(dir), /Retained asset in default dist/);
    await rm(file);
  }
  for (const path of ['retained-engine', 'smlib', 'assets/CkaSmlIb.js']) {
    const folder = join(dir, path);
    await mkdir(folder);
    await assert.rejects(checkRetainedFree(dir), /Retained asset in default dist/);
    await rm(folder, { recursive: true });
  }
  await symlink(join(dir, 'index.html'), join(dir, 'assets', 'ordinary.js'));
  await assert.rejects(checkRetainedFree(dir), /Non-regular viewer asset/);
});

test('lazy build still rejects a retained static dependency of a hashed chunk (#14324)', async t => {
  const dir = await viewer(t);
  const chunk = join(dir, 'assets', 'CkaSmlIb.js');
  await writeFile(join(dir, 'assets', 'engine.js'), 'api.RetainedModelSession');
  await writeFile(chunk, 'import("./engine.js")');
  assert.equal((await checkRetainedLazy(dir)).lazy.length, 1);
  await writeFile(chunk, 'import "./engine.js"');
  await assert.rejects(checkRetainedLazy(dir), /Startup chunk .*engine\.js contains/);
});
