/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import type { GeoreferenceInfo } from '@ifc-lite/parser';
import { cleanup, click, press, render, settle, type, waitFor } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import proj4 from 'proj4';
import { useViewerStore } from '@/store';
import { clearWorldwideContextPlanCache } from '@/lib/site-context/worldwide-context-plan';
import { en } from '@/i18n/en';
import { GeoreferencingPanel } from './GeoreferencingPanel';

const initialState = useViewerStore.getState();

afterEach(async () => {
  cleanup();
  clearWorldwideContextPlanCache();
  useViewerStore.setState(initialState, true);
  await settle();
});

it('expands Projected CRS, saves Description mutation, and dismisses federation reload banner', async () => {
  useViewerStore.setState({
    ...fixtureModels(fixtureModel('m1'), fixtureModel('m2')),
    editEnabled: true,
    georefMutations: new Map(),
  });

  const georef: GeoreferenceInfo = {
    hasGeoreference: true,
    projectedCRS: {
      id: 71,
      name: 'EPSG:2056',
      description: 'CH1903+ / LV95',
      geodeticDatum: 'CH1903+',
      mapUnit: 'METRE',
    },
    mapConversion: {
      id: 73,
      sourceCRS: 20,
      targetCRS: 71,
      eastings: 2600000,
      northings: 1200000,
      orthogonalHeight: 500,
      xAxisAbscissa: 1,
      xAxisOrdinate: 0,
      scale: 1,
    },
  };

  const host = render(
    <GeoreferencingPanel georef={georef} schemaVersion="IFC4" modelId="m1" enableEditing={true} />,
  );
  await settle();

  const crsToggle = [...host.querySelectorAll('button')].find(
    (b) => b.textContent?.includes(en['properties.georef.projectedCrsHeading']),
  );
  assert.ok(crsToggle, 'Projected CRS toggle renders');
  click(crsToggle);
  assert.match(host.textContent ?? '', /CH1903\+ \/ LV95/);

  const descriptionButton = [...host.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label')?.startsWith('Description:'),
  );
  assert.ok(descriptionButton, 'editable Description button renders');
  click(descriptionButton);

  const descriptionInput = [...host.querySelectorAll('input')].find(
    (el) => el.getAttribute('aria-label') === 'Description',
  );
  assert.ok(descriptionInput, 'Description input renders');
  type(descriptionInput, 'LV95 Updated');
  press(descriptionInput, 'Enter');
  await settle();

  assert.equal(
    useViewerStore.getState().georefMutations.get('m1')?.projectedCRS?.description,
    'LV95 Updated',
  );
  assert.match(host.textContent ?? '', new RegExp(en['properties.georef.reloadPrompt'].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  const laterButton = [...host.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === en['properties.georef.later'],
  );
  assert.ok(laterButton, 'Later dismiss button renders');
  click(laterButton);
  await settle();
  assert.doesNotMatch(host.textContent ?? '', new RegExp(en['properties.georef.reloadPrompt'].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

it('renders DoubleGeorefNotice, IfcRigidOperation type, and scale mismatch banner in Coordinate Operation', async () => {
  useViewerStore.setState({
    ...fixtureModels(fixtureModel('m1')),
    editEnabled: false,
    georefMutations: new Map(),
  });

  const rigidGeoref: GeoreferenceInfo = {
    hasGeoreference: true,
    projectedCRS: {
      id: 71,
      name: 'EPSG:2056',
      mapUnit: 'METRE',
      mapUnitScale: 1,
    },
    mapConversion: {
      id: 73,
      sourceCRS: 20,
      targetCRS: 71,
      operation: 'rigidOperation',
      eastings: 2600000,
      northings: 1200000,
      orthogonalHeight: 500,
      xAxisAbscissa: 1,
      xAxisOrdinate: 0,
      scale: 2,
    },
  };

  const doubleCoordInfo: CoordinateInfo = {
    originShift: { x: 2600005, y: 0, z: -1200004 },
    shiftedBounds: { min: { x: -5, y: 0, z: -4 }, max: { x: 5, y: 0, z: 4 } },
    originalBounds: { min: { x: 2600000, y: 0, z: -1200008 }, max: { x: 2600010, y: 0, z: -1200000 } },
    hasLargeCoordinates: true,
  };

  const host = render(
    <GeoreferencingPanel
      georef={rigidGeoref}
      schemaVersion="IFC4X3"
      modelId="m1"
      enableEditing={false}
      lengthUnitScale={1}
      coordinateInfo={doubleCoordInfo}
    />,
  );
  await settle();

  assert.match(host.textContent ?? '', new RegExp(en['properties.georef.doubleGeorefHeading'].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  const warnIcon = host.querySelector(`[aria-label="${en['properties.georef.scaleInconsistentAriaLabel']}"]`);
  assert.ok(warnIcon, 'uncompensated scale mismatch icon renders on collapsed header');

  const operationToggle = [...host.querySelectorAll('button')].find(
    (b) => b.textContent?.includes(en['properties.georef.coordinateOperationHeading']),
  );
  assert.ok(operationToggle, 'Coordinate Operation toggle renders');
  assert.equal(host.querySelector('[title="IfcRigidOperation"]'), null);
  assert.equal(host.querySelector('[title="IfcMapConversion"]'), null);
  click(operationToggle);
  await settle();

  assert.ok(host.querySelector('[title="IfcRigidOperation"]'), 'expanded Type row renders IfcRigidOperation');
  assert.equal(host.querySelector('[title="IfcMapConversion"]'), null);
  assert.match(host.textContent ?? '', /Scale inconsistent with project\/map units\./);
});

it('declares the height reference for surroundings without starting to model (#14151)', async () => {
  proj4.defs('EPSG:2154', '+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 +ellps=GRS80 +units=m');
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 12, z: 20 } };
  const coordinateInfo: CoordinateInfo = {
    shiftedBounds: bounds, originalBounds: bounds, originShift: { x: 0, y: 0, z: 0 }, hasLargeCoordinates: false,
  };
  const model = {
    ...fixtureModel('paris'), schemaVersion: 'IFC4' as const,
    geometryResult: { meshes: [], totalVertices: 0, totalTriangles: 0, coordinateInfo },
  };
  useViewerStore.setState({ ...fixtureModels(model), siteContextModels: new Map(), georefMutations: new Map(), editEnabled: true });
  useViewerStore.getState().setGeorefFields('paris', 'projectedCRS', [{ field: 'name', value: 'EPSG:2154' }, { field: 'mapUnit', value: 'METRE' }]);
  useViewerStore.getState().setGeorefFields('paris', 'mapConversion', [
    { field: 'eastings', value: 653210 }, { field: 'northings', value: 6862010 }, { field: 'orthogonalHeight', value: 35 },
  ]);
  act(() => useViewerStore.getState().exitModelWorkspace());
  const georef: GeoreferenceInfo = {
    hasGeoreference: true,
    projectedCRS: { id: 71, name: 'EPSG:2154', mapUnit: 'METRE' },
    mapConversion: {
      id: 73, sourceCRS: 20, targetCRS: 71, eastings: 653210, northings: 6862010, orthogonalHeight: 35,
      xAxisAbscissa: 1, xAxisOrdinate: 0, scale: 1,
    },
  };
  const host = render(
    <GeoreferencingPanel georef={georef} schemaVersion="IFC4" modelId="paris" enableEditing={true} coordinateInfo={coordinateInfo} />,
  );
  const declare = () => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === 'Declare NGF-IGN69 height (EPSG:5720)');
  await waitFor(() => declare() !== undefined, 'the matching height reference is offered');
  click(declare()!);
  await settle();
  const { editEnabled, workspaceMode, georefMutations } = useViewerStore.getState();
  assert.equal(georefMutations.get('paris')?.projectedCRS?.verticalDatum, 'EPSG:5720');
  assert.deepEqual({ editEnabled, workspaceMode }, { editEnabled: false, workspaceMode: 'view' }, 'the declaration leaves the workspace as it was');
});
