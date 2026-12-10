/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { extractFirstMaterialName } from './cli-bim-types.js';

describe('extractFirstMaterialName (W1-10)', () => {
  it('returns the first entry when it is a string', () => {
    expect(extractFirstMaterialName({ materials: ['Steel', 'Concrete'] })).toBe('Steel');
  });

  it('returns the name of the first object entry', () => {
    expect(extractFirstMaterialName({ materials: [{ name: 'Timber' }, 'Steel'] })).toBe('Timber');
  });

  it('preserves blank strings for the caller to handle', () => {
    expect(extractFirstMaterialName({ materials: ['', 'Steel'] })).toBe('');
    expect(extractFirstMaterialName({ materials: [{ name: ' ' }] })).toBe(' ');
  });

  it.each([null, undefined, {}, { materials: [] }, { materials: [null] }, { materials: [{}] }, { materials: [{ name: 1 }] }])(
    'returns undefined when the first name is unavailable (%j)',
    (material) => expect(extractFirstMaterialName(material)).toBeUndefined(),
  );
});
