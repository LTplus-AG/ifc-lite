/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parserWorkerFile } from './measure-bundle.mjs';

// Vercel writes the viewer's chunks to assets/<deploymentId>/, CI to assets/.
/** A directory holding `files` (path -> text), removed after the test. */
function tree(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'measure-bundle-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

for (const folder of ['assets', 'assets/dpl_Test123']) {
  test(`the parser worker is found in ${folder}`, (t) => {
    const dist = tree(t, { [`${folder}/parser.worker-Ab12.js`]: 'w', [`${folder}/main-x.js`]: 'm' });
    assert.deepEqual(parserWorkerFile(dist), { name: 'parser.worker-Ab12.js', file: join(dist, folder, 'parser.worker-Ab12.js') });
  });
}

test('no parser worker, or one in each folder, is refused', (t) => {
  assert.throws(() => parserWorkerFile(tree(t, { 'assets/main-x.js': 'm' })), /found 0/);
  assert.throws(() => parserWorkerFile(tree(t, { 'assets/parser.worker-a.js': 'w', 'assets/dpl_T/parser.worker-b.js': 'w' })), /found 2/);
});
