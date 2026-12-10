/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { resetFeaturesForTest } from '@/lib/features';
import { buildExportCommands } from './commandPaletteExports.js';

afterEach(() => resetFeaturesForTest());

const ids = (surface: 'palette' | 'mobile') => buildExportCommands(() => {}, [], surface).map((row) => row.id);

it('offers the Render still and video only with Render mode on (#12437, #12438)', () => {
  assert.ok(ids('palette').includes('export:render-still'));
  assert.ok(ids('palette').includes('export:render-video'));
  resetFeaturesForTest({ default: 'all', disable: ['view.render'] });
  for (const id of ['export:render-still', 'export:render-video']) {
    assert.ok(!ids('palette').includes(id));
    assert.ok(!ids('mobile').includes(id));
  }
  assert.ok(ids('palette').includes('export:pdf'), 'other exports stay');
});
