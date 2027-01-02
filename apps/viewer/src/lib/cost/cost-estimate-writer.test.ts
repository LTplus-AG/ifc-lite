/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { StepExporter } from '@ifc-lite/export';
import { createCostBackend } from '@ifc-lite/sdk';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store/types';
import { buildCostCsvReport } from '@/lib/analysis/export-csv';
import {
  checkCostAuthoringEligibility,
  commitCostEstimate,
  inspectEditableCostRate,
  updateCostItemRate,
} from './cost-estimate-writer';

async function parseStep(step: string): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(step);
  return new IfcParser().parseColumnar(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    { disableWorkerScan: true },
  );
}

function makeStep(schema: 'IFC4' | 'IFC4X3' | 'IFC2X3'): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('test.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
    `FILE_SCHEMA(('${schema}'));`,
    'ENDSEC;',
    'DATA;',
    "#1=IFCPROJECT('0proj00000000000000010',$,'Project',$,$,$,$,$,#2);",
    '#2=IFCUNITASSIGNMENT((#3));',
    '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
    "#10=IFCWALL('0wall00000000000000010',$,'Wall 1',$,$,$,$,$,$);",
    "#11=IFCDOOR('0door00000000000000010',$,'Door 1',$,$,$,$,$,$);",
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');
}

function makeModel(id: string, dataStore: IfcDataStore, idOffset = 0): FederatedModel {
  return {
    id,
    name: id,
    fileName: `${id}.ifc`,
    fileSize: dataStore.source.byteLength,
    ifcDataStore: dataStore,
    geometryResult: null,
    visible: true,
    collapsed: false,
    schemaVersion: dataStore.schemaVersion,
    loadedAt: 0,
    idOffset,
    maxExpressId: 1000,
  } as unknown as FederatedModel;
}

const initialState = useViewerStore.getState();

afterEach(() => {
  useViewerStore.setState({ ...initialState, storeEditors: new Map(), mutationViews: new Map() }, true);
});

describe('cost-estimate-writer', () => {
  for (const schema of ['IFC4', 'IFC4X3'] as const) {
    it(`writes real ${schema} cost schedule, evaluates cleanly, supports 1-step undo/redo, CSV export, and STEP reopen`, async () => {
      const store = await parseStep(makeStep(schema));
      useViewerStore.setState({
        models: new Map([['m1', makeModel('m1', store)]]),
        activeModelId: 'm1',
        editEnabled: false, // Data edits do not require geometric edit mode
      });

      const elig = checkCostAuthoringEligibility(useViewerStore.getState(), 'm1');
      assert.equal(elig.eligible, true);

      const written = commitCostEstimate(useViewerStore, 'm1', {
        scheduleName: 'Cost estimate (example rates)',
        scheduleDescription: 'Illustrative example rates for exploring the Cost panel — not real market prices.',
        items: [
          {
            name: 'IfcWall',
            storeyKey: 'storey:1',
            storeyName: 'Ground Floor',
            basis: 'area',
            quantity: 25.5,
            rate: 180,
            currency: 'EUR',
            elementIds: [10],
          },
          {
            name: 'IfcDoor',
            storeyKey: 'storey:1',
            storeyName: 'Ground Floor',
            basis: 'count',
            quantity: 2,
            rate: 850,
            currency: 'EUR',
            elementIds: [11],
          },
        ],
      });

      const view = useViewerStore.getState().mutationViews.get('m1')!;
      const backend = createCostBackend(() => ({ modelId: 'm1', store, mutationView: view }));
      const graph = backend.data('m1');
      assert.equal(graph.HasCostData, true);
      assert.equal(graph.CostSchedules.length, 1);
      assert.equal(graph.CostSchedules[0].Name, 'Cost estimate (example rates)');
      assert.match(graph.CostSchedules[0].Description ?? '', /example rates/i);

      // Leaf evaluation: 25.5 * 180 = 4590 EUR; 2 * 850 = 1700 EUR; storey rollup = 6290 EUR.
      const wallItem = graph.CostItems.find(i => i.Name === 'IfcWall')!;
      const doorItem = graph.CostItems.find(i => i.Name === 'IfcDoor')!;
      const storeyItem = graph.CostItems.find(i => i.Name === 'Ground Floor')!;
      const wallEval = backend.evaluateItem(wallItem.ref);
      const doorEval = backend.evaluateItem(doorItem.ref);
      const storeyEval = backend.evaluateItem(storeyItem.ref);
      assert.equal(wallEval.Amount, '4590');
      assert.equal(wallEval.Currency, 'EUR');
      assert.equal(wallEval.Diagnostics.length, 0);
      assert.equal(doorEval.Amount, '1700');
      assert.equal(doorEval.Currency, 'EUR');
      assert.equal(storeyEval.Amount, '6290');
      assert.equal(storeyEval.Currency, 'EUR');

      // CSV export works over the live created graph.
      const csv = buildCostCsvReport([{ modelName: 'm1', graph }], backend.evaluateItem);
      assert.ok(csv);
      assert.match(csv.content, /IfcWall/);
      assert.match(csv.content, /4590/);
      assert.match(csv.content, /EUR/);

      // STEP export & reopen preserves schedule, items, currency, amounts, and 3D assignments.
      const exported = new StepExporter(store, view).export({ schema: store.schemaVersion, applyMutations: true });
      const reopened = await parseStep(new TextDecoder().decode(exported.content));
      const reopenedBackend = createCostBackend(() => ({ modelId: 'm1', store: reopened }));
      const reopenedGraph = reopenedBackend.data('m1');
      assert.equal(reopenedGraph.CostSchedules[0].Name, 'Cost estimate (example rates)');
      const reopenedWall = reopenedGraph.CostItems.find(i => i.Name === 'IfcWall')!;
      assert.equal(reopenedBackend.evaluateItem(reopenedWall.ref).Amount, '4590');
      assert.equal(reopenedBackend.evaluateItem(reopenedWall.ref).Currency, 'EUR');
      const reopenedStorey = reopenedGraph.CostItems.find(i => i.Name === 'Ground Floor')!;
      assert.equal(reopenedBackend.evaluateItem(reopenedStorey.ref).Amount, '6290');
      assert.ok(
        reopenedGraph.Relationships.some(r => r.Type === 'IfcRelAssignsToControl' && r.RelatingControl?.expressId === reopenedWall.ref.expressId && r.RelatedObjects?.some(o => o.expressId === 10)),
        'reopened IFC preserves assigned 3D wall',
      );

      // ONE undo step removes the entire created schedule & items; redo restores them.
      assert.equal(useViewerStore.getState().canUndo('m1'), true);
      useViewerStore.getState().undo('m1');
      const afterUndo = backend.data('m1');
      assert.equal(afterUndo.HasCostData, false);
      assert.equal(afterUndo.CostSchedules.length, 0);
      assert.equal(afterUndo.CostItems.length, 0);

      useViewerStore.getState().redo('m1');
      const afterRedo = backend.data('m1');
      assert.equal(afterRedo.HasCostData, true);
      assert.equal(afterRedo.CostSchedules.length, 1);
      assert.ok(written.scheduleExpressId > 0);
    });
  }

  it('refuses IFC2X3 with a plain reason and writes nothing', async () => {
    const store = await parseStep(makeStep('IFC2X3'));
    useViewerStore.setState({
      models: new Map([['legacy2x3', makeModel('legacy2x3', store)]]),
      activeModelId: 'legacy2x3',
    });

    const elig = checkCostAuthoringEligibility(useViewerStore.getState(), 'legacy2x3');
    assert.deepEqual(elig, { eligible: false, reason: { kind: 'ifc2x3' } });
    assert.throws(() => commitCostEstimate(useViewerStore, 'legacy2x3', {
      scheduleName: 'Blocked',
      items: [{ name: 'IfcWall', basis: 'count', quantity: 1, rate: 100, currency: 'EUR' }],
    }), /ifc2x3/);
    assert.equal(useViewerStore.getState().mutationViews.has('legacy2x3'), false);
  });

  it('keeps federated writes and undo isolated to the target model', async () => {
    const storeA = await parseStep(makeStep('IFC4'));
    const storeB = await parseStep(makeStep('IFC4'));
    useViewerStore.setState({
      models: new Map([
        ['modelA', makeModel('modelA', storeA, 0)],
        ['modelB', makeModel('modelB', storeB, 100_000)],
      ]),
      activeModelId: 'modelB',
    });

    commitCostEstimate(useViewerStore, 'modelB', {
      scheduleName: 'Model B estimate',
      items: [{ name: 'IfcWall', basis: 'count', quantity: 1, rate: 500, currency: 'CHF', elementIds: [10] }],
    });

    const backendA = createCostBackend(() => ({ modelId: 'modelA', store: storeA, mutationView: useViewerStore.getState().mutationViews.get('modelA') }));
    const backendB = createCostBackend(() => ({ modelId: 'modelB', store: storeB, mutationView: useViewerStore.getState().mutationViews.get('modelB') }));
    assert.equal(backendA.data('modelA').HasCostData, false);
    assert.equal(backendB.data('modelB').HasCostData, true);
    assert.equal(useViewerStore.getState().canUndo('modelA'), false);
    assert.equal(useViewerStore.getState().canUndo('modelB'), true);
  });

  it('edits a single item unit rate inline in 1 undo step and preserves currency and unit basis through export', async () => {
    const store = await parseStep(makeStep('IFC4'));
    useViewerStore.setState({
      models: new Map([['m1', makeModel('m1', store)]]),
      activeModelId: 'm1',
    });

    commitCostEstimate(useViewerStore, 'm1', {
      scheduleName: 'Editable estimate',
      items: [{ name: 'IfcWall', basis: 'area', quantity: 10, rate: 100, currency: 'USD', elementIds: [10] }],
    });

    const view = useViewerStore.getState().mutationViews.get('m1')!;
    const backend = createCostBackend(() => ({ modelId: 'm1', store, mutationView: view }));
    const wallItem = backend.data('m1').CostItems[0];
    const editable = inspectEditableCostRate(backend.data('m1'), wallItem.ref);
    assert.ok(editable);
    assert.equal(editable.rate, 100);
    assert.equal(editable.currency, 'USD');
    assert.equal(editable.unitBasisSymbol, 'm²');

    updateCostItemRate(useViewerStore, 'm1', wallItem.ref.expressId, 250);
    const updatedEval = backend.evaluateItem(wallItem.ref);
    assert.equal(updatedEval.Amount, '2500');
    assert.equal(updatedEval.Currency, 'USD');

    // Export and reopen keeps the updated rate.
    const exported = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    const reopened = await parseStep(new TextDecoder().decode(exported.content));
    const reopenedBackend = createCostBackend(() => ({ modelId: 'm1', store: reopened }));
    assert.equal(reopenedBackend.evaluateItem(reopenedBackend.data('m1').CostItems[0].ref).Amount, '2500');

    // 1 undo step restores the original 1000 USD total (rate 100), and redo restores 2500 USD.
    useViewerStore.getState().undo('m1');
    assert.equal(backend.evaluateItem(wallItem.ref).Amount, '1000');
    useViewerStore.getState().redo('m1');
    assert.equal(backend.evaluateItem(wallItem.ref).Amount, '2500');
  });

  it('keeps storey subtotals exact across create, rate edit, undo, redo, non-SI mm models, and partial descriptions through reopen', async () => {
    const mmStep = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('mm.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPROJECT('0proj00000000000000088',$,'MM Model',$,$,$,$,$,#2);",
      '#2=IFCUNITASSIGNMENT((#3));',
      '#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
      "#10=IFCBEAM('0beam00000000000000088',$,'Main Beam',$,$,$,$,$,$);",
      "#11=IFCDOOR('0door00000000000000088',$,'Entry Door',$,$,$,$,$,$);",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');
    const store = await parseStep(mmStep);
    useViewerStore.setState({
      models: new Map([['mm', makeModel('mm', store)]]),
      activeModelId: 'mm',
    });

    const partialDescription = 'Partial quantity: 1 of 4 elements priced (3 without a length)';
    commitCostEstimate(useViewerStore, 'mm', {
      scheduleName: 'MM Estimate',
      items: [
        {
          name: 'IfcBeam',
          description: partialDescription,
          storeyKey: 'storey:1',
          storeyName: 'Level 0',
          basis: 'length',
          quantity: 5,
          rate: 100,
          currency: 'EUR',
          elementIds: [10],
        },
        {
          name: 'IfcDoor',
          storeyKey: 'storey:1',
          storeyName: 'Level 0',
          basis: 'count',
          quantity: 2,
          rate: 300,
          currency: 'EUR',
          elementIds: [11],
        },
      ],
    });

    const view = useViewerStore.getState().mutationViews.get('mm')!;
    const backend = createCostBackend(() => ({ modelId: 'mm', store, mutationView: view }));
    const beamItem = backend.data('mm').CostItems.find(i => i.Name === 'IfcBeam')!;
    const storeyItem = backend.data('mm').CostItems.find(i => i.Name === 'Level 0')!;

    // 5 m * 100 = 500 EUR (not distorted by mm project unit!), + 2 * 300 = 600 EUR -> storey = 1100 EUR
    assert.equal(beamItem.Description, partialDescription);
    assert.equal(backend.evaluateItem(beamItem.ref).Amount, '500');
    assert.equal(backend.evaluateItem(storeyItem.ref).Amount, '1100');

    // Edit beam rate 100 -> 200: beam = 1000, storey = 1600
    updateCostItemRate(useViewerStore, 'mm', beamItem.ref.expressId, 200);
    assert.equal(backend.evaluateItem(beamItem.ref).Amount, '1000');
    assert.equal(backend.evaluateItem(storeyItem.ref).Amount, '1600');

    // Undo rate edit -> back to 500 and 1100
    useViewerStore.getState().undo('mm');
    assert.equal(backend.evaluateItem(beamItem.ref).Amount, '500');
    assert.equal(backend.evaluateItem(storeyItem.ref).Amount, '1100');

    // Redo rate edit -> back to 1000 and 1600
    useViewerStore.getState().redo('mm');
    assert.equal(backend.evaluateItem(beamItem.ref).Amount, '1000');
    assert.equal(backend.evaluateItem(storeyItem.ref).Amount, '1600');

    // Export and reopen keeps exact SI amounts and partial coverage description
    const exported = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    const reopened = await parseStep(new TextDecoder().decode(exported.content));
    const reopenedBackend = createCostBackend(() => ({ modelId: 'mm', store: reopened }));
    const reopenedBeam = reopenedBackend.data('mm').CostItems.find(i => i.Name === 'IfcBeam')!;
    const reopenedStorey = reopenedBackend.data('mm').CostItems.find(i => i.Name === 'Level 0')!;
    assert.equal(reopenedBeam.Description, partialDescription);
    assert.equal(reopenedBackend.evaluateItem(reopenedBeam.ref).Amount, '1000');
    assert.equal(reopenedBackend.evaluateItem(reopenedStorey.ref).Amount, '1600');
  });

  it('preserves Category, ApplicableDate, FixedUntilDate on rate edit, removes superseded monetary measure, and uses project unit for implicit rates', async () => {
    const categorizedStep = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('cat.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPROJECT('0proj00000000000000077',$,'Cat MM Project',$,$,$,$,$,#2);",
      '#2=IFCUNITASSIGNMENT((#3,#4));',
      '#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
      "#4=IFCMONETARYUNIT('EUR');",
      '#5=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      "#10=IFCQUANTITYLENGTH('Length',$,#5,2.,$);",
      "#11=IFCQUANTITYCOUNT('Count',$,$,1.,$);",
      "#20=IFCCOSTVALUE('MatRate',$,IFCMONETARYMEASURE(3.),$,'2026-01-01','2026-12-31','MATERIAL',$,$,$);",
      "#21=IFCCOSTVALUE('LabRate',$,IFCMONETARYMEASURE(15.),$,$,$,'LABOR',$,$,$);",
      "#22=IFCCOSTVALUE('LabRollup',$,$,$,$,$,'LABOR',$,$,$);",
      "#30=IFCCOSTITEM('0ci000000000000000001',$,'Mat Leaf',$,$,$,$,(#20),(#10));",
      "#31=IFCCOSTITEM('0ci000000000000000002',$,'Lab Leaf',$,$,$,$,(#21),(#11));",
      "#32=IFCCOSTITEM('0ci000000000000000003',$,'Labor Subtotal',$,$,$,$,(#22),$);",
      "#40=IFCRELNESTS('0rn000000000000000001',$,$,$,#32,(#30,#31));",
      "#50=IFCCOSTSCHEDULE('0cs000000000000000001',$,'Cat Schedule',$,$,$,.ESTIMATE.,$,$,$);",
      "#51=IFCRELASSIGNSTOCONTROL('0rc000000000000000001',$,$,$,(#32),$,#50);",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');
    const store = await parseStep(categorizedStep);
    useViewerStore.setState({
      models: new Map([['cat', makeModel('cat', store)]]),
      activeModelId: 'cat',
    });

    const initialBackend = createCostBackend(() => ({
      modelId: 'cat',
      store,
      mutationView: useViewerStore.getState().mutationViews.get('cat'),
    }));
    const initialGraph = initialBackend.data('cat');
    const matEditable = inspectEditableCostRate(initialGraph, { modelId: 'cat', expressId: 30 });
    assert.ok(matEditable, 'MATERIAL leaf is editable');
    // Implicit rate divides 2 m (= 2000 mm) by the PROJECT unit (mm), NOT the quantity unit (m)!
    assert.equal(matEditable.unitBasisSymbol, 'mm');
    assert.equal(initialBackend.evaluateItem({ modelId: 'cat', expressId: 30 }).Amount, '6000');
    assert.equal(initialBackend.evaluateItem({ modelId: 'cat', expressId: 32 }).Amount, '15');

    // Edit MATERIAL leaf from 3 -> 4: MATERIAL becomes 8000, LABOR subtotal MUST stay 15 (not 8015)!
    updateCostItemRate(useViewerStore, 'cat', 30, 4);
    assert.equal(initialBackend.evaluateItem({ modelId: 'cat', expressId: 30 }).Amount, '8000');
    assert.equal(initialBackend.evaluateItem({ modelId: 'cat', expressId: 32 }).Amount, '15');

    const updatedGraph = initialBackend.data('cat');
    const updatedMatItem = updatedGraph.CostItems.find(i => i.ref.expressId === 30)!;
    const updatedVal = updatedGraph.CostValues.find(v => v.ref.expressId === updatedMatItem.CostValues![0].expressId)!;
    assert.equal(updatedVal.Category, 'MATERIAL');
    assert.equal(updatedVal.ApplicableDate, '2026-01-01');
    assert.equal(updatedVal.FixedUntilDate, '2026-12-31');

    // Undo and redo preserve both amounts and Category/dates, and STEP reopen matches.
    useViewerStore.getState().undo('cat');
    assert.equal(initialBackend.evaluateItem({ modelId: 'cat', expressId: 30 }).Amount, '6000');
    assert.equal(initialBackend.evaluateItem({ modelId: 'cat', expressId: 32 }).Amount, '15');
    useViewerStore.getState().redo('cat');
    assert.equal(initialBackend.evaluateItem({ modelId: 'cat', expressId: 30 }).Amount, '8000');
    assert.equal(initialBackend.evaluateItem({ modelId: 'cat', expressId: 32 }).Amount, '15');

    const view = useViewerStore.getState().mutationViews.get('cat')!;
    const exported = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    const reopened = await parseStep(new TextDecoder().decode(exported.content));
    const reopenedBackend = createCostBackend(() => ({ modelId: 'cat', store: reopened }));
    assert.equal(reopenedBackend.evaluateItem({ modelId: 'cat', expressId: 30 }).Amount, '8000');
    assert.equal(reopenedBackend.evaluateItem({ modelId: 'cat', expressId: 32 }).Amount, '15');
  });

  it('removes superseded IfcMeasureWithUnit after repeated rate edits and returns public modelId in legacy single-model sessions', async () => {
    const store = await parseStep(makeStep('IFC4'));
    useViewerStore.setState({
      models: new Map(),
      ifcDataStore: store,
      activeModelId: null,
    });

    const written = commitCostEstimate(useViewerStore, 'default', {
      scheduleName: 'Legacy estimate',
      items: [{ name: 'IfcWall', basis: 'area', quantity: 10, rate: 100, currency: 'EUR', elementIds: [10] }],
    });
    // Must return the public modelId ('default'), not internal '__legacy__'
    assert.equal(written.modelId, 'default');

    const view = useViewerStore.getState().mutationViews.get('__legacy__')!;
    const backend = createCostBackend(() => ({ modelId: 'default', store, mutationView: view }));
    const itemId = written.itemExpressIds[0];

    updateCostItemRate(useViewerStore, 'default', itemId, 125);
    updateCostItemRate(useViewerStore, 'default', itemId, 150);

    const exported = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true });
    const stepText = new TextDecoder().decode(exported.content);
    // Only the final monetary rate (150) should remain in exported STEP, not orphaned 100 or 125 measures.
    assert.match(stepText, /IFCMONETARYMEASURE\(150\.?\)/);
    assert.doesNotMatch(stepText, /IFCMONETARYMEASURE\(100\.?\)/);
    assert.doesNotMatch(stepText, /IFCMONETARYMEASURE\(125\.?\)/);

    // Full undo/redo across all edits restores 125 -> 100 and back to 150.
    useViewerStore.getState().undo('__legacy__');
    assert.equal(backend.evaluateItem({ modelId: 'default', expressId: itemId }).Amount, '1250');
    useViewerStore.getState().undo('__legacy__');
    assert.equal(backend.evaluateItem({ modelId: 'default', expressId: itemId }).Amount, '1000');
    useViewerStore.getState().redo('__legacy__');
    useViewerStore.getState().redo('__legacy__');
    assert.equal(backend.evaluateItem({ modelId: 'default', expressId: itemId }).Amount, '1500');
  });
});
