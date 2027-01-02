/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView, StoreEditor } from '@ifc-lite/mutations';
import {
  collectCostElementGroups,
  computeEstimatePreview,
  exampleRateForClass,
} from './cost-estimate-generator';

async function parseStep(step: string): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(step);
  return new IfcParser().parseColumnar(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    { disableWorkerScan: true },
  );
}

const MINI_BUILDING_IFC4 = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');",
  "FILE_NAME('mini.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0proj00000000000000001',$,'Project',$,$,$,$,$,#2);",
  '#2=IFCUNITASSIGNMENT((#3,#4,#5));',
  '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
  '#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
  '#5=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);',
  "#10=IFCBUILDING('0bldg00000000000000001',$,'House',$,$,$,$,$,.ELEMENT.,$,$,$);",
  "#11=IFCBUILDINGSTOREY('0stry00000000000000001',$,'Ground Floor',$,$,$,$,$,.ELEMENT.,0.);",
  "#12=IFCBUILDINGSTOREY('0stry00000000000000002',$,'Upper Floor',$,$,$,$,$,.ELEMENT.,3.);",
  "#13=IFCRELAGGREGATES('0agg000000000000000001',$,$,$,#1,(#10));",
  "#14=IFCRELAGGREGATES('0agg000000000000000002',$,$,$,#10,(#11,#12));",
  "#20=IFCWALL('0wall00000000000000001',$,'Wall A',$,$,$,$,$,$);",
  "#21=IFCWALL('0wall00000000000000002',$,'Wall B',$,$,$,$,$,$);",
  "#22=IFCDOOR('0door00000000000000001',$,'Front Door',$,$,$,$,$,$);",
  "#23=IFCSLAB('0slab00000000000000001',$,'Upper Slab',$,$,$,$,$,$);",
  "#30=IFCRELCONTAINEDINSPATIALSTRUCTURE('0cnt000000000000000001',$,$,$,(#20,#21,#22),#11);",
  "#31=IFCRELCONTAINEDINSPATIALSTRUCTURE('0cnt000000000000000002',$,$,$,(#23),#12);",
  "#40=IFCQUANTITYAREA('NetSideArea',$,$,12.5,$);",
  "#41=IFCQUANTITYLENGTH('Length',$,$,5.0,$);",
  "#42=IFCELEMENTQUANTITY('0qto000000000000000001',$,'Qto_WallBaseQuantities',$,$,(#40,#41));",
  "#43=IFCRELDEFINESBYPROPERTIES('0rdp000000000000000001',$,$,$,(#20),#42);",
  "#44=IFCQUANTITYAREA('NetArea',$,$,40.0,$);",
  "#45=IFCELEMENTQUANTITY('0qto000000000000000002',$,'Qto_SlabBaseQuantities',$,$,(#44));",
  "#46=IFCRELDEFINESBYPROPERTIES('0rdp000000000000000002',$,$,$,(#23),#45);",
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

const MILLIMETRE_IFC4 = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION((''),'2;1');",
  "FILE_NAME('mm.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
  "FILE_SCHEMA(('IFC4'));",
  'ENDSEC;',
  'DATA;',
  "#1=IFCPROJECT('0proj00000000000000002',$,'MM Project',$,$,$,$,$,#2);",
  '#2=IFCUNITASSIGNMENT((#3));',
  '#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
  "#20=IFCBEAM('0beam00000000000000001',$,'Beam 1',$,$,$,$,$,$);",
  "#40=IFCQUANTITYLENGTH('Length',$,$,6000.,$);",
  "#41=IFCELEMENTQUANTITY('0qto000000000000000010',$,'Qto_BeamBaseQuantities',$,$,(#40));",
  "#42=IFCRELDEFINESBYPROPERTIES('0rdp000000000000000010',$,$,$,(#20),#41);",
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n');

describe('cost-estimate-generator', () => {
  it('groups by IFC class, reports partial coverage, and keeps missing quantities as null (never 0)', async () => {
    const store = await parseStep(MINI_BUILDING_IFC4);
    const { groups, hasStoreys, hasAnyPhysicalQuantity } = collectCostElementGroups(store, null, 'class');
    assert.equal(hasStoreys, true);
    assert.equal(hasAnyPhysicalQuantity, true);

    const walls = groups.find(g => g.ifcClass === 'IfcWall');
    assert.ok(walls, 'IfcWall group present');
    assert.equal(walls.elementCount, 2);
    assert.deepEqual(walls.elementIds, [20, 21]);
    assert.equal(walls.defaultBasis, 'area');
    assert.equal(walls.quantities.area.value, 12.5);
    assert.equal(walls.quantities.area.measuredCount, 1);
    assert.equal(walls.quantities.area.missingCount, 1);
    assert.equal(walls.quantities.volume.value, null, 'missing volume must be null, never 0');
    assert.equal(walls.quantities.volume.missingCount, 2);

    const doors = groups.find(g => g.ifcClass === 'IfcDoor');
    assert.ok(doors, 'IfcDoor group present');
    assert.equal(doors.defaultBasis, 'count');
    assert.equal(doors.quantities.count.value, 1);
    assert.equal(doors.quantities.area.value, null, 'door without area must report null, never 0');
  });

  it('groups per storey ordered by elevation and nests classes under their storey', async () => {
    const store = await parseStep(MINI_BUILDING_IFC4);
    const { groups } = collectCostElementGroups(store, null, 'storey-class');
    const summary = groups.map(g => `${g.storeyName}:${g.ifcClass}:${g.elementCount}`);
    assert.deepEqual(summary, [
      'Ground Floor:IfcWall:2',
      'Ground Floor:IfcDoor:1',
      'Upper Floor:IfcSlab:1',
    ]);
  });

  it('converts millimetre project length quantities to SI metres', async () => {
    const store = await parseStep(MILLIMETRE_IFC4);
    const { groups } = collectCostElementGroups(store, null, 'class');
    const beams = groups.find(g => g.ifcClass === 'IfcBeam');
    assert.ok(beams);
    assert.equal(beams.defaultBasis, 'length');
    assert.equal(beams.quantities.length.value, 6);
  });

  it('reflects session edits (added/deleted elements and edited quantities) in MutablePropertyView', async () => {
    const store = await parseStep(MINI_BUILDING_IFC4);
    const view = new MutablePropertyView(null, 'm');
    const editor = new StoreEditor(store, view);
    // Delete Wall B (#21) and add a new IfcWindow (#1000001).
    editor.removeEntity(21);
    editor.addEntity('IfcWindow', ['0win000000000000000001', null, 'New window', null, null, null, null, null, null]);

    const { groups } = collectCostElementGroups(store, view, 'class');
    const walls = groups.find(g => g.ifcClass === 'IfcWall');
    assert.equal(walls?.elementCount, 1);
    assert.deepEqual(walls?.elementIds, [20]);
    const windows = groups.find(g => g.ifcClass === 'IfcWindow');
    assert.equal(windows?.elementCount, 1);
  });

  it('computes exact decimal totals without float drift and skips rows with missing quantities', async () => {
    const store = await parseStep(MINI_BUILDING_IFC4);
    const { groups } = collectCostElementGroups(store, null, 'class');
    const preview = computeEstimatePreview(groups, {
      IfcWall: { basis: 'area', rateText: '0.1' },
      IfcSlab: { basis: 'area', rateText: '0.2' },
      IfcDoor: { basis: 'area', rateText: '100' }, // door has NO area -> must not be priced
    });
    const doorRow = preview.rows.find(r => r.group.ifcClass === 'IfcDoor')!;
    assert.equal(doorRow.quantity.value, null);
    assert.equal(doorRow.priced, false);
    assert.equal(doorRow.total, null);

    // 12.5 * 0.1 = 1.25; 40 * 0.2 = 8 -> exact grand total = 9.25
    assert.equal(preview.pricedRowCount, 2);
    assert.equal(preview.grandTotal, '9.25');
    assert.ok(exampleRateForClass('IfcWall', 'area') > 0);
  });

  it('extracts real quantities from the public AC20-FZK-Haus.ifc building fixture', async () => {
    const fixturePath = fileURLToPath(new URL('../../../public/_fixtures/AC20-FZK-Haus.ifc', import.meta.url));
    const bytes = readFileSync(fixturePath);
    const store = await new IfcParser().parseColumnar(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      { disableWorkerScan: true },
    );
    const { groups, hasStoreys, hasAnyPhysicalQuantity } = collectCostElementGroups(store, null, 'class');
    assert.equal(hasStoreys, true);
    assert.equal(hasAnyPhysicalQuantity, true);
    const walls = groups.find(g => g.ifcClass === 'IfcWallStandardCase' || g.ifcClass === 'IfcWall');
    assert.ok(walls && walls.elementCount > 0, 'AC20-FZK-Haus has wall elements');
    assert.ok(walls.quantities.area.value !== null && walls.quantities.area.value > 0, 'walls carry real area');
  });
});
