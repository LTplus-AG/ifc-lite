/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import fs, { type Dirent } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import type { Plugin } from 'vite';
import config from '../../vite.config.ts';

test('the page is told of published files only, not of the working files beside them', () => {
  const names = ['terrace.glb', 'terrace-rev02.ifc', 'terrace.ifc'];
  mock.method(fs, 'existsSync', () => true);
  mock.method(fs, 'readdirSync', (world: string) => names.map((name) => ({ name, parentPath: join(world, 'model'), isFile: () => true }) as Dirent));
  syncBuiltinESMExports();
  try {
    const plugin = (config.plugins as Plugin[]).find(({ name }) => name === 'world-files');
    const load = plugin?.load as (id: string) => string;
    assert.match(load('\0virtual:world-files'), /^export default \["model\/terrace\.ifc"\];/);
  } finally {
    mock.restoreAll();
    syncBuiltinESMExports();
  }
});
