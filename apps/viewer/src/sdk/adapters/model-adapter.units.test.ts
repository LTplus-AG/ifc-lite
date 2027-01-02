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
import { IfcCreator } from '@ifc-lite/create';
import { parseIfcx } from '@ifc-lite/ifcx';
import { buildIfcxDataStore, declareProjectUnits, IfcParser } from '@ifc-lite/parser';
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

  it('resolves IFCX stated quantity units (q.unit) without a mutation view or IfcProject (#15257)', async () => {
    const ifcxBuf = new TextEncoder().encode(JSON.stringify({
      header: { id: 'x', ifcxVersion: 'ifcx_alpha', dataVersion: '1', author: 'a', timestamp: 't' },
      imports: [],
      schemas: {},
      data: [{
        path: 'w',
        attributes: {
          'bsi::ifc::class': { code: 'IfcWall', uri: '' },
          'bsi::ifc::prop::Name': 'wall',
          'bsi::ifc::prop::Volume': 2.5,
          'bsi::ifc::v5a::Qto_WallBaseQuantities::Height': { type: 'IfcQuantityLength', value: 3000, unit: 'mm' },
          'bsi::ifc::v5a::Qto_WallBaseQuantities::BadLength': { type: 'IfcQuantityLength', value: 50, unit: 'cubits' },
        },
      }],
    })).buffer as ArrayBuffer;

    const ifcxStore = buildIfcxDataStore(await parseIfcx(ifcxBuf), ifcxBuf);
    const wallIds = (ifcxStore.getEntitiesByType?.('IfcWall') ?? []).map((e) => e.expressId);
    assert.equal(wallIds.length, 1);
    const wallId = wallIds[0];

    // 1. Viewer WITHOUT a mutation view.
    const model = { ...fixtureModel('m-ifcx-unit'), ifcDataStore: ifcxStore } as unknown as FederatedModel;
    useViewerStore.setState({
      ...fixtureModels(model),
      activeModelId: 'm-ifcx-unit',
      mutationViews: new Map(),
    });
    const viewerBim = createBimContext({
      backend: {
        model: createModelAdapter(useViewerStore),
        query: createQueryAdapter(useViewerStore),
      } as never,
    });
    const viewerQ = viewerBim.quantities({ modelId: 'm-ifcx-unit', expressId: wallId })
      .flatMap((qset) => qset.quantities);
    assert.deepEqual(viewerQ.find((q) => q.name === 'Height'), {
      name: 'Height', type: QuantityType.Length, value: 3000, explicitUnit: 'mm', explicitUnitSiScale: 0.001,
    });
    assert.deepEqual(viewerQ.find((q) => q.name === 'BadLength'), {
      name: 'BadLength', type: QuantityType.Length, value: 50, explicitUnitUnresolved: true,
    });
    assert.deepEqual(viewerQ.find((q) => q.name === 'Volume'), {
      name: 'Volume', type: QuantityType.Volume, value: 2.5,
    });

    // 2. Headless WITHOUT pending overlay.
    const headlessBackend = new HeadlessLikeBackend(ifcxStore, 'wall.ifcx', 'm-ifcx-unit');
    const headlessBim = createBimContext({ backend: headlessBackend });
    const headlessQ = headlessBim.quantities({ modelId: 'm-ifcx-unit', expressId: wallId })
      .flatMap((qset) => qset.quantities);
    assert.deepEqual(headlessQ.find((q) => q.name === 'Height'), {
      name: 'Height', type: QuantityType.Length, value: 3000, explicitUnit: 'mm', explicitUnitSiScale: 0.001,
    });
    assert.deepEqual(headlessQ.find((q) => q.name === 'BadLength'), {
      name: 'BadLength', type: QuantityType.Length, value: 50, explicitUnitUnresolved: true,
    });

    // 3. With a mutation view attached (unrelated edit), still resolves mm even without an IfcProject.
    const view = new MutablePropertyView(ifcxStore.properties || null, 'm-ifcx-unit');
    configureMutationView(view, ifcxStore);
    view.setAttribute(wallId, 'Name', 'wall-edited');
    useViewerStore.setState({
      ...fixtureModels(model),
      activeModelId: 'm-ifcx-unit',
      mutationViews: new Map([['m-ifcx-unit', view]]),
    });
    const viewerEditedQ = viewerBim.quantities({ modelId: 'm-ifcx-unit', expressId: wallId })
      .flatMap((qset) => qset.quantities);
    assert.deepEqual(viewerEditedQ.find((q) => q.name === 'Height'), {
      name: 'Height', type: QuantityType.Length, value: 3000, explicitUnit: 'mm', explicitUnitSiScale: 0.001,
    });
    headlessBackend.getOrCreateMutationView().setAttribute(wallId, 'Name', 'wall-edited');
    const headlessEditedQ = headlessBim.quantities({ modelId: 'm-ifcx-unit', expressId: wallId })
      .flatMap((qset) => qset.quantities);
    assert.deepEqual(headlessEditedQ.find((q) => q.name === 'Height'), {
      name: 'Height', type: QuantityType.Length, value: 3000, explicitUnit: 'mm', explicitUnitSiScale: 0.001,
    });
  });

  it('resolves per-entity owning-project units in multi-project STEP files and refuses uncertain units (#15257)', async () => {
    const multiProjectIfc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('multi-project.ifc','2026-12-25T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,'Primary-mm',$,$,$,$,$,#6);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);
#4=IFCSIUNIT(*,.VOLUMEUNIT.,.MILLI.,.CUBIC_METRE.);
#6=IFCUNITASSIGNMENT((#2,#3,#4));
#7=IFCWALL('2nJrDaLQfJ1QPhdJR0o97J',$,'W-mm',$,$,$,$,$,$);
#8=IFCQUANTITYLENGTH('Height',$,$,3000.,$);
#9=IFCELEMENTQUANTITY('1z6M0fVLDCPBUYwtcqp5aq',$,'Qto_WallBaseQuantities',$,$,(#8));
#10=IFCRELDEFINESBYPROPERTIES('1xdwj8qGXK4hzoNbvMdXJW',$,$,$,(#7),#9);
#11=IFCPROJECT('0hqIFTRjfV6AWq_bMtnZw2',$,'Secondary-m',$,$,$,$,$,#16);
#12=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#13=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#14=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#16=IFCUNITASSIGNMENT((#12,#13,#14));
#17=IFCSITE('3z6M0fVLDCPBUYwtcqp5bq',$,'Site-m',$,$,$,$,$,$);
#18=IFCRELAGGREGATES('4z6M0fVLDCPBUYwtcqp5cq',$,$,$,#11,(#17));
#19=IFCWALL('5z6M0fVLDCPBUYwtcqp5dq',$,'W-m',$,$,$,$,$,$);
#20=IFCRELCONTAINEDINSPATIALSTRUCTURE('6z6M0fVLDCPBUYwtcqp5eq',$,$,$,(#19),#17);
#21=IFCQUANTITYLENGTH('Height',$,$,3.,$);
#22=IFCELEMENTQUANTITY('7z6M0fVLDCPBUYwtcqp5fq',$,'Qto_WallBaseQuantities',$,$,(#21));
#23=IFCRELDEFINESBYPROPERTIES('8z6M0fVLDCPBUYwtcqp5gq',$,$,$,(#19),#22);
#24=IFCSITE('9z6M0fVLDCPBUYwtcqp5hq',$,'Site-mm',$,$,$,$,$,$);
#25=IFCRELAGGREGATES('Az6M0fVLDCPBUYwtcqp5iq',$,$,$,#1,(#24));
#26=IFCRELCONTAINEDINSPATIALSTRUCTURE('Bz6M0fVLDCPBUYwtcqp5jq',$,$,$,(#7),#24);
#30=IFCWALL('Cz6M0fVLDCPBUYwtcqp5kq',$,'W-unowned',$,$,$,$,$,$);
#31=IFCQUANTITYLENGTH('Height',$,$,50.,$);
#32=IFCELEMENTQUANTITY('Dz6M0fVLDCPBUYwtcqp5lq',$,'Qto_WallBaseQuantities',$,$,(#31));
#33=IFCRELDEFINESBYPROPERTIES('Ez6M0fVLDCPBUYwtcqp5mq',$,$,$,(#30),#32);
ENDSEC;
END-ISO-10303-21;
`;
    const viewerStore = await parse(multiProjectIfc);
    const model = { ...fixtureModel('m-multi'), ifcDataStore: viewerStore } as unknown as FederatedModel;
    useViewerStore.setState({
      ...fixtureModels(model),
      activeModelId: 'm-multi',
      mutationViews: new Map(),
    });
    const viewerBim = createBimContext({
      backend: {
        model: createModelAdapter(useViewerStore),
        query: createQueryAdapter(useViewerStore),
      } as never,
    });
    const headlessStore = await parse(multiProjectIfc);
    const headlessBackend = new HeadlessLikeBackend(headlessStore, 'multi.ifc', 'm-multi');
    const headlessBim = createBimContext({ backend: headlessBackend });

    for (const bim of [viewerBim, headlessBim]) {
      assert.deepEqual(bim.model.units('m-multi'), {
        length: { unresolved: true },
        area: { unresolved: true },
        volume: { unresolved: true },
      });
      assert.deepEqual(bim.quantities({ modelId: 'm-multi', expressId: 7 })[0]?.quantities[0], {
        name: 'Height', type: QuantityType.Length, value: 3000, explicitUnit: 'mm', explicitUnitSiScale: 0.001,
      });
      assert.deepEqual(bim.quantities({ modelId: 'm-multi', expressId: 19 })[0]?.quantities[0], {
        name: 'Height', type: QuantityType.Length, value: 3, explicitUnit: 'm', explicitUnitSiScale: 1,
      });
      assert.deepEqual(bim.quantities({ modelId: 'm-multi', expressId: 30 })[0]?.quantities[0], {
        name: 'Height', type: QuantityType.Length, value: 50, explicitUnitUnresolved: true,
      });
    }

    // Moving Wall #19 from Site #17 (m) to Site #24 (mm) switches its resolved unit to mm.
    const view = new MutablePropertyView(viewerStore.properties || null, 'm-multi');
    configureMutationView(view, viewerStore);
    view.setPositionalAttribute(20, 5, '#24');
    useViewerStore.setState({
      ...fixtureModels(model),
      activeModelId: 'm-multi',
      mutationViews: new Map([['m-multi', view]]),
    });
    headlessBackend.getOrCreateMutationView().setPositionalAttribute(20, 5, '#24');
    for (const bim of [viewerBim, headlessBim]) {
      assert.deepEqual(bim.quantities({ modelId: 'm-multi', expressId: 19 })[0]?.quantities[0], {
        name: 'Height', type: QuantityType.Length, value: 3, explicitUnit: 'mm', explicitUnitSiScale: 0.001,
      });
    }

    // Secondary project with unset UnitsInContext ($) next to a mm project is in mm (#14634), and must never default to 1.0 m.
    const unsetSecondary = multiProjectIfc.replace(
      "#11=IFCPROJECT('0hqIFTRjfV6AWq_bMtnZw2',$,'Secondary-m',$,$,$,$,$,#16);",
      "#11=IFCPROJECT('0hqIFTRjfV6AWq_bMtnZw2',$,'Secondary-none',$,$,$,$,$,$);",
    );
    const unsetStore = await parse(unsetSecondary);
    const unsetBim = createBimContext({ backend: new HeadlessLikeBackend(unsetStore, 'unset.ifc', 'm-unset') });
    assert.deepEqual(unsetBim.quantities({ modelId: 'm-unset', expressId: 19 })[0]?.quantities[0], {
      name: 'Height', type: QuantityType.Length, value: 3, explicitUnit: 'mm', explicitUnitSiScale: 0.001,
    });
    assert.deepEqual(unsetBim.quantities({ modelId: 'm-unset', expressId: 7 })[0]?.quantities[0], {
      name: 'Height', type: QuantityType.Length, value: 3000, explicitUnit: 'mm', explicitUnitSiScale: 0.001,
    });

    // When all projects agree on mm, model.units() returns mm and unowned Wall #30 is resolved.
    const sameUnits = multiProjectIfc
      .replace('#12=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#12=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);')
      .replace('#13=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);', '#13=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);')
      .replace('#14=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);', '#14=IFCSIUNIT(*,.VOLUMEUNIT.,.MILLI.,.CUBIC_METRE.);');
    const sameStore = await parse(sameUnits);
    const sameBim = createBimContext({ backend: new HeadlessLikeBackend(sameStore, 'same.ifc', 'm-same') });
    assert.deepEqual(sameBim.model.units('m-same')?.length, { symbol: 'mm', siScale: 0.001 });
    assert.deepEqual(sameBim.quantities({ modelId: 'm-same', expressId: 30 })[0]?.quantities[0], {
      name: 'Height', type: QuantityType.Length, value: 50, explicitUnit: 'mm', explicitUnitSiScale: 0.001,
    });
  });

  it('marks derived base quantities unresolved after an in-session project unit edit, but preserves user overrides (#15257)', async () => {
    const creator = new IfcCreator({ Name: 'Authored unit edit' });
    const storey = creator.addIfcBuildingStorey({ Name: 'Ground', Elevation: 0 });
    const { content } = creator.toIfc();
    const lengthUnitId = Number(/#(\d+)=IFCSIUNIT\(\*,\.LENGTHUNIT\.,\$,\.METRE\.\);/.exec(content)![1]);
    const volumeUnitId = Number(/#(\d+)=IFCSIUNIT\(\*,\.VOLUMEUNIT\.,\$,\.CUBIC_METRE\.\);/.exec(content)![1]);

    const store = await parse(content);
    const headlessBackend = new HeadlessLikeBackend(store, 'authored.ifc', 'm-auth');
    const headlessBim = createBimContext({ backend: headlessBackend });
    const wall = headlessBim.store.addWall('m-auth', storey, {
      Start: [0, 0, 0], End: [8, 0, 0], Height: 3, Thickness: 0.2,
    });
    const view = headlessBackend.getOrCreateMutationView();

    const model = { ...fixtureModel('m-auth'), ifcDataStore: store } as unknown as FederatedModel;
    useViewerStore.setState({
      ...fixtureModels(model),
      activeModelId: 'm-auth',
      mutationViews: new Map([['m-auth', view]]),
    });
    const viewerBim = createBimContext({
      backend: {
        model: createModelAdapter(useViewerStore),
        query: createQueryAdapter(useViewerStore),
      } as never,
    });

    const getQ = (bim: typeof headlessBim, name: string) => bim.quantities(wall)
      .find((s) => s.name === 'Qto_WallBaseQuantities')
      ?.quantities.find((q) => q.name === name);

    // Before unit edits: derived Length, GrossSideArea and NetVolume are all readable.
    for (const bim of [headlessBim, viewerBim]) {
      assert.equal(getQ(bim, 'GrossSideArea')?.explicitUnitUnresolved, undefined);
      assert.equal(getQ(bim, 'NetVolume')?.explicitUnitUnresolved, undefined);
    }

    // Editing VOLUMEUNIT to cm³ leaves derived NetVolume uncertain, while GrossSideArea and Length stay readable.
    view.setPositionalAttribute(volumeUnitId, 2, '.CENTI.');
    for (const bim of [headlessBim, viewerBim]) {
      assert.equal(getQ(bim, 'Length')?.explicitUnitUnresolved, undefined);
      assert.equal(getQ(bim, 'GrossSideArea')?.explicitUnitUnresolved, undefined);
      assert.equal(getQ(bim, 'NetVolume')?.explicitUnitUnresolved, true);
    }

    // Typing an explicit override for NetVolume makes it user-entered (readable in current cm³).
    view.setQuantity(wall.expressId, 'Qto_WallBaseQuantities', 'NetVolume', 4800000, QuantityType.Volume);
    for (const bim of [headlessBim, viewerBim]) {
      assert.equal(getQ(bim, 'NetVolume')?.value, 4800000);
      assert.equal(getQ(bim, 'NetVolume')?.explicitUnitUnresolved, undefined);
    }

    // Editing LENGTHUNIT to mm leaves derived GrossSideArea uncertain, while Length follows placement units.
    view.setPositionalAttribute(lengthUnitId, 2, '.MILLI.');
    for (const bim of [headlessBim, viewerBim]) {
      assert.equal(getQ(bim, 'Length')?.explicitUnitUnresolved, undefined);
      assert.equal(getQ(bim, 'GrossSideArea')?.explicitUnitUnresolved, true);
    }
  });

  it('resolves project MASSUNIT and TIMEUNIT on single-project stores and flags unreadable mass units (#15257)', async () => {
    const buildMassIfc = (massUnitLine: string, weightVal: number) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('mass.ifc','2026-12-25T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjMass0000000000001',$,'Mass',$,$,$,$,$,#10);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#4=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#5=${massUnitLine};
#6=IFCSIUNIT(*,.TIMEUNIT.,$,.SECOND.);
#10=IFCUNITASSIGNMENT((#2,#3,#4,#5,#6));
#20=IFCSPACE('0SpaceMass000000000001',$,'101',$,$,$,$,'Room',.ELEMENT.,.INTERNAL.,$);
#21=IFCQUANTITYWEIGHT('GrossWeight',$,$,${weightVal}.,$);
#22=IFCQUANTITYTIME('Duration',$,$,60.,$);
#23=IFCELEMENTQUANTITY('0QtoMass00000000000001',$,'Qto_SpaceBaseQuantities',$,$,(#21,#22));
#24=IFCRELDEFINESBYPROPERTIES('0RelMass00000000000001',$,$,$,(#20),#23);
ENDSEC;
END-ISO-10303-21;
`;
    const kgStore = await parse(buildMassIfc('IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.)', 1));
    const gStore = await parse(buildMassIfc('IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.)', 1000));
    const badStore = await parse(buildMassIfc("IFCCONTEXTDEPENDENTUNIT($,.MASSUNIT.,'stone')", 5));

    const kgModel = { ...fixtureModel('m-kg'), ifcDataStore: kgStore } as unknown as FederatedModel;
    const gModel = { ...fixtureModel('m-g'), ifcDataStore: gStore } as unknown as FederatedModel;
    const badModel = { ...fixtureModel('m-bad-mass'), ifcDataStore: badStore } as unknown as FederatedModel;
    useViewerStore.setState({
      ...fixtureModels(kgModel, gModel, badModel),
      activeModelId: 'm-kg',
      mutationViews: new Map(),
    });
    const viewerBim = createBimContext({
      backend: {
        model: createModelAdapter(useViewerStore),
        query: createQueryAdapter(useViewerStore),
      } as never,
    });
    const kgHeadless = createBimContext({ backend: new HeadlessLikeBackend(kgStore, 'kg.ifc', 'm-kg') });
    const gHeadless = createBimContext({ backend: new HeadlessLikeBackend(gStore, 'g.ifc', 'm-g') });
    const badHeadless = createBimContext({ backend: new HeadlessLikeBackend(badStore, 'bad.ifc', 'm-bad-mass') });

    for (const [bim, modelId, expectedWeight] of [
      [viewerBim, 'm-kg', { name: 'GrossWeight', type: QuantityType.Weight, value: 1, explicitUnit: 'kg', explicitUnitSiScale: 1 }],
      [kgHeadless, 'm-kg', { name: 'GrossWeight', type: QuantityType.Weight, value: 1, explicitUnit: 'kg', explicitUnitSiScale: 1 }],
      [viewerBim, 'm-g', { name: 'GrossWeight', type: QuantityType.Weight, value: 1000, explicitUnit: 'g', explicitUnitSiScale: 0.001 }],
      [gHeadless, 'm-g', { name: 'GrossWeight', type: QuantityType.Weight, value: 1000, explicitUnit: 'g', explicitUnitSiScale: 0.001 }],
      [viewerBim, 'm-bad-mass', { name: 'GrossWeight', type: QuantityType.Weight, value: 5, explicitUnitUnresolved: true }],
      [badHeadless, 'm-bad-mass', { name: 'GrossWeight', type: QuantityType.Weight, value: 5, explicitUnitUnresolved: true }],
    ] as const) {
      const qs = bim.quantities({ modelId, expressId: 20 })[0]?.quantities ?? [];
      assert.deepEqual(qs.find((q) => q.name === 'GrossWeight'), expectedWeight);
      assert.deepEqual(qs.find((q) => q.name === 'Duration'), {
        name: 'Duration', type: QuantityType.Time, value: 60, explicitUnit: 's', explicitUnitSiScale: 1,
      });
    }
  });

  it('resolves per-entity owning-project units via query.entityUnits in both viewer and headless (#15257)', async () => {
    const step = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('multi-owner.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjOwnA0000000000001',$,'P1',$,$,$,$,$,#10);
#2=IFCPROJECT('0ProjOwnB0000000000001',$,'P2',$,$,$,$,$,#20);
#10=IFCUNITASSIGNMENT((#11));
#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#30=IFCBUILDINGSTOREY('0StOwnA000000000000001',$,'S1',$,$,$,$,$,.ELEMENT.,0.);
#31=IFCRELAGGREGATES('0RlOwnA000000000000001',$,$,$,#1,(#30));
#40=IFCBUILDINGSTOREY('0StOwnB000000000000001',$,'S2',$,$,$,$,$,.ELEMENT.,0.);
#41=IFCRELAGGREGATES('0RlOwnB000000000000001',$,$,$,#2,(#40));
#50=IFCDOOR('0DrOwnA000000000000001',$,'D1',$,$,$,$,$,2100.,900.,$,$,$);
#51=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RcOwnA000000000000001',$,$,$,(#50),#30);
#60=IFCDOOR('0DrOwnB000000000000001',$,'D2',$,$,$,$,$,2.1,0.9,$,$,$);
#61=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RcOwnB000000000000001',$,$,$,(#60),#40);
#70=IFCDOOR('0DrOwnU000000000000001',$,'DU',$,$,$,$,$,2.1,0.9,$,$,$);
ENDSEC;
END-ISO-10303-21;
`;
    const store = await parse(step);
    const model = { ...fixtureModel('m-own'), ifcDataStore: store } as unknown as FederatedModel;
    useViewerStore.setState({ ...fixtureModels(model), activeModelId: 'm-own', mutationViews: new Map() });
    const viewerQuery = createQueryAdapter(useViewerStore);
    const headlessBackend = new HeadlessLikeBackend(store, 'multi-owner.ifc', 'm-own');

    for (const qAdapter of [viewerQuery, headlessBackend.query]) {
      assert.deepEqual(qAdapter.entityUnits?.({ modelId: 'm-own', expressId: 50 }), {
        length: { symbol: 'mm', siScale: 0.001 },
        area: { symbol: 'mm²', siScale: 1e-6 },
        volume: { symbol: 'mm³', siScale: 1e-9 },
      });
      assert.deepEqual(qAdapter.entityUnits?.({ modelId: 'm-own', expressId: 60 }), {
        length: { symbol: 'm', siScale: 1 },
        area: { symbol: 'm²', siScale: 1 },
        volume: { symbol: 'm³', siScale: 1 },
      });
      assert.deepEqual(qAdapter.entityUnits?.({ modelId: 'm-own', expressId: 70 }), {
        length: { unresolved: true },
        area: { unresolved: true },
        volume: { unresolved: true },
      });
    }
  });
});
