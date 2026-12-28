/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #15360 Seam 1: viewer readers must read on-demand STEP properties/quantities
 * before the first edit (when no `MutablePropertyView` is registered yet),
 * matching what an untouched `MutablePropertyView` returns.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { createBimContext } from '@ifc-lite/sdk';
import { useViewerStore, type FederatedModel } from '@/store';
import { LocalBackend } from '@/sdk/local-backend';
import { cleanup, render } from '@/test/render.js';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { configureMutationView } from '@/utils/configureMutationView';
import { buildCommandPaletteJsonEntities } from './commandPaletteJsonExport';
import { ModelMetadataPanel } from './properties/ModelMetadataPanel';
import { useEntitySpatialAndCoords } from './properties/useEntitySpatialAndCoords';
import { modelEgid } from '@/lib/site-context/site-context-subject';
import { createMainViewerToolHost } from '@/lib/agent-tools/main-viewer-host';
import { dispatchMainViewerTool, type AgentToolResult } from '@/lib/agent-tools/main-viewer-dispatch';

afterEach(() => { cleanup(); });

const MODEL_ID = 'ondemand-seam1-model';
const WALL_ID = 50;
const WALL_2_ID = 51;
const WALL_3_ID = 52;
const WALL_TYPE_ID = 55;

const WALL_TYPE_RECORDS = [
  // Type property set on IfcWallType via HasPropertySets
  "#63=IFCPROPERTYSINGLEVALUE('ThermalTransmittance',$,IFCREAL(0.24),$);",
  "#64=IFCPROPERTYSET('0pset20000000000000000',$,'Pset_WallTypeOwn',$,(#63));",
  `#${WALL_TYPE_ID}=IFCWALLTYPE('0wtype0000000000000000',$,'Wall Type A',$,$,(#64),$,$,$,.SOLIDWALL.);`,
];

const STEP = [
  'ISO-10303-21;', 'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
  "FILE_NAME('ondemand-seam1.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
  "#1=IFCPROJECT('0proj00000000000000000',$,'Project A',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));', '#20=IFCLOCALPLACEMENT($,#6);',
  "#25=IFCBUILDING('0bldg00000000000000000',$,'Building A',$,$,#20,$,$,.ELEMENT.,$,$,$);",
  "#30=IFCBUILDINGSTOREY('0storey000000000000000',$,'Level 0',$,$,#20,$,$,.ELEMENT.,0.);",
  "#40=IFCRELAGGREGATES('0relagg100000000000000',$,$,$,#1,(#25));",
  "#41=IFCRELAGGREGATES('0relagg200000000000000',$,$,$,#25,(#30));",
  `#${WALL_ID}=IFCWALL('0wall10000000000000000',$,'Wall 1',$,$,#20,$,$,.SOLIDWALL.);`,
  `#${WALL_2_ID}=IFCWALL('0wall20000000000000000',$,'Wall 2',$,$,#20,$,$,.SOLIDWALL.);`,
  `#${WALL_3_ID}=IFCWALL('0wall30000000000000000',$,'Wall 3',$,$,#20,$,$,.SOLIDWALL.);`,
  "#42=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50,#51,#52),#30);",
  // Shared occurrence property set on all three walls + distinct extra psets on Wall 2 and Wall 3
  "#60=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('EI60'),$);",
  "#61=IFCPROPERTYSET('0pset10000000000000000',$,'Pset_WallCommon',$,(#60));",
  `#62=IFCRELDEFINESBYPROPERTIES('0rdbp10000000000000000',$,$,$,(#${WALL_ID},#${WALL_2_ID},#${WALL_3_ID}),#61);`,
  "#75=IFCPROPERTYSINGLEVALUE('AcousticRating',$,IFCLABEL('Rw50'),$);",
  "#76=IFCPROPERTYSET('0psetw2000000000000000',$,'Pset_WallExtra2',$,(#75));",
  `#77=IFCRELDEFINESBYPROPERTIES('0rdbpw2000000000000000',$,$,$,(#${WALL_2_ID}),#76);`,
  "#78=IFCPROPERTYSINGLEVALUE('AcousticRating',$,IFCLABEL('Rw55'),$);",
  "#79=IFCPROPERTYSET('0psetw3000000000000000',$,'Pset_WallExtra3',$,(#78));",
  `#80=IFCRELDEFINESBYPROPERTIES('0rdbpw3000000000000000',$,$,$,(#${WALL_3_ID}),#79);`,
  ...WALL_TYPE_RECORDS,
  `#65=IFCRELDEFINESBYTYPE('0rdbt10000000000000000',$,$,$,(#${WALL_ID},#${WALL_2_ID}),#${WALL_TYPE_ID});`,
  // Building EGID property set
  "#66=IFCPROPERTYSINGLEVALUE('EGID',$,IFCLABEL('190012345'),$);",
  "#67=IFCPROPERTYSET('0pset30000000000000000',$,'Pset_BuildingCommon',$,(#66));",
  "#68=IFCRELDEFINESBYPROPERTIES('0rdbp20000000000000000',$,$,$,(#25),#67);",
  // Project property set
  "#69=IFCPROPERTYSINGLEVALUE('ProjectPhase',$,IFCLABEL('DesignPhase'),$);",
  "#70=IFCPROPERTYSET('0psetp0000000000000000',$,'Pset_ProjectCommon',$,(#69));",
  "#71=IFCRELDEFINESBYPROPERTIES('0rdbpp0000000000000000',$,$,$,(#1),#70);",
  // Storey GrossHeight in property set (single storey so storeyElevations.size === 1)
  "#72=IFCPROPERTYSINGLEVALUE('GrossHeight',$,IFCLENGTHMEASURE(3.25),$);",
  "#73=IFCPROPERTYSET('0psets0000000000000000',$,'Pset_BuildingStoreyCommon',$,(#72));",
  "#74=IFCRELDEFINESBYPROPERTIES('0rdbps0000000000000000',$,$,$,(#30),#73);",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

const STEP_NESTED = STEP.replace('(#60));', [
  '(#60,#54,#58,#59));',
  "#53=IFCPROPERTYSINGLEVALUE('A',$,IFCLABEL('x'),$);",
  "#54=IFCCOMPLEXPROPERTY('C',$,'u',(#53));",
  "#58=IFCPROPERTYLISTVALUE('M',$,(IFCLENGTHMEASURE(3.),IFCREAL(2.)),$);",
  "#59=IFCPROPERTYTABLEVALUE('T',$,(IFCREAL(1.)),(IFCREAL(2.)),$,$,$,$);",
].join('\n'));

// No IfcRelDefinesByProperties: the ordinary occurrence map is empty.
const STEP_TYPE_ONLY = [
  STEP.slice(0, STEP.indexOf('#60=')),
  ...WALL_TYPE_RECORDS,
  "#56=IFCDOORTYPE('2Yv7qL0sH4bN9mK3jP1xR8',$,'DT',$,$,(#57),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,$,$);",
  "#57=IFCDOORLININGPROPERTIES('1Ce0tO3vL7gR2pN6mS4aU1',$,'Door Lining',$,100.,50.,$,$,$,$,$,$,$,$,$,$,$);",
  'ENDSEC;', 'END-ISO-10303-21;',
].join('\n');

const STEP_QTY_ONLY = STEP
  .replace("#72=IFCPROPERTYSINGLEVALUE('GrossHeight',$,IFCLENGTHMEASURE(3.25),$);", "#72=IFCQUANTITYLENGTH('GrossHeight',$,$,3.75,$);")
  .replace("#73=IFCPROPERTYSET('0psets0000000000000000',$,'Pset_BuildingStoreyCommon',$,(#72));", "#73=IFCELEMENTQUANTITY('0qtos00000000000000000',$,'Qto_BuildingStoreyBaseQuantities',$,$,(#72));");

async function parseStep(step: string): Promise<IfcDataStore> {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer, { disableWorkerScan: true });
  assert.equal(store.properties.count, 0, 'precondition: eager PropertyTable is empty on on-demand STEP parse');
  return store;
}

function answer<T>(result: AgentToolResult): T {
  assert.equal(result.isError, false, result.text);
  const value = (result.structured as { result: { native_json?: string } }).result;
  return (value?.native_json === undefined || Object.keys(value).length > 1 ? value : JSON.parse(value.native_json)) as T;
}

function* readStates(store: IfcDataStore, editNestedMember = false) {
  const model = { ...fixtureModel(MODEL_ID), ifcDataStore: store, maxExpressId: 80, loadedAt: 0, fileSize: store.source.length };
  const view = new MutablePropertyView(store.properties, MODEL_ID);
  configureMutationView(view, store);
  for (const stage of ['no view', 'empty view', 'unrelated edit', 'edited part'] as const) {
    if (stage === 'unrelated edit') view.setProperty(WALL_3_ID, 'Pset_Unrelated', 'Note', 'edited', PropertyValueType.Label);
    if (stage === 'edited part') {
      if (!editNestedMember) return;
      view.setPositionalAttribute(53, 2, { typed: { type: 'IfcLabel', value: 'y' } });
    }
    const active = stage === 'no view' ? null : view;
    useViewerStore.setState({
      ...fixtureModels(model), ifcDataStore: store, storeEditors: new Map(),
      mutationViews: active ? new Map([[MODEL_ID, active]]) : new Map(), mutationVersion: view.getMutationRevision(),
    });
    yield { model, stage, view: active };
  }
}

type ListedProperty = {
  name: string; value: unknown; members?: ListedProperty[];
  valueDataTypes?: string[]; dataTypeMixed?: true;
};
type ListedSet = { name: string; predefined?: true; properties: ListedProperty[] };

describe('#15360 Seam 1: viewer readers read on-demand STEP properties/quantities before first edit', () => {
  it('buildCommandPaletteJsonEntities exports shared on-demand occurrence properties without a mutation view (matching untouched view)', async () => {
    const store = await parseStep(STEP);
    const origGet = store.entityIndex.byId.get.bind(store.entityIndex.byId);
    let sharedPropReads = 0;
    store.entityIndex.byId.get = (id: number) => {
      if (id === 60) sharedPropReads++;
      return origGet(id);
    };
    const rowsWithoutView = buildCommandPaletteJsonEntities(store, null);

    // WALL_ID ([#61]), WALL_2_ID ([#61, #76]), WALL_3_ID ([#61, #79]) all share pset #61;
    // per-pset caching must decode property #60 inside #61 exactly once despite distinct second sets.
    assert.equal(sharedPropReads, 1);

    const view = new MutablePropertyView(store.properties, MODEL_ID);
    configureMutationView(view, store);
    const rowsWithView = buildCommandPaletteJsonEntities(store, view);

    for (const [id, expectedPsets] of [
      [WALL_ID, ['Pset_WallCommon']],
      [WALL_2_ID, ['Pset_WallCommon', 'Pset_WallExtra2']],
      [WALL_3_ID, ['Pset_WallCommon', 'Pset_WallExtra3']],
      [WALL_TYPE_ID, ['Pset_WallTypeOwn']],
    ] as const) {
      const a = rowsWithoutView.find((r) => r.expressId === id) as { properties: Array<{ name: string; properties: Array<{ name: string; value: unknown }> }> };
      const b = rowsWithView.find((r) => r.expressId === id) as { properties: Array<{ name: string; properties: Array<{ name: string; value: unknown }> }> };
      assert.deepEqual(a.properties.map((p) => p.name), [...expectedPsets]);
      if (id !== WALL_TYPE_ID) assert.equal(a.properties[0].properties.find((p) => p.name === 'FireRating')?.value, 'EI60');
      assert.deepEqual(
        a.properties.map((p) => [p.name, p.properties.map((x) => [x.name, x.value])]),
        b.properties.map((p) => [p.name, p.properties.map((x) => [x.name, x.value])]),
      );
    }
  });

  const wallType = [WALL_TYPE_ID, 'Pset_WallTypeOwn', 'ThermalTransmittance', 0.24] as const;
  for (const [label, step, cases] of [
    ['mixed', STEP_NESTED, [[WALL_ID, 'Pset_WallCommon', 'FireRating', 'EI60'], wallType]],
    ['types only', STEP_TYPE_ONLY, [[56, 'Door Lining', 'LiningDepth', 100], wallType]],
  ] as const) {
    it(`JSON export, viewer SDK and properties.inherited.read agree across view states (${label})`, async () => {
      const store = await parseStep(step);
      if (step === STEP_TYPE_ONLY) assert.equal(store.onDemandPropertyMap?.size ?? 0, 0);
      for (const { stage, view } of readStates(store, step === STEP_NESTED)) {
        const rows = buildCommandPaletteJsonEntities(store, view);
        const bim = createBimContext({ backend: new LocalBackend(useViewerStore) });
        const host = createMainViewerToolHost(useViewerStore, bim);
        for (const [id, setName, member, value] of cases) {
          if (id === WALL_TYPE_ID) {
            const sets = bim.properties({ modelId: MODEL_ID, expressId: id });
            assert.deepEqual(sets.map(set => set.name), [setName], stage);
            assert.equal(sets[0].properties.find(prop => prop.name === member)?.value, value, stage);
          }
          const exported = rows.find(row => row.expressId === id);
          assert.ok(exported);
          const data = answer<{ properties: ListedSet[]; inherited: { psets: ListedSet[] } | null }>(
            await dispatchMainViewerTool(host, 'viewer_operation_inspect', {
              model_id: MODEL_ID, operation_id: 'properties.inherited.read', input: { express_id: id },
            }, { canEdit: () => true }),
          );
          const read = (sets: ListedSet[]) => sets.map(set => [
            set.name, !!set.predefined, set.properties.find(p => p.name === member)?.value,
          ]);
          const expected = [[setName, id === 56, value]];
          assert.deepEqual({ json: read(exported.properties as ListedSet[]), agent: read(data.properties) },
            { json: expected, agent: expected }, `${stage}, #${id}`);
          if (id === WALL_ID) {
            assert.deepEqual(data.inherited?.psets.map(p => p.name), ['Pset_WallTypeOwn']);
            const complex = (sets: ListedSet[]) => {
              const property = sets[0].properties.find(p => p.name === 'C');
              return [property?.value, property?.members?.map(part => [part.name, part.value])];
            };
            const part = stage === 'edited part' ? 'y' : 'x';
            const nested = [`A: ${part}`, [['A', part]]];
            assert.deepEqual([complex(exported.properties as ListedSet[]), complex(data.properties)], [nested, nested], stage);
            for (const sets of [exported.properties as ListedSet[], data.properties]) {
              const list = sets[0].properties.find(p => p.name === 'M');
              const table = sets[0].properties.find(p => p.name === 'T');
              assert.deepEqual(list?.valueDataTypes, ['IFCLENGTHMEASURE', 'IFCREAL'], stage);
              assert.deepEqual(table?.valueDataTypes, ['IFCREAL', 'IFCREAL'], stage);
              assert.equal(table?.dataTypeMixed, true, stage);
            }
          }
        }
      }
    });
  }

  it('modelEgid reads EGID from IfcBuilding and decodes shared non-EGID building sets once', async () => {
    const store = await parseStep(STEP);
    assert.equal(modelEgid(store), '190012345');

    // Multiple buildings sharing a non-EGID property set must only decode it once (ASTRA 1 Must fix 3)
    const multiBuildingStep = [
      'ISO-10303-21;', 'HEADER;',
      "FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');",
      "FILE_NAME('multi-bldg.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));", 'ENDSEC;', 'DATA;',
      "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,$,$);",
      "#25=IFCBUILDING('0bldg10000000000000000',$,'B1',$,$,$,$,$,.ELEMENT.,$,$,$);",
      "#26=IFCBUILDING('0bldg20000000000000000',$,'B2',$,$,$,$,$,.ELEMENT.,$,$,$);",
      "#27=IFCBUILDING('0bldg30000000000000000',$,'B3',$,$,$,$,$,.ELEMENT.,$,$,$);",
      "#60=IFCPROPERTYSINGLEVALUE('NumberOfStoreys',$,IFCINTEGER(5),$);",
      "#61=IFCPROPERTYSET('0psetb0000000000000000',$,'Pset_BuildingCommon',$,(#60));",
      "#62=IFCRELDEFINESBYPROPERTIES('0rdbpb0000000000000000',$,$,$,(#25,#26,#27),#61);",
      'ENDSEC;', 'END-ISO-10303-21;',
    ].join('\n');
    const multiStore = await parseStep(multiBuildingStep);
    const origGet = multiStore.entityIndex.byId.get.bind(multiStore.entityIndex.byId);
    let sharedPropReads = 0;
    multiStore.entityIndex.byId.get = (id: number) => {
      if (id === 60) sharedPropReads++;
      return origGet(id);
    };
    assert.equal(modelEgid(multiStore), undefined);
    assert.equal(sharedPropReads, 1);

    // With a mutation view after an unrelated edit, unchanged buildings still reuse the shared source cache once
    const multiView = new MutablePropertyView(multiStore.properties, 'm-multi');
    configureMutationView(multiView, multiStore);
    multiView.setProperty(999, 'Pset_Unrelated', 'Tag', 'X', PropertyValueType.Label);
    sharedPropReads = 0;
    assert.equal(modelEgid(multiStore, multiView), undefined);
    assert.equal(sharedPropReads, 1);
    // An actual EGID override on one building still wins
    multiView.setProperty(26, 'Pset_BuildingCommon', 'EGID', '390011111', PropertyValueType.Label);
    assert.equal(modelEgid(multiStore, multiView), '390011111');
  });

  const renderHeight = (store: IfcDataStore, selectedModel?: FederatedModel | null, mutationVersion = 0) => {
    const model = selectedModel === undefined ? { ...fixtureModel('m-storey'), ifcDataStore: store } : selectedModel;
    if (selectedModel === undefined && model) {
      useViewerStore.setState({ ...fixtureModels(model), ifcDataStore: store, mutationViews: new Map() });
    }
    const Probe = () => {
      const { spatialInfo } = useEntitySpatialAndCoords({
        selectedEntity: { modelId: model?.id ?? 'legacy', expressId: WALL_ID }, selectedEntityId: WALL_ID,
        activeDataStore: store, model, ifcDataStore: store, geometryResult: null, models: useViewerStore.getState().models, mutationVersion,
      });
      return <output>{String(spatialInfo?.height ?? 'missing')}</output>;
    };
    const out = render(<Probe />).textContent;
    cleanup();
    return out;
  };

  it('keeps project metadata, EGID and storey height across view states', async () => {
    for (const [input, height] of [[STEP, '3.25'], [STEP_QTY_ONLY, '3.75']] as const) {
      const store = await parseStep(input);
      for (const { model, stage, view } of readStates(store)) {
        assert.equal(modelEgid(store, view), '190012345', stage);
        const root = render(<ModelMetadataPanel model={model} />);
        assert.match(root.textContent ?? '', /DesignPhase/, stage);
        cleanup();
        assert.equal(renderHeight(store, model, view?.getMutationRevision()), height, stage);
      }
    }
  });

  it('uses legacy single-model storey edits and respects deletion', async () => {
    const store = await parseStep(STEP);
    const view = new MutablePropertyView(store.properties, '__legacy__');
    configureMutationView(view, store);
    useViewerStore.setState({ models: new Map(), activeModelId: null, ifcDataStore: store, mutationViews: new Map([['__legacy__', view]]) });
    view.setProperty(30, 'Pset_BuildingStoreyCommon', 'GrossHeight', 4.5, PropertyValueType.Real);
    assert.equal(renderHeight(store, null, 1), '4.5');
    view.deleteProperty(30, 'Pset_BuildingStoreyCommon', 'GrossHeight');
    assert.equal(renderHeight(store, null, 2), 'missing');
  });

  it('does not apply the project unit to a height label with a unit suffix', async () => {
    const mm = STEP.replace('.LENGTHUNIT.,$,.METRE.', '.LENGTHUNIT.,.MILLI.,.METRE.');
    assert.equal(renderHeight(await parseStep(mm.replace('IFCLENGTHMEASURE(3.25)', "IFCLABEL('3.25 ft')"))), 'missing');
    assert.equal(renderHeight(await parseStep(mm.replace('IFCLENGTHMEASURE(3.25)', "IFCLABEL('3250')"))), '3.25');
  });

  it('does not display an area as a storey height with either explicit or project units (#15360)', async () => {
    const areaUnit = '#81=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);';
    const areaProp = STEP.replace('IFCLENGTHMEASURE(3.25)', 'IFCAREAMEASURE(3.25)');
    const areaQty = STEP_QTY_ONLY.replace('IFCQUANTITYLENGTH', 'IFCQUANTITYAREA');
    const explicit = (step: string) => step.replace('DATA;', `DATA;\n${areaUnit}`);
    const candidates = [
      areaProp, areaQty,
      explicit(areaProp.replace('IFCAREAMEASURE(3.25),$', 'IFCAREAMEASURE(3.25),#81')),
      explicit(areaQty.replace("'GrossHeight',$,$,3.75", "'GrossHeight',$,#81,3.75")),
      explicit(STEP.replace('IFCLENGTHMEASURE(3.25),$', 'IFCREAL(3.25),#81')),
    ];
    const heights = [];
    for (const input of candidates) heights.push(renderHeight(await parseStep(input)));
    assert.deepEqual(heights, candidates.map(() => 'missing'));
  });

  it('useEntitySpatialAndCoords reads and converts storey GrossHeight to metres (m, mm, own unit, unknown unit)', async () => {
    // Metre file: property 3.25 m and quantity 3.75 m
    assert.equal(renderHeight(await parseStep(STEP)), '3.25');
    assert.equal(renderHeight(await parseStep(STEP_QTY_ONLY)), '3.75');

    // Millimetre file: property 3000 mm -> 3 m, quantity 3000 mm -> 3 m (L5 Finding 1)
    const stepMmProp = STEP
      .replace('#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#8=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);')
      .replace("#72=IFCPROPERTYSINGLEVALUE('GrossHeight',$,IFCLENGTHMEASURE(3.25),$);", "#72=IFCPROPERTYSINGLEVALUE('GrossHeight',$,IFCLENGTHMEASURE(3000.),$);");
    const stepMmQty = STEP_QTY_ONLY
      .replace('#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#8=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);')
      .replace("#72=IFCQUANTITYLENGTH('GrossHeight',$,$,3.75,$);", "#72=IFCQUANTITYLENGTH('GrossHeight',$,$,3000.,$);");
    assert.equal(renderHeight(await parseStep(stepMmProp)), '3');
    assert.equal(renderHeight(await parseStep(stepMmQty)), '3');

    // Explicit own unit overrides project unit: mm property in metre file -> 3 m; m quantity in mm file -> 3 m
    const stepOwnMmInMetre = STEP
      .replace('#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#81=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);')
      .replace("#72=IFCPROPERTYSINGLEVALUE('GrossHeight',$,IFCLENGTHMEASURE(3.25),$);", "#72=IFCPROPERTYSINGLEVALUE('GrossHeight',$,IFCLENGTHMEASURE(3000.),#81);");
    const stepOwnMetreInMm = STEP_QTY_ONLY
      .replace('#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#8=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n#81=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);')
      .replace("#72=IFCQUANTITYLENGTH('GrossHeight',$,$,3.75,$);", "#72=IFCQUANTITYLENGTH('GrossHeight',$,#81,3.,$);");
    assert.equal(renderHeight(await parseStep(stepOwnMmInMetre)), '3');
    assert.equal(renderHeight(await parseStep(stepOwnMetreInMm)), '3');

    // Unknown project length unit refuses to display a guessed metre height
    const unknownUnitStore = await parseStep(stepMmProp);
    unknownUnitStore.lengthUnitUnknown = true;
    assert.equal(renderHeight(unknownUnitStore), 'missing');
  });

  it('session edits and deletions in MutablePropertyView win over the file without duplicating sets', async () => {
    const store = await parseStep(STEP);
    const view = new MutablePropertyView(store.properties, MODEL_ID);
    configureMutationView(view, store);

    // Edit WALL_ID FireRating, delete WALL_2_ID FireRating
    view.setProperty(WALL_ID, 'Pset_WallCommon', 'FireRating', 'EI120', PropertyValueType.Label);
    view.deleteProperty(WALL_2_ID, 'Pset_WallCommon', 'FireRating');
    // Edit Building EGID, then verify deletion hides file EGID
    view.setProperty(25, 'Pset_BuildingCommon', 'EGID', '290099999', PropertyValueType.Label);
    // Edit Project ProjectPhase
    view.setProperty(1, 'Pset_ProjectCommon', 'ProjectPhase', 'ConstructionPhase', PropertyValueType.Label);
    // Edit Storey GrossHeight
    view.setProperty(30, 'Pset_BuildingStoreyCommon', 'GrossHeight', 4.5, PropertyValueType.Real);

    // 1. JSON export: edited value wins, deleted property disappears, Pset_WallCommon listed once
    const rows = buildCommandPaletteJsonEntities(store, view);
    const wall1 = rows.find((r) => r.expressId === WALL_ID) as { properties: Array<{ name: string; properties: Array<{ name: string; value: unknown }> }> };
    const wall2 = rows.find((r) => r.expressId === WALL_2_ID) as { properties: Array<{ name: string; properties: Array<{ name: string; value: unknown }> }> };
    assert.deepEqual(wall1.properties.map((p) => p.name), ['Pset_WallCommon']);
    assert.deepEqual(wall1.properties[0].properties.map((p) => [p.name, p.value]), [['FireRating', 'EI120']]);
    assert.equal(wall2.properties.find((p) => p.name === 'Pset_WallCommon'), undefined);
    assert.deepEqual(wall2.properties.map((p) => p.name), ['Pset_WallExtra2']);

    // 2. Agent properties.inherited.read: edited value wins, deleted disappears, listed once
    const model = { ...fixtureModel(MODEL_ID), ifcDataStore: store, maxExpressId: 74 } as unknown as FederatedModel;
    useViewerStore.setState({ ...fixtureModels(model), ifcDataStore: store, mutationViews: new Map([[MODEL_ID, view]]), storeEditors: new Map(), mutationVersion: 1 });
    const host = createMainViewerToolHost(useViewerStore, createBimContext({ backend: new LocalBackend(useViewerStore) }));
    const r1 = answer<{ properties: Array<{ name: string; properties: Array<{ name: string; value: unknown }> }> }>(
      await dispatchMainViewerTool(host, 'viewer_operation_inspect', { model_id: MODEL_ID, operation_id: 'properties.inherited.read', input: { express_id: WALL_ID } }, { canEdit: () => true }),
    );
    assert.deepEqual(r1.properties.map((p) => p.name), ['Pset_WallCommon']);
    assert.deepEqual(r1.properties[0].properties.map((p) => [p.name, p.value]), [['FireRating', 'EI120']]);
    const r2 = answer<{ properties: Array<{ name: string; properties: Array<{ name: string; value: unknown }> }> }>(
      await dispatchMainViewerTool(host, 'viewer_operation_inspect', { model_id: MODEL_ID, operation_id: 'properties.inherited.read', input: { express_id: WALL_2_ID } }, { canEdit: () => true }),
    );
    assert.equal(r2.properties.find((p) => p.name === 'Pset_WallCommon'), undefined);
    assert.deepEqual(r2.properties.map((p) => p.name), ['Pset_WallExtra2']);

    // 3. modelEgid: edited EGID wins; deleting EGID hides the file value
    assert.equal(modelEgid(store, view), '290099999');
    view.deleteProperty(25, 'Pset_BuildingCommon', 'EGID');
    assert.equal(modelEgid(store, view), undefined);

    // 4. ModelMetadataPanel: edited project property wins and appears once; deleting hides file value
    const metaModel = { ...fixtureModel(MODEL_ID), ifcDataStore: store, fileSize: 1024, loadedAt: 0 } as unknown as FederatedModel;
    let metaRoot = render(<ModelMetadataPanel model={metaModel} />);
    const textEdited = metaRoot.textContent ?? '';
    assert.match(textEdited, /ConstructionPhase/);
    assert.doesNotMatch(textEdited, /DesignPhase/);
    assert.equal(textEdited.split('Pset_ProjectCommon').length - 1, 1);
    cleanup();
    view.deleteProperty(1, 'Pset_ProjectCommon', 'ProjectPhase');
    useViewerStore.setState({ mutationVersion: 2 });
    metaRoot = render(<ModelMetadataPanel model={metaModel} />);
    assert.doesNotMatch(metaRoot.textContent ?? '', /ConstructionPhase|DesignPhase/);
    cleanup();

    // 5. useEntitySpatialAndCoords: edited storey height wins; deleting hides file height (and same for quantities)
    assert.equal(renderHeight(store, model, 2), '4.5');
    view.deleteProperty(30, 'Pset_BuildingStoreyCommon', 'GrossHeight');
    assert.equal(renderHeight(store, model, 3), 'missing');

    const qStore = await parseStep(
      STEP_QTY_ONLY
        .replace('#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#82=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);\n#83=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.DEGREE_CELSIUS.);')
        .replace('#9=IFCUNITASSIGNMENT((#8));', '#9=IFCUNITASSIGNMENT((#8,#82,#83));'),
    );
    const qView = new MutablePropertyView(qStore.properties, 'm-qedit');
    configureMutationView(qView, qStore);
    qView.setQuantity(30, 'Qto_BuildingStoreyBaseQuantities', 'GrossHeight', 5.25, QuantityType.Length);
    const qModel = { ...fixtureModel('m-qedit'), ifcDataStore: qStore } as unknown as FederatedModel;
    useViewerStore.setState({ ...fixtureModels(qModel), ifcDataStore: qStore, mutationViews: new Map([['m-qedit', qView]]), mutationVersion: 1 });
    assert.equal(renderHeight(qStore, qModel, 1), '5.25');
    // Authored quantity with explicit length symbol ('mm') scales to metres (ASTRA 1 R2)
    qView.setQuantity(30, 'Qto_BuildingStoreyBaseQuantities', 'GrossHeight', 3000, QuantityType.Length, 'mm');
    assert.equal(renderHeight(qStore, qModel, 2), '3');
    // File-defined non-length units (m², °C) and unknown symbols ('cubit') are refused, never scaled as metres (OPS R3)
    qView.setQuantity(30, 'Qto_BuildingStoreyBaseQuantities', 'GrossHeight', 10, QuantityType.Length, 'm²');
    assert.equal(renderHeight(qStore, qModel, 3), 'missing');
    qView.setQuantity(30, 'Qto_BuildingStoreyBaseQuantities', 'GrossHeight', 20, QuantityType.Length, '°C');
    assert.equal(renderHeight(qStore, qModel, 4), 'missing');
    qView.setQuantity(30, 'Qto_BuildingStoreyBaseQuantities', 'GrossHeight', 10, QuantityType.Length, 'cubit');
    assert.equal(renderHeight(qStore, qModel, 5), 'missing');
    qView.deleteQuantity(30, 'Qto_BuildingStoreyBaseQuantities', 'GrossHeight');
    assert.equal(renderHeight(qStore, qModel, 6), 'missing');
  });

  it('stores without on-demand reading stay unchanged (eager tabular fallback)', async () => {
    const base = await parseStep(STEP);
    const psetFor = (id: number) => base.getProperties(id);
    const qtoFor = (id: number) => base.getQuantities(id);
    const eagerStore = {
      ...base,
      source: new Uint8Array(0),
      onDemandPropertyMap: undefined,
      onDemandQuantityMap: undefined,
      getEntity: (id: number) => base.getEntity(id),
      getEntitiesByType: (type: string) => base.getEntitiesByType(type),
      getProperties: undefined,
      getQuantities: undefined,
      properties: { ...base.properties, count: 4, getForEntity: psetFor },
      quantities: { ...base.quantities, count: 0, getForEntity: qtoFor },
    } as unknown as IfcDataStore;

    const rows = buildCommandPaletteJsonEntities(eagerStore, null);
    const wall = rows.find((r) => r.expressId === WALL_ID) as { properties: Array<{ name: string; properties: Array<{ name: string; value: unknown }> }> };
    assert.deepEqual(wall.properties.map((p) => p.name), ['Pset_WallCommon']);
    assert.equal(modelEgid(eagerStore), '190012345');

    const model = { ...fixtureModel('m-eager'), ifcDataStore: eagerStore, fileSize: 1024, loadedAt: 0, maxExpressId: 74 } as unknown as FederatedModel;
    useViewerStore.setState({ ...fixtureModels(model), ifcDataStore: eagerStore, mutationViews: new Map(), storeEditors: new Map(), mutationVersion: 0 });
    const host = createMainViewerToolHost(useViewerStore, createBimContext({ backend: new LocalBackend(useViewerStore) }));
    const eagerAgent = answer<{ properties: Array<{ name: string; properties: Array<{ name: string; value: unknown }> }> }>(
      await dispatchMainViewerTool(host, 'viewer_operation_inspect', { model_id: 'm-eager', operation_id: 'properties.inherited.read', input: { express_id: WALL_ID } }, { canEdit: () => true }),
    );
    assert.deepEqual(eagerAgent.properties.map((p) => p.name), ['Pset_WallCommon']);
    const metaRoot = render(<ModelMetadataPanel model={model} />);
    assert.match(metaRoot.textContent ?? '', /DesignPhase/);
    cleanup();

    const Probe = () => {
      const { spatialInfo } = useEntitySpatialAndCoords({
        selectedEntity: { modelId: 'm-eager', expressId: WALL_ID }, selectedEntityId: WALL_ID,
        activeDataStore: eagerStore, model, ifcDataStore: eagerStore, geometryResult: null, models: useViewerStore.getState().models, mutationVersion: 0,
      });
      return <output>{String(spatialInfo?.height ?? 'missing')}</output>;
    };
    assert.equal(render(<Probe />).textContent, '3.25');
    cleanup();

    // Non-streaming stores without STEP bytes use the quantity table as the base across unrelated edits (#15312).
    const qBase = await parseStep(STEP_QTY_ONLY);
    const eagerQtyStore = {
      ...qBase,
      source: new Uint8Array(0),
      onDemandPropertyMap: undefined,
      onDemandQuantityMap: undefined,
      getEntity: (id: number) => qBase.getEntity(id),
      getEntitiesByType: (type: string) => qBase.getEntitiesByType(type),
      getProperties: undefined,
      getQuantities: undefined,
      properties: { ...qBase.properties, count: 0, getForEntity: () => [] },
      quantities: { ...qBase.quantities, count: 1, getForEntity: (id: number) => qBase.getQuantities(id) },
    } as unknown as IfcDataStore;
    const eagerQtyView = new MutablePropertyView(eagerQtyStore.properties, 'm-eager-qty');
    configureMutationView(eagerQtyView, eagerQtyStore);
    assert.equal(eagerQtyView.hasQuantityBase(), true);
    eagerQtyView.setProperty(WALL_ID, 'Pset_Unrelated', 'Note', 'edited', PropertyValueType.Label);
    const eagerQtyModel = { ...fixtureModel('m-eager-qty'), ifcDataStore: eagerQtyStore } as unknown as FederatedModel;
    useViewerStore.setState({ ...fixtureModels(eagerQtyModel), ifcDataStore: eagerQtyStore, mutationViews: new Map([['m-eager-qty', eagerQtyView]]), mutationVersion: 1 });
    const QtyProbe = () => {
      const { spatialInfo } = useEntitySpatialAndCoords({
        selectedEntity: { modelId: 'm-eager-qty', expressId: WALL_ID }, selectedEntityId: WALL_ID,
        activeDataStore: eagerQtyStore, model: eagerQtyModel, ifcDataStore: eagerQtyStore, geometryResult: null, models: useViewerStore.getState().models, mutationVersion: 1,
      });
      return <output>{String(spatialInfo?.height ?? 'missing')}</output>;
    };
    assert.equal(render(<QtyProbe />).textContent, '3.75');
  });
});
