/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14634: a later project that declares no length unit has the units of the
 * file's first project, in a file as loaded and in one with edits, which are
 * read in two different ways.
 */

import { describe, expect, it } from 'vitest';
import { openModel } from '../headless.js';

/** Project #1 is in millimetres and #2 has the assignment `units`; wall #50 is in #2, or in a project #3 with the assignment `third`. */
async function open(units: string, third?: string) {
  const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'P1',$,$,$,$,$,#10);
#2=IFCPROJECT('0Proj00000000000000002',$,'P2',$,$,$,$,$,${units});${third ? `
#3=IFCPROJECT('0Proj00000000000000003',$,'P3',$,$,$,$,$,${third});` : ''}
#10=IFCUNITASSIGNMENT((#11));
#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);
#22=IFCUNITASSIGNMENT((#23));
#23=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#24=IFCUNITASSIGNMENT((#21,#25));
#25=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#40=IFCBUILDINGSTOREY('0Stor00000000000000040',$,'S',$,$,$,$,$,.ELEMENT.,0.);
#41=IFCRELAGGREGATES('0Rel000000000000000041',$,$,$,${third ? '#3' : '#2'},(#40));
#50=IFCWALL('0Wall00000000000000050',$,'W',$,$,$,$,$,$);
#51=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rel000000000000000051',$,$,$,(#50),#40);
#52=IFCQUANTITYLENGTH('Width',$,$,300.,$);
#53=IFCQUANTITYAREA('GrossSideArea',$,$,24.,$);
#54=IFCELEMENTQUANTITY('0Qto000000000000000054',$,'Qto_WallBaseQuantities',$,$,(#52,#53));
#55=IFCRELDEFINESBYPROPERTIES('0Rel000000000000000055',$,$,$,(#50),#54);
ENDSEC;
END-ISO-10303-21;
`;
  return openModel(new TextEncoder().encode(step), { modelId: 'm', disableWorkerScan: true });
}

type Session = Awaited<ReturnType<typeof open>>;

/** The unit of the length and of the area of the wall, `?` where it is not known. */
function wallUnits({ bim }: Session): string[] {
  const quantities = bim.quantities({ modelId: 'm', expressId: 50 }).flatMap((set) => set.quantities);
  return ['Width', 'GrossSideArea'].map((name) => {
    const quantity = quantities.find((entry) => entry.name === name);
    return quantity?.explicitUnitUnresolved ? '?' : `${quantity?.explicitUnit} ${quantity?.explicitUnitSiScale}`;
  });
}

describe('the units of a later project of a file in millimetres (#14634)', () => {
  it.each([
    ['no units at all', '$', ['mm 0.001', 'mm² 0.000001']],
    ['only a unit of mass', '#20', ['mm 0.001', 'mm² 0.000001']],
    ['a unit of area, but none of length', '#24', ['mm 0.001', 'm² 1']],
    ['a length unit of its own', '#22', ['m 1', 'm² 1']],
    ['units that cannot be read', '#99', ['?', '?']],
  ])('with %s', async (_name, units, expected) => {
    const session = await open(units);
    try {
      expect(wallUnits(session)).toEqual(expected);
      // An edit that has nothing to do with units leads to the other way of reading them.
      session.bim.store.setPositionalAttribute({ modelId: 'm', expressId: 50 }, 2, 'Renamed');
      expect(wallUnits(session)).toEqual(expected);
    } finally { session.close(); }
  });

  it('follows an edit of the length unit of the first project', async () => {
    const session = await open('$');
    try {
      session.bim.store.setPositionalAttribute({ modelId: 'm', expressId: 11 }, 2, '.CENTI.');
      expect(wallUnits(session)[0]).toBe('cm 0.01');
    } finally { session.close(); }
  });

  it('agrees on the units of the model when the later project declares none', async () => {
    const session = await open('$');
    try {
      expect(session.bim.model.units('m')?.length).toEqual({ symbol: 'mm', siScale: 0.001 });
    } finally { session.close(); }
  });
});

describe('a later project once the session has deleted the first one, in millimetres (#14634)', () => {
  const unknown = { unresolved: true };
  const metres = { symbol: 'm', siScale: 1 }, squareMetres = { symbol: 'm²', siScale: 1 }, cubicMetres = { symbol: 'm³', siScale: 1 };

  it.each([
    ['no units at all', '$', { length: unknown, area: unknown, volume: unknown }],
    ['only a unit of mass', '#20', { length: unknown, area: unknown, volume: unknown }],
    ['a unit of area, but none of length', '#24', { length: unknown, area: squareMetres, volume: unknown }],
    ['a length unit of its own', '#22', { length: metres, area: squareMetres, volume: cubicMetres }],
  ])('with %s is not taken to be in metres', async (_name, units, expected) => {
    const session = await open(units);
    try {
      expect(session.bim.store.removeEntity({ modelId: 'm', expressId: 1 })).toBe(true);
      expect(session.bim.model.units('m')).toEqual(expected);
    } finally { session.close(); }
  });

  it('does not take the metres of the project that is now the first', async () => {
    const session = await open('#22', '$');
    try {
      expect(wallUnits(session)).toEqual(['mm 0.001', 'mm² 0.000001']);
      expect(session.bim.store.removeEntity({ modelId: 'm', expressId: 1 })).toBe(true);
      expect(wallUnits(session)).toEqual(['?', '?']);
    } finally { session.close(); }
  });
});
