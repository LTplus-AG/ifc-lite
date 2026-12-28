/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { searchViewerEpsg } from './epsg-search.js';

for (const query of ['EPSG:2056', 'epsg 2056', '2056']) {
  it(`finds the code in "${query}" first`, async () => {
    const [first] = await searchViewerEpsg(query);
    assert.equal(first?.code, '2056');
  });
}
