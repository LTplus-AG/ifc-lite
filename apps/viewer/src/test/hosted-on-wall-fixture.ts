/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * What stands on the wall of `rectangle-wall-fixture` (#14992). Placed relative
 * to the wall, at every depth: an opening, the window in it and a handle on the
 * window, and a shelf without an opening. Placed relative to the storey: a
 * chair, and a door although it fills an opening of the wall.
 */

import { WALL } from './rectangle-wall-fixture';

export { WALL };
export const OPENING = 100, WINDOW = 110, HANDLE = 120, SHELF = 130, CHAIR = 140, DOOR = 160;
/** What the file places relative to the wall, directly or through others. */
export const ON_WALL = [OPENING, WINDOW, HANDLE, SHELF];
export const ON_STOREY = [CHAIR, DOOR];
export const NAMES = new Map([[WALL, 'wall'], [OPENING, 'opening'], [WINDOW, 'window'], [HANDLE, 'handle'], [SHELF, 'shelf'], [CHAIR, 'chair'], [DOOR, 'door']]);

/** Rewrites the wall file of `seedRectangleWall`, written with `s` units per metre; `turned` turns the wall by 90 degrees. */
export function withHostedElements(s: number, turned = false): (step: string) => string {
  const placed = (id: number, on: number, [x, y, z]: readonly number[]) =>
    `#${id + 1}=IFCLOCALPLACEMENT(#${on},#${id + 2});\n#${id + 2}=IFCAXIS2PLACEMENT3D(#${id + 3},$,$);\n#${id + 3}=IFCCARTESIANPOINT((${x * s},${y * s},${z * s}));\n`;
  const guid = (id: number) => `1cUkl32yn9qRSPvBJVy${String(id).padStart(3, '0')}`;
  const rows = [
    `#100=IFCOPENINGELEMENT('${guid(100)}',$,'O1',$,$,#101,#80,$,.OPENING.);\n`, placed(100, 51, [1, 0.5, 1]),
    `#110=IFCWINDOW('${guid(110)}',$,'Win',$,$,#111,#80,$,1.,1.,.WINDOW.,$,$);\n`, placed(110, 101, [0.25, 0.5, 0]),
    `#120=IFCBUILDINGELEMENTPROXY('${guid(120)}',$,'Handle',$,$,#121,#80,$,$);\n`, placed(120, 111, [0.5, 0, 0.5]),
    `#130=IFCFURNITURE('${guid(130)}',$,'Shelf',$,$,#131,#80,$,$);\n`, placed(130, 51, [3, 0.5, 1.5]),
    `#140=IFCFURNITURE('${guid(140)}',$,'Chair',$,$,#141,#80,$,$);\n`, placed(140, 41, [4, 4, 0]),
    `#150=IFCOPENINGELEMENT('${guid(150)}',$,'O2',$,$,#151,#80,$,.OPENING.);\n`, placed(150, 51, [2.5, 0.5, 0]),
    `#160=IFCDOOR('${guid(160)}',$,'Door',$,$,#161,#80,$,2.,1.,.DOOR.,$,$);\n`, placed(160, 41, [4.5, 1, 0]),
    `#170=IFCRELVOIDSELEMENT('${guid(170)}',$,$,$,#50,#100);\n#171=IFCRELVOIDSELEMENT('${guid(171)}',$,$,$,#50,#150);\n`,
    `#172=IFCRELFILLSELEMENT('${guid(172)}',$,$,$,#100,#110);\n#173=IFCRELFILLSELEMENT('${guid(173)}',$,$,$,#150,#160);\n`,
  ].join('').replace(/([(,])(-?\d+)(?=[,)])/g, (match, open: string, value: string, at: number, all: string) =>
    all.lastIndexOf('IFCCARTESIANPOINT', at) > all.lastIndexOf('\n', at) ? `${open}${value}.` : match);
  return (step) => step
    .replace('(#50),#40);', '(#50,#110,#120,#130,#140,#160),#40);')
    .replace('#52=IFCAXIS2PLACEMENT3D(#53,#54,#55);', turned ? '#52=IFCAXIS2PLACEMENT3D(#53,#54,#56);\n#56=IFCDIRECTION((0.,1.,0.));' : '$&')
    .replace('ENDSEC;\nEND-ISO', `${rows}ENDSEC;\nEND-ISO`);
}
