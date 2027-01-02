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
import { extractGeoreferenceCandidatesOnDemand, extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { epsgFields } from '@/components/viewer/properties/georef-authoring';
import { ifcDefinitionPosition, propertySetPosition, rawMapConversionScale } from '@/test/ifc-definition-position';
import { ePsets, exportText, LOCAL, model, near, parse, placed, viewerPosition, withModels, type Metres } from '@/test/georef-roundtrip-fixture';
import {
  createRoomSpatialContext, decodeRoomSpatialContext, receivedGeorefMutations, restoreRoomSpatialFacts,
} from '@/lib/collab/room-spatial-context';
import { getEffectiveGeoreference } from './effective-georef';
import { editsOfFile } from './pending-georef-fields';

const pending = () => useViewerStore.getState().georefMutations.get('m');
const edit = (entity: 'projectedCRS' | 'mapConversion', values: Record<string, string | number>) =>
  useViewerStore.getState().setGeorefFields('m', entity, Object.entries(values).map(([field, value]) => ({ field, value })));
const METRE = { code: '2056', name: 'CH1903+ / LV95', area: '', unit: 'm' };
const FTUS = { code: '2263', name: 'NAD83 / New York Long Island (ftUS)', area: '', unit: 'ftUS' };
const WGS84 = { code: '4326', name: 'WGS 84', area: 'World', unit: 'degree', kind: 'Geographic', datum: 'WGS84' };
type Store = Awaited<ReturnType<typeof parse>>;
/** What the panel does with a picked CRS. */
const pick = (store: Store, crs: Parameters<typeof epsgFields>[0]) => useViewerStore.getState().setGeorefFields('m', 'projectedCRS',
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
it('a Scale 1 stated by the file still reads as unset, millimetre project, metre map to US survey feet', () => staysPut(model({ unit: 'mm', georef: native('m', '1.') }), FTUS, HERE, 0.001 / FOOT_US));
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

it('#14602 a metre CRS pick converts the second CRS and its matching site sets together', async () => {
  const first = "#70=IFCPROJECTEDCRS('EPSG:32632',$,$,$,$,$,#68);";
  const site = ePsets({
    Eastings: 2600000000, Northings: 1200000000, OrthogonalHeight: 400000,
    XAxisAbscissa: Math.cos(Math.PI / 6), XAxisOrdinate: 0.5, Scale: 1,
  }, { Name: 'EPSG:21781', MapUnit: 'MILLIMETRE' });
  const store = await parse(model({ unit: 'mm', georef: `#68=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
${UNITS.mm}
${first}
#71=IFCPROJECTEDCRS('EPSG:21781',$,$,$,$,$,#69);
#72=IFCMAPCONVERSION(#20,#71,2600000000.,1200000000.,400000.,${TURN},1.);
${site}` }));
  await withModels({ m: store }, async () => {
    pick(store, METRE);
    const text = await exportText('m', store);
    assert.ok(text.includes(first), 'the other CRS keeps its identity and unit');
    assert.equal(rawMapConversionScale(text), '0.001');
    near(ifcDefinitionPosition(text), HERE, 'IFC placement');
    near(propertySetPosition(text), HERE, 'placement from the sets alone');
    const reopened = await parse(text);
    near(viewerPosition(reopened), HERE, 'reopened');
    const readings = extractGeoreferenceCandidatesOnDemand(reopened);
    assert.equal(readings?.entities.mapConversion?.targetCRS, 71);
    for (const reading of [readings?.entities, readings?.ePSetMapConversion]) {
      assert.equal(reading?.projectedCRS?.name, 'EPSG:2056');
      assert.equal(reading?.projectedCRS?.mapUnitScale, 1);
      assert.equal(reading?.mapConversion?.scale, 0.001);
    }
  });
});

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

for (const origin of ['calculated', 'file', 'typed'] as const) {
  it(`#14602 a room keeps a ${origin} Scale when a guest changes MapUnit by hand`, async () => {
    const source = model({ unit: 'mm', georef: native('m', origin === 'file' ? '0.001' : '$') });
    const owner = await parse(source);
    const guest = await parse(source);
    const changeUnit = (store: Store) => {
      edit('projectedCRS', { mapUnit: 'US SURVEY FOOT' });
      const effective = getEffectiveGeoreference(store, undefined, pending());
      assert.equal(effective?.projectedCRS?.mapUnit, 'US SURVEY FOOT');
      assert.equal(effective?.mapConversion?.eastings, 2600500);
      return effective?.mapConversion?.scale;
    };
    await withModels({ m: owner }, async () => {
      edit('mapConversion', { eastings: 2600500 });
      if (origin === 'typed') edit('mapConversion', { scale: 0.001 });
      const context = decodeRoomSpatialContext(createRoomSpatialContext(owner, undefined, pending()));
      assert.ok(context?.georeferencing);
      assert.equal(context.georeferencing.mapConversion?.scale, 0.001);
      const expected = changeUnit(owner);
      assert.ok(expected !== undefined && Math.abs(expected - (origin === 'calculated' ? 0.001 / FOOT_US : 0.001)) < 1e-12);

      guest.sourceGeoreferencing = extractGeoreferencingOnDemand(guest);
      restoreRoomSpatialFacts(guest, context);
      const received = receivedGeorefMutations(context.georeferencing, guest);
      await withModels({ m: guest }, async () => {
        useViewerStore.setState({ georefMutations: new Map([['m', received]]) });
        assert.equal(changeUnit(guest), expected, 'guest and owner must agree for the same hand edit');
        assert.ok(Math.abs(Number(rawMapConversionScale(await exportText('m', guest))) - expected) < 1e-12);
        useViewerStore.getState().undo('m');
        assert.equal(changeUnit(guest), expected, 'undo restores the origin as well as the value');
      });
    });
  });
}

it('#14602 old room records do not imply a calculated Scale and invalid markers are rejected', () => {
  const room = { version: 1, lengthUnitScale: 0.001 };
  const georeferencing = {
    hasGeoreference: true,
    mapConversion: { id: 0, sourceCRS: 0, targetCRS: 0, eastings: 12, northings: 24, orthogonalHeight: 5, scale: 0.001 },
  };
  const legacy = decodeRoomSpatialContext({ ...room, georeferencing });
  assert.ok(legacy?.georeferencing);
  const received = receivedGeorefMutations(legacy.georeferencing);
  assert.equal(received.mapConversion?.scale, 0.001);
  assert.ok(!received.implicitMapConversion?.includes('scale'));
  assert.throws(() => decodeRoomSpatialContext({ ...room, georeferencing: { ...georeferencing, implicitScale: 'true' } }));
  assert.throws(() => decodeRoomSpatialContext({ ...room, georeferencing: { hasGeoreference: true, implicitScale: true } }));
});

it('#14602 a guest joining after placement carries the calculated Scale before the first live update', async () => {
  const source = model({ unit: 'mm', georef: CRS_ONLY });
  const owner = await parse(source);
  const guest = await parse(source);
  await withModels({ m: owner }, async () => {
    edit('mapConversion', { eastings: 2600500, northings: 1200000, orthogonalHeight: 400 });
    const context = decodeRoomSpatialContext(createRoomSpatialContext(owner, undefined, pending()));
    assert.ok(context);
    restoreRoomSpatialFacts(guest, context);
  });
  await withModels({ m: guest }, async () => {
    edit('projectedCRS', { mapUnit: 'US SURVEY FOOT' });
    const conversion = getEffectiveGeoreference(guest, undefined, pending())?.mapConversion;
    assert.equal(conversion?.eastings, 2600500);
    assert.ok(Math.abs((conversion?.scale ?? 0) - 0.001 / FOOT_US) < 1e-12);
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
  it(`editing eastings on a file-backed conversion without MapUnit (Scale ${scale}) emits no companion MapUnit edit`, async () => {
    const store = await parse(model({ unit: 'mm', georef: native(null, scale) }));
    await withModels({ m: store }, async () => {
      near(viewerPosition(store), HERE, 'before');
      useViewerStore.getState().setGeorefField('m', 'mapConversion', 'eastings', 2600500, 2600000);
      assert.equal(pending()?.projectedCRS, undefined, 'no unintended projectedCRS/mapUnit mutation');
      const moved = placed(2600500, 1200000, 400, 30);
      near(viewerPosition(store, pending()), moved, 'viewer');
      const text = await exportText('m', store);
      near(viewerPosition(await parse(text)), moved, 'reopened');
      assert.match(text, /IFCMAPCONVERSION\(#20,#70,2600500\.,1200000\.,400\.,/, 'the other numbers are the same');
      useViewerStore.getState().setGeorefField('m', 'mapConversion', 'eastings', 2600000, 2600500);
      assert.equal(pending()?.projectedCRS, undefined, 'typing eastings back leaves no stray CRS edit');
      assert.equal(useViewerStore.getState().undoStacks.get('m')?.length, 2, 'exactly the two eastings edits were recorded');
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

it('#14602 moving a native position with metre MapUnit and absent Scale writes the missing bridge', async () => {
  const store = await parse(model({ unit: 'mm', georef: native('m', '$') }));
  await withModels({ m: store }, async () => {
    edit('mapConversion', { northings: 1200005 });
    const text = await exportText('m', store);
    assert.equal(rawMapConversionScale(text), '0.001');
    near(ifcDefinitionPosition(text), placed(2600000, 1200005, 400, 30), 'IFC position');
    useViewerStore.getState().undo('m');
    assert.equal(pending(), undefined);
    useViewerStore.getState().redo('m');
    assert.equal(rawMapConversionScale(await exportText('m', store)), '0.001');
  });
});

it('picking EPSG:4326 (degree) on a mm model leaves offsets and Scale untouched', async () => {
  const store = await parse(model({ unit: 'mm', georef: native('m', '0.001') }));
  await withModels({ m: store }, async () => {
    pick(store, WGS84);
    assert.equal(pending()?.projectedCRS?.name, 'EPSG:4326');
    assert.equal(pending()?.projectedCRS?.mapUnit, 'degree');
    assert.equal(pending()?.mapConversion, undefined, 'angular target must not multiply offsets by 1000x or reset Scale');
    pick(store, FTUS);
    assert.equal(pending()?.mapConversion, undefined, 'unresolved source must not scale offsets or corrupt authored Scale');
  });
});

const rodWithoutScale = () => parse(model({
  unit: 'mm', georef: native('m', '$').replace(UNITS.m, "#69=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'ROD');"),
}));

it('#14602 picking METRE over the ROD fallback keeps the offsets and bridges millimetres in STEP', async () => {
  const rodNoScale = await rodWithoutScale();
  await withModels({ m: rodNoScale }, async () => {
    pick(rodNoScale, METRE);
    const text = await exportText('m', rodNoScale);
    assert.equal(rawMapConversionScale(text), '0.001');
    near(ifcDefinitionPosition(text), HERE, 'exported position');
    near(viewerPosition(await parse(text)), HERE, 'reopened position');
  });
});

it('#14602 undoing the METRE pick keeps the original ROD reference through a later datum edit', async () => {
  const rodNoScale = await rodWithoutScale();
  await withModels({ m: rodNoScale }, async () => {
    pick(rodNoScale, METRE);
    useViewerStore.getState().undo('m');
    edit('projectedCRS', { verticalDatum: 'EPSG:5728' });
    const text = await exportText('m', rodNoScale);
    assert.match(text, /IFCPROJECTEDCRS\([^;]*'EPSG:5728'[^;]*,#69\);/);
    assert.match(text, /#69=IFCCONTEXTDEPENDENTUNIT\([^;]*'ROD'\);/);
    assert.equal(rawMapConversionScale(text), '$');
    assert.equal(pending()?.projectedCRS?.mapUnit, undefined);
  });
});

it('#14602 a shared datum edit leaves ROD unresolved until a peer actually picks METRE', async () => {
  const owner = await rodWithoutScale();
  const guest = await rodWithoutScale();
  const context = decodeRoomSpatialContext(createRoomSpatialContext(owner, undefined, {
    projectedCRS: { verticalDatum: 'EPSG:5728' },
  }));
  assert.ok(context?.georeferencing);
  guest.sourceGeoreferencing = extractGeoreferencingOnDemand(guest);
  restoreRoomSpatialFacts(guest, context);
  const received = receivedGeorefMutations(context.georeferencing, guest);
  await withModels({ m: guest }, async () => {
    useViewerStore.setState({ georefMutations: new Map([['m', received]]) });
    const crs = getEffectiveGeoreference(guest, undefined, pending())?.projectedCRS;
    assert.equal(crs?.mapUnitResolved, false);
    assert.equal(crs?.verticalDatum, 'EPSG:5728');
    assert.equal(received.projectedCRS?.mapUnit, undefined);
    assert.equal(received.projectedCRS?.mapUnitResolved, undefined);

    pick(guest, FTUS);
    const feet = pending()?.mapConversion;
    assert.deepEqual([feet?.eastings, feet?.northings, feet?.orthogonalHeight], [2600000, 1200000, 400]);
    useViewerStore.getState().undo('m');

    pick(guest, METRE);
    const text = await exportText('m', guest);
    assert.equal(rawMapConversionScale(text), '0.001');
    near(ifcDefinitionPosition(text), HERE, 'room placement in metres');
    const selected = decodeRoomSpatialContext(createRoomSpatialContext(guest, undefined, pending()));
    assert.ok(selected?.georeferencing);
    assert.equal(receivedGeorefMutations(selected.georeferencing, guest).projectedCRS?.mapUnit, 'METRE');

    useViewerStore.getState().undo('m');
    assert.equal(getEffectiveGeoreference(guest, undefined, pending())?.projectedCRS?.mapUnitResolved, false);
    const undone = await exportText('m', guest);
    assert.match(undone, /IFCPROJECTEDCRS\([^;]*'EPSG:5728'[^;]*,#69\);/);
    assert.match(undone, /#69=IFCCONTEXTDEPENDENTUNIT\([^;]*'ROD'\);/);
    assert.equal(rawMapConversionScale(undone), '$');
  });
});

for (const choice of [METRE, FTUS]) {
  it('#14602 a guest joining during the ' + choice.unit + ' pick keeps ROD unresolved after owner undo', async () => {
    const owner = await rodWithoutScale();
    const guest = await rodWithoutScale();
    await withModels({ m: owner }, async () => {
      pick(owner, choice);
      const joined = decodeRoomSpatialContext(createRoomSpatialContext(owner, undefined, pending()));
      assert.ok(joined?.georeferencing);
      restoreRoomSpatialFacts(guest, joined);

      useViewerStore.getState().undo('m');
      const undone = decodeRoomSpatialContext(createRoomSpatialContext(owner, undefined, pending()));
      assert.ok(undone?.georeferencing);
      // The mirror captures the guest's first room state just before restoring the next one.
      guest.sourceGeoreferencing = extractGeoreferencingOnDemand(guest);
      assert.equal(guest.sourceGeoreferencing?.projectedCRS?.mapUnit, choice === METRE ? 'METRE' : 'US SURVEY FOOT');
      assert.notEqual(guest.sourceGeoreferencing?.projectedCRS?.mapUnitResolved, false);
      restoreRoomSpatialFacts(guest, undone);
      const received = receivedGeorefMutations(undone.georeferencing, guest);
      assert.equal(getEffectiveGeoreference(guest, undefined, received)?.projectedCRS?.mapUnitResolved, false);
      assert.equal(received.projectedCRS?.mapUnit, undefined);
      const fileEdits = editsOfFile(guest, received);
      assert.equal(fileEdits?.projectedCRS?.mapUnit, 'METRE');
      assert.equal(fileEdits?.projectedCRS?.mapUnitResolved, false);

      await withModels({ m: guest }, async () => {
        useViewerStore.setState({ georefMutations: new Map([['m', received]]) });
        edit('projectedCRS', { verticalDatum: 'EPSG:5728' });
        assert.match(await exportText('m', guest), /IFCPROJECTEDCRS\([^;]*'EPSG:5728'[^;]*,#69\);/);
        pick(guest, FTUS);
        const feet = pending()?.mapConversion;
        assert.deepEqual([feet?.eastings, feet?.northings, feet?.orthogonalHeight], [2600000, 1200000, 400]);
      });
    });
  });
}

it('#14602 an unreadable map unit chosen by a peer remains an edit', async () => {
  const store = await rodWithoutScale();
  for (const mapUnit of ['degree', 'CUBIT']) {
    const context = decodeRoomSpatialContext(createRoomSpatialContext(store, undefined, { projectedCRS: { mapUnit } }));
    assert.ok(context?.georeferencing);
    const received = receivedGeorefMutations(context.georeferencing, store);
    assert.equal(received.projectedCRS?.mapUnit, mapUnit);
    assert.equal(received.projectedCRS?.mapUnitResolved, false);
  }
});

it('unresolved source or target map units do not scale offsets as metres', async () => {
  const rodStore = await parse(model({ unit: 'mm', georef: native('m', '1.').replace(UNITS.m, "#69=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'ROD');") }));
  await withModels({ m: rodStore }, async () => {
    pick(rodStore, FTUS);
    assert.equal(pending()?.projectedCRS?.mapUnit, 'US SURVEY FOOT');
    assert.equal(pending()?.mapConversion, undefined, 'unknown source unit must not scale offsets or rewrite authored Scale');
  });

  const rodNoScale = await rodWithoutScale();
  await withModels({ m: rodNoScale }, async () => {
    pick(rodNoScale, FTUS);
    assert.equal(pending()?.mapConversion?.eastings, undefined, 'unknown source unit must not scale eastings');
    assert.equal(pending()?.mapConversion?.northings, undefined, 'unknown source unit must not scale northings');
    assert.equal(pending()?.mapConversion?.orthogonalHeight, undefined, 'unknown source unit must not scale height');
    assert.ok(Math.abs((pending()?.mapConversion?.scale ?? 0) - 0.001 / FOOT_US) < 1e-12, 'absent Scale still gets the new unit bridge');
  });

  const knownStore = await parse(model({ unit: 'mm', georef: native('m', '0.001') }));
  await withModels({ m: knownStore }, async () => {
    pick(knownStore, { code: '9999', name: 'Unknown unit CRS', area: '', unit: 'ROD' });
    assert.equal(pending()?.projectedCRS?.mapUnit, 'ROD');
    assert.equal(pending()?.mapConversion, undefined, 'unresolved target unit must not scale offsets or rewrite Scale');
  });

  const crsOnly = await parse(model({ unit: 'mm', georef: CRS_ONLY }));
  await withModels({ m: crsOnly }, async () => {
    edit('mapConversion', { eastings: 1000000, northings: 200000, orthogonalHeight: 0 });
    assert.equal(pending()?.mapConversion?.scale, 0.001);
    edit('projectedCRS', { mapUnit: 'ROD' });
    assert.equal(pending()?.mapConversion?.scale, 0.001, 'unresolved hand MapUnit must not rewrite viewer-filled Scale');
    edit('projectedCRS', { mapUnit: 'MILLIMETRE' });
    assert.equal(pending()?.mapConversion?.scale, 1, 'viewer-filled Scale still follows once a resolved unit is chosen');
  });
});

it('undoing an edit to an authored Scale does not mark it viewer-filled for a later hand MapUnit edit', async () => {
  const store = await parse(model({ unit: 'mm', georef: native('m', '0.001') }));
  await withModels({ m: store }, async () => {
    useViewerStore.getState().setGeorefField('m', 'mapConversion', 'scale', 0.002, 0.001);
    assert.equal(pending()?.mapConversion?.scale, 0.002);
    useViewerStore.getState().undo('m');
    assert.equal(pending()?.mapConversion?.scale, 0.001);
    assert.equal(pending()?.implicitMapConversion, undefined, 'restored authored Scale is not viewer-filled');
    edit('projectedCRS', { mapUnit: 'US SURVEY FOOT' });
    assert.equal(pending()?.mapConversion?.scale, 0.001, 'hand MapUnit edit must preserve the authored Scale');
  });

  const crsOnly = await parse(model({ unit: 'mm', georef: CRS_ONLY }));
  await withModels({ m: crsOnly }, async () => {
    edit('mapConversion', { eastings: 1000000, northings: 200000, orthogonalHeight: 0 });
    useViewerStore.getState().setGeorefField('m', 'mapConversion', 'scale', 0.002, 0.001);
    useViewerStore.getState().undo('m');
    assert.equal(pending()?.mapConversion?.scale, 0.001);
    edit('projectedCRS', { mapUnit: 'US SURVEY FOOT' });
    assert.ok(Math.abs((pending()?.mapConversion?.scale ?? 0) - 0.001 / FOOT_US) < 1e-12, 'undoing a manual edit over a viewer-filled Scale restores viewer-filled tracking');
  });
});

it('direct store writes do not write METRE onto siteLocation or geographic CRS', async () => {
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
  await withModels({ m: siteStore }, async () => {
    edit('mapConversion', { eastings: 9 });
    assert.equal(pending()?.projectedCRS?.mapUnit, undefined);
  });

  const geoStore = {
    ...base,
    georeferencing: {
      hasGeoreference: true,
      source: 'mapConversion' as const,
      projectedCRS: { id: 70, name: 'EPSG:4326', kind: 'geographic' as const },
      mapConversion: { id: 72, sourceCRS: 20, targetCRS: 70, eastings: 8.5, northings: 47.3, orthogonalHeight: 400 },
    },
  };
  await withModels({ m: geoStore }, async () => {
    edit('mapConversion', { eastings: 9 });
    assert.equal(pending()?.projectedCRS?.mapUnit, undefined);
  });
});

it('#14602 completion does not add Scale when ePSet_MapConversion factors already bridge the units', async () => {
  const bridging = await parse(model({
    schema: 'IFC4X3_ADD2', unit: 'mm',
    georef: ePsets(
      { Eastings: 2600000, Northings: 1200000, OrthogonalHeight: 400, XAxisAbscissa: Math.cos(Math.PI / 6), XAxisOrdinate: 0.5, FactorX: 0.001, FactorY: 0.001, FactorZ: 0.001 },
      { Name: 'EPSG:2056', MapUnit: 'METRE' },
    ),
  }));
  await withModels({ m: bridging }, async () => {
    near(viewerPosition(bridging), HERE, 'before edit');
    edit('projectedCRS', { verticalDatum: 'EPSG:5728' });
    assert.equal(pending()?.mapConversion?.scale, undefined, 'factors already bridge mm to m');
    assert.equal(pending()?.mapConversion?.factorX, 0.001);
    assert.equal(pending()?.mapConversion?.factorY, 0.001);
    assert.equal(pending()?.mapConversion?.factorZ, 0.001);
    near(viewerPosition(bridging, pending()), HERE, 'viewer stays at 1x');
    const text = await exportText('m', bridging);
    assert.equal(rawMapConversionScale(text), '$');
    near(ifcDefinitionPosition(text), HERE, 'by the IFC definition');
    near(viewerPosition(await parse(text)), HERE, 'reopened');
  });

  const gridOnly = await parse(model({
    schema: 'IFC4X3_ADD2', unit: 'mm',
    georef: ePsets(
      { Eastings: 2600000, Northings: 1200000, OrthogonalHeight: 400, XAxisAbscissa: Math.cos(Math.PI / 6), XAxisOrdinate: 0.5, FactorX: 0.9996, FactorY: 0.9996, FactorZ: 1 },
      { Name: 'EPSG:2056', MapUnit: 'METRE' },
    ),
  }));
  await withModels({ m: gridOnly }, async () => {
    const expected = viewerPosition(gridOnly);
    edit('projectedCRS', { verticalDatum: 'EPSG:5728' });
    assert.equal(pending()?.mapConversion?.scale, 0.001, 'non-bridging grid factors still need the unit Scale');
    near(viewerPosition(gridOnly, pending()), expected, 'viewer keeps grid factors');
    const text = await exportText('m', gridOnly);
    assert.equal(rawMapConversionScale(text), '0.001');
    near(ifcDefinitionPosition(text), expected, 'by the IFC definition');
    near(viewerPosition(await parse(text)), expected, 'reopened');
  });
});

it('#14602 a datum edit on ePSet_MapConversion keeps file-authored Scale unchanged across a later hand MapUnit edit', async () => {
  const authored = model({
    schema: 'IFC4', unit: 'mm',
    georef: ePsets(
      { Eastings: 2600000000, Northings: 1200000000, OrthogonalHeight: 400000, Scale: 1 },
      { Name: 'EPSG:21781' },
    ),
  });
  const storeA = await parse(authored);
  await withModels({ m: storeA }, async () => {
    edit('projectedCRS', { verticalDatum: 'EPSG:5728' });
    assert.equal(pending()?.mapConversion?.scale, 1);
    assert.ok(!pending()?.implicitMapConversion?.includes('scale'), 'file-carried Scale is not viewer-computed');
    edit('projectedCRS', { mapUnit: 'US SURVEY FOOT' });
    assert.equal(pending()?.mapConversion?.scale, 1, 'datum edit then hand MapUnit keeps file-authored Scale');
    useViewerStore.getState().undo('m');
    useViewerStore.getState().undo('m');
    assert.equal(pending(), undefined, 'undoing both steps clears pending edits');
  });

  const storeB = await parse(authored);
  await withModels({ m: storeB }, async () => {
    edit('projectedCRS', { mapUnit: 'US SURVEY FOOT' });
    assert.equal(pending()?.mapConversion?.scale, 1, 'hand MapUnit first also keeps file-authored Scale');
  });

  const computed = await parse(model({
    schema: 'IFC4', unit: 'mm',
    georef: ePsets(
      { Eastings: 2600000, Northings: 1200000, OrthogonalHeight: 400 },
      { Name: 'EPSG:2056', MapUnit: 'METRE' },
    ),
  }));
  await withModels({ m: computed }, async () => {
    edit('projectedCRS', { verticalDatum: 'EPSG:5728' });
    assert.equal(pending()?.mapConversion?.scale, 0.001);
    assert.ok(pending()?.implicitMapConversion?.includes('scale'), 'computed bridge Scale is viewer-filled');
    edit('projectedCRS', { mapUnit: 'US SURVEY FOOT' });
    assert.ok(Math.abs((pending()?.mapConversion?.scale ?? 0) - 0.001 / FOOT_US) < 1e-12, 'viewer-computed bridge still follows hand MapUnit');
  });
});

const FOOT = { code: '2992', name: 'NAD83 / Oregon Lambert (ft)', area: '', unit: 'ft' };
it('#14602 picking a FOOT CRS from metre project/map with Scale 0.3048 writes the spec-exact Scale 1, and METRE again 0.3048', async () => {
  const store = await parse(model({ unit: 'm', georef: native('m', '0.3048') }));
  const expected = placed(2600000, 1200000, 400, 30, undefined, 0.3048);
  await withModels({ m: store }, async () => {
    near(viewerPosition(store), expected, 'before the pick');
    pick(store, FOOT);
    assert.equal(pending()?.projectedCRS?.mapUnit, 'FOOT');
    assert.equal(pending()?.mapConversion?.scale, 1, 'spec-exact Scale for 0.3048 * (1 / 0.3048)');
    // Written IFC4 Scale=1 preserves the exact spec size (0.3048x); viewer-side Scale=1 on mismatched
    // units intentionally stays under the #595 Revit heuristic (same precedent as merged-georef-normalize.ts).
    const text = await exportText('m', store);
    assert.equal(rawMapConversionScale(text), '1.');
    near(ifcDefinitionPosition(text), expected, 'by the IFC definition');

    const backToMetres = async (when: string) => {
      pick(store, METRE);
      assert.equal(pending()?.mapConversion?.scale, 0.3048, `${when}: the computed 1 is no unset Scale`);
      near(viewerPosition(store, pending()), expected, `${when}: viewer`);
      const metres = await exportText('m', store);
      assert.equal(rawMapConversionScale(metres), '0.3048', when);
      near(ifcDefinitionPosition(metres), expected, `${when}: by the IFC definition`);
      near(viewerPosition(await parse(metres)), expected, `${when}: reopened`);
    };
    await backToMetres('METRE again');
    useViewerStore.getState().undo('m');
    assert.equal(pending()?.mapConversion?.scale, 1);
    await backToMetres('METRE after undo');
  });
});

it('#14602 a typed Scale 0.3048 also survives METRE to FOOT to METRE, picked or chosen by hand', async () => {
  for (const back of ['picked', 'by hand'] as const) {
    const store = await parse(model({ unit: 'm', georef: native('m', '$') }));
    await withModels({ m: store }, async () => {
      edit('mapConversion', { scale: 0.3048 });
      pick(store, FOOT);
      assert.equal(pending()?.mapConversion?.scale, 1, back);
      if (back === 'picked') pick(store, METRE);
      else edit('projectedCRS', { mapUnit: 'METRE' });
      assert.equal(pending()?.mapConversion?.scale, 0.3048, back);
      assert.equal(rawMapConversionScale(await exportText('m', store)), '0.3048', back);
    });
  }
});

for (const [prefix, metres] of [['DECA', 10], ['HECTO', 100], ['MICRO', 1e-6]] as const) {
  it(`#14602 a ${prefix}METRE project keeps its property-set position through a datum edit and a METRE pick`, async () => {
    const inUnits = (value: number) => Math.round(value / metres);
    const store = await parse(model({ unit: 'm', georef: ePsets(
      { Eastings: inUnits(2600000), Northings: inUnits(1200000), OrthogonalHeight: inUnits(400) }, { Name: 'EPSG:21781' }) })
      .replace('#2=IFCSIUNIT(*,.LENGTHUNIT.,$,', `#2=IFCSIUNIT(*,.LENGTHUNIT.,.${prefix}.,`));
    // The fixture writes its coordinates in metres; here the same numbers are in the larger or smaller unit.
    const expected = placed(2600000, 1200000, 400, 0, [LOCAL[0] * metres, LOCAL[1] * metres, LOCAL[2] * metres]);
    const holds = async (when: string) => {
      near(viewerPosition(store, pending()), expected, `${when}: viewer`);
      const text = await exportText('m', store);
      near(ifcDefinitionPosition(text), expected, `${when}: by the IFC definition`);
      near(viewerPosition(await parse(text)), expected, `${when}: reopened`);
    };
    await withModels({ m: store }, async () => {
      near(viewerPosition(store), expected, 'as opened');
      edit('projectedCRS', { verticalDatum: 'EPSG:5728' });
      assert.equal(pending()?.projectedCRS?.mapUnit, `${prefix}METRE`);
      await holds('datum edit');
      pick(store, METRE);
      assert.equal(pending()?.mapConversion?.eastings, 2600000);
      assert.equal(pending()?.mapConversion?.scale, metres);
      await holds('METRE pick');
      useViewerStore.getState().undo('m');
      near(viewerPosition(store, pending()), expected, 'after undo');
    });
  });
}

it('#14603 inch project with ePSet_MapConversion writes INCH MapUnit and converts cleanly to metres', async () => {
  const INCH = 0.0254;
  const source = model({ schema: 'IFC2X3', unit: 'in', georef: ePsets(
    { Eastings: 2600000 / INCH, Northings: 1200000 / INCH, OrthogonalHeight: 400 / INCH, Scale: 1 },
    { Name: 'EPSG:2056' },
  ) });
  const moved = placed(2600002, 1200000, 400, 0);
  const storeA = await parse(source);
  await withModels({ m: storeA }, async () => {
    edit('mapConversion', { eastings: 2600002 / INCH });
    assert.equal(pending()?.projectedCRS?.mapUnit, 'INCH');
    const text = await exportText('m', storeA, { schema: 'IFC4' });
    assert.match(text, /IFCCONVERSIONBASEDUNIT\(#\d+,\.LENGTHUNIT\.,'INCH',#\d+\);/);
    near(ifcDefinitionPosition(text), moved, 'IFC definition keeps inch coordinates exact');
    near(propertySetPosition(text), moved, 'synced ePSet agrees on inch coordinates');
    near(viewerPosition(await parse(text)), moved, 'reopened inch export is not 39.37x off');
  });

  const storeB = await parse(source);
  const basePos = placed(2600000, 1200000, 400, 0);
  await withModels({ m: storeB }, async () => {
    pick(storeB, METRE);
    const text = await exportText('m', storeB, { schema: 'IFC4' });
    assert.equal(rawMapConversionScale(text), '0.0254');
    near(ifcDefinitionPosition(text), basePos, 'IFC definition after inch-to-metre pick');
    near(propertySetPosition(text), basePos, 'synced ePSet after inch-to-metre pick');
    near(viewerPosition(await parse(text)), basePos, 'reopened metre conversion');
  });
});

it('#14603 all 12 uncommon EPSG unit codes (32 projected CRSs) map to writable IFC units and round-trip', async () => {
  const codes = [
    ['lkCla', "CLARKE'S LINK"], ['ftGC', 'GOLD COAST FOOT'], ['ftCla', "CLARKE'S FOOT"],
    ['lk', 'LINK'], ['chSe(T)', 'BRITISH CHAIN (SEARS 1922 TRUNCATED)'], ['ydCl', "CLARKE'S YARD"],
    ['km', 'KILOMETRE'], ['ydInd', 'INDIAN YARD'], ['ydSe', 'BRITISH YARD (SEARS 1922)'],
    ['GLM', 'GERMAN LEGAL METRE'], ['chSe', 'BRITISH CHAIN (SEARS 1922)'], ['ftSe', 'BRITISH FOOT (SEARS 1922)'],
  ] as const;
  for (const [unit, expected] of codes) {
    const mapUnit = epsgFields({ code: '2066', name: 'Survey CRS', area: '', unit }).find((f) => f.field === 'mapUnit')?.value;
    assert.equal(mapUnit, expected, `EPSG unit code ${unit}`);
  }

  for (const [crs, scale] of [
    [{ code: '2066', name: 'Mount Dillon / Tobago Grid', area: '', unit: 'lkCla' }, 0.001 / 0.201166195164],
    [{ code: '29371', name: 'Schwarzeck / Lo22/11', area: '', unit: 'GLM' }, 0.001 / 1.0000135965],
    [{ code: '22300', name: 'Carthage (Paris) / Tunisia Mining Grid', area: '', unit: 'km' }, 0.001 / 1000],
  ] as const) {
    await staysPut(model({ unit: 'mm', georef: native('m', '0.001') }), crs, HERE, scale);
  }
});

it('#14603 editing an IFC2X3 ePSet model and exporting as IFC4 synchronizes native and ePSet readings', async () => {
  const source = model({ schema: 'IFC2X3', unit: 'mm', georef: ePsets(
    { Eastings: 2600000000, Northings: 1200000000, OrthogonalHeight: 400000, Scale: 1 },
    { Name: 'EPSG:2056' },
  ) });
  const expected = placed(2600500, 1200000, 400, 0);
  const store = await parse(source);
  let text = '';
  await withModels({ m: store }, async () => {
    edit('mapConversion', { eastings: 2600500000 });
    text = await exportText('m', store, { schema: 'IFC4' });
  });
  near(ifcDefinitionPosition(text), expected, 'IFC4 record position');
  near(propertySetPosition(text), expected, 'parallel ePSet position');
  const reopened = await parse(text);
  near(viewerPosition(reopened), expected, 'reopened viewer position');
  const readings = extractGeoreferenceCandidatesOnDemand(reopened);
  assert.equal(readings?.entities.mapConversion?.eastings, 2600500000);
  assert.equal(readings?.ePSetMapConversion?.mapConversion?.eastings, 2600500000);
});
