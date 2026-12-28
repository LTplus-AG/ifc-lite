/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** #14926: the viewer's own readers of a project unit that is declared but cannot be read. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { IfcParser, extractProjectUnits } from '@ifc-lite/parser';

import { executeList, type ListDefinition } from '@ifc-lite/lists';
import { IfcTypeEnum, QuantityType } from '@ifc-lite/data';
import { densitySiConverterFor, siConverterFor } from '@/components/viewer/tools/measure-modes/quantity-source';
import { hasSourceUnit } from '@/lib/charts/element-field-units';
import { resolveBinding } from '@/lib/document/bindings';
import { buildExportModel } from '@/lib/lists/export/model';
import { createProjectUnitListDataProvider } from '@/lib/lists/project-unit-quantities';
import { formatQuantityUnit } from './display';
import { zoneVolumeSiScale } from './zone-volume-scale';

/** `#91` metre, `#92` an area unit, `#93` a volume unit and `#94` a density unit that say no size, `#95` mm², `#96` a length unit that says no size. */
async function model(units: string) {
  const bytes = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('Proj0000000000000000001',$,'P',$,$,$,$,$,#90);
#90=IFCUNITASSIGNMENT((${units}));
#91=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#92=IFCCONTEXTDEPENDENTUNIT($,.AREAUNIT.,'patch');
#93=IFCCONTEXTDEPENDENTUNIT($,.VOLUMEUNIT.,'heap');
#94=IFCDERIVEDUNIT((),.MASSDENSITYUNIT.,$);
#95=IFCSIUNIT(*,.AREAUNIT.,.MILLI.,.SQUARE_METRE.);
#96=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'stick');
#10=IFCWALL('Wall000000000000000001A',$,'W1',$,$,$,$,$,$);
#11=IFCWALL('Wall000000000000000002A',$,'W2',$,$,$,$,$,$);
#20=IFCQUANTITYAREA('NetSideArea',$,$,12.,$);
#21=IFCELEMENTQUANTITY('Q000000000000000000A1',$,'Qto_WallBaseQuantities',$,$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('R000000000000000000A1',$,$,$,(#10),#21);
#30=IFCQUANTITYAREA('NetSideArea',$,#95,5000000.,$);
#31=IFCELEMENTQUANTITY('Q000000000000000000B1',$,'Qto_WallBaseQuantities',$,$,(#30));
#32=IFCRELDEFINESBYPROPERTIES('R000000000000000000B1',$,$,$,(#11),#31);
ENDSEC;
END-ISO-10303-21;
`);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  return { store, units: extractProjectUnits(store.source, store.entityIndex) };
}

describe('a list of areas in a unit that cannot be read (#14926)', () => {
  const definition = { id: 'l', name: 'n', createdAt: 0, updatedAt: 0, entityTypes: [IfcTypeEnum.IfcWall], conditions: [], groups: [],
    columns: [{ id: 'a', source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'NetSideArea' }],
  } as unknown as ListDefinition;
  const exported = async (assignment: string) => {
    const { store, units } = await model(assignment);
    const result = executeList(definition, createProjectUnitListDataProvider(store), 'm');
    return buildExportModel({ title: 'List', columns: result.columns, rows: result.rows, numericCols: [true], columnWidths: [120],
      generatedAt: 'now', modelUnits: new Map([['m', units]]), unitDisplayOverrides: {} });
  };

  it('names no unit, gives a number in a unit of its own as text, and says that numbers are left out', async () => {
    const list = await exported('#91,#92');
    assert.equal(list.columns[0].label, 'NetSideArea');
    assert.deepEqual(list.rows.map(([area]) => area), [12, '5000000 mm² ?']);
    assert.ok(list.warningKeys?.includes('lists.resultChrome.unknownUnits'));
  });

  it('does the same when the file leaves the area unit out and its length unit cannot be read', async () => {
    const list = await exported('#96');
    assert.equal(list.columns[0].label, 'NetSideArea');
    assert.deepEqual(list.rows.map(([area]) => area), [12, '5000000 mm² ?']);
    const { units } = await model('#96');
    assert.equal(formatQuantityUnit(QuantityType.Area, units), null);
    assert.ok(Number.isNaN(siConverterFor(units)({ name: 'NetSideArea', value: 12, type: QuantityType.Area })));
  });

  it('keeps an area that follows the length unit when the file leaves the area unit out', async () => {
    const list = await exported('#91');
    assert.equal(typeof list.rows[0][0], 'number');
    assert.ok(!list.warningKeys?.includes('lists.resultChrome.unknownUnits'));
  });

  it('reports a document field that would need the unit', async () => {
    const { store } = await model('#91,#92');
    const field = resolveBinding('Element[Wall000000000000000002A].Qto_WallBaseQuantities.NetSideArea',
      { models: [{ id: 'm', name: 'm.ifc', store }], activeModelId: 'm', today: new Date(2026, 10, 26) });
    assert.equal(field.ok, false);
  });
});

describe('charts, zones and densities with a unit that cannot be read (#14926)', () => {
  it('have no source unit for a chart, and derive one only where the file leaves it out', async () => {
    assert.equal(hasSourceUnit((await model('#91,#92')).units, 'AREAUNIT'), false);
    assert.equal(hasSourceUnit((await model('#91')).units, 'AREAUNIT'), true);
  });

  it('keep a zone volume in cubic metres instead of the cube of the length unit', async () => {
    assert.equal(zoneVolumeSiScale((await model('#91,#93')).units), 1);
    assert.ok(Math.abs(zoneVolumeSiScale((await model('#91')).units) - 1e-9) < 1e-15);
  });

  it('do not take a density for kilograms per cubic metre', async () => {
    assert.ok(Number.isNaN(densitySiConverterFor((await model('#91,#94')).units)(2400)));
    assert.equal(densitySiConverterFor((await model('#91')).units)(2400), 2400);
  });
});
