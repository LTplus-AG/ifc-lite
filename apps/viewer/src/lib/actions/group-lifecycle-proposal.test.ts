/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseGroupProposal } from './group-lifecycle-proposal';

const create = { op: 'group.create', params: { Name: 'Facade', RelatedObjects: [{ expressId: 12, GlobalId: '2O2Fr$t4X7Zf8NOew3FLOH' }] } };
const proposal = (expected: unknown) => JSON.stringify({ version: 1, kind: 'group.lifecycle', title: 'Group', modelId: 'm', expected, operations: [create] });

// #13379: the attached evidence used to be cast to the native evidence type
// after only a bounded-JSON walk; review then read its selection back from the
// model without knowing it held express ids.
describe('parseGroupProposal evidence (#13379)', () => {
  it('keeps the complete attached evidence for the whole-graph comparison', () => {
    const expected = { scope: 'no-group-context', source: { contentKey: 'k', byteLength: 10 }, selected: [12], members: [create.params.RelatedObjects[0]] };
    assert.deepEqual(parseGroupProposal(proposal(expected)).expected, expected);
  });

  it('refuses evidence whose selection is not express ids or whose scope is unknown', () => {
    for (const expected of [{ selected: ['12'] }, { selected: [0] }, { selected: 12 }, {}, { selected: [12], scope: 'all' }]) {
      assert.throws(() => parseGroupProposal(proposal(expected)), /complete current native Group evidence/, JSON.stringify(expected));
    }
  });
});
