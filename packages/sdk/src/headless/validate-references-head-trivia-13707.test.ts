/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A comment in a record head may hold a `(` (#13707). The reference walk must
 * start at the argument list's own `(`, or it counts slots from inside the
 * comment and reads a `#N` in the comment as a reference.
 */

import { describe, expect, it } from 'vitest';
import type { IfcDataStore } from '@ifc-lite/parser';
import { collectDanglingReferences } from './validate-references.js';

function danglingIn(record: string) {
  const source = new TextEncoder().encode(record);
  const store = {
    source,
    entityIndex: { byId: new Map([[8, { expressId: 8, type: 'IFCX', byteOffset: 0, byteLength: source.length }]]) },
  } as unknown as IfcDataStore;
  return collectDanglingReferences(store);
}

describe('collectDanglingReferences reads past head comments (#13707)', () => {
  it.each([
    '#8 /* ( #77 */ = IFCX($,#99);',
    '#8 = /* ( #77 */ IFCX($,#99);',
    '#8 = IFCX /* ( #77 */ ($,#99);',
    '#8=IFCX/* ( #77 */($,#99);',
  ])('%s', (record) => {
    expect(danglingIn(record)).toEqual([{ entityId: 8, entityType: 'IFCX', attributeIndex: 1, target: 99 }]);
  });
});
