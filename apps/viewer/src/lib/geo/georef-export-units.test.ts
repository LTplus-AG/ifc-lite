/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The map units an export can name, and the property sets beside the records it writes (#14603). Every case is checked
 * three ways: reopened in the viewer, by the IFC definition from the STEP text alone, and, where the file has `ePSet_`
 * property sets, for a reader that knows only those.
 */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { loadEpsgIndex } from '@ifc-lite/data';
import { extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { epsgFields } from '@/components/viewer/properties/georef-authoring';
import { ifcDefinitionPosition, propertySetPosition, propertySetValues } from '@/test/ifc-definition-position';
import { ePsets, exportText, model, near, parse, placed, viewerPosition, withModels, type Metres, type Unit } from '@/test/georef-roundtrip-fixture';
import { getEffectiveGeoreference } from './effective-georef';

const pending = () => useViewerStore.getState().georefMutations.get('m');
const edit = (entity: 'projectedCRS' | 'mapConversion', values: Record<string, string | number>) =>
  useViewerStore.getState().setGeorefFields('m', entity, Object.entries(values).map(([field, value]) => ({ field, value })));
type Store = Awaited<ReturnType<typeof parse>>;
/** What the panel does with a picked CRS. */
async function pick(store: Store, code: string) {
  const entry = (await loadEpsgIndex()).find((e) => e.code === code);
  assert.ok(entry);
  useViewerStore.getState().setGeorefFields('m', 'projectedCRS',
    epsgFields(entry, getEffectiveGeoreference(store, undefined, pending())?.projectedCRS), undefined, { keepPlace: true });
}

const METRES: Record<Unit, number> = { mm: 0.001, m: 1, ft: 0.3048, in: 0.0254 };
const TURN = { XAxisAbscissa: Math.cos(Math.PI / 6), XAxisOrdinate: 0.5 };
const HERE = placed(2600002, 1200003, 400, 30);
/** The records gone, so only the property sets are left to read. */
const setsOnly = (text: string) => text.replace(/^#\d+=IFC(?:PROJECTEDCRS|MAPCONVERSION(?:SCALED)?)\(.*\n/gm, '');

async function exported(source: string, act: (store: Store) => void | Promise<void>, schema?: string): Promise<string> {
  const store = await parse(source);
  let text = '';
  await withModels({ m: store }, async () => { await act(store); text = await exportText('m', store, { schema }); });
  return text;
}

async function everywhere(text: string, expected: Metres, { sets = false } = {}) {
  near(ifcDefinitionPosition(text), expected, 'by the IFC definition');
  near(viewerPosition(await parse(text)), expected, 'reopened');
  if (!sets) return;
  near(propertySetPosition(text), expected, 'by the property sets');
  near(viewerPosition(await parse(setsOnly(text))), expected, 'reopened without the records');
}

const setsIn = (unit: Unit, crs: Record<string, string> = {}) => ePsets(
  { Eastings: 2600002 / METRES[unit], Northings: 1200003 / METRES[unit], OrthogonalHeight: 400 / METRES[unit], ...TURN, Scale: 1 },
  { Name: 'EPSG:2056', GeodeticDatum: 'CH1903+', ...crs });

// ---- 1. Property sets in inches ----

for (const from of ['IFC2X3', 'IFC4'] as const) {
  it(`${from} property sets in inches: an edit names the inch as the map unit`, async () => {
    const text = await exported(model({ schema: from, unit: 'in', georef: setsIn('in') }), () => edit('projectedCRS', { verticalDatum: 'EPSG:5728' }), 'IFC4');
    await everywhere(text, HERE, { sets: true });
    assert.match(text, /IFCCONVERSIONBASEDUNIT\(#\d+,\.LENGTHUNIT\.,'INCH',#\d+\);[\s\S]*IFCPROJECTEDCRS/);
    assert.equal(extractGeoreferencingOnDemand(await parse(text))?.projectedCRS?.mapUnitScale, 0.0254);
  });
}

// ---- 2. EPSG units ----

const NATIVE = `#69=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#70=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#69);
#72=IFCMAPCONVERSION(#20,#70,2600002.,1200003.,400.,${TURN.XAxisAbscissa},0.5,`;
for (const [code, unit] of [['22300', 'kilometre'], ['2066', "Clarke's link"], ['2314', "Clarke's foot"], ['24370', 'Indian yard'], ['29871', 'Sears chain'],
  ['2136', 'Gold Coast foot'], ['3139', 'link'], ['29371', 'German legal metre']]) {
  for (const project of ['mm', 'm'] as const) {
    it(`EPSG:${code} (${unit}) on a ${project} project leaves the model where it is`, async () => {
      const text = await exported(model({ unit: project, georef: `${NATIVE}${METRES[project]});` }), (store) => pick(store, code));
      await everywhere(text, HERE);
      assert.doesNotMatch(text, /IFCPROJECTEDCRS\(.*,\$\);/, 'the CRS states its map unit');
      assert.doesNotMatch(text, /ePSet_/i, 'no property set is created');
    });
  }
}

// ---- 3. Property sets beside new records ----

const IN_MM = model({ schema: 'IFC2X3', unit: 'mm', georef: setsIn('mm') });
const setCount = (text: string) => text.match(/=IFCPROPERTYSET\(/g)?.length;
/** Every set, relationship and property the edit had no reason to touch. */
const kept = (text: string) => {
  assert.equal(setCount(text), setCount(IN_MM), 'no set is created or lost');
  for (const line of ['MC1', 'CR1'].flatMap((guid) => [`IFCPROPERTYSET('0Ep${guid}0000000000000001',`, `IFCRELDEFINESBYPROPERTIES('0Er${guid}0000000000000001',`])) {
    assert.equal(text.split(line).length, 2, `${line} is in the file once`);
  }
  assert.match(text, /IFCPROPERTYSINGLEVALUE\('Note',\$,IFCLABEL\('caf\\X2\\00E9\\X0\\; keep'\),\$\)/);
};

for (const [code, label] of [['2056', 'METRE'], ['2263', 'US SURVEY FOOT'], ['22300', 'KILOMETRE'], ['2066', "CLARKE''S LINK"]]) {
  it(`EPSG:${code} on an IFC2X3 file: its property sets give the same position as the new records`, async () => {
    const text = await exported(IN_MM, (store) => pick(store, code), 'IFC4');
    await everywhere(text, HERE, { sets: true });
    assert.equal(propertySetValues(text).get('MapUnit'), label);
    assert.equal(propertySetValues(text).get('Name'), `EPSG:${code}`);
    kept(text);
  });
}

it('a new position reaches the property sets', async () => {
  const text = await exported(IN_MM, () => edit('mapConversion', { eastings: 2600100000 }), 'IFC4');
  await everywhere(text, placed(2600100, 1200003, 400, 30), { sets: true });
  kept(text);
});

it('a height reference is added to the property sets, and taken out again', async () => {
  const text = await exported(IN_MM, () => edit('projectedCRS', { verticalDatum: 'EPSG:5728' }), 'IFC4');
  await everywhere(text, HERE, { sets: true });
  assert.equal(propertySetValues(text).get('VerticalDatum'), 'EPSG:5728');
  assert.equal(propertySetValues(text).get('GeodeticDatum'), 'CH1903+', 'a value the edit leaves alone stays');
  kept(text);

  const cleared = await exported(text, () => edit('projectedCRS', { verticalDatum: '' }));
  await everywhere(cleared, HERE, { sets: true });
  assert.equal(propertySetValues(cleared).has('VerticalDatum'), false);
  kept(cleared);
});

it('a second edit after reopening keeps records and property sets together', async () => {
  const first = await exported(IN_MM, (store) => pick(store, '2263'), 'IFC4');
  const text = await exported(first, (store) => pick(store, '2056'));
  await everywhere(text, HERE, { sets: true });
  assert.equal(propertySetValues(text).get('MapUnit'), 'METRE');
  kept(text);
});

it('without a CRS set the property sets stay in the project unit, which is how they are read', async () => {
  const source = model({ schema: 'IFC2X3', unit: 'mm', georef: ePsets(
    { Eastings: 2600002000, Northings: 1200003000, OrthogonalHeight: 400000, ...TURN, Scale: 1 }, {}) })
    .replace(/#\d+=IFCPROPERTYSET\([^\n]*'ePSet_ProjectedCRS'[^\n]*\n#\d+=IFCREL[^\n]*\n/, '')
    .replace(/\(#100,/, '(#199,#100,')
    .replace('#100=', "#199=IFCPROPERTYSINGLEVALUE('TargetCRS',$,IFCLABEL('EPSG:2056'),$);\n#100=");
  assert.doesNotMatch(source, /ePSet_ProjectedCRS/);
  const text = await exported(source, (store) => pick(store, '2263'), 'IFC4');
  await everywhere(text, HERE);
  near(propertySetPosition(text), HERE, 'by the property sets');
  assert.equal(propertySetValues(text).get('TargetCRS'), 'EPSG:2263');
  assert.equal(propertySetValues(text).has('MapUnit'), false);
  assert.doesNotMatch(text, /ePSet_ProjectedCRS/, 'no set is created');
});
