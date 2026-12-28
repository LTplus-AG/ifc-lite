/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Radiance branch of the energy dialog. Only the WASM meshing is replaced:
 * the sky, the warnings and the refusals come from the real exporter.
 */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { exportRadianceFromMeshes, type RadianceExportOptions, type RadianceSkyInfo } from '@ifc-lite/export';
import type { MeshData } from '@ifc-lite/geometry';
import { IfcParser } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store';
import { radianceEngine } from '@/lib/export/native-energy';
import { advance, cleanup, click, render, waitFor } from '@/test/render';
import { clearDownloads, downloadedNames } from '@/test/download-capture';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { EnergyModelExportDialog } from './EnergyModelExportDialog';

const NOON = Date.UTC(2026, 5, 21, 12);
const initial = useViewerStore.getInitialState();
const text = () => document.body.textContent ?? '';

const WALL: MeshData = {
  expressId: 20,
  ifcType: 'IfcWall',
  positions: new Float32Array([0, 0, 0, 4, 0, 0, 0, 3, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  indices: new Uint32Array([0, 1, 2]),
  color: [0.8, 0.8, 0.8, 1],
};

/** A model with an IfcSite at `site` (IFC degree lists), optional `elevation` (m), and True North 45° CW from +Y. */
async function siteModel(id: string, site: string, elevation = 0): Promise<FederatedModel> {
  const content = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('${id}.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCSITE('0RadianceSite000000001',$,'Site',$,$,$,$,$,.ELEMENT.,${site},${elevation}.,$,$);
#2=IFCPROJECT('0RadianceProject000001',$,'Project',$,$,$,$,(#6),$);
#3=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#3,$,$);
#5=IFCDIRECTION((1.,1.));
#6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,#5);
ENDSEC;
END-ISO-10303-21;`;
  const ifcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(content).buffer);
  return { ...fixtureModel(id), name: `${id}.ifc`, schemaVersion: 'IFC4', sourceFile: new File([content], `${id}.ifc`), ifcDataStore };
}

const OSLO = '(59,54,50),(10,45,8)';
const SYDNEY = '(-33,-52,0),(151,12,36)';
const NOWHERE = '$,$';

/** Runs the real exporter on `meshes` with the exported model's own store, and records the skies it wrote. */
function stubMeshing(meshes: MeshData[]): RadianceSkyInfo[] {
  const skies: RadianceSkyInfo[] = [];
  mock.method(radianceEngine, 'exportFromIfc', async (_bytes: Uint8Array, options: RadianceExportOptions = {}) => {
    const store = useViewerStore.getState().models.get(options.name ?? '')?.ifcDataStore ?? undefined;
    const result = exportRadianceFromMeshes(meshes, options, store);
    skies.push(result.sky);
    return result;
  });
  return skies;
}

function button(label: string): HTMLButtonElement {
  const node = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  assert.ok(node, `button ${label}`);
  return node;
}

async function openRadiance(...models: FederatedModel[]): Promise<void> {
  useViewerStore.setState(fixtureModels(...models));
  render(<EnergyModelExportDialog surface="ribbon" />);
  click(button('Energy Model'));
  await advance(1);
  const radio = document.querySelector('input[type="radio"][value="radiance"]');
  assert.ok(radio, 'Radiance is offered');
  click(radio);
  await advance(1);
}

async function chooseModel(name: string): Promise<void> {
  const trigger = document.querySelector('button[role="combobox"]');
  assert.ok(trigger, 'the model select renders');
  click(trigger);
  await advance(1);
  const option = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === name);
  assert.ok(option, `option ${name}`);
  click(option);
  await advance(1);
}

beforeEach(() => useViewerStore.setState({ solarDateMs: NOON }));
afterEach(() => {
  cleanup();
  clearDownloads();
  mock.restoreAll();
  useViewerStore.setState(initial, true);
});

it('gives the sun study place and north to the anchor model only', async () => {
  const [anchor, other] = [await siteModel('anchor', OSLO), await siteModel('other', SYDNEY)];
  useViewerStore.setState({ solarManualSite: { latitude: 40.5, longitude: -74.25, north: 10 } });

  const skies = stubMeshing([WALL]);
  await openRadiance(anchor, other);
  assert.ok(text().includes('Latitude 40.5°, longitude -74.25°'), text());
  assert.ok(text().includes('The place comes from the sun study.'));
  click(button('Export Radiance'));
  await waitFor(() => skies.length === 1 && downloadedNames().length === 1, 'anchor export');
  assert.deepEqual([skies[0].latitude, skies[0].longitude, skies[0].northAngle], [40.5, -74.25, 10]);

  await waitFor(() => text().includes('Exported Radiance'), 'the controls are free again');
  await chooseModel('other.ifc');
  assert.ok(text().includes('Latitude -33.8667°, longitude 151.21°'), text());
  assert.ok(text().includes('The place comes from this model.'));
  click(button('Export Radiance'));
  await waitFor(() => skies.length === 2 && downloadedNames().length === 2, 'other export');
  assert.ok(Math.abs(skies[1].latitude + 33.866667) < 1e-4 && Math.abs(skies[1].longitude - 151.21) < 1e-4);
  assert.ok(Math.abs(skies[1].northAngle - 45) < 1e-6, 'north is read from the file');
});

it('shows the date the export writes', async () => {
  const skies = stubMeshing([WALL]);
  await openRadiance(await siteModel('m', OSLO));
  assert.match(text(), /June 21, 2026.*12:00 UTC/);
  click(button('Export Radiance'));
  await waitFor(() => skies.length === 1, 'export');
  assert.equal(skies[0].dateIso, new Date(NOON).toISOString());
  await waitFor(() => text().includes('Exported Radiance'), 'success');
  assert.ok(!text().includes('warning'), 'a clean export reports no warnings');
});

it('lists the default place and a sun below the horizon as warnings', async () => {
  useViewerStore.setState({ solarDateMs: Date.UTC(2026, 11, 21, 0) });
  stubMeshing([WALL]);
  await openRadiance(await siteModel('m', NOWHERE));
  assert.ok(text().includes('so Zurich is used'), 'the dialog says so before the export');
  click(button('Export Radiance'));
  await waitFor(() => text().includes('Exported Radiance'), 'success');
  const listed = [...document.querySelectorAll('details li')].map((li) => li.textContent ?? '');
  assert.equal(listed.length, 2, listed.join('\n'));
  assert.match(listed[0], /default place, Zurich \(47\.3769°, 8\.5417°\).*Add the coordinates/);
  assert.match(listed[1], /below the horizon.*\(altitude -\d.*sky is black.*Choose a time in daylight/);
});

it('explains a model without building geometry instead of forwarding the exporter text', async () => {
  stubMeshing([]);
  await openRadiance(await siteModel('m', OSLO));
  click(button('Export Radiance'));
  await waitFor(() => text().includes('Radiance export failed: The model has no shapes to export.'), 'translated refusal');
  assert.ok(!text().includes('0 triangles'));
  assert.equal(downloadedNames().length, 0);
});

it('locks the format and the model while the export runs', async () => {
  let fail: ((error: Error) => void) | undefined;
  mock.method(console, 'error', () => {});
  mock.method(radianceEngine, 'exportFromIfc', () => new Promise((_resolve, reject) => { fail = reject; }));
  await openRadiance(await siteModel('a', OSLO), await siteModel('b', SYDNEY));
  const locked = () => [
    document.querySelector<HTMLFieldSetElement>('fieldset[role="radiogroup"]')?.disabled,
    document.querySelector<HTMLButtonElement>('button[role="combobox"]')?.disabled,
  ];
  assert.deepEqual(locked(), [false, false]);
  click(button('Export Radiance'));
  await waitFor(() => fail !== undefined, 'the exporter is running');
  assert.deepEqual(locked(), [true, true]);
  fail?.(new Error('stopped'));
  await waitFor(() => locked().every((disabled) => disabled === false), 'both controls enabled again');
});

it('preserves the model IfcSite elevation when exporting the model own site and resets to 0 for manual study overrides', async () => {
  const skies = stubMeshing([WALL]);
  const alpine = await siteModel('alpine', '(46,48,0),(9,50,0)', 1600);
  useViewerStore.setState({
    solarSunInfo: {
      latitude: 46.8,
      longitude: 9.833333333333334,
      azimuth: 180,
      altitude: 65,
      sunriseMs: null,
      sunsetMs: null,
      solarNoonMs: NOON,
    },
  });
  await openRadiance(alpine);
  click(button('Export Radiance'));
  await waitFor(() => skies.length === 1, 'own-site export');
  assert.equal(skies[0].elevation, 1600);

  await waitFor(() => text().includes('Exported Radiance'), 'ready for manual override');
  useViewerStore.setState({ solarManualSite: { latitude: 40.5, longitude: -74.25, north: 0 } });
  await advance(1);
  click(button('Export Radiance'));
  await waitFor(() => skies.length === 2, 'manual-site export');
  assert.equal(skies[1].elevation, 0);
});
