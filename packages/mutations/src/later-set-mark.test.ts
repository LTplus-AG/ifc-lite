/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { readSetOverlay } from './set-overlay-rows.js';
import { propertyKey } from './types.js';

describe('the mark of a deletion from a set attached later (#15377)', () => {
  it('comes back from a saved journal, and only as true', () => {
    const side = (laterSet?: unknown) => ({
      kind: 'property', entityId: 1, setName: 'P', masked: true, created: null,
      entries: [[propertyKey(1, 'P', 'Reference'), { operation: 'DELETE', ...(laterSet !== undefined && { laterSet }) }]],
    });
    const read = (value: unknown) => readSetOverlay(JSON.parse(JSON.stringify(value)), 'property', 'P')?.entries.map(([, row]) => row);
    expect(read(side(true))).toEqual([{ operation: 'DELETE', laterSet: true }]);
    expect(read(side())).toEqual([{ operation: 'DELETE' }]);
    expect(read(side('yes'))).toEqual([{ operation: 'DELETE' }]);
  });
});
