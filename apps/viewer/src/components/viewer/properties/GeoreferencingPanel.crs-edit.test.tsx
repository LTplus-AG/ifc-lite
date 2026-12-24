/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Coordinate system edits, from the panel to the reopened file: an EPSG pick
 * does not keep the zone, projection or datum of the CRS it replaces, and an edit the exporter
 * cannot write on an IfcGeographicCRS is refused instead of lost on export.
 */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import { en } from '@/i18n/en';
import { exportText, model, parse } from '@/test/georef-roundtrip-fixture';
import { cleanup, click, render, settle, type, waitFor } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { getToasts } from '@/components/ui/toast-store';
import { useViewerStore } from '@/store';
import { markMapWebglUnsupported, resetMapWebglSupportForTests } from '@/lib/geo/map-webgl-support';
import { GeoreferencingPanel } from './GeoreferencingPanel';
import { epsgFields, saveGeorefField } from './georef-authoring';

const initial = useViewerStore.getState();
afterEach(async () => {
  cleanup();
  resetMapWebglSupportForTests();
  useViewerStore.setState(initial, true);
  await settle();
});

const pending = () => useViewerStore.getState().georefMutations.get('m');
const button = (label: string) => [...document.body.querySelectorAll('button')].find((b) => b.textContent?.startsWith(label));

async function open(georef: string, schema: 'IFC4' | 'IFC4X3_ADD2' = 'IFC4') {
  markMapWebglUnsupported('probe_no_context');
  const data = await parse(model({ schema, georef }));
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: data, schemaVersion: data.schemaVersion }),
    editEnabled: true, georefMutations: new Map(), undoStacks: new Map(), redoStacks: new Map(),
  });
  const ui = render(<GeoreferencingPanel georef={extractGeoreferencingOnDemand(data)} modelId="m" schemaVersion={data.schemaVersion} enableEditing lengthUnitScale={1} />);
  await settle();
  return { data, ui };
}

async function pick(code: string) {
  const search = button('EPSG');
  assert.ok(search, 'EPSG search');
  click(search);
  const input = document.body.querySelector<HTMLInputElement>('[role="dialog"] input');
  assert.ok(input);
  type(input, code);
  await waitFor(() => !!button(code), code);
  click(button(code)!);
  await settle();
}

const reopened = async (data: Awaited<ReturnType<typeof parse>>) =>
  extractGeoreferencingOnDemand(await parse(await exportText('m', data)))?.projectedCRS;

const UTM32 = `#69=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#70=IFCPROJECTEDCRS('EPSG:32632','WGS 84 / UTM zone 32N','WGS84','EPSG:5728','UTM','32N',#69);
#72=IFCMAPCONVERSION(#20,#70,465000.,5250000.,400.,1.,0.,1.);`;

for (const [code, zone] of [['2056', undefined], ['32633', '33N'], ['2227', '3']] as const) {
  it(`picking EPSG:${code} over UTM zone 32N ${zone ? `writes zone ${zone}` : 'clears the zone'} and keeps the height reference`, async () => {
    const { data } = await open(UTM32);
    await pick(code);
    const crs = await reopened(data);
    assert.equal(crs?.name, `EPSG:${code}`);
    assert.equal(crs?.mapZone || undefined, zone);
    assert.equal(crs?.verticalDatum, 'EPSG:5728', 'the height reference was chosen separately');
    useViewerStore.getState().undo('m');
    const undone = await reopened(data);
    assert.deepEqual([undone?.name, undone?.mapZone], ['EPSG:32632', '32N'], 'one undo step takes back the CRS and its zone');
  });
}

it('picking a CRS without a zone writes no zone edit when there was none', async () => {
  await open(UTM32.replace("'32N'", '$'));
  await pick('2056');
  assert.equal('mapZone' in (pending()?.projectedCRS ?? {}), false);
});

it('picking EPSG:2154, listed without a projection, leaves no old projection or zone in the file', async () => {
  const { data } = await open(UTM32);
  await pick('2154');
  const line = /IFCPROJECTEDCRS\(.*\);/.exec(await exportText('m', data))?.[0] ?? '';
  // Name, Description, GeodeticDatum, VerticalDatum, MapProjection, MapZone, MapUnit
  assert.match(line, /^IFCPROJECTEDCRS\('EPSG:2154','[^']*','[^']*','EPSG:5728',\$,\$,/);
  assert.doesNotMatch(line, /UTM|32N/);
  useViewerStore.getState().undo('m');
  const undone = await reopened(data);
  assert.deepEqual([undone?.name, undone?.mapProjection, undone?.mapZone, undone?.geodeticDatum], ['EPSG:32632', 'UTM', '32N', 'WGS84']);
});

// An IfcProjectedCRS states its position in a length unit, so the metres of the old CRS would be read as degrees.
it('picking EPSG:4326, which is in degrees, is refused with the reason and leaves the file as it was (#14848)', async () => {
  const { data } = await open(UTM32);
  await pick('4326');
  assert.equal(getToasts().at(-1)?.message, en['properties.georef.unknownMapUnit'].replace('{unit}', 'degree'));
  assert.equal(pending(), undefined, 'nothing is left pending');
  assert.deepEqual(useViewerStore.getState().undoStacks.get('m') ?? [], []);
  const line = /IFCPROJECTEDCRS\(.*\);/.exec(await exportText('m', data))?.[0];
  assert.equal(line, "IFCPROJECTEDCRS('EPSG:32632','WGS 84 / UTM zone 32N','WGS84','EPSG:5728','UTM','32N',#69);");
});

it('an entry without a datum clears the old one in the file, and nothing is written where the old CRS had none', async () => {
  const { data } = await open(UTM32);
  const entry = { code: '9999', name: 'Site grid', area: '', unit: 'metre' };
  useViewerStore.getState().setGeorefFields('m', 'projectedCRS', epsgFields(entry, extractGeoreferencingOnDemand(data)?.projectedCRS), undefined, { keepPlace: true });
  assert.match(await exportText('m', data), /IFCPROJECTEDCRS\('EPSG:9999','Site grid',\$,'EPSG:5728',\$,\$,/);
  assert.deepEqual(epsgFields(entry, { id: 1, name: 'EPSG:2056' }).map(({ field }) => field), ['name', 'description', 'mapUnit']);
});

// IfcGeographicCRS has no VerticalDatum, and the exporter writes CRS edits to an IfcProjectedCRS only.
const GEOGRAPHIC = `#70=IFCGEOGRAPHICCRS('EPSG:4326','WGS 84','WGS84',$,$,$);
#72=IFCMAPCONVERSION(#20,#70,8.54,47.37,400.,1.,0.,1.);`;
const NOTICE = en['properties.georef.geographicCrsReadOnly'];

it('a height reference on an IfcGeographicCRS is refused with the reason, and nothing is left pending', async () => {
  const { data } = await open(GEOGRAPHIC, 'IFC4X3_ADD2');
  const t = ((key: keyof typeof en) => en[key]) as Parameters<typeof saveGeorefField>[1];
  const saved = saveGeorefField('m', t, 'projectedCRS', 'verticalDatum', 'EPSG:5728', undefined);
  assert.equal(saved, false, 'the edit cannot be written, so it must not be accepted');
  assert.equal(pending(), undefined);
  assert.equal((await reopened(data))?.name, 'EPSG:4326', 'the export is not blocked');
  assert.equal(getToasts().at(-1)?.message, NOTICE);
});

it('the panel says why the fields of an IfcGeographicCRS are fixed, and still moves the position', async () => {
  const { data, ui } = await open(GEOGRAPHIC, 'IFC4X3_ADD2');
  assert.ok(ui.textContent?.includes(NOTICE), 'notice');
  assert.equal(button('EPSG'), undefined, 'no EPSG search: the pick would be lost on export');
  const t = ((key: keyof typeof en) => en[key]) as Parameters<typeof saveGeorefField>[1];
  assert.equal(saveGeorefField('m', t, 'mapConversion', 'eastings', 8.55, 8.54), true);
  await settle();
  const georef = extractGeoreferencingOnDemand(await parse(await exportText('m', data)));
  assert.equal(georef?.projectedCRS?.name, 'EPSG:4326');
  assert.equal(georef?.mapConversion?.eastings, 8.55);
});

it('an IfcProjectedCRS shows no such notice and takes a height reference', async () => {
  const { data, ui } = await open(UTM32);
  assert.ok(!ui.textContent?.includes(NOTICE));
  const t = ((key: keyof typeof en) => en[key]) as Parameters<typeof saveGeorefField>[1];
  assert.equal(saveGeorefField('m', t, 'projectedCRS', 'verticalDatum', 'EPSG:5729', 'EPSG:5728'), true);
  assert.equal((await reopened(data))?.verticalDatum, 'EPSG:5729');
});
