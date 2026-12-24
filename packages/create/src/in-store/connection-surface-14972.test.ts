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

  it('is left unread when shared segments multiply it', () => expect(read(40)).toBeNull());
});
