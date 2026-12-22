/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Coordinate system edits, from the panel to the reopened file: an EPSG pick
 * does not keep the map zone of the CRS it replaces.
 */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { extractGeoreferencingOnDemand } from '@ifc-lite/parser';
import { exportText, model, parse } from '@/test/georef-roundtrip-fixture';
import { cleanup, click, render, settle, type, waitFor } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { useViewerStore } from '@/store';
import { markMapWebglUnsupported, resetMapWebglSupportForTests } from '@/lib/geo/map-webgl-support';
import { GeoreferencingPanel } from './GeoreferencingPanel';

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
