/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { calculate, sharesFromVolumes, type Assignment, type ElementVolumesInput } from '../src/index.js';
import { synthetic } from './helpers.js';

const wall: ElementVolumesInput = {
  entityId: 10,
  complete: true,
  associations: [
    { unresolved: false, shares: [{ materialName: 'Beton', volume: 2 }, { materialName: 'Daemmung', volume: 1 }, { materialName: 'Beton', volume: 0.5 }] },
    // A second association (e.g. a plain IfcMaterial fallback) must not add volume again.
    { unresolved: false, shares: [{ materialName: 'Beton', volume: 3.5 }] },
  ],
};

describe('sharesFromVolumes', () => {
  it('keeps one share per layer of the first association, repeated materials separate', () => {
    const shares = sharesFromVolumes([wall], () => 'IfcWall', (id) => id + 1_000_000);
    expect(shares).toEqual([
      { elementId: 1_000_010, ifcType: 'IfcWall', materialName: 'Beton', quantities: { m3: 2 } },
      { elementId: 1_000_010, ifcType: 'IfcWall', materialName: 'Daemmung', quantities: { m3: 1 } },
      { elementId: 1_000_010, ifcType: 'IfcWall', materialName: 'Beton', quantities: { m3: 0.5 } },
    ]);
  });

  it('turns incomplete stores, unresolved associations and missing volumes into gaps, not zeros', () => {
    const shares = sharesFromVolumes([
      { entityId: 1, complete: false, associations: [] },
      { entityId: 2, complete: true, associations: [{ unresolved: true, shares: [] }] },
      { entityId: 3, complete: true, associations: [{ unresolved: false, shares: [{ materialName: 'Beton', volume: null }] }] },
      { entityId: 4, complete: true, associations: [] },
    ]);
    expect(shares.map((s) => [s.elementId, s.unquantified])).toEqual([[1, 'incomplete'], [2, 'unresolved'], [3, 'no-quantity']]);

    const result = calculate(shares, synthetic(), new Map<string, Assignment>([['Beton', { code: '01.002' }]]));
    expect(result.incompleteRows).toBe(3);
    expect(result.totals.gwp.total).toBe(0);
    expect(result.rows.every((r) => r.impacts === null)).toBe(true);
  });
});
