/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { connectionCorners } from './edit/connection-surface.js';

describe('#14972 the outline of a boundary', () => {
  /** A composite curve whose `depth` levels each name the level below twice, around one line. */
  function read(depth: number) {
    const records = new Map<number, { type: string; attributes: unknown[] }>([
      [1, { type: 'IfcConnectionSurfaceGeometry', attributes: ['#2', null] }],
      [2, { type: 'IfcCurveBoundedPlane', attributes: ['#3', `#${100 + 2 * depth}`, []] }],
      [3, { type: 'IfcPlane', attributes: ['#4'] }],
      [4, { type: 'IfcAxis2Placement3D', attributes: ['#5', null, null] }],
      [5, { type: 'IfcCartesianPoint', attributes: [[1, 0, 0]] }],
      [6, { type: 'IfcCartesianPoint', attributes: [[0, 0]] }],
      [7, { type: 'IfcCartesianPoint', attributes: [[2, 0]] }],
      [100, { type: 'IfcPolyline', attributes: [['#6', '#7']] }],
    ]);
    for (let level = 1; level <= depth; level++) {
      records.set(99 + 2 * level, { type: 'IfcCompositeCurveSegment', attributes: ['.CONTINUOUS.', true, `#${98 + 2 * level}`] });
      records.set(100 + 2 * level, { type: 'IfcCompositeCurve', attributes: [[`#${99 + 2 * level}`, `#${99 + 2 * level}`], false] });
    }
    let reads = 0;
    const entity = (id: number) => {
      if (++reads > 20_000) throw new Error('The outline is read without an end');
      return records.get(id) ?? null;
    };
    return connectionCorners({ entity }, 1);
  }

  it('is read through the curves it is made of', () => {
    expect(read(0)).toEqual([[1, 0, 0], [3, 0, 0]]);
    expect(read(2)).toEqual(Array.from({ length: 4 }, () => [[1, 0, 0], [3, 0, 0]]).flat());
  });

  describe('from a list of points', () => {
    const LIST = [[0, 0], [1, 5], [2, 0]];
    const indexed = (segments: unknown) => {
      const records = new Map<number, { type: string; attributes: unknown[] }>([
        [1, { type: 'IfcConnectionSurfaceGeometry', attributes: ['#2', null] }],
        [2, { type: 'IfcCurveBoundedPlane', attributes: ['#3', '#6', []] }],
        [3, { type: 'IfcPlane', attributes: ['#4'] }],
        [4, { type: 'IfcAxis2Placement3D', attributes: ['#5', null, null] }],
        [5, { type: 'IfcCartesianPoint', attributes: [[1, 0, 0]] }],
        [6, { type: 'IfcIndexedPolyCurve', attributes: ['#7', segments, null] }],
        [7, { type: 'IfcCartesianPointList2D', attributes: [LIST] }],
      ]);
      return connectionCorners({ entity: id => records.get(id) ?? null }, 1);
    };

    it.each([
      ['read from the file', [['IFCLINEINDEX', [1, 3]]]],
      ['made in the session', [{ typed: { type: 'IfcLineIndex', value: [1, 3] } }]],
    ])('has only the points that its segments name, %s', (_, segments) => expect(indexed(segments)).toEqual([[1, 0, 0], [3, 0, 0]]));

    it('has all points without segments', () => expect(indexed(null)).toEqual([[1, 0, 0], [2, 5, 0], [3, 0, 0]]));

    it.each([
      ['an arc', [['IFCARCINDEX', [1, 2, 3]]]],
      ['a point that is not in the list', [['IFCLINEINDEX', [1, 4]]]],
      ['more points than are read', [['IFCLINEINDEX', Array.from({ length: 1_001 }, (_, i) => 1 + i % 3)]]],
      ['one point named more often than is read', [['IFCLINEINDEX', [...Array<number>(1_001).fill(1), 3]]]],
      ['more segments than are read', Array.from({ length: 1_001 }, () => ['IFCLINEINDEX', [1, 3]])],
    ])('is left unread with %s', (_, segments) => expect(indexed(segments)).toBeNull());
  });

  it('is left unread when shared segments multiply it', () => expect(read(40)).toBeNull());
});
