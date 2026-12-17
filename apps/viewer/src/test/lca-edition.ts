/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, mock } from 'node:test';
import { parseDataset } from '@ifc-lite/lca';

const path = new URL('../../../../packages/lca/test/fixtures/synthetic-kbob.json', import.meta.url);
// Use the requested edition key at the fake transport boundary. The contents are synthetic.
const fixture = parseDataset(JSON.parse(readFileSync(path, 'utf8')));
export const syntheticLcaEdition = {
  ...fixture,
  version: '2009-1-2022-v9.0',
  // The colour test needs the slab to outrank the concrete wall on primary energy only.
  materials: fixture.materials.map((entry) => entry.code !== '07.003' ? entry : {
    ...entry,
    impacts: { ...entry.impacts, pe: { total: 10, production: 9, disposal: 1 } },
  }),
};

export function stubLcaEdition(): void {
  before(() => {
    mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
      assert.equal(String(input), 'https://www.lcadata.ch/api/kbob/datasets/2009-1-2022-v9.0');
      return Response.json(syntheticLcaEdition);
    });
  });
  after(() => mock.restoreAll());
}
