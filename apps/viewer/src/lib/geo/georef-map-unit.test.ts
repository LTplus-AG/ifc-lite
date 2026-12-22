/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Picking a CRS in another map unit leaves the model where it is (#14602): in the viewer, after reopening, and by the
 * IFC definition worked out from the exported text without our reader. A value the viewer filled in follows the unit;
 * one the user typed does not.
 */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { epsgFields } from '@/components/viewer/properties/georef-authoring';
import { ifcDefinitionPosition, rawMapConversionScale } from '@/test/ifc-definition-position';
import { ePsets, exportText, model, near, parse, placed, viewerPosition, withModels, type Metres } from '@/test/georef-roundtrip-fixture';
import { getEffectiveGeoreference } from './effective-georef';

const pending = () => useViewerStore.getState().georefMutations.get('m');
const edit = (entity: 'projectedCRS' | 'mapConversion', values: Record<string, string | number>) =>
  useViewerStore.getState().setGeorefFields('m', entity, Object.entries(values).map(([field, value]) => ({ field, value })));
const METRE = { code: '2056', name: 'CH1903+ / LV95', area: '', unit: 'm' };
const FTUS = { code: '2263', name: 'NAD83 / New York Long Island (ftUS)', area: '', unit: 'ftUS' };
type Store = Awaited<ReturnType<typeof parse>>;
/** What the panel does with a picked CRS. */
const pick = (store: Store, crs: typeof METRE) => useViewerStore.getState().setGeorefFields('m', 'projectedCRS',
  epsgFields(crs, getEffectiveGeoreference(store, undefined, pending())?.projectedCRS), undefined, { keepPlace: true });

const FOOT_US = 1200 / 3937;
const TURN = `${Math.cos(Math.PI / 6)},${Math.sin(Math.PI / 6)}`;
const UNITS = { mm: '#69=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);', m: '#69=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);' };
const native = (mapUnit: 'mm' | 'm' | null, scale: string, offsets = mapUnit === 'mm' ? '2600000000.,1200000000.,400000.' : '2600000.,1200000.,400.') => `${UNITS[mapUnit ?? 'm']}
#70=IFCPROJECTEDCRS('EPSG:21781',$,$,$,$,$,${mapUnit ? '#69' : '$'});
#72=${scale.includes(',') ? 'IFCMAPCONVERSIONSCALED' : 'IFCMAPCONVERSION'}(#20,#70,${offsets},${TURN},${scale});`;
const HERE = placed(2600000, 1200000, 400, 30);

/** Pick `crs`, export and reopen: the known point stays at `place`, and one undo takes the pick back. */
async function staysPut(source: string, crs: typeof METRE, place: Metres | null, scale: number, schema?: string) {
  const store = await parse(source);
  const expected = place ?? viewerPosition(store);
  let text = '';
  await withModels({ m: store }, async () => {
    near(viewerPosition(store), expected, 'before the pick');
    pick(store, crs);
    near(viewerPosition(store, pending()), expected, 'after the pick');
    text = await exportText('m', store, { schema });
    useViewerStore.getState().undo('m');
    near(viewerPosition(store, pending()), expected, 'after undo');
    assert.equal(pending()?.mapConversion, undefined, 'one undo takes back the CRS and the converted position');
    assert.notEqual(pending()?.projectedCRS?.name, `EPSG:${crs.code}`);
  });
  near(ifcDefinitionPosition(text), expected, 'by the IFC definition');
  near(viewerPosition(await parse(text)), expected, 'reopened');
  const written = rawMapConversionScale(text);
  if (scale === 0.001) assert.equal(written, '0.001', 'the Scale argument in the file');
  else assert.ok(Math.abs(Number(written) - scale) < 1e-12, `Scale is ${written}, expected ${scale}`);
}

it('millimetre map to a metre CRS, Scale 1', () => staysPut(model({ unit: 'mm', georef: native('mm', '1.') }), METRE, HERE, 0.001));
it('millimetre map to a US survey foot CRS, no Scale', () => staysPut(model({ unit: 'mm', georef: native('mm', '$') }), FTUS, HERE, 0.001 / FOOT_US));
it('millimetre project, metre map, Scale 0.001 to US survey feet', () => staysPut(model({ unit: 'mm', georef: native('m', '0.001') }), FTUS, HERE, 0.001 / FOOT_US));
it('millimetre project, metre map, no Scale to US survey feet', () => staysPut(model({ unit: 'mm', georef: native('m', '$') }), FTUS, HERE, 0.001 / FOOT_US));
it('metre project and map to US survey feet, no Scale', () => staysPut(model({ unit: 'm', georef: native('m', '$') }), FTUS, HERE, 1 / FOOT_US));
it('an explicit grid Scale is kept on top of the units', () => staysPut(model({ unit: 'm', georef: native('m', '0.9996') }), FTUS, null, 0.9996 / FOOT_US));
it('no MapUnit, metre project to US survey feet', () => staysPut(model({ unit: 'm', georef: native(null, '$') }), FTUS, HERE, 1 / FOOT_US));
it('no MapUnit, millimetre project with metre offsets to a metre CRS', () => staysPut(model({ unit: 'mm', georef: native(null, '$') }), METRE, HERE, 0.001));
it('IfcMapConversionScaled with grid factors to US survey feet', () =>
  staysPut(model({ schema: 'IFC4X3_ADD2', unit: 'mm', georef: native('m', '0.001,0.9996,0.9996,1.') }), FTUS, null, 0.001 / FOOT_US));
it('IfcMapConversionScaled whose factors bridge the units to US survey feet', () =>
  staysPut(model({ schema: 'IFC4X3_ADD2', unit: 'mm', georef: native('m', '1.,0.001,0.001,0.001') }), FTUS, HERE, 1 / FOOT_US));
for (const from of ['IFC2X3', 'IFC4'] as const) {
  it(`${from} property sets in millimetres to a metre CRS`, () => staysPut(model({ schema: from, unit: 'mm', georef: ePsets(
    { Eastings: 2600000000, Northings: 1200000000, OrthogonalHeight: 400000, XAxisAbscissa: Math.cos(Math.PI / 6), XAxisOrdinate: 0.5, Scale: 1 }, { Name: 'EPSG:21781' }) }), METRE, HERE, 0.001, 'IFC4'));
}

it('a CRS in the same unit leaves the conversion alone', async () => {
  const store = await parse(model({ unit: 'mm', georef: native('m', '1.') }));
  await withModels({ m: store }, async () => { pick(store, METRE); assert.equal(pending()?.mapConversion, undefined); });
});

it('a position typed after the pick is taken as typed; one typed before is converted', async () => {
  const store = await parse(model({ unit: 'mm', georef: native('mm', '1.') }));
  await withModels({ m: store }, async () => {
    edit('mapConversion', { eastings: 2600500000 });
    pick(store, METRE);
    near(viewerPosition(store, pending()), placed(2600500, 1200000, 400, 30), 'typed before');
    edit('mapConversion', { eastings: 2600700 });
    assert.equal(pending()?.mapConversion?.eastings, 2600700);
    near(ifcDefinitionPosition(await exportText('m', store)), placed(2600700, 1200000, 400, 30), 'typed after');
  });
});

const CRS_ONLY = `${UNITS.m}\n#70=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#69);`;
it('a Scale the viewer filled in follows a CRS picked later', async () => {
  const store = await parse(model({ unit: 'mm', georef: CRS_ONLY }));
  await withModels({ m: store }, async () => {
    edit('mapConversion', { eastings: 2600000, northings: 1200000, orthogonalHeight: 400 });
    assert.equal(pending()?.mapConversion?.scale, 0.001);
    pick(store, FTUS);
    near(viewerPosition(store, pending()), placed(2600000, 1200000, 400, 0), 'viewer');
    near(ifcDefinitionPosition(await exportText('m', store)), placed(2600000, 1200000, 400, 0), 'by the IFC definition');
  });
});

it('a filled-in Scale follows a map unit chosen by hand, through undo and redo; the typed position stays', async () => {
  const store = await parse(model({ unit: 'mm', georef: CRS_ONLY }));
  await withModels({ m: store }, async () => {
    edit('mapConversion', { eastings: 1000000, northings: 200000, orthogonalHeight: 0 });
    edit('projectedCRS', { mapUnit: 'US SURVEY FOOT' });
    const feet = pending()?.mapConversion;
    assert.equal(feet?.eastings, 1000000);
    assert.ok(Math.abs((feet?.scale ?? 0) - 0.001 / FOOT_US) < 1e-12, `Scale is ${feet?.scale}`);
    near(ifcDefinitionPosition(await exportText('m', store)), placed(1000000 * FOOT_US, 200000 * FOOT_US, 0, 0), 'by the IFC definition');
    useViewerStore.getState().undo('m');
    assert.equal(pending()?.mapConversion?.scale, 0.001);
    useViewerStore.getState().redo('m');
    assert.deepEqual(pending()?.mapConversion, feet);
    edit('projectedCRS', { mapUnit: 'METRE' });
    assert.equal(pending()?.mapConversion?.scale, 0.001, 'still a filled-in value after undo and redo');
  });
});

it('a Scale the user typed does not follow a map unit chosen by hand', async () => {
  const store = await parse(model({ unit: 'mm', georef: CRS_ONLY }));
  await withModels({ m: store }, async () => {
    edit('mapConversion', { eastings: 1000000, northings: 200000, orthogonalHeight: 0 });
    edit('mapConversion', { scale: 0.001 });
    edit('projectedCRS', { mapUnit: 'US SURVEY FOOT' });
    assert.equal(pending()?.mapConversion?.scale, 0.001);
  });
});

it('the unit and Scale taken from property sets follow a CRS picked later', async () => {
  const store = await parse(model({ schema: 'IFC4', unit: 'mm', georef: ePsets(
    { Eastings: 2600000000, Northings: 1200000000, OrthogonalHeight: 400000, Scale: 1 }, { Name: 'EPSG:21781' }) }));
  await withModels({ m: store }, async () => {
    edit('projectedCRS', { verticalDatum: 'EPSG:5728' });
    assert.equal(pending()?.projectedCRS?.mapUnit, 'MILLIMETRE');
    pick(store, FTUS);
    near(viewerPosition(store, pending()), placed(2600000, 1200000, 400, 0), 'viewer');
    near(ifcDefinitionPosition(await exportText('m', store)), placed(2600000, 1200000, 400, 0), 'by the IFC definition');
  });
});

it('after undoing a pick on a property-set georeference the file still exports', async () => {
  const store = await parse(model({ schema: 'IFC4', unit: 'mm', georef: ePsets(
    { Eastings: 2600000000, Northings: 1200000000, OrthogonalHeight: 400000, Scale: 1 }, { Name: 'EPSG:21781' }) }));
  await withModels({ m: store }, async () => {
    pick(store, METRE);
    useViewerStore.getState().undo('m');
    assert.equal(pending(), undefined);
    near(viewerPosition(await parse(await exportText('m', store))), placed(2600000, 1200000, 400, 0), 'reopened');
  });
});

for (const [unit, scale] of [['mm', 0.001], ['ft', 0.3048]] as const) {
  it(`#14602 repair: a ${unit} file exported with Scale 1 is right once the Scale is corrected`, async () => {
    const affected = model({ unit, georef: native('m', '1.') });
    const [e] = ifcDefinitionPosition(affected);
    assert.ok(Math.abs(e - HERE[0]) > 5, `the affected file is off by the IFC definition (${e})`);
    const store = await parse(affected);
    await withModels({ m: store }, async () => {
      near(viewerPosition(store), HERE, 'the viewer hides it');
      edit('mapConversion', { scale });
      near(viewerPosition(store, pending()), HERE, 'the viewer still shows the same place');
      const text = await exportText('m', store);
      near(ifcDefinitionPosition(text), HERE, 'by the IFC definition');
      const conversion = (file: string) => /IFCMAPCONVERSION\((.*),[^,]*\);/.exec(file)?.[1];
      assert.equal(conversion(text), conversion(affected), 'Eastings, Northings, height and rotation are unchanged');
    });
  });
}

const NO_UNIT_CRS = "#70=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);";
for (const [unit, scale] of [['mm', 0.001], ['ft', 0.3048]] as const) {
  it(`placing a ${unit} model on a CRS without MapUnit states metres and the Scale, in one undo step`, async () => {
    const store = await parse(model({ unit, georef: NO_UNIT_CRS }));
    await withModels({ m: store }, async () => {
      edit('mapConversion', { eastings: 2600000, northings: 1200000, orthogonalHeight: 400, xAxisAbscissa: Math.cos(Math.PI / 6), xAxisOrdinate: 0.5 });
      near(viewerPosition(store, pending()), HERE, 'viewer');
      const text = await exportText('m', store);
      near(ifcDefinitionPosition(text), HERE, 'by the IFC definition');
      const reopened = await parse(text);
      near(viewerPosition(reopened), HERE, 'reopened');
      const { projectedCRS, mapConversion } = extractGeoreferencingOnDemand(reopened) ?? {};
      assert.deepEqual([projectedCRS?.mapUnit, mapConversion?.scale], ['METRE', scale]);
      useViewerStore.getState().undo('m');
      assert.equal(pending(), undefined);
    });
  });
}

for (const scale of ['$', '1.', '0.001']) {
  it(`moving one coordinate of a conversion without MapUnit (Scale ${scale}) keeps the place the viewer shows`, async () => {
    const store = await parse(model({ unit: 'mm', georef: native(null, scale) }));
    await withModels({ m: store }, async () => {
      near(viewerPosition(store), HERE, 'before');
      edit('mapConversion', { eastings: 2600500 });
      const moved = placed(2600500, 1200000, 400, 30);
      near(viewerPosition(store, pending()), moved, 'viewer');
      const text = await exportText('m', store);
      near(ifcDefinitionPosition(text), moved, 'by the IFC definition');
      near(viewerPosition(await parse(text)), moved, 'reopened');
      assert.match(text, /IFCMAPCONVERSION\(#20,#70,2600500\.,1200000\.,400\.,/, 'the other numbers are the same');
      useViewerStore.getState().undo('m');
      assert.equal(pending(), undefined);
    });
  });
}

it('an edit that does not move the model adds no unit, nor does a file whose unit is clear or unreadable', async () => {
  const unitAfter = async (source: string, act: () => void) => {
    const store = await parse(source);
    let unit: string | undefined;
    await withModels({ m: store }, async () => { assert.equal(pending(), undefined); act(); unit = pending()?.projectedCRS?.mapUnit; });
    return unit;
  };
  const existing = model({ unit: 'mm', georef: native(null, '$') });
  assert.equal(await unitAfter(existing, () => edit('projectedCRS', { verticalDatum: 'EPSG:5728' })), undefined, 'height reference');
  assert.equal(await unitAfter(existing, () => edit('mapConversion', { xAxisAbscissa: 1, xAxisOrdinate: 0 })), undefined, 'rotation');
  const move = () => edit('mapConversion', { eastings: 1 });
  assert.equal(await unitAfter(model({ unit: 'm', georef: native(null, '$') }), move), undefined, 'a metre project already means metres');
  assert.equal(await unitAfter(model({ unit: 'mm', georef: native('mm', '1.') }), move), undefined, 'a stated unit');
  const unreadable = model({ unit: 'mm', georef: native('m', '1.').replace(UNITS.m, "#69=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'ROD');") });
  assert.equal(await unitAfter(unreadable, move), undefined, 'a unit the reader does not know');
});
