/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which parent placements a digest compares (#13040). Twin of `rust/export/src/merged/content_shape_tests.rs`. */

import { describe, expect, it } from 'vitest';
import { ownedPlacements, shapeSlots } from './merged-content-shape.js';

const id = (line: string): number => Number(/^#(\d+)=/.exec(line)![1]);
const type = (line: string): string => /=\s*(\w+)\(/.exec(line)![1];

/** The placement digest of record `at` among `lines`, as one model. */
function placementDigest(lines: string[], at: number): string | undefined {
  const records = new Map(lines.map(line => [id(line), line]));
  const owned = ownedPlacements(lines.map(line => [id(line), { type: type(line), line }] as const), span => span.line);
  return shapeSlots(records.get(at)!, { line: n => records.get(n), owned, memo: new Map() })![0];
}

const GRID_WALL = (offset: string) => [
  '#1=IFCCARTESIANPOINT((0.,0.,0.));',
  '#5=IFCCARTESIANPOINT((1.,0.,0.));',
  '#7=IFCGRIDPLACEMENT(#20,$);',
  `#20=IFCVIRTUALGRIDINTERSECTION((#22,#23),(${offset}));`,
  '#21=IFCPOLYLINE((#1,#5));',
  "#22=IFCGRIDAXIS('A',#21,.T.);",
  "#23=IFCGRIDAXIS('1',#21,.T.);",
  "#13=IFCWALL('3nZ2y9nY9FExK3Wg9nLvXP',$,'Wall',$,$,#7,$,'W-1',.STANDARD.);",
];

describe('merged content shape: parent placements (#13040)', () => {
  it('compares an IFC4 grid placement\'s location, its first attribute', () => {
    expect(placementDigest(GRID_WALL('0.,0.,0.'), 13)).not.toBe(placementDigest(GRID_WALL('1.,0.,0.'), 13));
  });

  it('reads a repeated id as its last record when it finds the placements products own', () => {
    const records: [number, { type: string; line: string }][] = [
      [50, { type: 'IFCWALL', line: "#50=IFCWALL('3nZ2y9nY9FExK3Wg9nLvXP',$,'W',$,$,#7,$,$,$);" }],
      [50, { type: 'IFCPROPERTYSET', line: "#50=IFCPROPERTYSET('1nZ2y9nY9FExK3Wg9nLvXP',$,'P',$,());" }],
      [60, { type: 'IFCPROPERTYSET', line: "#60=IFCPROPERTYSET('2nZ2y9nY9FExK3Wg9nLvXP',$,'P',$,());" }],
      [60, { type: 'IFCSLAB', line: "#60=IFCSLAB('0nZ2y9nY9FExK3Wg9nLvXP',$,'S',$,$,#8,$,$,$);" }],
    ];
    expect([...ownedPlacements(records, span => span.line)]).toEqual([8]);
  });
});
