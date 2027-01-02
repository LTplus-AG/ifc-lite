/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitMergeEvidence } from './suggestions.js';

test('the comparison panel describes the volume check without promising a geometric partition (#16154)', () => {
  const wall = (key: string) => ({ key, ref: key, dataHash: key, ifcType: 'IfcWall' });
  const common = { whole: wall('whole'), pieces: [wall('left'), wall('right')], volumeResidual: 0 };
  assert.equal(splitMergeEvidence({ ...common, kind: 'split', confidence: 'verified' }),
    'Split into 2 · volumes match · Δvol 0.0%');
  assert.equal(splitMergeEvidence({ ...common, kind: 'merge', confidence: 'displaced' }),
    'Merged from 2 · moved, volumes match · Δvol 0.0%');
});
