/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewer SDK adapter coverage for #15257:
 * - `bim.model.units(modelId?)` returns project length/area/volume units (or `{ unresolved: true }`)
 *   for single and federated models.
 * - `bim.quantities(ref)` preserves `explicitUnit`, `explicitUnitSiScale` and `explicitUnitUnresolved`
 *   both on the direct store read and when a mutation view is attached.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { createBimContext } from '@ifc-lite/sdk';
import { useViewerStore, type FederatedModel } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { configureMutationView } from '@/utils/configureMutationView';
import { createModelAdapter } from './model-adapter.js';
import { createQueryAdapter } from './query-adapter.js';

const IMPERIAL_FIXTURE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('imp.ifc','2026-12-25T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjImp00000000000001',$,'Imp',$,$,$,$,$,#30);
#10=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#11=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#12=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#10);
#13=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#14=IFCCONTEXTDEPENDENTUNIT($,.VOLUMEUNIT.,'barrel');
#15=IFCCONTEXTDEPENDENTUNIT($,.AREAUNIT.,'custom');
#20=IFCCONVERSIONBASEDUNIT(#11,.LENGTHUNIT.,'FOOT',#12);
#30=IFCUNITASSIGNMENT((#20,#14));
#50=IFCSPACE('0SpaceImp0000000000001',$,'1',$,$,$,$,'Room',.ELEMENT.,.INTERNAL.,$);
#51=IFCQUANTITYAREA('NetFloorArea',$,#13,12.,$);
#52=IFCQUANTITYAREA('CustomArea',$,#15,50.,$);
#53=IFCELEMENTQUANTITY('0QtoImp000000000000001',$,'Qto_SpaceBaseQuantities',$,$,(#51,#52));
#54=IFCRELDEFINESBYPROPERTIES('0RelImp000000000000001',$,$,$,(#50),#53);
ENDSEC;
END-ISO-10303-21;
`;

const SI_FIXTURE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('si.ifc','2026-12-25T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjSi000000000000001',$,'SI',$,$,$,$,$,#10);
#10=IFCUNITASSIGNMENT((#11,#12,#13));
#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#13=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
ENDSEC;
END-ISO-10303-21;
`;

async function parse(text: string) {
  const bytes = new TextEncoder().encode(text);
  return new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
}

describe('viewer model.units and quantity explicit units (#15257)', () => {
  it('resolves project units per model (single and federated) and flags unreadable dimensions', async () => {
    const impStore = await parse(IMPERIAL_FIXTURE);
    const siStore = await parse(SI_FIXTURE);
    const impModel = { ...fixtureModel('m-imp'), ifcDataStore: impStore } as unknown as FederatedModel;
    const siModel = { ...fixtureModel('m-si'), ifcDataStore: siStore } as unknown as FederatedModel;

    useViewerStore.setState({
      ...fixtureModels(impModel, siModel),
      activeModelId: 'm-imp',
      mutationViews: new Map(),
    });

    const bim = createBimContext({
      backend: {
        model: createModelAdapter(useViewerStore),
        query: createQueryAdapter(useViewerStore),
      } as never,
    });

    // Active model defaults to m-imp: length ft, omitted area derived as ft², unreadable volume.
    const impUnits = bim.model.units();
    assert.ok(impUnits);
    assert.deepEqual(impUnits.length, { symbol: 'ft', siScale: 0.3048 });
    assert.equal(impUnits.area.unresolved, undefined);
    assert.equal(impUnits.area.symbol, 'ft²');
    assert.ok(Math.abs((impUnits.area.siScale ?? 0) - 0.3048 ** 2) < 1e-12);
    assert.deepEqual(impUnits.volume, { unresolved: true });

    // Second federated model resolves its own SI units.
    assert.deepEqual(bim.model.units('m-si'), {
      length: { symbol: 'm', siScale: 1 },
      area: { symbol: 'm²', siScale: 1 },
      volume: { symbol: 'm³', siScale: 1 },
    });
    assert.equal(bim.model.units('no-such-model'), null);
  });

  it('forwards explicit quantity unit fields with and without an active mutation view', async () => {
    const impStore = await parse(IMPERIAL_FIXTURE);
    const impModel = { ...fixtureModel('m-imp'), ifcDataStore: impStore } as unknown as FederatedModel;

    useViewerStore.setState({
      ...fixtureModels(impModel),
      activeModelId: 'm-imp',
      mutationViews: new Map(),
    });

    const bim = createBimContext({
      backend: {
        model: createModelAdapter(useViewerStore),
        query: createQueryAdapter(useViewerStore),
      } as never,
    });

    const check = () => {
      const qsets = bim.quantities({ modelId: 'm-imp', expressId: 50 });
      assert.equal(qsets.length, 1);
      const byName = new Map(qsets[0].quantities.map((q) => [q.name, q]));
      assert.equal(byName.get('NetFloorArea')?.explicitUnit, 'm²');
      assert.equal(byName.get('NetFloorArea')?.explicitUnitSiScale, 1);
      assert.equal(byName.get('NetFloorArea')?.explicitUnitUnresolved, undefined);
      assert.equal(byName.get('CustomArea')?.explicitUnitUnresolved, true);
    };

    // Direct store path (no mutation view).
    check();

    // Overlay path (mutation view attached).
    const view = new MutablePropertyView(impStore.properties || null, 'm-imp');
    configureMutationView(view, impStore);
    useViewerStore.setState({ mutationViews: new Map([['m-imp', view]]) });
    check();
  });
});
