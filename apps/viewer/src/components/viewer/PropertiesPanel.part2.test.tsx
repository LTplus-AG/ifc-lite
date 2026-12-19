/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { act } from 'react';
import { useViewerStore } from '@/store';
import { cleanup, click, press, render, settle, type } from '@/test/render.js';
import { parseStep, seedModel } from '@/test/properties-panel-harness.js';
import { PropertiesPanel } from './PropertiesPanel.js';

const STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('part2.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000000',$,'Project',$,$,$,$,$,$);
#10=IFCWALL('0Wall10000000000000000',$,'Core Wall',$,$,$,$,$,$);
#11=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI90'),$);
#12=IFCPROPERTYSET('0Pset1200000000000000',$,'Pset_WallCommon',$,(#11));
#13=IFCRELDEFINESBYPROPERTIES('0Rel13000000000000000',$,$,$,(#10),#12);
#14=IFCQUANTITYLENGTH('Length',$,$,4.5,$);
#15=IFCELEMENTQUANTITY('0Qto15000000000000000',$,'Qto_WallBaseQuantities',$,$,(#14));
#16=IFCRELDEFINESBYPROPERTIES('0Rel16000000000000000',$,$,$,(#10),#15);
ENDSEC;
END-ISO-10303-21;`;

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); useViewerStore.setState(initial, true); });

it('renders selected entity properties and switches to quantities tab content', async () => {
  const dataStore = await parseStep(STEP);
  seedModel('m1', 0, dataStore, 10);
  const panel = render(<PropertiesPanel />);
  assert.match(panel.textContent ?? '', /Pset_WallCommon/);
  assert.match(panel.textContent ?? '', /REI90/);

  act(() => { useViewerStore.getState().setPropertiesActiveTab('quantities'); });
  assert.match(panel.textContent ?? '', /Qto_WallBaseQuantities/);
  assert.match(panel.textContent ?? '', /4\.5/);
});

it('keeps ModelMetadataPanel mounted when selecting the sole loaded model header', async () => {
  seedModel('m1', 0, await parseStep(STEP), 10);
  useViewerStore.setState({ selectedEntityId: null, selectedEntity: null, selectedModelId: null });
  const panel = render(<PropertiesPanel />);
  const rootBefore = panel.firstElementChild;
  assert.ok(rootBefore);
  act(() => { useViewerStore.getState().setSelectedModelId('m1'); });
  assert.equal(panel.firstElementChild === rootBefore, true);
  assert.equal(rootBefore.isConnected, true);
});

it('resets unsaved georeferencing drafts when removing the selected model falls back to another model', async () => {
  const geoStep = STEP.replace(
    'ENDSEC;\nEND-ISO-10303-21;',
    `#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);
#6=IFCMAPCONVERSION(#2,#5,2600000.,1200000.,400.,1.,0.,1.);
ENDSEC;
END-ISO-10303-21;`,
  );
  const storeA = await parseStep(geoStep);
  const storeB = await parseStep(geoStep);
  const modelA = { id: 'mA', name: 'Model A', ifcDataStore: storeA, geometryResult: null, visible: true, collapsed: false, schemaVersion: 'IFC4' as const, loadedAt: 1, fileSize: 0, idOffset: 0, maxExpressId: 100 };
  const modelB = { id: 'mB', name: 'Model B', ifcDataStore: storeB, geometryResult: null, visible: true, collapsed: false, schemaVersion: 'IFC4' as const, loadedAt: 2, fileSize: 0, idOffset: 1000, maxExpressId: 100 };
  useViewerStore.setState({
    models: new Map([['mA', modelA], ['mB', modelB]]) as never,
    activeModelId: 'mA', selectedModelId: 'mA', selectedEntityId: null, selectedEntity: null, editEnabled: true, collabRole: null,
  });

  const panel = render(<PropertiesPanel />);
  const convToggle = [...panel.querySelectorAll('button[aria-expanded]')].find((b) => /Coordinate Operation|Map Conversion/i.test(b.textContent ?? ''));
  assert.ok(convToggle, 'Coordinate Operation section toggle must render');
  click(convToggle);
  const editTrigger = panel.querySelector('button[aria-label^="Eastings:"]');
  assert.ok(editTrigger, 'Eastings editor trigger must render for model A');
  click(editTrigger);
  const input = panel.querySelector('input[aria-label="Eastings"]') as HTMLInputElement | null;
  assert.ok(input, 'Eastings input must open');
  type(input, '2600123');

  act(() => { useViewerStore.getState().removeModel('mA'); });
  await settle();
  assert.match(panel.textContent ?? '', /Model B/);
  const surviving = panel.querySelector('input[aria-label="Eastings"]');
  if (surviving) press(surviving, 'Enter');
  assert.equal(surviving === null, true, 'unsaved Eastings draft must unmount when active model changes from mA to mB');
  assert.equal(useViewerStore.getState().georefMutations.get('mB'), undefined);
});
