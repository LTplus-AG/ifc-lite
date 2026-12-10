/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcCreator } from '@ifc-lite/create';
import { extractFirstMaterialName } from './cli-bim-types.js';
import { addElement } from './create-element-dispatch.js';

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

  it('addElement rejects malformed Profile points and malformed Openings instead of silently dropping them', () => {
    const creator = new IfcCreator({ Name: 'Validate' });
    const storey = creator.addIfcBuildingStorey({ Name: 'L1', Elevation: 0 });
    expect(() => addElement(creator, storey, 'slab', { Profile: [['bad', 0]] })).toThrow(/Profile must contain finite/);
    expect(() => addElement(creator, storey, 'wall', { Openings: [{ Width: 'bad', Height: 2 }] })).toThrow(/Width must be a finite number/);
  });
});
