/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stepToken } from './cache-native-model-oracle.mjs';

test('#16103 the oracle tells a quoted star from a derived one in the same record', () => {
  const record = "#18=IFCPROJECT('0000000000000000000018',#5,'House (a, b) ''x''','*',*,$,(#1,(2,3)),$,$);";
  assert.equal(stepToken(record, 2), "'House (a, b) ''x'''");
  assert.equal(stepToken(record, 3), "'*'");
  assert.equal(stepToken(record, 4), '*');
  assert.equal(stepToken(record, 6), '(#1,(2,3))');
  assert.equal(stepToken(record, 8), '$');
  assert.equal(stepToken(record, 9), undefined);
});
