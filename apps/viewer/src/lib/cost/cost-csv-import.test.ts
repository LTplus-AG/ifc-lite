/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { createCostBackend } from '@ifc-lite/sdk';
import { useViewerStore } from '@/store';
import type { FederatedModel } from '@/store/types';
import { csvRowsToWriteItems, parseCostCsv } from './cost-csv-import';
import { commitCostEstimate } from './cost-estimate-writer';

async function parseStep(step: string): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(step);
  return new IfcParser().parseColumnar(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    { disableWorkerScan: true },
  );
}

const MODEL_IFC4 = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('csv.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0proj00000000000000020',$,'Project',$,$,$,$,$,#2);",
  '#2=IFCUNITASSIGNMENT((#3,#4));',
  '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
  "#10=IFCWALL('0wall00000000000000020',$,'Wall 1',$,$,$,$,$,$);",
  "#11=IFCDOOR('0door00000000000000020',$,'Door 1',$,$,$,$,$,$);",
  "#40=IFCQUANTITYAREA('NetSideArea',$,$,30.0,$);",
  "#41=IFCELEMENTQUANTITY('0qto000000000000000020',$,'Qto_WallBaseQuantities',$,$,(#40));",
  "#42=IFCRELDEFINESBYPROPERTIES('0rdp000000000000000020',$,$,$,(#10),#41);",
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

const initialState = useViewerStore.getState();

afterEach(() => {
  useViewerStore.setState(initialState, true);
});

describe('cost-csv-import', () => {
  it('parses CSV rows, resolves omitted quantities from the model, and reports exact line numbers for bad rows including fractional counts and unresolvable quantities', async () => {
    const store = await parseStep(MODEL_IFC4);
    const csv = [
      '\uFEFFName;IfcClass;Unit;Quantity;Rate;Currency',
      'Walls;IfcWall;m2;;150;EUR',
      'Doors;IfcDoor;m2;;200;EUR', // line 3: Door has no area -> error (never silently drops rate)
      ';;count;1;50;EUR', // line 4: missing name & class
      'Bad unit;IfcWall;kg;10;20;EUR', // line 5: unsupported unit
      'Bad rate;IfcWall;count;1;abc;EUR', // line 6: invalid rate
      'Bad currency;IfcWall;count;1;10;EURO', // line 7: invalid currency
      'Fractional count;;count;1.5;100;EUR', // line 8: fractional count rejected (no silent rounding)
      'Missing qty;;count;;123;CHF', // line 9: no quantity & no class -> error (never silently drops rate)
      'Mobilisation;;count;1;1200;', // line 10: uses default currency CHF
    ].join('\n');

    const result = parseCostCsv(csv, { defaultCurrency: 'CHF', store, view: null });
    assert.equal(result.fatalError, undefined);
    assert.equal(result.rows.length, 2);
    assert.equal(result.errors.length, 7);
    assert.deepEqual(
      result.errors.map(e => `${e.line}:${e.code}`),
      [
        '3:missing-model-quantity',
        '4:missing-name-and-class',
        '5:invalid-unit',
        '6:invalid-rate',
        '7:invalid-currency',
        '8:invalid-count',
        '9:missing-quantity',
      ],
    );

    const wallRow = result.rows[0];
    assert.equal(wallRow.quantity, 30);
    assert.equal(wallRow.quantitySource, 'model');
    assert.deepEqual(wallRow.elementIds, [10]);

    const mobRow = result.rows[1];
    assert.equal(mobRow.quantity, 1);
    assert.equal(mobRow.currency, 'CHF');

    // Commit into model and verify evaluated totals.
    useViewerStore.setState({
      models: new Map([['m1', {
        id: 'm1', name: 'm1', fileName: 'm1.ifc', fileSize: store.source.byteLength,
        ifcDataStore: store, geometryResult: null, visible: true, collapsed: false,
        schemaVersion: 'IFC4', loadedAt: 0, idOffset: 0, maxExpressId: 1000,
      } as unknown as FederatedModel]]),
      activeModelId: 'm1',
    });

    commitCostEstimate(useViewerStore, 'm1', {
      scheduleName: 'CSV import',
      items: csvRowsToWriteItems(result.rows),
    });

    const view = useViewerStore.getState().mutationViews.get('m1')!;
    const backend = createCostBackend(() => ({ modelId: 'm1', store, mutationView: view }));
    const graph = backend.data('m1');
    const wallItem = graph.CostItems.find(i => i.Name === 'Walls')!;
    const mobItem = graph.CostItems.find(i => i.Name === 'Mobilisation')!;

    assert.equal(backend.evaluateItem(wallItem.ref).Amount, '4500');
    assert.equal(backend.evaluateItem(wallItem.ref).Currency, 'EUR');
    assert.equal(backend.evaluateItem(mobItem.ref).Amount, '1200');
    assert.equal(backend.evaluateItem(mobItem.ref).Currency, 'CHF');
  });

  it('rejects ambiguous same-named storeys instead of silently choosing the last one', async () => {
    const dupStoreyStep = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('dup.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPROJECT('0proj00000000000000025',$,'Dup',$,$,$,$,$,#2);",
      '#2=IFCUNITASSIGNMENT((#3,#4));',
      '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
      "#10=IFCBUILDING('0bldg00000000000000025',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);",
      "#12=IFCBUILDINGSTOREY('0stry00000000000000025',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);",
      "#13=IFCBUILDINGSTOREY('0stry00000000000000026',$,'Ground',$,$,$,$,$,.ELEMENT.,0.);",
      "#14=IFCRELAGGREGATES('0agg000000000000000025',$,$,$,#1,(#10));",
      "#15=IFCRELAGGREGATES('0agg000000000000000026',$,$,$,#10,(#12,#13));",
      "#20=IFCWALL('0wall00000000000000025',$,'Wall A',$,$,$,$,$,$);",
      "#21=IFCWALL('0wall00000000000000026',$,'Wall B',$,$,$,$,$,$);",
      "#30=IFCRELCONTAINEDINSPATIALSTRUCTURE('0cnt000000000000000025',$,$,$,(#20),#12);",
      "#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('0cnt000000000000000026',$,$,$,(#21),#13);",
      "#40=IFCQUANTITYAREA('NetSideArea',$,$,10.0,$);",
      "#41=IFCELEMENTQUANTITY('0qto000000000000000025',$,'Qto_WallBaseQuantities',$,$,(#40));",
      "#42=IFCRELDEFINESBYPROPERTIES('0rdp000000000000000025',$,$,$,(#20),#41);",
      "#43=IFCQUANTITYAREA('NetSideArea',$,$,20.0,$);",
      "#44=IFCELEMENTQUANTITY('0qto000000000000000026',$,'Qto_WallBaseQuantities',$,$,(#43));",
      "#45=IFCRELDEFINESBYPROPERTIES('0rdp000000000000000026',$,$,$,(#21),#44);",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');
    const store = await parseStep(dupStoreyStep);
    const result = parseCostCsv('IfcClass,Unit,Storey,Rate\nIfcWall,m2,Ground,100\n', {
      defaultCurrency: 'EUR',
      store,
      view: null,
    });
    assert.equal(result.rows.length, 0);
    assert.deepEqual(result.errors, [{ line: 2, code: 'ambiguous-storey', value: 'Ground' }]);
  });

  it('reports fatal error when required columns are missing', () => {
    const result = parseCostCsv('Foo,Bar\n1,2\n', { defaultCurrency: 'EUR' });
    assert.equal(result.fatalError, 'missing-required-columns');
    assert.equal(result.rows.length, 0);
  });
});
