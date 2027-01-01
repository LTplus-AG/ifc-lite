/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { openedFile, type RawPart, type ShapeSource } from '../src/core/opened-file.js';
import { makeModel } from '../src/model.js';
import { readData } from '../src/open/open.js';
import type { Model } from '../src/types/model.js';

/** Ids in the small house. 22 characters each, like in a real file. */
export const ID = {
  ground: '0000000000000000Ground', besideGround: '000000000000BesideGrnd', upper: '00000000000000000Upper',
  wall: '000000000000000000Wall', wallBroken: '000000000000WallBroken', wallPlain: '0000000000000WallPlain',
  wallType: '00000000000000WallType', wallTypeTwin: '0000000000WallTypeTwin', stair: '00000000000000000Stair', flightA: '000000000000000FlightA', flightB: '000000000000000FlightB',
} as const;

const number = { site: 11, building: 12, ground: 13, upper: 14, besideGround: 15, wall: 20, wallBroken: 21, wallPlain: 22, stair: 23, flightA: 24, flightB: 25 };

export interface HouseOptions { twoLowest?: boolean }

/**
 * Two storeys, three walls and a stair of two flights, in metres. `WallBroken` has a fire rating whose value points to a
 * record that isn't in the file: it stands there, but can't be read. `WallPlain` has none at all.
 */
export function houseText({ twoLowest = false }: HouseOptions = {}): string {
  const storey = (n: number, id: string, name: string, height: string) => `#${n}=IFCBUILDINGSTOREY('${id}',$,'${name}',$,$,$,$,$,.ELEMENT.,${height});`;
  const storeys = [number.ground, number.upper, ...(twoLowest ? [number.besideGround] : [])].map((n) => `#${n}`).join(',');
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('house.ifc','2027-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#2=IFCUNITASSIGNMENT((#1));
#3=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#3,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);
#10=IFCPROJECT('000000000000000Project',$,'House',$,$,$,$,(#5),#2);
#${number.site}=IFCSITE('000000000000000000Site',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#${number.building}=IFCBUILDING('00000000000000Building',$,'House',$,$,$,$,$,.ELEMENT.,$,$,$);
${storey(number.ground, ID.ground, 'Ground', '0.')}
${storey(number.upper, ID.upper, 'Upper', '3.')}
${twoLowest ? storey(number.besideGround, ID.besideGround, 'Beside', '0.') : ''}
#${number.wall}=IFCWALL('${ID.wall}',$,'Wall 1',$,$,$,$,$,$);
#${number.wallBroken}=IFCWALL('${ID.wallBroken}',$,'Wall 2',$,$,$,$,$,$);
#${number.wallPlain}=IFCWALL('${ID.wallPlain}',$,'Wall 3',$,$,$,$,$,$);
#${number.stair}=IFCSTAIR('${ID.stair}',$,'Stair',$,$,$,$,$,$);
#${number.flightA}=IFCSTAIRFLIGHT('${ID.flightA}',$,'Flight A',$,$,$,$,$,$,$,$,$,$);
#${number.flightB}=IFCSTAIRFLIGHT('${ID.flightB}',$,'Flight B',$,$,$,$,$,$,$,$,$,$);
#30=IFCWALLTYPE('${ID.wallType}',$,'Concrete 20',$,$,$,$,$,$,.SOLIDWALL.);
#31=IFCRELDEFINESBYTYPE('0000000000000000000R31',$,$,$,(#${number.wall}),#30);
#32=IFCWALLTYPE('${ID.wallTypeTwin}',$,'Concrete 20',$,$,$,$,$,$,.SOLIDWALL.);
#33=IFCRELDEFINESBYTYPE('0000000000000000000R33',$,$,$,(#${number.wallBroken}),#32);
#40=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI 60'),$);
#41=IFCPROPERTYSET('0000000000000000000R41',$,'Pset_WallCommon',$,(#40));
#42=IFCRELDEFINESBYPROPERTIES('0000000000000000000R42',$,$,$,(#${number.wall}),#41);
#43=IFCPROPERTYSINGLEVALUE('FireRating',$,#999,$);
#44=IFCPROPERTYSET('0000000000000000000R44',$,'Pset_WallCommon',$,(#43));
#45=IFCRELDEFINESBYPROPERTIES('0000000000000000000R45',$,$,$,(#${number.wallBroken}),#44);
#50=IFCRELAGGREGATES('0000000000000000000R50',$,$,$,#10,(#${number.site}));
#51=IFCRELAGGREGATES('0000000000000000000R51',$,$,$,#${number.site},(#${number.building}));
#52=IFCRELAGGREGATES('0000000000000000000R52',$,$,$,#${number.building},(${storeys}));
#53=IFCRELAGGREGATES('0000000000000000000R53',$,$,$,#${number.stair},(#${number.flightA},#${number.flightB}));
#54=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000R54',$,$,$,(#${number.wall},#${number.wallBroken},#${number.stair}),#${number.ground});
#55=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000R55',$,$,$,(#${number.wallPlain}),#${number.upper});
ENDSEC;
END-ISO-10303-21;
`;
}

export function houseFile(options?: HouseOptions): File {
  return new File([houseText(options)], 'house.ifc');
}

const SHAPED: readonly (readonly [key: number, id: string])[] = [
  [number.wall, ID.wall], [number.wallBroken, ID.wallBroken], [number.wallPlain, ID.wallPlain], [number.flightA, ID.flightA], [number.flightB, ID.flightB],
];
/** For the stage in tests: the id that belongs to a part. */
export const ID_OF: ReadonlyMap<number, string> = new Map(SHAPED);

function triangle(key: number): RawPart {
  return {
    key, color: '#cccccc', opacity: 1, zero: { x: 0, y: 0, height: 0 },
    positions: new Float32Array([key, 0, 0, key + 1, 0, 0, key, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]),
  };
}

export interface ShapedOptions {
  name?: string;
  signal?: AbortSignal;
  /** Called before each part, with the number of parts that are already out. Wait in here to hold the next one back. */
  beforePart?: (out: number) => Promise<void> | void;
}

/** The house with one triangle for each wall and flight, without the engine. */
export async function houseWithShapes({ signal, beforePart, name = 'house.ifc' }: ShapedOptions = {}): Promise<Model> {
  const data = await readData(new TextEncoder().encode(houseText()), name);
  const shapes: ShapeSource = {
    async *parts(keys, options) {
      let out = 0;
      for (const [key] of SHAPED) {
        if (keys !== null && !keys.has(key)) continue;
        await beforePart?.(out);
        options.signal.throwIfAborted();
        yield triangle(key);
        out++;
      }
    },
    missing: async () => ({ ids: new Uint32Array(), reasons: new Uint8Array(), reasonTable: [], totals: {
      notDrawn: 0, cutMissing: 0, cutFlawed: 0, boundaryReplaced: 0, boundaryCutMissing: 0, emptiedByOpenings: 0, fileContradiction: 0,
    } }),
    // Single triangles have no volume.
    volumes: async () => new Map(),
  };
  return makeModel(openedFile({ name, schema: 'IFC4', prepared: 'full', data: Promise.resolve(data), firstShapes: shapes, shapesOf: () => shapes, signal }));
}

/** Every element with a shape of its own, in alphabetical order. */
export const SHAPED_IDS: readonly string[] = SHAPED.map(([, id]) => id).sort();
