/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { calculate, sharesFromVolumes, type Assignment, type ElementVolumesInput } from '../src/index.js';
import { synthetic } from './helpers.js';

const wall: ElementVolumesInput = {
  entityId: 10,
  elementVolume: 3.5,
  complete: true,
  associations: [
    { unresolved: false, shares: [{ materialName: 'Beton', volume: 2 }, { materialName: 'Daemmung', volume: 1 }, { materialName: 'Beton', volume: 0.5 }] },
    // A second association (e.g. a plain IfcMaterial fallback) must not add volume again.
    { unresolved: false, shares: [{ materialName: 'Beton', volume: 3.5 }] },
  ],
};

describe('sharesFromVolumes', () => {
  it('keeps one share per layer of one association, repeated materials separate', () => {
    const shares = sharesFromVolumes([wall], () => 'IfcWall', (id) => id + 1_000_000);
    expect(shares).toEqual([
      { elementId: 1_000_010, ifcType: 'IfcWall', materialName: 'Beton', quantities: { m3: 2 } },
      { elementId: 1_000_010, ifcType: 'IfcWall', materialName: 'Daemmung', quantities: { m3: 1 } },
      { elementId: 1_000_010, ifcType: 'IfcWall', materialName: 'Beton', quantities: { m3: 0.5 } },
    ]);
  });

  it('takes the most detailed association, in any order, and an unresolved one makes a gap (#13361 review)', () => {
    const reversed = { ...wall, associations: [...wall.associations].reverse() };
    expect(sharesFromVolumes([reversed])).toEqual(sharesFromVolumes([wall]));
    const unresolvedLast = { ...wall, associations: [...wall.associations, { unresolved: true, shares: [] }] };
    expect(sharesFromVolumes([unresolvedLast]).map((s) => s.unquantified)).toEqual(['unresolved']);
  });

  it('names an unresolved association as such even when it makes the element incomplete (Neon r1 on PR4)', () => {
    const gap = (complete: boolean, unresolved: boolean) =>
      sharesFromVolumes([{ entityId: 1, elementVolume: 1, complete, associations: [{ unresolved, shares: [] }] }])[0].unquantified;
    expect(gap(false, true)).toBe('unresolved');
    expect(gap(true, true)).toBe('unresolved');
    expect(gap(false, false)).toBe('incomplete');
  });

  it('turns incomplete stores, unresolved or missing materials and missing volumes into gaps, not zeros', () => {
    const shares = sharesFromVolumes([
      { entityId: 1, elementVolume: 1, complete: false, associations: [] },
      { entityId: 2, elementVolume: 1, complete: true, associations: [{ unresolved: true, shares: [] }] },
      { entityId: 3, elementVolume: null, complete: true, associations: [{ unresolved: false, shares: [{ materialName: 'Beton', volume: null }] }] },
      { entityId: 4, elementVolume: 2, complete: true, associations: [] },
      { entityId: 5, elementVolume: null, complete: true, associations: [] },
      { entityId: 6, elementVolume: 1, complete: true, associations: [{ unresolved: false, shares: [] }] },
    ]);
    // A blank authored name is unnamed, as calculate groups it (#13361 review).
    const blank = sharesFromVolumes([{ entityId: 7, elementVolume: 1, complete: true, associations: [{ unresolved: false, shares: [{ materialName: ' ', volume: 1 }] }] }]);
    expect(blank[0].materialName).toBeNull();
    // The unnamed fallback shares keep the element volume, so assigning them later quantifies them.
    expect(shares.find((s) => s.elementId === 4)?.quantities).toEqual({ m3: 2 });
    expect(shares.find((s) => s.elementId === 6)?.quantities).toEqual({ m3: 1 });
    expect(shares.map((s) => [s.elementId, s.materialName, s.unquantified])).toEqual([
      [1, null, 'incomplete'],
      [2, null, 'unresolved'],
      [3, 'Beton', 'no-quantity'],
      [4, null, undefined],
      [5, null, 'no-quantity'],
      [6, null, undefined],
    ]);

    const result = calculate(shares, synthetic(), new Map<string, Assignment>([['Beton', { code: '01.002' }]]));
    expect(result.rows.map((r) => r.issue)).toEqual(['incomplete', 'unresolved', 'no-quantity', 'unassigned', 'no-quantity', 'unassigned']);
    expect(result.incompleteRows).toBe(6);
    expect(result.totals.gwp.total).toBe(0);
    expect(result.rows.every((r) => r.impacts === null)).toBe(true);
  });
});
