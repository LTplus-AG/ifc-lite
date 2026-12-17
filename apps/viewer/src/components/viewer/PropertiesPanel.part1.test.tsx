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

const STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('part1.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000000',$,'Sample Project',$,$,$,$,$,$);
#10=IFCWALL('0Wall10000000000000000',$,'North Wall','Exterior masonry','ConcreteWall',$,$,'W-101',$);
#20=IFCWALL('0Wall20000000000000000',$,'South Wall','Interior partition','Drywall',$,$,'W-202',$);
ENDSEC;
END-ISO-10303-21;`;

const initial = useViewerStore.getState();
afterEach(() => { cleanup(); useViewerStore.setState(initial, true); });

it('renders empty state, IFC attributes overview, and multi-entity panel', async () => {
  const emptyText = render(<PropertiesPanel />).textContent ?? '';
  assert.match(emptyText, /No Selection/);
  assert.match(emptyText, /Select an element to view details/);
  cleanup();

  const dataStore = await parseStep(STEP);
  seedModel('m1', 0, dataStore, 10);
  const singleText = render(<PropertiesPanel />).textContent ?? '';
  assert.match(singleText, /Exterior masonry/);
  assert.match(singleText, /W-101/);
  cleanup();

  useViewerStore.setState({
    selectedEntities: [
      { modelId: 'm1', expressId: 10 },
      { modelId: 'm1', expressId: 20 },
    ],
  });
  const multiText = render(<PropertiesPanel />).textContent ?? '';
  assert.match(multiText, /North Wall/);
  assert.match(multiText, /South Wall/);
});
