/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { resolve } from '@/i18n/registry';
import { IfcParser, extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import { readFile } from 'node:fs/promises';
import { en } from '@/i18n/en';
import { exportText, model, parse } from '@/test/georef-roundtrip-fixture';
import { rawMapConversionScale } from '@/test/ifc-definition-position';
import { cleanup, click, press, render, settle, type, waitFor } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import { markMapWebglUnsupported, resetMapWebglSupportForTests } from '@/lib/geo/map-webgl-support';
import { GeoreferencingPanel } from './GeoreferencingPanel';

const originalFetch = globalThis.fetch;
const initial = useViewerStore.getState();
afterEach(async () => {
  cleanup();
  globalThis.fetch = originalFetch;
  resetMapWebglSupportForTests();
  useViewerStore.setState(initial, true);
  await settle();
});

const button = (label: string) => [...document.body.querySelectorAll('button')].find(b => b.textContent?.startsWith(label));
async function choose(label: string) {
  await waitFor(() => !!button(label), label);
  const target = button(label);
  assert.ok(target);
  click(target);
}

async function open(coordinateInfo?: CoordinateInfo, storeyElevations?: Map<number, number>) {
  markMapWebglUnsupported('probe_no_context');
  // The panel is told the project is in millimetres, so the file has to say so too: the store reads the unit from it.
  const file = (await readFile(new URL('../../../../public/samples/hello-wall.ifc', import.meta.url), 'utf8'))
    .replace('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)', 'IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)');
  const data = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer as ArrayBuffer, { disableWorkerScan: true });
  assert.equal(data.lengthUnitScale, 0.001);
  useViewerStore.setState({
    ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: data }),
    editEnabled: false, workspaceMode: 'view', georefMutations: new Map(),
  });
  const ui = render(<GeoreferencingPanel georef={null} modelId="m" schemaVersion="IFC4" enableEditing lengthUnitScale={0.001}
    coordinateInfo={coordinateInfo} storeyElevations={storeyElevations} />);
  await choose('Add Georeferencing');
  return ui;
}

it('#14151 previews Paris in View, then saves a complete projected position in one undo step', async () => {
  const ui = await open();
  globalThis.fetch = async () => Response.json({ elevation: [36.25] });
  const paris = button('Paris');
  assert.match(paris?.textContent ?? '', /EPSG:2154/);
  assert.match(button('Manhattan')?.textContent ?? '', /EPSG:32618/);
  await choose('Paris');
  await waitFor(() => !!button('Place at Paris'), 'Paris preview');
  assert.equal(useViewerStore.getState().georefMutations.size, 0);
  assert.equal(useViewerStore.getState().workspaceMode, 'view');
  await waitFor(() => ui.textContent?.includes('36.25 METRE') === true, 'estimated ground height');
  const estimate = [...ui.querySelectorAll('label')].find(label => label.textContent?.includes('Use estimated ground height'))?.querySelector('input');
  assert.ok(estimate?.checked);
  click(estimate);
  assert.doesNotMatch(ui.textContent ?? '', /36\.25 METRE/);
  click(estimate);
  await choose('Place at Paris');
  await settle();
  const state = useViewerStore.getState();
  assert.equal(state.session?.startIn3D, true);
  assert.equal(state.sidebarActivePanel, initial.sidebarActivePanel);
  const placement = state.georefMutations.get('m');
  assert.equal(placement?.projectedCRS?.name, 'EPSG:2154');
  assert.equal(placement?.projectedCRS?.verticalDatum, undefined);
  assert.equal(placement?.mapConversion?.scale, 0.001);
  assert.equal(placement?.mapConversion?.orthogonalHeight, 36.25);
  assert.ok(Math.abs((placement?.mapConversion?.eastings ?? 0) - 648237) < 20);
  assert.ok(Math.abs((placement?.mapConversion?.northings ?? 0) - 6862272) < 20);
  assert.match(ui.textContent ?? '', /EPSG:2154/);
  // The Scale was worked out, not typed: it follows a map unit chosen later (#14602).
  act(() => state.setGeorefField('m', 'projectedCRS', 'mapUnit', 'FOOT'));
  assert.ok(Math.abs((useViewerStore.getState().georefMutations.get('m')?.mapConversion?.scale ?? 0) - 0.001 / 0.3048) < 1e-12);
  act(() => state.undo('m'));
  assert.equal(useViewerStore.getState().georefMutations.get('m')?.mapConversion?.scale, 0.001);
  act(() => state.undo('m'));
  await settle();
  assert.equal(useViewerStore.getState().georefMutations.size, 0);
  assert.ok(button('Add Georeferencing'));
});

it('#14151 CRS selection opens a cancellable map and exact placement without writing zeros', async () => {
  const ui = await open();
  const input = document.body.querySelector<HTMLInputElement>('[role="dialog"] input');
  assert.ok(input);
  type(input, '32618');
  await choose('32618');
  await waitFor(() => !!ui.querySelector('input[name="easting"]'), 'exact placement alongside map search');
  assert.ok(ui.querySelector('input[placeholder]'));
  assert.equal(button('Place on 3D globe'), undefined, 'a rejected WebGL probe also blocks manual opening');
  await choose('Cancel');
  assert.equal(useViewerStore.getState().georefMutations.size, 0);
  assert.ok(button('Add Georeferencing'));
});

it('#14151 preserves a precise Manhattan origin, including negative height', async () => {
  const ui = await open();
  const search = document.body.querySelector<HTMLInputElement>('[role="dialog"] input');
  assert.ok(search);
  type(search, '32618');
  await choose('32618');
  await waitFor(() => !!ui.querySelector('form input[name="easting"]'), 'exact placement');
  for (const [field, value] of [['easting', '585000.125'], ['northing', '4515000.625'], ['height', '-3.75']]) {
    const input = ui.querySelector<HTMLInputElement>(`form input[name="${field}"]`);
    assert.ok(input);
    type(input, value);
  }
  const submit = ui.querySelector<HTMLButtonElement>('form button[type="submit"]');
  assert.ok(submit);
  click(submit);
  await settle();
  const placed = useViewerStore.getState().georefMutations.get('m');
  assert.equal(placed?.projectedCRS?.name, 'EPSG:32618');
  assert.equal(placed?.mapConversion?.eastings, 585000.125);
  assert.equal(placed?.mapConversion?.northings, 4515000.625);
  assert.equal(placed?.mapConversion?.orthogonalHeight, -3.75);
});

it('#14151 city placement remains usable without terrain data', async () => {
  const ui = await open();
  globalThis.fetch = async () => new Response(null, { status: 503 });
  await choose('Paris');
  await waitFor(() => ui.textContent?.includes('Ground height unavailable') === true, 'zero fallback');
  await choose('Place at Paris');
  await settle();
  assert.equal(useViewerStore.getState().georefMutations.get('m')?.mapConversion?.orthogonalHeight, 0);
});

it('#14151 applies a searched terrain height at the ground storey above a basement', async () => {
  const bounds = { min: { x: 0, y: -3, z: 0 }, max: { x: 10, y: 8, z: 10 } };
  const ui = await open({
    hasLargeCoordinates: false, lengthUnitScale: 0.001, originShift: { x: 0, y: 0, z: 0 },
    originalBounds: bounds, shiftedBounds: bounds,
  }, new Map([[1, -3], [2, 0]]));
  const code = document.body.querySelector<HTMLInputElement>('[role="dialog"] input');
  assert.ok(code);
  type(code, '32618');
  await choose('32618');
  const selector = `input[placeholder="${resolve('properties.locationMap.searchPlaceholder')}"]`;
  await waitFor(() => !!ui.querySelector(selector), 'map search');
  globalThis.fetch = async input => String(input).includes('nominatim')
    ? Response.json([{ lat: '40.758', lon: '-73.9855', display_name: 'Times Square' }])
    : Response.json({ elevation: [100] });
  const search = ui.querySelector<HTMLInputElement>(selector);
  assert.ok(search);
  type(search, 'Times Square');
  await choose('Times Square');
  const apply = resolve('properties.locationMap.applyToEastingsNorthingsHeight');
  await waitFor(() => button(apply)?.disabled === false, 'terrain and projected coordinates');
  await choose(apply);
  assert.equal(useViewerStore.getState().georefMutations.get('m')?.mapConversion?.orthogonalHeight, 100);
});

it('"Add coordinates" on a CRS-only millimetre model bridges millimetres to the metre map unit', async () => {
  markMapWebglUnsupported('probe_no_context');
  const data = await parse(model({ unit: 'mm', georef: "#69=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#70=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#69);" }));
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: data }), editEnabled: true, georefMutations: new Map() });
  render(<GeoreferencingPanel georef={extractGeoreferencingOnDemand(data)} modelId="m" schemaVersion="IFC4" enableEditing lengthUnitScale={0.001} />);
  await choose('Add Coordinates');
  assert.equal(rawMapConversionScale(await exportText('m', data)), '0.001', 'the Scale argument in the file: 1 is 1000 times too large in every other tool');
});

it('#14602 picking an EPSG code in the panel converts a millimetre position, and a typed Scale is saved', async () => {
  markMapWebglUnsupported('probe_no_context');
  const data = await parse(model({ unit: 'mm', georef: `#69=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#70=IFCPROJECTEDCRS('EPSG:21781',$,$,$,$,$,#69);
#72=IFCMAPCONVERSION(#20,#70,2600000000.,1200000000.,400000.,1.,0.,1.);` }));
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel('m'), ifcDataStore: data }), editEnabled: true, georefMutations: new Map() });
  const ui = render(<GeoreferencingPanel georef={extractGeoreferencingOnDemand(data)} modelId="m" schemaVersion="IFC4" enableEditing lengthUnitScale={0.001} />);
  await choose('EPSG');
  const input = document.body.querySelector<HTMLInputElement>('[role="dialog"] input');
  assert.ok(input);
  type(input, '2056');
  await choose('2056');
  await settle();
  assert.equal(rawMapConversionScale(await exportText('m', data)), '0.001', 'the Scale argument in the file');
  const { eastings, northings, orthogonalHeight, scale } = useViewerStore.getState().georefMutations.get('m')?.mapConversion ?? {};
  assert.deepEqual({ eastings, northings, orthogonalHeight, scale }, { eastings: 2600000, northings: 1200000, orthogonalHeight: 400, scale: 0.001 });
  // The repair in the issue: Scale is a row the user can type 0.001 into.
  await choose(en['properties.georef.coordinateOperationHeading']);
  const row = [...ui.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Scale:'));
  assert.ok(row, 'editable Scale row');
  click(row);
  const field = [...ui.querySelectorAll('input')].find((el) => el.getAttribute('aria-label') === 'Scale');
  assert.ok(field);
  type(field, '0.002');
  press(field, 'Enter');
  await settle();
  assert.equal(useViewerStore.getState().georefMutations.get('m')?.mapConversion?.scale, 0.002);
});
