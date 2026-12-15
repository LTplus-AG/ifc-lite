/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IfcParser } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { cleanup, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture.js';
import { MaterialTotalsPanel } from './MaterialTotalsPanel.js';

const LAYERED_WALL = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('layered-wall.ifc','2020-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0000000000000000000001',$,'Wall',$,$,$,$,$,.NOTDEFINED.);
#2=IFCMATERIAL('Concrete',$,$);
#3=IFCMATERIAL('Insulation',$,$);
#4=IFCMATERIALLAYER(#2,0.2,$,$,$,$,$);
#5=IFCMATERIALLAYER(#3,0.1,$,$,$,$,$);
#6=IFCMATERIALLAYERSET((#4,#5),'Wall layers',$);
#7=IFCRELASSOCIATESMATERIAL('0000000000000000000007',$,$,$,(#1),#6);
#8=IFCQUANTITYVOLUME('NetVolume',$,$,12.,$);
#9=IFCELEMENTQUANTITY('0000000000000000000009',$,'Qto_WallBaseQuantities',$,$,(#8));
#10=IFCRELDEFINESBYPROPERTIES('0000000000000000000010',$,$,$,(#1),#9);
ENDSEC;
END-ISO-10303-21;
`;

test('Material totals show the selected layer’s share of wall volume (#13380)', async (t) => {
  const original = useViewerStore.getState();
  t.after(() => {
    cleanup();
    useViewerStore.setState({
      models: original.models,
      activeModelId: original.activeModelId,
      ifcDataStore: original.ifcDataStore,
    });
  });
  const ifcDataStore = await new IfcParser().parseColumnar(new TextEncoder().encode(LAYERED_WALL).buffer);
  useViewerStore.setState(fixtureModels({ ...fixtureModel('wall'), ifcDataStore }));

  const panel = render(<MaterialTotalsPanel materialId={2} modelId="wall" />);
  assert.equal(panel.querySelector('h2')?.textContent, 'Concrete');
  const volumeLabel = Array.from(panel.querySelectorAll('span')).find((span) => span.textContent === 'Volume');
  assert.match(volumeLabel?.nextElementSibling?.textContent ?? '', /^8(?:\s|$)/);
});
