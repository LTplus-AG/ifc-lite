/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it, vi } from 'vitest';
import { EntityExtractor } from './entity-extractor.js';

// #16153. Count only writes keyed by the unpacked property attributes.
// Both the decoder and this observation exist on the pre-fix revision.
it('stores a marker only for an actual reference in NominalValue', () => {
  const writes = ['2', 'IFCREAL(2.5)', 'IFCINTEGER(3)', "IFCLABEL('#999')", '#999'].map(token => {
    const type = 'IFCPROPERTYSINGLEVALUE';
    const bytes = new TextEncoder().encode(`#3=${type}('Value',$,${token},$);`);
    const extractor = new EntityExtractor(bytes);
    const probe = vi.spyOn(WeakMap.prototype, 'set');
    try {
      const row = extractor.extractEntity({ expressId: 3, type, byteOffset: 0, byteLength: bytes.length, lineNumber: 1 });
      if (!row) throw new Error('Could not decode ' + token);
      return probe.mock.calls.filter(([key]) => key === row.attributes).map(([, value]) => value);
    } finally {
      probe.mockRestore();
    }
  });
  expect(writes).toEqual([[], [], [], [], [999]]);
});
