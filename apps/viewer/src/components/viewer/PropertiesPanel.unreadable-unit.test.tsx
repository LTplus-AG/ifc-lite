/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render.js';
import { parseStep, seedModel } from '@/test/properties-panel-harness.js';
import { PropertiesPanel } from './PropertiesPanel.js';

const step = (areaUnit: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('units.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000000',$,'Sample Project',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3,#4));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=${areaUnit};
#10=IFCWALL('0Wall10000000000000000',$,'North Wall',$,$,$,$,$,$);
#11=IFCQUANTITYAREA('NetSideArea',$,$,12.,$);
#12=IFCELEMENTQUANTITY('0Qset00000000000000000',$,'Qto_WallBaseQuantities',$,$,(#11));
#13=IFCRELDEFINESBYPROPERTIES('0Rels00000000000000000',$,$,$,(#10),#12);
ENDSEC;
END-ISO-10303-21;`;

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); useViewerStore.setState(initial, true); });

const quantitiesTab = async (areaUnit: string) => {
  seedModel('m1', 0, await parseStep(step(areaUnit)), 10);
  useViewerStore.setState({ propertiesActiveTab: 'quantities' });
  return render(<PropertiesPanel />).textContent ?? '';
};

it('#14926 says in the Quantities tab that a unit of the model cannot be read', async () => {
  const unknown = await quantitiesTab("IFCCONTEXTDEPENDENTUNIT($,.AREAUNIT.,'patch')");
  assert.match(unknown, /A unit of the model cannot be read/);
  assert.match(unknown, /NetSideArea/);
  assert.doesNotMatch(unknown, /m²/);
  cleanup();
  const known = await quantitiesTab('IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.)');
  assert.doesNotMatch(known, /cannot be read/);
  assert.match(known, /m²/);
});
