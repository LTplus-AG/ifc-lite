/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { UnsafeRegexPatternError } from '@ifc-lite/regex-guard';
import { getMatchingEntityTypes } from './entity-facet.js';
import type { IDSPatternConstraint } from '../types.js';

const ALL_TYPES = ['IfcWall', 'IfcWallStandardCase', 'IfcSlab', 'IfcBeam'];

describe('getMatchingEntityTypes(pattern) — ReDoS guard', () => {
  it('rejects a catastrophic-backtracking entity-name pattern', () => {
    const c: IDSPatternConstraint = { type: 'pattern', pattern: '(a+)+b' };
    expect(() => getMatchingEntityTypes(c, ALL_TYPES)).toThrow(UnsafeRegexPatternError);
  });

  it('still resolves a legitimate entity-name pattern', () => {
    const c: IDSPatternConstraint = { type: 'pattern', pattern: 'IFCWALL.*' };
    expect(getMatchingEntityTypes(c, ALL_TYPES)).toEqual(['IfcWall', 'IfcWallStandardCase']);
  });

  it('uses case-sensitive matching against uppercase IFC class names', () => {
    expect(getMatchingEntityTypes({ type: 'pattern', pattern: 'IfcWall.*' }, ALL_TYPES)).toEqual([]);
    expect(getMatchingEntityTypes({ type: 'simpleValue', value: 'IFCWALL' }, ALL_TYPES)).toEqual(['IfcWall']);
    expect(getMatchingEntityTypes({ type: 'simpleValue', value: 'IfcWall' }, ALL_TYPES)).toEqual([]);
    expect(getMatchingEntityTypes({ type: 'enumeration', values: ['IFCWALL', 'IFCSLAB'] }, ALL_TYPES)).toEqual(['IfcWall', 'IfcSlab']);
    expect(getMatchingEntityTypes({ type: 'enumeration', values: ['IfcWall', 'IfcSlab'] }, ALL_TYPES)).toEqual([]);
  });
});
