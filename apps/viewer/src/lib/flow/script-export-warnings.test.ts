/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A Script node that exports in the viewer: the Flow panel lists only the errors
 * of a run, so the user learns from the notice what the file could not hold
 * (#14882, #14672).
 */

import '@/test/setup-dom.js';
import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import { QuantityType } from '@ifc-lite/data';
import { MemoCache } from '@ifc-lite/flow';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { createBimContext } from '@ifc-lite/sdk';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { LocalBackend } from '@/sdk/local-backend';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { runFlowInViewer } from './runner.js';

const MODEL_ID = 'wall-model';
const SOURCE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('w.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#2=IFCPROJECT('0proj40000000000000000',$,'P',$,$,$,$,$,$);
#3=IFCWALL('3wkd_mjInDCfOthy7w_A6V',$,'Wall',$,$,$,$,$,.STANDARD.);
ENDSEC;
END-ISO-10303-21;
`;
const LOST = "Quantity 'Ratio' in 'Qto_A' of #3";

beforeEach(() => { mock.method(console, 'warn', () => {}); });
afterEach(() => {
  mock.restoreAll();
  useViewerStore.getState().resetViewerState();
});

it('shows the warnings of an export in a Script node once per run', async () => {
  const dataStore = await new IfcParser().parseColumnar(Uint8Array.from(new TextEncoder().encode(SOURCE)).buffer, { disableWorkerScan: true });
  const view = new MutablePropertyView(dataStore.properties || null, MODEL_ID);
  view.createQuantitySet(3, 'Qto_A', [{ name: 'Ratio', value: 0.5, quantityType: QuantityType.Number }]);
  useViewerStore.setState({ ...fixtureModels({ ...fixtureModel(MODEL_ID), ifcDataStore: dataStore }), mutationViews: new Map([[MODEL_ID, view]]) });
  const bim = createBimContext({ backend: new LocalBackend(useViewerStore as never) });

  // The second run gets the sandbox that the first one made.
  for (let run = 1; run <= 2; run++) {
    for (const { id } of getToasts()) dismiss(id);
    const result = await runFlowInViewer({
      doc: {
        flowVersion: 1, id: 'g', name: 'g', capabilities: ['model.read', 'export.create'], inputs: [], edges: [],
        nodes: [{ id: 's', type: 'script.run', params: { code: 'bim.export.ifc().length > 100' } }],
        outputs: [{ nodeId: 's', port: 'result', label: 'result' }],
      },
      bim, pin: 'p', cache: new MemoCache(),
    });

    assert.equal(result.ok, true, JSON.stringify(result.reports));
    assert.equal(result.log.filter(({ level, message }) => level === 'warn' && message.includes(LOST)).length, 1);
    assert.deepEqual(getToasts().filter(({ message }) => message.includes(LOST)).map(({ count }) => count), [1]);
  }
});
