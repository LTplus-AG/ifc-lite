/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Georeference edits survive export and reopening: the same known point lands
 * at the same map position before the export, after reopening here, and by the
 * IFC definition of IfcMapConversion (what another tool computes); nothing
 * else in the file changes.
 */

import { it } from 'node:test';
import assert from 'node:assert/strict';
import { extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import {
  LOCAL, METRES, difference, exportText, model, near, parse, placed, specPosition, viewerPosition, withModels,
  type Metres, type Unit,
} from '@/test/georef-roundtrip-fixture';

const E = 2600123.456, N = 1200654.321, H = 432.1;
const pending = (id = 'm') => useViewerStore.getState().georefMutations.get(id);
type Fields = Parameters<ReturnType<typeof useViewerStore.getState>['setGeorefFields']>[2];
const edit = (entity: 'projectedCRS' | 'mapConversion', values: Record<string, string | number>, id = 'm') =>
  useViewerStore.getState().setGeorefFields(id, entity, Object.entries(values).map(([field, value]) => ({ field, value })) as Fields);
const turn = (degrees: number) => ({ xAxisAbscissa: Math.cos(degrees * Math.PI / 180), xAxisOrdinate: Math.sin(degrees * Math.PI / 180) });

/** Export `source` with the pending edits, reopen it, and check the point in the viewer (before, after) and by the IFC definition. */
async function roundTrip(source: string, act: () => void, expected: Metres, allowed: { changed: string[]; added: string[] }): Promise<string> {
  const store = await parse(source);
  let text = '';
  await withModels({ m: store }, async () => {
    act();
    near(viewerPosition(store, pending()), expected, 'before export');
    text = await exportText('m', store);
    const data = (file: string) => file.slice(file.indexOf('DATA;')); // the header carries the time
    assert.equal(data(await exportText('m', store)), data(text), 'a second export writes the same file');
  });
  const reopened = await parse(text);
  near(viewerPosition(reopened), expected, 'reopened in the viewer');
  near(specPosition(reopened), expected, 'reopened by the IFC definition');
  const diff = difference(source, text);
  assert.deepEqual({ changed: diff.changed.sort(), added: diff.added.sort() }, { changed: allowed.changed.sort(), added: allowed.added.sort() }, 'only the georeferencing changed');
  return text;
}

const crs = (unit: string) => `#70=IFCPROJECTEDCRS('EPSG:2056',$,'CH1903+',$,$,$,${unit});`;
const METRE_UNIT = '#71=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);';
const existing = (unit: Unit) => `${METRE_UNIT}
${crs('#71')}
#72=IFCMAPCONVERSION(#20,#70,2600000.,1200000.,400.,1.,0.,${METRES[unit]});`.replace(',1);', ',1.);');

for (const unit of ['mm', 'm', 'ft'] as const) {
  for (const schema of ['IFC4', 'IFC4X3_ADD2'] as const) {
    it(`new georeference on a ${schema} model in ${unit}, metre map`, async () => {
      await roundTrip(model({ schema, unit }), () => {
        edit('mapConversion', { eastings: E, northings: N, orthogonalHeight: H, scale: METRES[unit], ...turn(30) });
        edit('projectedCRS', { name: 'EPSG:2056', mapUnit: 'METRE' });
      }, placed(E, N, H, 30), { changed: [], added: ['IFCMAPCONVERSION', 'IFCPROJECTEDCRS', 'IFCSIUNIT'] });
    });
    it(`edited georeference on a ${schema} model in ${unit}, metre map`, async () => {
      await roundTrip(model({ schema, unit, georef: existing(unit) }), () => {
        edit('mapConversion', { eastings: E, northings: N });
        edit('mapConversion', { orthogonalHeight: H });
        edit('mapConversion', turn(-120));
      }, placed(E, N, H, -120), { changed: ['#72 IFCMAPCONVERSION'], added: [] });
    });
  }
  it(`new georeference in US survey feet on a model in ${unit}`, async () => {
    const ftUS = 1200 / 3937;
    await roundTrip(model({ unit }), () => {
      edit('mapConversion', { eastings: 987654.321, northings: 201234.567, orthogonalHeight: 33.25, scale: METRES[unit] / ftUS, ...turn(200) });
      edit('projectedCRS', { name: 'EPSG:2263', mapUnit: 'US SURVEY FOOT' });
    }, placed(987654.321 * ftUS, 201234.567 * ftUS, 33.25 * ftUS, 200),
    { changed: [], added: ['IFCCONVERSIONBASEDUNIT', 'IFCDIMENSIONALEXPONENTS', 'IFCMAPCONVERSION', 'IFCMEASUREWITHUNIT', 'IFCPROJECTEDCRS', 'IFCSIUNIT'] });
  });
}

for (const degrees of [0, 30, 90, 120, 180, 210, 270, 330, -30, -90, -179.5, 1e-7]) {
  it(`rotation by ${degrees}° in a millimetre model with TrueNorth`, async () => {
    await roundTrip(model({ unit: 'mm', georef: existing('mm'), trueNorth: '0.5,0.8660254' }),
      () => edit('mapConversion', turn(degrees)), placed(2600000, 1200000, 400, degrees),
      { changed: degrees === 0 ? [] : ['#72 IFCMAPCONVERSION'], added: [] });
  });
}

it('height reference declared on its own', async () => {
  const text = await roundTrip(model({ unit: 'mm', georef: existing('mm') }), () => edit('projectedCRS', { verticalDatum: 'EPSG:5728' }),
    placed(2600000, 1200000, 400, 0), { changed: ['#70 IFCPROJECTEDCRS'], added: [] });
  const georef = extractGeoreferencingOnDemand(await parse(text));
  assert.equal(georef?.projectedCRS?.verticalDatum, 'EPSG:5728');
  assert.equal(georef?.projectedCRS?.name, 'EPSG:2056');
});

it('large coordinates already in the placements stay as written beside a zero-offset conversion', async () => {
  await roundTrip(model({ unit: 'mm', at: [2600000, 1200000, 400] }), () => {
    edit('mapConversion', { eastings: 0, northings: 0, orthogonalHeight: 0, scale: 0.001 });
    edit('projectedCRS', { name: 'EPSG:2056', mapUnit: 'METRE' });
  }, [2600000 + LOCAL[0], 1200000 + LOCAL[1], 400 + LOCAL[2]], { changed: [], added: ['IFCMAPCONVERSION', 'IFCPROJECTEDCRS', 'IFCSIUNIT'] });
});

it('IfcMapConversionScaled keeps its class and factors through an edit', async () => {
  const georef = `${METRE_UNIT}\n${crs('#71')}\n#72=IFCMAPCONVERSIONSCALED(#20,#70,2600000.,1200000.,400.,1.,0.,1.,0.001,0.001,0.001);`;
  await roundTrip(model({ schema: 'IFC4X3_ADD2', unit: 'mm', georef }), () => edit('mapConversion', { eastings: E, northings: N, orthogonalHeight: H, ...turn(75) }),
    placed(E, N, H, 75), { changed: ['#72 IFCMAPCONVERSIONSCALED'], added: [] });
});

it('undo before the export leaves the file alone; redo brings the edit back', async () => {
  const source = model({ unit: 'mm', georef: existing('mm') });
  const store = await parse(source);
  await withModels({ m: store }, async () => {
    edit('mapConversion', { eastings: E, northings: N, orthogonalHeight: H });
    useViewerStore.getState().undo('m');
    assert.deepEqual(difference(source, await exportText('m', store)), { changed: [], added: [] });
    useViewerStore.getState().redo('m');
    near(viewerPosition(await parse(await exportText('m', store))), placed(E, N, H, 0), 'redone');
  });
});

it('with two models open, only the edited one changes', async () => {
  const source = model({ unit: 'mm', georef: existing('mm') });
  const [a, b] = [await parse(source), await parse(source)];
  await withModels({ a, b }, async () => {
    edit('mapConversion', { eastings: E, northings: N, orthogonalHeight: H }, 'a');
    near(viewerPosition(await parse(await exportText('a', a))), placed(E, N, H, 0), 'edited model');
    assert.deepEqual(difference(source, await exportText('b', b)), { changed: [], added: [] }, 'the other model');
  });
});

it('an export of the visible selection carries the new georeference', async () => {
  const store = await parse(model({ unit: 'mm' }));
  await withModels({ m: store }, async () => {
    edit('mapConversion', { eastings: E, northings: N, orthogonalHeight: H, scale: 0.001, ...turn(30) });
    edit('projectedCRS', { name: 'EPSG:2056', mapUnit: 'METRE' });
    const reopened = await parse(await exportText('m', store, { isolated: new Set([60]) }));
    near(viewerPosition(reopened), placed(E, N, H, 30), 'viewer');
    near(specPosition(reopened), placed(E, N, H, 30), 'IFC definition');
  });
});

for (const [from, to] of [['IFC4', 'IFC4X3'], ['IFC4X3_ADD2', 'IFC4'], ['IFC2X3', 'IFC4'], ['IFC2X3', 'IFC4X3']] as const) {
  it(`a new georeference written while converting ${from} to ${to}`, async () => {
    const store = await parse(model({ schema: from, unit: 'mm' }));
    await withModels({ m: store }, async () => {
      edit('mapConversion', { eastings: E, northings: N, orthogonalHeight: H, scale: 0.001, ...turn(30) });
      edit('projectedCRS', { name: 'EPSG:2056', mapUnit: 'METRE' });
      const reopened = await parse(await exportText('m', store, { schema: to }));
      near(viewerPosition(reopened), placed(E, N, H, 30), 'viewer');
      near(specPosition(reopened), placed(E, N, H, 30), 'IFC definition');
    });
  });
}
