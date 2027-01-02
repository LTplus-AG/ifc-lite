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
    // Only 1 of 2 walls carries area, so defaultBasis must honestly fall back to 'count'
    assert.equal(walls.defaultBasis, 'count');
    assert.equal(walls.quantities.area.value, 12.5);
    assert.equal(walls.quantities.area.measuredCount, 1);
    assert.equal(walls.quantities.area.missingCount, 1);
    assert.equal(walls.quantities.volume.value, null, 'missing volume must be null, never 0');
    assert.equal(walls.quantities.volume.missingCount, 2);

    // Every slab (1 of 1) carries area, so defaultBasis uses 'area'
    const slabs = groups.find(g => g.ifcClass === 'IfcSlab');
    assert.ok(slabs, 'IfcSlab group present');
    assert.equal(slabs.defaultBasis, 'area');
    assert.equal(slabs.quantities.area.measuredCount, 1);
    assert.equal(slabs.quantities.area.missingCount, 0);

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
    // Honest element coverage: 1 of 2 walls measured + 1 of 1 slab measured = 2 of 3 elements priced, 1 missing area
    assert.equal(preview.pricedRowCount, 2);
    assert.equal(preview.pricedElementCount, 3);
    assert.equal(preview.pricedMeasuredElementCount, 2);
    assert.equal(preview.pricedMissingElementCount, 1);
    assert.deepEqual(preview.missingByBasis, { area: 1 });
    assert.equal(preview.grandTotal, '9.25');
    assert.ok(exampleRateForClass('IfcWall', 'area') > 0);
  });

  it('respects explicit per-quantity units over project units and never fabricates SI for unresolved units', async () => {
    const mixedUnitsStep = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('mixed.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPROJECT('0proj00000000000000090',$,'MM Project',$,$,$,$,$,#2);",
      '#2=IFCUNITASSIGNMENT((#3));',
      '#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
      '#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
      "#5=IFCCONVERSIONBASEDUNIT(#6,.AREAUNIT.,'mystery',#999);",
      '#6=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);',
      "#20=IFCWALL('0wall00000000000000091',$,'Wall explicit m2',$,$,$,$,$,$);",
      "#21=IFCWALL('0wall00000000000000092',$,'Wall project mm2',$,$,$,$,$,$);",
      "#22=IFCWALL('0wall00000000000000093',$,'Wall bad unit',$,$,$,$,$,$);",
      // Wall #20 carries an EXPLICIT m² unit (15 m²) inside a mm project
      "#40=IFCQUANTITYAREA('NetSideArea',$,#4,15.0,$);",
      "#41=IFCELEMENTQUANTITY('0qto000000000000000091',$,'Qto_WallBaseQuantities',$,$,(#40));",
      "#42=IFCRELDEFINESBYPROPERTIES('0rdp000000000000000091',$,$,$,(#20),#41);",
      // Wall #21 omits explicit unit -> inherits mm² (5_000_000 mm² = 5 m²)
      "#43=IFCQUANTITYAREA('NetSideArea',$,$,5000000.0,$);",
      "#44=IFCELEMENTQUANTITY('0qto000000000000000092',$,'Qto_WallBaseQuantities',$,$,(#43));",
      "#45=IFCRELDEFINESBYPROPERTIES('0rdp000000000000000092',$,$,$,(#21),#44);",
      // Wall #22 has an unresolvable explicit unit -> must count as missing, never fabricate SI
      "#46=IFCQUANTITYAREA('NetSideArea',$,#5,999.0,$);",
      "#47=IFCELEMENTQUANTITY('0qto000000000000000093',$,'Qto_WallBaseQuantities',$,$,(#46));",
      "#48=IFCRELDEFINESBYPROPERTIES('0rdp000000000000000093',$,$,$,(#22),#47);",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');
    const store = await parseStep(mixedUnitsStep);
    const { groups } = collectCostElementGroups(store, null, 'class');
    const walls = groups.find(g => g.ifcClass === 'IfcWall')!;
    assert.equal(walls.quantities.area.value, 20, '15 m² (explicit) + 5 m² (derived mm²) = 20 m², ignoring unresolved unit');
    assert.equal(walls.quantities.area.measuredCount, 2);
    assert.equal(walls.quantities.area.missingCount, 1);
    assert.equal(walls.defaultBasis, 'count', 'partial coverage falls back to count');
  });

  it('does not double-count duplicate quantity sets on the same element and handles models without spatial structure', async () => {
    const noSpatialStep = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('nospatial.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPROJECT('0proj00000000000000095',$,'Flat',$,$,$,$,$,#2);",
      '#2=IFCUNITASSIGNMENT((#3,#4));',
      '#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);',
      '#4=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);',
      "#20=IFCWALL('0wall00000000000000095',$,'Standalone Wall',$,$,$,$,$,$);",
      "#40=IFCQUANTITYAREA('NetSideArea',$,$,18.0,$);",
      "#41=IFCQUANTITYAREA('GrossSideArea',$,$,20.0,$);",
      "#42=IFCELEMENTQUANTITY('0qto000000000000000095',$,'Qto_WallBaseQuantities',$,$,(#40,#41));",
      "#43=IFCRELDEFINESBYPROPERTIES('0rdp000000000000000095',$,$,$,(#20),#42);",
      "#44=IFCRELDEFINESBYPROPERTIES('0rdp000000000000000096',$,$,$,(#20),#42);",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');
    const store = await parseStep(noSpatialStep);
    const { groups, hasStoreys } = collectCostElementGroups(store, null, 'class');
    assert.equal(hasStoreys, false);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].quantities.area.value, 18, 'duplicate qset links and Gross+Net must pick NetSideArea once, never double-count');
    assert.equal(groups[0].defaultBasis, 'area');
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
    // AC20-FZK-Haus has 4 IfcBeam elements where only 1 has Length -> must default to 'count'
    const beams = groups.find(g => g.ifcClass === 'IfcBeam');
    if (beams && beams.quantities.length.missingCount > 0) {
      assert.equal(beams.defaultBasis, 'count', 'partially-measured IfcBeam group must default to count');
    }
  });

  it('preserves tiny positive SI volumes, supports high-precision rates and exponent input, and flags decomposed aggregate parents', async () => {
    const step = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_DESCRIPTION((''),'2;1');",
      "FILE_NAME('prec.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      "#1=IFCPROJECT('0proj00000000000000099',$,'MM Tiny',$,$,$,$,$,#2);",
      '#2=IFCUNITASSIGNMENT((#3));',
      '#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);',
      "#20=IFCROOF('0roof00000000000000099',$,'Roof Assembly',$,$,$,$,$,$);",
      "#21=IFCSLAB('0slab00000000000000099',$,'Roof Slab Part',$,$,$,$,$,$);",
      "#22=IFCFOOTING('0foot00000000000000099',$,'Tiny Footing',$,$,$,$,$,$);",
      "#25=IFCRELAGGREGATES('0agg000000000000000099',$,$,$,#20,(#21));",
      "#40=IFCQUANTITYVOLUME('NetVolume',$,$,40000.,$);", // 40,000 mm³ = 0.00004 m³
      "#41=IFCELEMENTQUANTITY('0qto000000000000000099',$,'Qto_FootingBaseQuantities',$,$,(#40));",
      "#42=IFCRELDEFINESBYPROPERTIES('0rdp000000000000000099',$,$,$,(#22),#41);",
      'ENDSEC;',
      'END-ISO-10303-21;',
    ].join('\n');
    const store = await parseStep(step);
    const { groups } = collectCostElementGroups(store, null, 'class');

    const footing = groups.find(g => g.ifcClass === 'IfcFooting')!;
    assert.equal(footing.quantities.volume.value, 0.00004, '40,000 mm³ must stay 0.00004 m³, never rounded to 0');

    const roof = groups.find(g => g.ifcClass === 'IfcRoof')!;
    const slab = groups.find(g => g.ifcClass === 'IfcSlab')!;
    assert.equal(roof.decomposedParentCount, 1, 'IfcRoof aggregating IfcSlab is flagged as decomposed parent');
    assert.equal(slab.decomposedParentCount, 0, 'child IfcSlab is not flagged as decomposed parent');

    // Preview handles 7-decimal rates and rejects 1e21 without throwing
    const preview = computeEstimatePreview(groups, {
      IfcFooting: { basis: 'volume', rateText: '100000' },
      IfcSlab: { basis: 'count', rateText: '0.1234567' },
      IfcRoof: { basis: 'count', rateText: '1e21' },
    });
    assert.equal(preview.rows.find(r => r.group.ifcClass === 'IfcFooting')!.total, '4');
    assert.equal(preview.rows.find(r => r.group.ifcClass === 'IfcSlab')!.total, '0.1234567');
    assert.equal(preview.rows.find(r => r.group.ifcClass === 'IfcRoof')!.rateInvalid, true);
    assert.equal(preview.rows.find(r => r.group.ifcClass === 'IfcRoof')!.priced, false);
  });
});
