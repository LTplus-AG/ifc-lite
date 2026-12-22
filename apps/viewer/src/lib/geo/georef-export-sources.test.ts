/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Editing a georeference the file does not hold as one IfcMapConversion onto
 * its only IfcProjectedCRS: property sets, a conversion without a CRS, a CRS
 * without a conversion, several CRSs. The edit lands on the record it is about
 * and nothing the user did not touch is lost.
 */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { exportText, model, near, parse, placed, specPosition, viewerPosition, withModels, type Metres } from '@/test/georef-roundtrip-fixture';

const pending = () => useViewerStore.getState().georefMutations.get('m');
const edit = (entity: 'projectedCRS' | 'mapConversion', values: Record<string, string | number>) =>
  useViewerStore.getState().setGeorefFields('m', entity, Object.entries(values).map(([field, value]) => ({ field, value })));

async function check(source: string, act: () => void, expected: Metres, schema?: string) {
  const store = await parse(source);
  let text = '';
  await withModels({ m: store }, async () => {
    act();
    near(viewerPosition(store, pending()), expected, 'before export');
    text = await exportText('m', store, { schema });
  });
  const reopened = await parse(text);
  near(viewerPosition(reopened), expected, 'reopened in the viewer');
  near(specPosition(reopened), expected, 'reopened by the IFC definition');
  return { text, georef: extractGeoreferencingOnDemand(reopened) };
}

it('a conversion without a CRS gets the picked CRS as its TargetCRS, and stays the only conversion', async () => {
  const source = model({ unit: 'mm', georef: '#72=IFCMAPCONVERSION(#20,$,2600000.,1200000.,400.,1.,0.,0.001);' });
  const { text } = await check(source, () => {
    edit('projectedCRS', { name: 'EPSG:2056', mapUnit: 'METRE' });
    edit('mapConversion', { eastings: 2600500 });
  }, placed(2600500, 1200000, 400, 0));
  const conversions = [...text.matchAll(/IFCMAPCONVERSION\(#\d+,([^,]+),/g)].map((m) => m[1]);
  const crsId = /(#\d+)=IFCPROJECTEDCRS/.exec(text)?.[1];
  assert.deepEqual(conversions, [crsId]);
});

it('with two CRSs, a CRS edit goes to the one the conversion targets', async () => {
  const source = model({ unit: 'mm', georef: `#69=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#70=IFCPROJECTEDCRS('EPSG:21781',$,$,$,$,$,#69);
#71=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#69);
#72=IFCMAPCONVERSION(#20,#71,2600000.,1200000.,400.,1.,0.,0.001);` });
  const { text, georef } = await check(source, () => edit('projectedCRS', { verticalDatum: 'EPSG:5728' }), placed(2600000, 1200000, 400, 0));
  assert.equal(georef?.projectedCRS?.verticalDatum, 'EPSG:5728');
  assert.match(text, /#70=IFCPROJECTEDCRS\('EPSG:21781',\$,\$,\$,\$,\$,#69\);/);
});

for (const [name, tail] of [['rigid operation', "#72=IFCRIGIDOPERATION(#20,#70,IFCLENGTHMEASURE(2600000.),IFCLENGTHMEASURE(1200000.),400.);"]] as const) {
  it(`an untouched ${name} survives a rewrite`, async () => {
    const store = await parse(model({ schema: 'IFC4X3_ADD2', unit: 'm', georef: `#69=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#70=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#69);\n${tail}` }));
    await withModels({ m: store }, async () => {
      edit('projectedCRS', { verticalDatum: 'EPSG:5728' });
      const reopened = await parse(await exportText('m', store));
      near(viewerPosition(reopened), placed(2600000, 1200000, 400, 0), 'reopened');
      assert.equal(extractGeoreferencingOnDemand(reopened)?.source, 'rigidOperation');
    });
  });
}
