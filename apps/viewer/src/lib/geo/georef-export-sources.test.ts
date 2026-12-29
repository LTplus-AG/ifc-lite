/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #14602. Editing a georeference the file does not hold as one IfcMapConversion onto
 * its only IfcProjectedCRS: property sets, a conversion without a CRS, a CRS
 * without a conversion, several CRSs. The edit lands on the record it is about
 * and nothing the user did not touch is lost.
 */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { ePsets, exportText, model, near, parse, placed, specPosition, viewerPosition, withModels, type Metres } from '@/test/georef-roundtrip-fixture';
import { georefCompletion } from './complete-position';
import { stateMapUnit } from './map-unit-change';

const pending = () => useViewerStore.getState().georefMutations.get('m');
const edit = (entity: 'projectedCRS' | 'mapConversion', values: Record<string, string | number>) =>
  useViewerStore.getState().setGeorefFields('m', entity, Object.entries(values).map(([field, value]) => ({ field, value })));
const A30 = { XAxisAbscissa: Math.cos(Math.PI / 6), XAxisOrdinate: Math.sin(Math.PI / 6) };

async function check(source: string, act: () => void, expected: Metres, schema?: string) {
  const store = await parse(source);
  let text = '';
  await withModels({ m: store }, async () => {
    act();
    near(viewerPosition(store, pending()), expected, 'before export');
    text = await exportText('m', store, { schema });
    for (let step = 0; step < 5 && pending(); step++) useViewerStore.getState().undo('m');
    assert.equal(pending(), undefined, 'undo takes back what the edit carried along too');
  });
  const reopened = await parse(text);
  near(viewerPosition(reopened), expected, 'reopened in the viewer');
  near(specPosition(reopened), expected, 'reopened by the IFC definition');
  return { text, georef: extractGeoreferencingOnDemand(reopened) };
}

for (const [from, to] of [['IFC2X3', 'IFC4'], ['IFC4', 'IFC4']] as const) {
  // The ePSet convention: offsets in the project unit (millimetres), Scale 1.
  const source = model({ schema: from, unit: 'mm', georef: ePsets(
    { Eastings: 2600000000, Northings: 1200000000, OrthogonalHeight: 400000, ...A30, Scale: 1 }, { Name: 'EPSG:2056', GeodeticDatum: 'CH1903+' }) });
  it(`${from} property sets to ${to}: an untouched georeference`, async () => {
    const store = await parse(source);
    await withModels({ m: store }, async () => near(viewerPosition(await parse(await exportText('m', store, { schema: to }))), placed(2600000, 1200000, 400, 30), 'reopened'));
  });
  it(`${from} property sets to ${to}: a height reference keeps position, rotation and CRS`, async () => {
    const { georef } = await check(source, () => edit('projectedCRS', { verticalDatum: 'EPSG:5728' }), placed(2600000, 1200000, 400, 30), to);
    assert.equal(georef?.projectedCRS?.name, 'EPSG:2056');
    assert.equal(georef?.projectedCRS?.verticalDatum, 'EPSG:5728');
    assert.equal(georef?.projectedCRS?.geodeticDatum, 'CH1903+');
  });
  it(`${from} property sets to ${to}: a new Easting keeps rotation and CRS`, async () => {
    const { georef } = await check(source, () => edit('mapConversion', { eastings: 2600500000 }), placed(2600500, 1200000, 400, 30), to);
    assert.equal(georef?.projectedCRS?.name, 'EPSG:2056');
  });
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

it('a position picked on a CRS-only millimetre model is right by the IFC definition too', async () => {
  const source = model({ unit: 'mm', georef: "#69=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#70=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#69);" });
  await check(source, () => edit('mapConversion', { eastings: 2600000, northings: 1200000, orthogonalHeight: 400 }), placed(2600000, 1200000, 400, 0));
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

it('#14602 a datum-only edit carries the metre ePSet position and supplies the missing Scale', async () => {
  const source = model({ unit: 'mm', georef: ePsets(
    { Eastings: 2600000, Northings: 1200000, OrthogonalHeight: 400, ...A30 },
    { Name: 'EPSG:2056', MapUnit: 'METRE' }) });
  const { georef } = await check(source, () => edit('projectedCRS', { verticalDatum: 'EPSG:5728' }), placed(2600000, 1200000, 400, 30));
  assert.equal(georef?.mapConversion?.scale, 0.001);
  assert.equal(georef?.projectedCRS?.verticalDatum, 'EPSG:5728');
});

it('georefCompletion uses exact MapUnit labels for SI prefixes and rejects invalid *METRE strings', async () => {
  const metreStore = await parse(model({ unit: 'm' }));
  const mmStore = await parse(model({ unit: 'mm' }));
  const scaleOf = (items: ReturnType<typeof georefCompletion>) => items.find((item) => item.entity === 'mapConversion' && item.field === 'scale')?.value;

  for (const [label, expected] of [['DECAMETRE', 0.1], ['HECTOMETRE', 0.01], ['MICROMETRE', 1e6]] as const) {
    assert.equal(
      scaleOf(georefCompletion(metreStore, { projectedCRS: { name: 'EPSG:2056', mapUnit: label }, mapConversion: { eastings: 100, northings: 200, orthogonalHeight: 0 } })),
      expected,
      `new conversion ${label}`,
    );
  }
  for (const invalid of ['BANANAMETRE', 'SQUARE METRE']) {
    assert.equal(
      scaleOf(georefCompletion(mmStore, { projectedCRS: { name: 'EPSG:2056', mapUnit: invalid }, mapConversion: { eastings: 100, northings: 200, orthogonalHeight: 0 } })),
      undefined,
      `new conversion rejects ${invalid}`,
    );
  }

  const epsetMetre = await parse(model({ unit: 'm', georef: ePsets({ Eastings: 100, Northings: 200, OrthogonalHeight: 0 }, { Name: 'EPSG:2056' }) }));
  const epsetMm = await parse(model({ unit: 'mm', georef: ePsets({ Eastings: 100, Northings: 200, OrthogonalHeight: 0 }, { Name: 'EPSG:2056' }) }));
  for (const [label, expected] of [['DECAMETRE', 0.1], ['HECTOMETRE', 0.01], ['MICROMETRE', 1e6]] as const) {
    assert.equal(scaleOf(georefCompletion(epsetMetre, { projectedCRS: { mapUnit: label } })), expected, `ePSet ${label}`);
  }
  for (const invalid of ['BANANAMETRE', 'SQUARE METRE']) {
    assert.equal(scaleOf(georefCompletion(epsetMm, { projectedCRS: { mapUnit: invalid } })), undefined, `ePSet rejects ${invalid}`);
  }
});

it('stateMapUnit returns empty for siteLocation and geographic CRS on a mm model', async () => {
  const base = await parse(model({ unit: 'mm' }));
  const siteStore = {
    ...base,
    georeferencing: {
      hasGeoreference: true,
      source: 'siteLocation' as const,
      projectedCRS: { id: 45, name: 'EPSG:4326' },
      mapConversion: { id: 45, sourceCRS: 0, targetCRS: 45, eastings: 8.5, northings: 47.3, orthogonalHeight: 400 },
    },
  };
  assert.deepEqual(stateMapUnit(siteStore, undefined, { mapConversion: { eastings: 9 } }, ['eastings']), []);

  const geoStore = {
    ...base,
    georeferencing: {
      hasGeoreference: true,
      source: 'mapConversion' as const,
      projectedCRS: { id: 70, name: 'EPSG:4326', kind: 'geographic' as const },
      mapConversion: { id: 72, sourceCRS: 20, targetCRS: 70, eastings: 8.5, northings: 47.3, orthogonalHeight: 400 },
    },
  };
  assert.deepEqual(stateMapUnit(geoStore, undefined, { mapConversion: { eastings: 9 } }, ['eastings']), []);

  const existingNoUnit = await parse(model({ unit: 'mm', georef: "#70=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);\n#72=IFCMAPCONVERSION(#20,#70,2600000.,1200000.,400.,1.,0.,0.001);" }));
  assert.deepEqual(stateMapUnit(existingNoUnit, undefined, { mapConversion: { eastings: 2600500 } }, ['eastings']), []);

  const crsOnlyNoUnit = await parse(model({ unit: 'mm', georef: "#70=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);" }));
  assert.deepEqual(
    stateMapUnit(crsOnlyNoUnit, undefined, { mapConversion: { eastings: 2600000, northings: 1200000, orthogonalHeight: 400 } }, ['eastings', 'northings', 'orthogonalHeight']),
    [{ entity: 'projectedCRS', field: 'mapUnit', value: 'METRE' }, { entity: 'mapConversion', field: 'scale', value: 0.001 }],
  );
});
