/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The shipped script templates are example code a user runs to learn `bim.*`,
 * so their NUMBERS have to be right. Two were not (#5539):
 *
 *  - `quantity-takeoff` listed both `IfcWall` and `IfcWallStandardCase` and
 *    queried each, but `byType` already expands to subtypes, so every standard
 *    wall was counted twice and reported as two classes. Its summary then
 *    summed every quantity whose NAME contained "volume" -- GrossVolume,
 *    NetVolume and each exporter's localised duplicates -- overstating a real
 *    model's wall volume ~3x (196 m3 against a GrossVolume of 64.75).
 *  - `space-validation` looked for `LongName` in property sets. It is an
 *    EXPRESS attribute of IfcSpace, so it was never found: every room of every
 *    model was flagged "Missing LongName" and the schedule named rooms by number.
 *
 * These RUN the shipped template in the real QuickJS sandbox against a model
 * built for the purpose, rather than reading the template text: the defects
 * were in what the scripts computed, which only a run can see.
 *
 * The model is generated with `@ifc-lite/create` so it carries exactly the
 * shapes that triggered each defect -- an IfcWallStandardCase, a wall with a
 * standard GrossVolume plus a localised duplicate, and a space whose LongName
 * is set -- and needs no `pnpm fixtures`.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { QuantityType } from '@ifc-lite/data';
import { IfcCreator } from '@ifc-lite/create';
import { IfcParser } from '@ifc-lite/parser';
import { createBimContext } from '@ifc-lite/sdk';
import { createSandbox } from '@ifc-lite/sandbox';
import { HeadlessLikeBackend } from '@ifc-lite/mcp';
import { SCRIPT_TEMPLATES } from './templates.js';

/** GrossVolume of the one wall, and a localised duplicate the old sum added in. */
const WALL_GROSS_VOLUME = 5;
// Distinct from GrossVolume, so picking the wrong quantity (7) and summing both
// (12) each fail differently from the right answer.
const WALL_LOCALISED_VOLUME = 7;
/** The wall's standard side area; its footprint GrossArea (1) must not win or be added. */
const WALL_GROSS_SIDE_AREA = 15;
/** The space's standard NetVolume, and a localised duplicate stored ahead of it. */
const SPACE_NET_VOLUME = 30;
const SPACE_LOCALISED_VOLUME = 99;

function buildModel(): ArrayBuffer {
  const creator = new IfcCreator({ Name: 'Template behaviour' });
  const storey = creator.addIfcBuildingStorey({ Name: 'Ground Floor', Elevation: 0 });
  const wall = creator.addIfcWall(storey, {
    Start: [0, 0, 0], End: [5, 0, 0], Height: 3, Thickness: 0.2, Name: 'W1',
  });
  creator.addIfcElementQuantity(wall, {
    Name: 'Qto_WallBaseQuantities',
    Quantities: [
      { Name: 'GrossVolume', Value: WALL_GROSS_VOLUME, Kind: 'IfcQuantityVolume' },
      // Lower-priority siblings with distinct values: preferring or adding
      // either one shows up in the reported figure.
      { Name: 'NetVolume', Value: 4, Kind: 'IfcQuantityVolume' },
      { Name: 'GrossSideArea', Value: WALL_GROSS_SIDE_AREA, Kind: 'IfcQuantityArea' },
      { Name: 'GrossArea', Value: 1, Kind: 'IfcQuantityArea' },
    ],
  });
  // The exporter-specific duplicate every real authoring tool adds.
  creator.addIfcElementQuantity(wall, {
    Name: 'ArchiCADQuantities',
    Quantities: [{ Name: 'Brutto-Volumen der Wand', Value: WALL_LOCALISED_VOLUME, Kind: 'IfcQuantityVolume' }],
  });
  const space = creator.addIfcSpace(storey, {
    Position: [0, 0, 0], Width: 4, Depth: 4, Height: 2.5, Name: '1', LongName: 'Kitchen',
  });
  // Localised duplicate FIRST, so "first name containing volume" reads it.
  creator.addIfcElementQuantity(space, {
    Name: 'ArchiCADQuantities',
    Quantities: [{ Name: 'Netto-Volumen', Value: SPACE_LOCALISED_VOLUME, Kind: 'IfcQuantityVolume' }],
  });
  creator.addIfcElementQuantity(space, {
    Name: 'Qto_SpaceBaseQuantities',
    Quantities: [{ Name: 'NetVolume', Value: SPACE_NET_VOLUME, Kind: 'IfcQuantityVolume' }],
  });

  // `IfcWallStandardCase` shares IfcWall's attribute layout in IFC4, and it is
  // the class the double count needs: it is returned by BOTH queries.
  const content = creator.toIfc().content.replace(/=IFCWALL\(/g, '=IFCWALLSTANDARDCASE(');
  return new TextEncoder().encode(content).buffer as ArrayBuffer;
}

/** Run a shipped template; return everything it logged, one string per line. */
async function runTemplate(
  name: string,
  ifcBuffer: ArrayBuffer = buildModel(),
  mutate?: (backend: HeadlessLikeBackend) => void,
): Promise<string[]> {
  const template = SCRIPT_TEMPLATES.find((t) => t.name === name);
  assert.ok(template, `template "${name}" is not registered`);

  const store = await new IfcParser().parseColumnar(ifcBuffer);
  const backend = new HeadlessLikeBackend(store, 'model.ifc', 'm1');
  mutate?.(backend);
  const bim = createBimContext({ backend });
  const sandbox = await createSandbox(bim, {
    permissions: { query: true, export: true, viewer: true, mutate: true, model: true },
  });
  // Transpile here rather than inside the sandbox: its esbuild-wasm path is
  // browser-only, and its regex fallback is not what users run.
  const js = ts.transpileModule(template.code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  }).outputText;

  try {
    // Already transpiled above: skip the sandbox's own pass, whose esbuild-wasm
    // probe cannot resolve in Node and logs a spurious "Cannot find module".
    const result = await sandbox.eval(js, { typescript: false });
    return (result.logs ?? []).map((l) => (l.args ?? []).map(String).join(' '));
  } finally {
    sandbox.dispose();
  }
}

/**
 * Imperial IFC4 model for #15257: project units in ft / ft² / ft³, mixing
 * unitless (project-unit) quantities, explicit SI (m / m² / m³) quantities,
 * and a quantity whose own unit cannot be read (`IFCCONTEXTDEPENDENTUNIT`).
 */
function buildImperialMixedUnitsModel(unreadableProjectArea = false): ArrayBuffer {
  const areaUnitLine = unreadableProjectArea
    ? `#111=IFCCONTEXTDEPENDENTUNIT($,.AREAUNIT.,'patch');`
    : `#111=IFCCONVERSIONBASEDUNIT(#104,.AREAUNIT.,'ft\\X2\\00B2\\X0\\',#105);`;
  const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('imperial-mixed.ifc','2026-12-25T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjImperial000000001',$,'Imperial Project',$,$,$,$,(#2),#115);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCLOCALPLACEMENT($,#3);
#10=IFCBUILDINGSTOREY('0StoreyImp000000000001',$,'L1',$,$,#5,$,$,.ELEMENT.,0.);
#11=IFCRELAGGREGATES('0RelAggImp000000000001',$,$,$,#1,(#10));
#100=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#101=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#102=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#100);
#103=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#104=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#105=IFCMEASUREWITHUNIT(IFCAREAMEASURE(0.09290304),#103);
#106=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#107=IFCDIMENSIONALEXPONENTS(3,0,0,0,0,0,0);
#108=IFCMEASUREWITHUNIT(IFCVOLUMEMEASURE(0.028316846592),#106);
#109=IFCCONTEXTDEPENDENTUNIT($,.AREAUNIT.,'custom');
#110=IFCCONVERSIONBASEDUNIT(#101,.LENGTHUNIT.,'FOOT',#102);
${areaUnitLine}
#112=IFCCONVERSIONBASEDUNIT(#107,.VOLUMEUNIT.,'ft\\X2\\00B3\\X0\\',#108);
#115=IFCUNITASSIGNMENT((#110,#111,#112));
#20=IFCSPACE('0SpaceImp0000000000001',$,'101',$,'Office',#5,$,'Room A',.ELEMENT.,.INTERNAL.,$);
#21=IFCQUANTITYAREA('NetFloorArea',$,$,129.17,$);
#22=IFCQUANTITYVOLUME('NetVolume',$,$,1000.,$);
#23=IFCQUANTITYLENGTH('Height',$,$,10.,$);
#24=IFCELEMENTQUANTITY('0QtoSpace0000000000001',$,'Qto_SpaceBaseQuantities',$,$,(#21,#22,#23));
#25=IFCRELDEFINESBYPROPERTIES('0RelQSpace000000000001',$,$,$,(#20),#24);
#30=IFCSPACE('0SpaceImp0000000000002',$,'102',$,'Office',#5,$,'Room B',.ELEMENT.,.INTERNAL.,$);
#31=IFCQUANTITYAREA('NetFloorArea',$,#103,12.,$);
#32=IFCQUANTITYVOLUME('NetVolume',$,#106,10.,$);
#33=IFCQUANTITYLENGTH('Height',$,#100,3.048,$);
#34=IFCELEMENTQUANTITY('0QtoSpace0000000000002',$,'Qto_SpaceBaseQuantities',$,$,(#31,#32,#33));
#35=IFCRELDEFINESBYPROPERTIES('0RelQSpace000000000002',$,$,$,(#30),#34);
#40=IFCSPACE('0SpaceImp0000000000003',$,'103',$,'Storage',#5,$,'Room C',.ELEMENT.,.INTERNAL.,$);
#41=IFCQUANTITYAREA('NetFloorArea',$,#109,50.,$);
#42=IFCQUANTITYVOLUME('NetVolume',$,$,500.,$);
#44=IFCELEMENTQUANTITY('0QtoSpace0000000000003',$,'Qto_SpaceBaseQuantities',$,$,(#41,#42));
#45=IFCRELDEFINESBYPROPERTIES('0RelQSpace000000000003',$,$,$,(#40),#44);
#49=IFCRELAGGREGATES('0RelAggSp0000000000001',$,$,$,#10,(#20,#30,#40));
#50=IFCWALL('0WallImp00000000000001',$,'W1',$,$,#5,$,$,.SOLIDWALL.);
#51=IFCQUANTITYAREA('GrossSideArea',$,$,129.17,$);
#52=IFCQUANTITYVOLUME('GrossVolume',$,$,100.,$);
#54=IFCELEMENTQUANTITY('0QtoWall00000000000001',$,'Qto_WallBaseQuantities',$,$,(#51,#52));
#55=IFCRELDEFINESBYPROPERTIES('0RelQWall0000000000001',$,$,$,(#50),#54);
#60=IFCWALL('0WallImp00000000000002',$,'W2',$,$,#5,$,$,.SOLIDWALL.);
#61=IFCQUANTITYAREA('GrossSideArea',$,#103,12.,$);
#62=IFCQUANTITYVOLUME('GrossVolume',$,#106,10.,$);
#64=IFCELEMENTQUANTITY('0QtoWall00000000000002',$,'Qto_WallBaseQuantities',$,$,(#61,#62));
#65=IFCRELDEFINESBYPROPERTIES('0RelQWall0000000000002',$,$,$,(#60),#64);
#70=IFCWALL('0WallImp00000000000003',$,'W3',$,$,#5,$,$,.SOLIDWALL.);
#71=IFCQUANTITYAREA('GrossSideArea',$,#109,50.,$);
#74=IFCELEMENTQUANTITY('0QtoWall00000000000003',$,'Qto_WallBaseQuantities',$,$,(#71));
#75=IFCRELDEFINESBYPROPERTIES('0RelQWall0000000000003',$,$,$,(#70),#74);
#79=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RelCont00000000000001',$,$,$,(#50,#60,#70),#10);
ENDSEC;
END-ISO-10303-21;
`;
  return new TextEncoder().encode(ifc).buffer as ArrayBuffer;
}

/** The numeric cells of the summary-table row for `className`. */
function summaryRow(lines: string[], className: string): string[] {
  const row = lines.find((l) => l.startsWith(className + ' ') && l.includes('|'));
  assert.ok(row, `no summary row for ${className}:\n${lines.join('\n')}`);
  return row.split('|').map((c) => c.trim());
}

describe('quantity-takeoff', () => {
  it('counts a standard wall once, under its concrete class', async () => {
    const lines = await runTemplate('Quantity takeoff');
    const wallRows = lines.filter((l) => /^(IfcWall|IfcWallStandardCase) /.test(l) && l.includes('|'));
    assert.deepEqual(
      wallRows.map((r) => r.split('|')[0].trim()),
      ['IfcWallStandardCase'],
      'the wall was reported under more than one class',
    );
    assert.equal(summaryRow(lines, 'IfcWallStandardCase')[1], '1');
  });

  it("reports the wall's GrossVolume, not every volume-ish quantity summed", async () => {
    const lines = await runTemplate('Quantity takeoff');
    const volume = Number(summaryRow(lines, 'IfcWallStandardCase')[3]);
    assert.equal(volume, WALL_GROSS_VOLUME);
  });

  it("reports the wall's GrossSideArea, not its footprint area or a sum", async () => {
    const lines = await runTemplate('Quantity takeoff');
    const area = Number(summaryRow(lines, 'IfcWallStandardCase')[2]);
    assert.equal(area, WALL_GROSS_SIDE_AREA);
  });
});

describe('space-validation', () => {
  it("reads IfcSpace.LongName, which is an attribute, not a property", async () => {
    const lines = await runTemplate('Space & room validation');
    assert.ok(!lines.some((l) => l.includes('Missing LongName')), 'LongName was reported missing');
    assert.ok(lines.some((l) => l.includes('Kitchen')), 'the room name never reached the schedule');
  });

  it('reports the standard NetVolume, not the first volume-ish quantity', async () => {
    const lines = await runTemplate('Space & room validation');
    const row = lines.find((l) => l.includes('Kitchen') && l.includes('|'));
    assert.ok(row, 'no schedule row for the space');
    assert.equal(Number(row.split('|')[2].trim()), SPACE_NET_VOLUME);
  });

  it('names the project units in the room schedule headings (#15257)', async () => {
    const lines = await runTemplate('Space & room validation');
    const heading = lines.find((line) => line.startsWith('Name '));
    assert.deepEqual(
      heading?.split('|').map((cell) => cell.trim()),
      ['Name', 'Area (m²)', 'Volume (m³)', 'Height (m)', 'Status'],
    );
  });
});

describe('unit conversion across project and per-quantity units (#15257)', () => {
  it('space-validation converts mixed ft²/m² areas, ft³/m³ volumes and ft/m heights and omits unreadable units', async () => {
    const lines = await runTemplate('Space & room validation', buildImperialMixedUnitsModel());
    const heading = lines.find((line) => line.startsWith('Name '));
    assert.deepEqual(
      heading?.split('|').map((cell) => cell.trim()),
      ['Name', 'Area (ft²)', 'Volume (ft³)', 'Height (ft)', 'Status'],
    );

    const rowMatching = (needle: string): string[] => {
      const row = lines.find((l) => l.includes(needle) && l.includes('|'));
      assert.ok(row, `no row matching "${needle}":\n${lines.join('\n')}`);
      return row.split('|').map((c) => c.trim());
    };
    const roomA = rowMatching('101 Room A');
    const roomB = rowMatching('102 Room B');
    const roomC = rowMatching('103 Room C');
    const totals = rowMatching('TOTALS');

    // 12 m² = 129.1669... ft² -> both Room A and Room B report 129.2 ft²; Room C's unreadable 50 is omitted.
    assert.equal(roomA[1], '129.2');
    assert.equal(roomB[1], '129.2');
    assert.equal(roomC[1], '-');
    assert.equal(totals[1], '258.3');

    // 10 m³ = 353.1467... ft³ -> 1000 + 353.1 + 500 = 1853.1 ft³.
    assert.equal(roomA[2], '1000.0');
    assert.equal(roomB[2], '353.1');
    assert.equal(roomC[2], '500.0');
    assert.equal(totals[2], '1853.1');

    // 3.048 m = 10.00 ft.
    assert.equal(roomA[3], '10.00');
    assert.equal(roomB[3], '10.00');

    // Category sums use the converted values and omit unreadable units.
    assert.ok(lines.some((l) => l.includes('Office: 2 spaces, area 258.3 ft²')), lines.join('\n'));
    assert.ok(lines.some((l) => l.includes('Storage: 1 spaces, area 0.0 ft²')), lines.join('\n'));
    assert.ok(lines.some((l) => l.includes('Omitted 1 quantity value with an unreadable unit.')), lines.join('\n'));
  });

  it('quantity-takeoff converts mixed ft²/m² areas and ft³/m³ volumes, names the units and omits unreadable units', async () => {
    const lines = await runTemplate('Quantity takeoff', buildImperialMixedUnitsModel());
    const heading = lines.find((line) => line.startsWith('Class '));
    assert.deepEqual(
      heading?.split('|').map((cell) => cell.trim()),
      ['Class', 'Count', 'Area (ft²)', 'Volume (ft³)'],
    );

    const wall = summaryRow(lines, 'IfcWall');
    assert.equal(wall[1], '3');
    // 129.17 + (12 / 0.09290304) = 258.3369... -> 258.3 ft²; W3's unreadable 50 is omitted.
    assert.equal(wall[2], '258.3');
    // 100 + (10 / 0.028316846592) = 453.1467... -> 453.15 ft³.
    assert.equal(wall[3], '453.15');
    assert.ok(lines.some((l) => l.includes('Omitted 1 quantity value with an unreadable unit.')), lines.join('\n'));
  });

  it('omits project-unit areas and reports the count when the project area unit cannot be read', async () => {
    const buf = buildImperialMixedUnitsModel(true);
    const spaceLines = await runTemplate('Space & room validation', buf);
    const spaceHeading = spaceLines.find((line) => line.startsWith('Name '));
    assert.deepEqual(
      spaceHeading?.split('|').map((cell) => cell.trim()),
      ['Name', 'Area (m²)', 'Volume (ft³)', 'Height (ft)', 'Status'],
    );
    const totalsRow = spaceLines.find((l) => l.startsWith('TOTALS') && l.includes('|'));
    assert.ok(totalsRow, `no TOTALS row:\n${spaceLines.join('\n')}`);
    const totals = totalsRow.split('|').map((c) => c.trim());
    // Room A (unitless, unreadable project area) and Room C (unreadable own unit) are both omitted; Room B (12 m²) stays.
    assert.equal(totals[1], '12.0');
    assert.ok(spaceLines.some((l) => l.includes('Omitted 2 quantity values with an unreadable unit.')), spaceLines.join('\n'));

    const takeoffLines = await runTemplate('Quantity takeoff', buf);
    const wall = summaryRow(takeoffLines, 'IfcWall');
    assert.equal(wall[2], '12.0');
    assert.ok(takeoffLines.some((l) => l.includes('Omitted 2 quantity values with an unreadable unit.')), takeoffLines.join('\n'));
  });

  it('edited quantity with explicit m² unit in ft² project converts in both space-validation and quantity-takeoff (headless)', async () => {
    const buf = buildImperialMixedUnitsModel();
    const edit = (backend: HeadlessLikeBackend) => {
      const view = backend.getOrCreateMutationView();
      // Room A: project-unit 129.17 ft² -> edited to 12 m² (still 129.2 ft², not 12.0 ft²).
      view.setQuantity(20, 'Qto_SpaceBaseQuantities', 'NetFloorArea', 12, QuantityType.Area, 'm²');
      // Room B: explicit 10 m³ -> remove explicit unit so project ft³ applies (500 ft³).
      view.setQuantity(30, 'Qto_SpaceBaseQuantities', 'NetVolume', 500, QuantityType.Volume, null);
      // Wall W1: project-unit 129.17 ft² -> edited to 12 m² (129.2 ft²).
      view.setQuantity(50, 'Qto_WallBaseQuantities', 'GrossSideArea', 12, QuantityType.Area, 'm²');
      // Wall W2: explicit 10 m³ -> edited to unreadable unit name.
      view.setQuantity(60, 'Qto_WallBaseQuantities', 'GrossVolume', 25, QuantityType.Volume, 'bogus_vol_unit');
    };

    const spaceLines = await runTemplate('Space & room validation', buf, edit);
    const roomARow = spaceLines.find((l) => l.includes('101 Room A') && l.includes('|'));
    const roomBRow = spaceLines.find((l) => l.includes('102 Room B') && l.includes('|'));
    const totalsRow = spaceLines.find((l) => l.startsWith('TOTALS') && l.includes('|'));
    assert.ok(roomARow && roomBRow && totalsRow, spaceLines.join('\n'));
    assert.equal(roomARow.split('|')[1].trim(), '129.2');
    assert.equal(roomBRow.split('|')[2].trim(), '500.0');
    assert.equal(totalsRow.split('|')[1].trim(), '258.3');
    assert.equal(totalsRow.split('|')[2].trim(), '2000.0');

    const takeoffLines = await runTemplate('Quantity takeoff', buf, edit);
    const wall = summaryRow(takeoffLines, 'IfcWall');
    assert.equal(wall[2], '258.3');
    // W1 has 100 ft³, W2's volume became unreadable -> 100.00 ft³ and 2 unreadable values (W3 area + W2 volume).
    assert.equal(wall[3], '100.00');
    assert.ok(takeoffLines.some((l) => l.includes('Omitted 2 quantity values with an unreadable unit.')), takeoffLines.join('\n'));
  });

  it('checks quantity kind against expected dimension and keeps unlike kinds out of same-name sums', async () => {
    const ifc = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjKind0000000000001',$,'Kind Test',$,$,$,$,(#2),#115);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCLOCALPLACEMENT($,#3);
#10=IFCBUILDINGSTOREY('0StoreyKind00000000001',$,'L1',$,$,#5,$,$,.ELEMENT.,0.);
#11=IFCRELAGGREGATES('0RelAggKind00000000001',$,$,$,#1,(#10));
#100=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#101=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#102=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#100);
#103=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#104=IFCDIMENSIONALEXPONENTS(2,0,0,0,0,0,0);
#105=IFCMEASUREWITHUNIT(IFCAREAMEASURE(0.09290304),#103);
#106=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#110=IFCCONVERSIONBASEDUNIT(#101,.LENGTHUNIT.,'FOOT',#102);
#111=IFCCONVERSIONBASEDUNIT(#104,.AREAUNIT.,'ft\\X2\\00B2\\X0\\',#105);
#115=IFCUNITASSIGNMENT((#110,#111,#106));
#20=IFCSPACE('0SpaceKind000000000001',$,'101',$,'Office',#5,$,'Room A',.ELEMENT.,.INTERNAL.,$);
#21=IFCQUANTITYCOUNT('NetFloorArea',$,$,7.,$);
#22=IFCQUANTITYAREA('GrossFloorArea',$,#103,12.,$);
#24=IFCELEMENTQUANTITY('0QtoSpKind000000000001',$,'Qto_SpaceBaseQuantities',$,$,(#21,#22));
#25=IFCRELDEFINESBYPROPERTIES('0RelSpKind000000000001',$,$,$,(#20),#24);
#49=IFCRELAGGREGATES('0RelAggSpK000000000001',$,$,$,#10,(#20));
#50=IFCWALL('0WallKind0000000000001',$,'W1',$,$,#5,$,$,.SOLIDWALL.);
#51=IFCQUANTITYLENGTH('GrossArea',$,$,10.,$);
#54=IFCELEMENTQUANTITY('0QtoWlKind000000000001',$,'Qto_WallBaseQuantities',$,$,(#51));
#55=IFCRELDEFINESBYPROPERTIES('0RelWlKind000000000001',$,$,$,(#50),#54);
#60=IFCWALL('0WallKind0000000000002',$,'W2',$,$,#5,$,$,.SOLIDWALL.);
#61=IFCQUANTITYAREA('GrossArea',$,#103,12.,$);
#64=IFCELEMENTQUANTITY('0QtoWlKind000000000002',$,'Qto_WallBaseQuantities',$,$,(#61));
#65=IFCRELDEFINESBYPROPERTIES('0RelWlKind000000000002',$,$,$,(#60),#64);
#79=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RelCtKind000000000001',$,$,$,(#50,#60),#10);
ENDSEC;
END-ISO-10303-21;
`;
    const buf = new TextEncoder().encode(ifc).buffer as ArrayBuffer;

    // Count named NetFloorArea is ignored for the area slot; real GrossFloorArea (12 m² = 129.2 ft²) wins.
    const spaceLines = await runTemplate('Space & room validation', buf);
    const roomARow = spaceLines.find((l) => l.includes('101 Room A') && l.includes('|'));
    assert.ok(roomARow, spaceLines.join('\n'));
    assert.equal(roomARow.split('|')[1].trim(), '129.2');

    // Length named GrossArea (10 ft) stays out of the Area summary (only W2's 12 m² = 129.2 ft²)
    // and out of W2's ft² GrossArea detail bucket.
    const takeoffLines = await runTemplate('Quantity takeoff', buf);
    const wall = summaryRow(takeoffLines, 'IfcWall');
    assert.equal(wall[2], '129.2');
    assert.ok(takeoffLines.some((l) => l.includes('GrossArea: total=129.17 ft²')), takeoffLines.join('\n'));
    assert.ok(takeoffLines.some((l) => l.includes('GrossArea: total=10.00 ft ')), takeoffLines.join('\n'));
  });

  it('quantity-takeoff records an unreadable zero before skipping zeros and blocks fallback to lower-priority sibling', async () => {
    const ifc = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjZero0000000000001',$,'Zero Test',$,$,$,$,(#2),#10);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCLOCALPLACEMENT($,#3);
#10=IFCUNITASSIGNMENT((#11,#12,#13));
#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#13=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#14=IFCCONTEXTDEPENDENTUNIT($,.VOLUMEUNIT.,'barrel');
#20=IFCBUILDINGSTOREY('0StoreyZero00000000001',$,'L1',$,$,#5,$,$,.ELEMENT.,0.);
#21=IFCRELAGGREGATES('0RelAggZero00000000001',$,$,$,#1,(#20));
#50=IFCWALL('0WallZero0000000000001',$,'W1',$,$,#5,$,$,.SOLIDWALL.);
#51=IFCQUANTITYVOLUME('GrossVolume',$,#14,0.,$);
#52=IFCQUANTITYVOLUME('NetVolume',$,$,5.,$);
#54=IFCELEMENTQUANTITY('0QtoZero00000000000001',$,'Qto_WallBaseQuantities',$,$,(#51,#52));
#55=IFCRELDEFINESBYPROPERTIES('0RelZero00000000000001',$,$,$,(#50),#54);
#79=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RelCtZero000000000001',$,$,$,(#50),#20);
ENDSEC;
END-ISO-10303-21;
`;
    const buf = new TextEncoder().encode(ifc).buffer as ArrayBuffer;
    const lines = await runTemplate('Quantity takeoff', buf);
    const wall = summaryRow(lines, 'IfcWall');
    assert.equal(wall[3], '-');
    assert.ok(lines.some((l) => l.includes('Omitted 1 quantity value with an unreadable unit.')), lines.join('\n'));
  });

  it('quantity-takeoff separates Count, Weight and differing weight units on their own rows and omits unreadable weights', async () => {
    const ifc = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjUnsup000000000001',$,'Kind Separation Test',$,$,$,$,(#2),#10);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCLOCALPLACEMENT($,#3);
#10=IFCUNITASSIGNMENT((#11,#12,#13));
#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#13=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#14=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);
#15=IFCDIMENSIONALEXPONENTS(0,1,0,0,0,0,0);
#16=IFCMEASUREWITHUNIT(IFCMASSMEASURE(0.45359237),#14);
#17=IFCCONVERSIONBASEDUNIT(#15,.MASSUNIT.,'POUND',#16);
#18=IFCCONTEXTDEPENDENTUNIT($,.MASSUNIT.,'stone');
#20=IFCBUILDINGSTOREY('0StoreyUnsup0000000001',$,'L1',$,$,#5,$,$,.ELEMENT.,0.);
#21=IFCRELAGGREGATES('0RelAggUnsup0000000001',$,$,$,#1,(#20));
#50=IFCWALL('0WallUnsup000000000001',$,'W1',$,$,#5,$,$,.SOLIDWALL.);
#51=IFCQUANTITYCOUNT('GrossArea',$,$,2.,$);
#52=IFCQUANTITYAREA('GrossSideArea',$,$,15.,$);
#53=IFCELEMENTQUANTITY('0QtoUnsupA000000000001',$,'Qto_SetA',$,$,(#51,#52));
#54=IFCRELDEFINESBYPROPERTIES('0RelUnsupA000000000001',$,$,$,(#50),#53);
#55=IFCQUANTITYWEIGHT('GrossArea',$,#14,10.,$);
#56=IFCELEMENTQUANTITY('0QtoUnsupB000000000001',$,'Qto_SetB',$,$,(#55));
#57=IFCRELDEFINESBYPROPERTIES('0RelUnsupB000000000001',$,$,$,(#50),#56);
#58=IFCQUANTITYWEIGHT('GrossArea',$,#17,5.,$);
#59=IFCELEMENTQUANTITY('0QtoUnsupC000000000001',$,'Qto_SetC',$,$,(#58));
#60=IFCRELDEFINESBYPROPERTIES('0RelUnsupC000000000001',$,$,$,(#50),#59);
#61=IFCQUANTITYWEIGHT('GrossArea',$,#18,0.,$);
#62=IFCQUANTITYWEIGHT('GrossArea',$,#18,7.,$);
#63=IFCELEMENTQUANTITY('0QtoUnsupD000000000001',$,'Qto_SetD',$,$,(#61,#62));
#64=IFCRELDEFINESBYPROPERTIES('0RelUnsupD000000000001',$,$,$,(#50),#63);
#79=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RelCtUnsup00000000001',$,$,$,(#50),#20);
ENDSEC;
END-ISO-10303-21;
`;
    const buf = new TextEncoder().encode(ifc).buffer as ArrayBuffer;
    const lines = await runTemplate('Quantity takeoff', buf);
    const wall = summaryRow(lines, 'IfcWall');
    // Only the real Area enters the summary; Count and Weight stay out of Area.
    assert.equal(wall[2], '15.0');
    assert.ok(lines.some((l) => l.includes('GrossSideArea: total=15.00 m²')), lines.join('\n'));
    // Count and Weight stay on separate rows, and differing weight units (kg vs lb) never add up.
    const grossAreaLines = lines.filter((l) => l.includes('GrossArea'));
    assert.equal(grossAreaLines.length, 3, lines.join('\n'));
    assert.ok(grossAreaLines.some((l) => l.includes('GrossArea (count): total=2.00 ')), lines.join('\n'));
    assert.ok(grossAreaLines.some((l) => l.includes('GrossArea (weight): total=10.00 kg')), lines.join('\n'));
    assert.ok(grossAreaLines.some((l) => l.includes('GrossArea (weight): total=5.00 lb')), lines.join('\n'));
    // Both unreadable weights (including the unreadable 0) are omitted and counted.
    assert.ok(lines.some((l) => l.includes('Omitted 2 quantity values with an unreadable unit.')), lines.join('\n'));
  });
});

describe('the module-boundary line users see is stripped', () => {
  // `stripModuleLine`'s regex anchored `^` without the `m` flag, and every
  // template opens with the three-line MPL header -- so it never matched, and
  // `export {} // module boundary (stripped by transpiler)` sat on line five of
  // every template the user opened.
  it('no shipped template still carries its `export {}` line', () => {
    const leaking = SCRIPT_TEMPLATES.filter((t) => /^export \{\}/m.test(t.code)).map((t) => t.name);
    assert.deepEqual(leaking, []);
  });
});
