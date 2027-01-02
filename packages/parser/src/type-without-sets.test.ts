/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A typed occurrence whose type owns no property or quantity sets must still
 * report the type's name and id. Returning null made "no type" and "type
 * without sets" indistinguishable. (#16136)
 */

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser, extractTypePropertiesOnDemand } from './index.js';

const STEP = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#10=IFCWALL('0000000000000000000010',$,'Bath',$,$,$,$,$,.NOTDEFINED.);
#20=IFCWALLTYPE('0000000000000000000020',$,'Bath',$,$,$,$,$,$,.NOTDEFINED.);
#30=IFCRELDEFINESBYTYPE('0000000000000000000030',$,$,$,(#10),#20);
#40=IFCWALL('0000000000000000000040',$,'Loose',$,$,$,$,$,.NOTDEFINED.);
#50=IFCDOOR('0000000000000000000050',$,'D1',$,$,$,$,$,$,$,$,$,$);
#60=IFCDOORTYPE('0000000000000000000060',$,'DT',$,$,(#61),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);
#61=IFCDOORLININGPROPERTIES('0000000000000000000061',$,'Door Lining',$,100.,50.,$,$,$,$,$,$,$,$,$,$,$);
#70=IFCRELDEFINESBYTYPE('0000000000000000000070',$,$,$,(#50),#60);
ENDSEC;END-ISO-10303-21;`;

async function parse(text = STEP) {
  return new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer, { disableWorkerScan: true });
}

describe('extractTypePropertiesOnDemand type identity without sets', () => {
  it('returns the type name and id with empty lists when the type owns no sets', async () => {
    const store = await parse();
    expect(extractTypePropertiesOnDemand(store, 10)).toEqual({
      typeName: 'Bath',
      typeId: 20,
      properties: [],
    });
  });

  it('returns null when the occurrence has no type', async () => {
    const store = await parse();
    expect(extractTypePropertiesOnDemand(store, 40)).toBeNull();
  });

  it('keeps type identity on the mutation-view path when the type owns no sets', async () => {
    const store = await parse();
    const view = new MutablePropertyView(null, 'm');
    expect(extractTypePropertiesOnDemand(store, 10, view)).toEqual({
      typeName: 'Bath',
      typeId: 20,
      properties: [],
    });
  });

  it('keeps type identity when includePredefined filters every set away', async () => {
    const store = await parse();
    expect(extractTypePropertiesOnDemand(store, 50)?.properties.map((set) => set.name)).toEqual(['Door Lining']);
    expect(extractTypePropertiesOnDemand(store, 50, undefined, { includePredefined: false })).toEqual({
      typeName: 'DT',
      typeId: 60,
      properties: [],
    });
    const view = new MutablePropertyView(null, 'm');
    expect(extractTypePropertiesOnDemand(store, 50, view)?.properties.map((set) => set.name)).toEqual(['Door Lining']);
    expect(extractTypePropertiesOnDemand(store, 50, view, { includePredefined: false })).toEqual({
      typeName: 'DT',
      typeId: 60,
      properties: [],
    });
  });

  it('does not treat a non-type relationship target as a type when it owns no sets', async () => {
    const store = await parse(`ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#10=IFCWALL('0000000000000000000010',$,'A',$,$,$,$,$,.NOTDEFINED.);
#11=IFCWALL('0000000000000000000011',$,'B',$,$,$,$,$,.NOTDEFINED.);
#30=IFCRELDEFINESBYTYPE('0000000000000000000030',$,$,$,(#10),#11);
ENDSEC;END-ISO-10303-21;`);
    expect(extractTypePropertiesOnDemand(store, 10)).toBeNull();
    expect(extractTypePropertiesOnDemand(store, 10, new MutablePropertyView(null, 'm'))).toBeNull();
  });

  it('still returns sets from a non-type relationship target on the source path', async () => {
    const store = await parse(`ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#10=IFCWALL('0000000000000000000010',$,'A',$,$,$,$,$,.NOTDEFINED.);
#11=IFCWALL('0000000000000000000011',$,'B',$,$,$,$,$,.NOTDEFINED.);
#20=IFCPROPERTYSINGLEVALUE('Mark',$,IFCLABEL('X'),$);
#21=IFCPROPERTYSET('0000000000000000000021',$,'Pset_WallCommon',$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('0000000000000000000022',$,$,$,(#11),#21);
#30=IFCRELDEFINESBYTYPE('0000000000000000000030',$,$,$,(#10),#11);
ENDSEC;END-ISO-10303-21;`);
    expect(extractTypePropertiesOnDemand(store, 10)).toMatchObject({
      typeId: 11,
      properties: [expect.objectContaining({ name: 'Pset_WallCommon' })],
    });
    expect(extractTypePropertiesOnDemand(store, 10, new MutablePropertyView(null, 'm'))).toBeNull();
  });
});

const fixtures: Array<{ rel: string; occurrence: number; typeId: number; typeName: string }> = [
  { rel: 'buildingsmart/annex_e/advanced-geometric-shape/bath-csg-solid.ifc', occurrence: 225, typeId: 214, typeName: 'Bath' },
  { rel: 'issues/846_revolved_beam.ifc', occurrence: 210, typeId: 207, typeName: 'IPE200' },
];

for (const fixture of fixtures) {
  const path = new URL(`../../../tests/models/${fixture.rel}`, import.meta.url);
  it.skipIf(!existsSync(path))(`reports type identity for ${fixture.rel} #${fixture.occurrence} (pnpm fixtures)`, async () => {
    const store = await new IfcParser().parseColumnar(
      new Uint8Array(readFileSync(path)).buffer,
      { disableWorkerScan: true },
    );
    const info = extractTypePropertiesOnDemand(store, fixture.occurrence);
    expect(info).not.toBeNull();
    expect(info?.typeId).toBe(fixture.typeId);
    expect(info?.typeName).toBe(fixture.typeName);
    expect(info?.properties).toEqual([]);
  });
}
