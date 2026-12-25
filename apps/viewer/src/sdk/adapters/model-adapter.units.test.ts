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
import { QuantityType } from '@ifc-lite/data';
import { declareProjectUnits, IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { createBimContext } from '@ifc-lite/sdk';
import { HeadlessLikeBackend } from '@ifc-lite/mcp';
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

  it('resolves edited quantity named units, marks unreadable names unresolved, and respects unit removal in viewer', async () => {
    const impStore = await parse(IMPERIAL_FIXTURE);
    const impModel = { ...fixtureModel('m-imp'), ifcDataStore: impStore } as unknown as FederatedModel;
    const view = new MutablePropertyView(impStore.properties || null, 'm-imp');
    configureMutationView(view, impStore);

    // Add a new quantity in m², add one with an unknown unit, and remove the explicit m² unit from NetFloorArea.
    view.setQuantity(50, 'Qto_SpaceBaseQuantities', 'EditedArea', 12, QuantityType.Area, 'm²');
    view.setQuantity(50, 'Qto_SpaceBaseQuantities', 'BadUnitArea', 50, QuantityType.Area, 'bogus_unit');
    view.setQuantity(50, 'Qto_SpaceBaseQuantities', 'NetFloorArea', 100, QuantityType.Area, null);

    useViewerStore.setState({
      ...fixtureModels(impModel),
      activeModelId: 'm-imp',
      mutationViews: new Map([['m-imp', view]]),
    });

    const bim = createBimContext({
      backend: {
        model: createModelAdapter(useViewerStore),
        query: createQueryAdapter(useViewerStore),
      } as never,
    });

    const qsets = bim.quantities({ modelId: 'm-imp', expressId: 50 });
    assert.equal(qsets.length, 1);
    const byName = new Map(qsets[0].quantities.map((q) => [q.name, q]));

    assert.equal(byName.get('EditedArea')?.value, 12);
    assert.equal(byName.get('EditedArea')?.explicitUnit, 'm²');
    assert.equal(byName.get('EditedArea')?.explicitUnitSiScale, 1);
    assert.equal(byName.get('EditedArea')?.explicitUnitUnresolved, undefined);

    assert.equal(byName.get('BadUnitArea')?.value, 50);
    assert.equal(byName.get('BadUnitArea')?.explicitUnitUnresolved, true);

    assert.equal(byName.get('NetFloorArea')?.value, 100);
    assert.equal(byName.get('NetFloorArea')?.explicitUnit, undefined);
    assert.equal(byName.get('NetFloorArea')?.explicitUnitSiScale, undefined);
    assert.equal(byName.get('NetFloorArea')?.explicitUnitUnresolved, undefined);
  });

  it('refuses stale declaredProjectUnits when UnitsInContext is edited in a pending view', async () => {
    const impStore = await parse(IMPERIAL_FIXTURE);
    declareProjectUnits(impStore.entityIndex, new Map([['LENGTHUNIT', { symbol: 'mm', siScale: 0.001 }]]));
    const impModel = { ...fixtureModel('m-imp'), ifcDataStore: impStore } as unknown as FederatedModel;

    // Viewer path: declared units returned before edit, refused once UnitsInContext is edited.
    const view = new MutablePropertyView(impStore.properties || null, 'm-imp');
    configureMutationView(view, impStore);
    useViewerStore.setState({
      ...fixtureModels(impModel),
      activeModelId: 'm-imp',
      mutationViews: new Map([['m-imp', view]]),
    });
    const viewerBim = createBimContext({
      backend: { model: createModelAdapter(useViewerStore) } as never,
    });
    assert.deepEqual(viewerBim.model.units('m-imp')?.length, { symbol: 'mm', siScale: 0.001 });
    view.setPositionalAttribute(1, 8, null);
    assert.deepEqual(viewerBim.model.units('m-imp'), {
      length: { unresolved: true },
      area: { unresolved: true },
      volume: { unresolved: true },
    });

    // Headless path: same refusal once UnitsInContext is edited.
    const headlessStore = await parse(IMPERIAL_FIXTURE);
    declareProjectUnits(headlessStore.entityIndex, new Map([['LENGTHUNIT', { symbol: 'mm', siScale: 0.001 }]]));
    const backend = new HeadlessLikeBackend(headlessStore, 'imp.ifc', 'm-imp');
    const headlessBim = createBimContext({ backend });
    assert.deepEqual(headlessBim.model.units('m-imp')?.length, { symbol: 'mm', siScale: 0.001 });
    backend.getOrCreateMutationView().setPositionalAttribute(1, 8, null);
    assert.deepEqual(headlessBim.model.units('m-imp'), {
      length: { unresolved: true },
      area: { unresolved: true },
      volume: { unresolved: true },
    });
  });

  it('preserves declaredProjectUnits on an IFC5 store (including unknown dimensions and live edit refusal) in both viewer and headless', async () => {
    // Shared-room stores rebuilt from STEP are IFC5 and carry declared ft² or explicitly unknown units.
    const viewerStore = { ...(await parse(IMPERIAL_FIXTURE)), schemaVersion: 'IFC5' as const };
    declareProjectUnits(
      viewerStore.entityIndex,
      new Map([
        ['LENGTHUNIT', { symbol: 'ft', siScale: 0.3048 }],
        ['AREAUNIT', { symbol: 'ft²', siScale: 0.09290304 }],
        ['VOLUMEUNIT', null],
      ]),
    );
    const viewerModel = { ...fixtureModel('m-ifcx'), ifcDataStore: viewerStore } as unknown as FederatedModel;
    const view = new MutablePropertyView(viewerStore.properties || null, 'm-ifcx');
    configureMutationView(view, viewerStore);
    useViewerStore.setState({
      ...fixtureModels(viewerModel),
      activeModelId: 'm-ifcx',
      mutationViews: new Map([['m-ifcx', view]]),
    });
    const viewerBim = createBimContext({
      backend: { model: createModelAdapter(useViewerStore) } as never,
    });
    assert.deepEqual(viewerBim.model.units('m-ifcx'), {
      length: { symbol: 'ft', siScale: 0.3048 },
      area: { symbol: 'ft²', siScale: 0.09290304 },
      volume: { unresolved: true },
    });
    view.setPositionalAttribute(1, 8, null);
    assert.deepEqual(viewerBim.model.units('m-ifcx'), {
      length: { unresolved: true },
      area: { unresolved: true },
      volume: { unresolved: true },
    });

    const headlessStore = { ...(await parse(IMPERIAL_FIXTURE)), schemaVersion: 'IFC5' as const };
    declareProjectUnits(
      headlessStore.entityIndex,
      new Map([
        ['LENGTHUNIT', { symbol: 'ft', siScale: 0.3048 }],
        ['AREAUNIT', { symbol: 'ft²', siScale: 0.09290304 }],
        ['VOLUMEUNIT', null],
      ]),
    );
    const backend = new HeadlessLikeBackend(headlessStore, 'room.ifcx', 'm-ifcx');
    const headlessBim = createBimContext({ backend });
    assert.deepEqual(headlessBim.model.units('m-ifcx'), {
      length: { symbol: 'ft', siScale: 0.3048 },
      area: { symbol: 'ft²', siScale: 0.09290304 },
      volume: { unresolved: true },
    });
    backend.getOrCreateMutationView().setPositionalAttribute(1, 8, null);
    assert.deepEqual(headlessBim.model.units('m-ifcx'), {
      length: { unresolved: true },
      area: { unresolved: true },
      volume: { unresolved: true },
    });

    // Shared-room IFC5 store with completely unknown units (`declareProjectUnits(..., new Map())`,
    // as emitted by applyRoomUnits for an unstated STEP room) must stay unresolved, not SI.
    const unknownViewerStore = { ...(await parse(SI_FIXTURE)), schemaVersion: 'IFC5' as const };
    declareProjectUnits(unknownViewerStore.entityIndex, new Map());
    const unknownModel = { ...fixtureModel('m-ifcx-unknown'), ifcDataStore: unknownViewerStore } as unknown as FederatedModel;
    useViewerStore.setState({
      ...fixtureModels(unknownModel),
      activeModelId: 'm-ifcx-unknown',
      mutationViews: new Map(),
    });
    assert.deepEqual(viewerBim.model.units('m-ifcx-unknown'), {
      length: { unresolved: true },
      area: { unresolved: true },
      volume: { unresolved: true },
    });

    const unknownHeadlessStore = { ...(await parse(SI_FIXTURE)), schemaVersion: 'IFC5' as const };
    declareProjectUnits(unknownHeadlessStore.entityIndex, new Map());
    const unknownBackend = new HeadlessLikeBackend(unknownHeadlessStore, 'unknown.ifcx', 'm-ifcx-unknown');
    const unknownHeadlessBim = createBimContext({ backend: unknownBackend });
    assert.deepEqual(unknownHeadlessBim.model.units('m-ifcx-unknown'), {
      length: { unresolved: true },
      area: { unresolved: true },
      volume: { unresolved: true },
    });
  });

  it('preserves readable project dimensions after an unrelated edit when another assigned unit is unreadable', async () => {
    // IMPERIAL_FIXTURE has readable feet (#20) and an unreadable volume unit (#14).
    // An unrelated edit (renaming space #50) must not hide length or derived area.
    const viewerStore = await parse(IMPERIAL_FIXTURE);
    const viewerModel = { ...fixtureModel('m-imp-edit'), ifcDataStore: viewerStore } as unknown as FederatedModel;
    const view = new MutablePropertyView(viewerStore.properties || null, 'm-imp-edit');
    configureMutationView(view, viewerStore);
    view.setAttribute(50, 'Name', 'Renamed Room');
    useViewerStore.setState({
      ...fixtureModels(viewerModel),
      activeModelId: 'm-imp-edit',
      mutationViews: new Map([['m-imp-edit', view]]),
    });
    const viewerBim = createBimContext({
      backend: { model: createModelAdapter(useViewerStore) } as never,
    });
    const viewerUnits = viewerBim.model.units('m-imp-edit');
    assert.ok(viewerUnits);
    assert.deepEqual(viewerUnits.length, { symbol: 'ft', siScale: 0.3048 });
    assert.equal(viewerUnits.area.unresolved, undefined);
    assert.equal(viewerUnits.area.symbol, 'ft²');
    assert.ok(Math.abs((viewerUnits.area.siScale ?? 0) - 0.3048 ** 2) < 1e-12);
    assert.deepEqual(viewerUnits.volume, { unresolved: true });

    const headlessStore = await parse(IMPERIAL_FIXTURE);
    const backend = new HeadlessLikeBackend(headlessStore, 'imp.ifc', 'm-imp-edit');
    backend.getOrCreateMutationView().setAttribute(50, 'Name', 'Renamed Room');
    const headlessBim = createBimContext({ backend });
    const headlessUnits = headlessBim.model.units('m-imp-edit');
    assert.ok(headlessUnits);
    assert.deepEqual(headlessUnits.length, { symbol: 'ft', siScale: 0.3048 });
    assert.equal(headlessUnits.area.unresolved, undefined);
    assert.equal(headlessUnits.area.symbol, 'ft²');
    assert.ok(Math.abs((headlessUnits.area.siScale ?? 0) - 0.3048 ** 2) < 1e-12);
    assert.deepEqual(headlessUnits.volume, { unresolved: true });

    // Unreadable length + readable explicit area: area survives an unrelated edit,
    // while length and undeclared (length-derived) volume stay unresolved.
    const badLengthFixture = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('badlen.ifc','2026-12-25T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjBadLen00000000001',$,'BadLen',$,$,$,$,$,#30);
#10=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'cubit');
#11=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#30=IFCUNITASSIGNMENT((#10,#11));
#50=IFCSPACE('0SpaceBadLen0000000001',$,'1',$,$,$,$,'Room',.ELEMENT.,.INTERNAL.,$);
ENDSEC;
END-ISO-10303-21;
`;
    const badLenViewerStore = await parse(badLengthFixture);
    const badLenModel = { ...fixtureModel('m-bad-len'), ifcDataStore: badLenViewerStore } as unknown as FederatedModel;
    const badLenView = new MutablePropertyView(badLenViewerStore.properties || null, 'm-bad-len');
    configureMutationView(badLenView, badLenViewerStore);
    badLenView.setAttribute(50, 'Name', 'Renamed');
    useViewerStore.setState({
      ...fixtureModels(badLenModel),
      activeModelId: 'm-bad-len',
      mutationViews: new Map([['m-bad-len', badLenView]]),
    });
    assert.deepEqual(viewerBim.model.units('m-bad-len'), {
      length: { unresolved: true },
      area: { symbol: 'm²', siScale: 1 },
      volume: { unresolved: true },
    });

    const badLenHeadlessStore = await parse(badLengthFixture);
    const badLenBackend = new HeadlessLikeBackend(badLenHeadlessStore, 'badlen.ifc', 'm-bad-len');
    badLenBackend.getOrCreateMutationView().setAttribute(50, 'Name', 'Renamed');
    assert.deepEqual(createBimContext({ backend: badLenBackend }).model.units('m-bad-len'), {
      length: { unresolved: true },
      area: { symbol: 'm²', siScale: 1 },
      volume: { unresolved: true },
    });

    // Editing UnitsInContext to unset still refuses every dimension.
    badLenView.setPositionalAttribute(1, 8, null);
    assert.deepEqual(viewerBim.model.units('m-bad-len'), {
      length: { unresolved: true },
      area: { unresolved: true },
      volume: { unresolved: true },
    });
    badLenBackend.getOrCreateMutationView().setPositionalAttribute(1, 8, null);
    assert.deepEqual(createBimContext({ backend: badLenBackend }).model.units('m-bad-len'), {
      length: { unresolved: true },
      area: { unresolved: true },
      volume: { unresolved: true },
    });
  });
});
