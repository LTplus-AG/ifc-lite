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
import { parseIfcx } from '@ifc-lite/ifcx';
import { buildIfcxDataStore, IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { createBimContext, type BimBackend } from '@ifc-lite/sdk';
import { createSandbox } from '@ifc-lite/sandbox';
import { HeadlessLikeBackend } from '@ifc-lite/mcp';
import { SCRIPT_TEMPLATES } from './templates.js';

// Object spread omits prototype methods such as subscribe.
function backendMethods(backend: HeadlessLikeBackend): BimBackend {
  return { ...backend, subscribe: backend.subscribe.bind(backend) };
}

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

/** Run a shipped template against an already-parsed store; return logged lines and downloaded CSV files. */
async function runTemplateWithDownloads(
  name: string,
  store: IfcDataStore,
  mutate?: (backend: HeadlessLikeBackend, bim: ReturnType<typeof createBimContext>) => void,
): Promise<{ lines: string[]; downloads: Map<string, string> }> {
  const template = SCRIPT_TEMPLATES.find((t) => t.name === name);
  assert.ok(template, `template "${name}" is not registered`);

  const backend = new HeadlessLikeBackend(store, 'model.ifc', 'm1');
  const downloads = new Map<string, string>();
  backend.export.download = (content: string | Uint8Array, filename: string) => {
    downloads.set(filename, typeof content === 'string' ? content : new TextDecoder().decode(content));
  };
  const bim = createBimContext({ backend });
  mutate?.(backend, bim);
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
    const lines = (result.logs ?? []).map((l) => (l.args ?? []).map(String).join(' '));
    return { lines, downloads };
  } finally {
    sandbox.dispose();
  }
}

/** Run a shipped template against an already-parsed store; return logged lines. */
async function runTemplateOnStore(
  name: string,
  store: IfcDataStore,
  mutate?: (backend: HeadlessLikeBackend, bim: ReturnType<typeof createBimContext>) => void,
): Promise<string[]> {
  return (await runTemplateWithDownloads(name, store, mutate)).lines;
}

/** Run a shipped template; return everything it logged, one string per line. */
async function runTemplate(
  name: string,
  ifcBuffer: ArrayBuffer = buildModel(),
  mutate?: (backend: HeadlessLikeBackend, bim: ReturnType<typeof createBimContext>) => void,
): Promise<string[]> {
  const store = await new IfcParser().parseColumnar(ifcBuffer);
  return runTemplateOnStore(name, store, mutate);
}

/** Parse simple comma-separated rows from a captured CSV download into header -> cell maps. */
function parseSimpleCsv(csv: string): { headers: string[]; rows: Record<string, string>[] } {
  const [headerLine, ...dataLines] = csv.trim().split('\n');
  const headers = headerLine.split(',');
  const rows = dataLines.map((line) => {
    const cells = line.split(',');
    return Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? '']));
  });
  return { headers, rows };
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

  it('converts multi-project STEP quantities by each element owning project and omits unowned elements', async () => {
    const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('multi-project-templates.ifc','2026-12-25T00:00:00',(''),(''),'','','');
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
#40=IFCSPACE('Fz6M0fVLDCPBUYwtcqp5nq',$,'101',$,'Office',$,$,'Room-m',.ELEMENT.,.INTERNAL.,$);
#41=IFCQUANTITYLENGTH('Height',$,$,3.,$);
#42=IFCELEMENTQUANTITY('Gz6M0fVLDCPBUYwtcqp5oq',$,'Qto_SpaceBaseQuantities',$,$,(#41));
#43=IFCRELDEFINESBYPROPERTIES('Hz6M0fVLDCPBUYwtcqp5pq',$,$,$,(#40),#42);
#44=IFCRELAGGREGATES('Iz6M0fVLDCPBUYwtcqp5qq',$,$,$,#17,(#40));
ENDSEC;
END-ISO-10303-21;
`;
    const buf = new TextEncoder().encode(ifc).buffer as ArrayBuffer;
    const takeoffLines = await runTemplate('Quantity takeoff', buf);
    assert.ok(takeoffLines.some((l) => l.includes('Height: total=6.00 m  avg=3.00 m  (from 2 entities)')), takeoffLines.join('\n'));
    assert.ok(takeoffLines.some((l) => l.includes('Omitted 1 quantity value with an unreadable unit.')), takeoffLines.join('\n'));

    const spaceLines = await runTemplate('Space & room validation', buf);
    const heading = spaceLines.find((l) => l.startsWith('Name '));
    assert.deepEqual(heading?.split('|').map((c) => c.trim()), ['Name', 'Area (m²)', 'Volume (m³)', 'Height (m)', 'Status']);
    const roomRow = spaceLines.find((l) => l.includes('101 Room-m') && l.includes('|'));
    assert.ok(roomRow, spaceLines.join('\n'));
    assert.equal(roomRow.split('|')[3].trim(), '3.00');
  });

  it('converts IFCX quantities with stated units (mm -> m) without a mutation view', async () => {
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
        },
      }],
    })).buffer as ArrayBuffer;
    const store = buildIfcxDataStore(await parseIfcx(ifcxBuf), ifcxBuf);
    const lines = await runTemplateOnStore('Quantity takeoff', store);
    assert.ok(lines.some((l) => l.includes('Height: total=3.00 m  avg=3.00 m  (from 1 entities)')), lines.join('\n'));
  });

  it('omits derived volume when VOLUMEUNIT is edited in-session while keeping derived area', async () => {
    const creator = new IfcCreator({ Name: 'Derived edit' });
    const storey = creator.addIfcBuildingStorey({ Name: 'Ground', Elevation: 0 });
    const { content } = creator.toIfc();
    const volumeUnitId = Number(/#(\d+)=IFCSIUNIT\(\*,\.VOLUMEUNIT\.,\$,\.CUBIC_METRE\.\);/.exec(content)![1]);
    const buf = new TextEncoder().encode(content).buffer as ArrayBuffer;
    const store = await new IfcParser().parseColumnar(buf);
    const { lines, downloads } = await runTemplateWithDownloads('Quantity takeoff', store, (backend, bim) => {
      bim.store.addWall('m1', storey, { Start: [0, 0, 0], End: [8, 0, 0], Height: 3, Thickness: 0.2 });
      backend.getOrCreateMutationView().setPositionalAttribute(volumeUnitId, 2, '.CENTI.');
    });
    const wall = summaryRow(lines, 'IfcWall');
    assert.equal(wall[2], '24.0');
    assert.equal(wall[3], '-');
    assert.ok(lines.some((l) => l.includes('Omitted ') && l.includes('with an unreadable unit.')), lines.join('\n'));
    const csv = downloads.get('quantity-takeoff.csv');
    assert.ok(csv, 'quantity-takeoff.csv downloaded');
    const parsed = parseSimpleCsv(csv);
    assert.ok(parsed.headers.includes('Qto_WallBaseQuantities.GrossSideArea (m²)'), parsed.headers.join(','));
    assert.equal(parsed.headers.some((h) => h.includes('NetVolume') || h.includes('GrossVolume')), false, parsed.headers.join(','));
  });

  it('CSV exports match the log: unit-labelled headers, converted numbers, and blank cells for omitted units (#15257)', async () => {
    const store = await new IfcParser().parseColumnar(buildImperialMixedUnitsModel());

    // 1. quantity-takeoff.csv: W1 (129.17 ft²), W2 (12 m² -> 129.17 ft²), W3 (unreadable 50 -> blank).
    const takeoff = await runTemplateWithDownloads('Quantity takeoff', store);
    const takeoffCsv = takeoff.downloads.get('quantity-takeoff.csv');
    assert.ok(takeoffCsv, 'quantity-takeoff.csv downloaded');
    const tParsed = parseSimpleCsv(takeoffCsv);
    assert.ok(tParsed.headers.includes('Qto_WallBaseQuantities.GrossSideArea (ft²)'), tParsed.headers.join(','));
    assert.ok(tParsed.headers.includes('Qto_WallBaseQuantities.GrossVolume (ft³)'), tParsed.headers.join(','));
    assert.equal(tParsed.headers.includes('Qto_WallBaseQuantities.GrossSideArea'), false);
    const w1 = tParsed.rows.find((r) => r.Name === 'W1');
    const w2 = tParsed.rows.find((r) => r.Name === 'W2');
    const w3 = tParsed.rows.find((r) => r.Name === 'W3');
    assert.ok(w1 && w2 && w3, takeoffCsv);
    assert.equal(Number(w1['Qto_WallBaseQuantities.GrossSideArea (ft²)']), 129.17);
    assert.ok(Math.abs(Number(w2['Qto_WallBaseQuantities.GrossSideArea (ft²)']) - 12 / 0.09290304) < 1e-6, takeoffCsv);
    assert.equal(w3['Qto_WallBaseQuantities.GrossSideArea (ft²)'], '', 'omitted unreadable 50 must be blank in CSV');
    assert.equal(Number(w1['Qto_WallBaseQuantities.GrossVolume (ft³)']), 100);
    assert.ok(Math.abs(Number(w2['Qto_WallBaseQuantities.GrossVolume (ft³)']) - 10 / 0.028316846592) < 1e-6, takeoffCsv);

    // 2. room-schedule.csv: Room 101 (129.17 ft²), Room 102 (12 m² -> 129.17 ft², 3.048 m -> 10 ft), Room 103 (unreadable 50 -> blank).
    const space = await runTemplateWithDownloads('Space & room validation', store);
    const spaceCsv = space.downloads.get('room-schedule.csv');
    assert.ok(spaceCsv, 'room-schedule.csv downloaded');
    const sParsed = parseSimpleCsv(spaceCsv);
    assert.ok(sParsed.headers.includes('Qto_SpaceBaseQuantities.NetFloorArea (ft²)'), sParsed.headers.join(','));
    assert.ok(sParsed.headers.includes('Qto_SpaceBaseQuantities.NetVolume (ft³)'), sParsed.headers.join(','));
    assert.ok(sParsed.headers.includes('Qto_SpaceBaseQuantities.Height (ft)'), sParsed.headers.join(','));
    assert.equal(sParsed.headers.includes('Qto_SpaceBaseQuantities.NetFloorArea'), false);
    const r101 = sParsed.rows.find((r) => r.Name === '101');
    const r102 = sParsed.rows.find((r) => r.Name === '102');
    const r103 = sParsed.rows.find((r) => r.Name === '103');
    assert.ok(r101 && r102 && r103, spaceCsv);
    assert.equal(Number(r101['Qto_SpaceBaseQuantities.NetFloorArea (ft²)']), 129.17);
    assert.ok(Math.abs(Number(r102['Qto_SpaceBaseQuantities.NetFloorArea (ft²)']) - 12 / 0.09290304) < 1e-6, spaceCsv);
    assert.equal(r103['Qto_SpaceBaseQuantities.NetFloorArea (ft²)'], '', 'omitted unreadable 50 must be blank in CSV');
    assert.ok(Math.abs(Number(r102['Qto_SpaceBaseQuantities.Height (ft)']) - 10) < 1e-6, spaceCsv);
  });

  it('keeps readable 0 in CSV distinct from blank unreadable values (#15257)', async () => {
    const ifc = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjZeroCsv0000000001',$,'ZeroCsv',$,$,$,$,(#2),#10);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCLOCALPLACEMENT($,#3);
#10=IFCUNITASSIGNMENT((#11,#12,#13));
#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#13=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#14=IFCCONTEXTDEPENDENTUNIT($,.VOLUMEUNIT.,'barrel');
#20=IFCBUILDINGSTOREY('0StoreyZeroCsv00000001',$,'L1',$,$,#5,$,$,.ELEMENT.,0.);
#21=IFCRELAGGREGATES('0RelAggZeroCsv00000001',$,$,$,#1,(#20));
#30=IFCWALL('0WallZeroCsv0000000001',$,'W-five',$,$,#5,$,$,.SOLIDWALL.);
#31=IFCQUANTITYVOLUME('NetVolume',$,$,5.,$);
#32=IFCELEMENTQUANTITY('0QtoWallZ1000000000001',$,'Qto_WallBaseQuantities',$,$,(#31));
#33=IFCRELDEFINESBYPROPERTIES('0RelWallZ1000000000001',$,$,$,(#30),#32);
#40=IFCWALL('0WallZeroCsv0000000002',$,'W-zero',$,$,#5,$,$,.SOLIDWALL.);
#41=IFCQUANTITYVOLUME('NetVolume',$,$,0.,$);
#42=IFCELEMENTQUANTITY('0QtoWallZ2000000000001',$,'Qto_WallBaseQuantities',$,$,(#41));
#43=IFCRELDEFINESBYPROPERTIES('0RelWallZ2000000000001',$,$,$,(#40),#42);
#50=IFCWALL('0WallZeroCsv0000000003',$,'W-bad',$,$,#5,$,$,.SOLIDWALL.);
#51=IFCQUANTITYVOLUME('NetVolume',$,#14,50.,$);
#52=IFCELEMENTQUANTITY('0QtoWallZ3000000000001',$,'Qto_WallBaseQuantities',$,$,(#51));
#53=IFCRELDEFINESBYPROPERTIES('0RelWallZ3000000000001',$,$,$,(#50),#52);
#59=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RelCtZeroCsv000000001',$,$,$,(#30,#40,#50),#20);
#60=IFCSPACE('0SpZeroCsv000000000001',$,'101',$,'Office',#5,$,'Room 5',.ELEMENT.,.INTERNAL.,$);
#61=IFCQUANTITYVOLUME('NetVolume',$,$,5.,$);
#62=IFCELEMENTQUANTITY('0QtoSpZ100000000000001',$,'Qto_SpaceBaseQuantities',$,$,(#61));
#63=IFCRELDEFINESBYPROPERTIES('0RelSpZ100000000000001',$,$,$,(#60),#62);
#70=IFCSPACE('0SpZeroCsv000000000002',$,'102',$,'Office',#5,$,'Room 0',.ELEMENT.,.INTERNAL.,$);
#71=IFCQUANTITYVOLUME('NetVolume',$,$,0.,$);
#72=IFCELEMENTQUANTITY('0QtoSpZ200000000000001',$,'Qto_SpaceBaseQuantities',$,$,(#71));
#73=IFCRELDEFINESBYPROPERTIES('0RelSpZ200000000000001',$,$,$,(#70),#72);
#80=IFCSPACE('0SpZeroCsv000000000003',$,'103',$,'Office',#5,$,'Room Bad',.ELEMENT.,.INTERNAL.,$);
#81=IFCQUANTITYVOLUME('NetVolume',$,#14,50.,$);
#82=IFCELEMENTQUANTITY('0QtoSpZ300000000000001',$,'Qto_SpaceBaseQuantities',$,$,(#81));
#83=IFCRELDEFINESBYPROPERTIES('0RelSpZ300000000000001',$,$,$,(#80),#82);
#89=IFCRELAGGREGATES('0RelAggSpZeroCsv000001',$,$,$,#20,(#60,#70,#80));
ENDSEC;
END-ISO-10303-21;
`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(ifc).buffer as ArrayBuffer);

    const takeoff = await runTemplateWithDownloads('Quantity takeoff', store);
    const tParsed = parseSimpleCsv(takeoff.downloads.get('quantity-takeoff.csv') ?? '');
    assert.equal(tParsed.rows.find((r) => r.Name === 'W-five')?.['Qto_WallBaseQuantities.NetVolume (m³)'], '5');
    assert.equal(tParsed.rows.find((r) => r.Name === 'W-zero')?.['Qto_WallBaseQuantities.NetVolume (m³)'], '0');
    assert.equal(tParsed.rows.find((r) => r.Name === 'W-bad')?.['Qto_WallBaseQuantities.NetVolume (m³)'], '');

    const space = await runTemplateWithDownloads('Space & room validation', store);
    const sParsed = parseSimpleCsv(space.downloads.get('room-schedule.csv') ?? '');
    assert.equal(sParsed.rows.find((r) => r.Name === '101')?.['Qto_SpaceBaseQuantities.NetVolume (m³)'], '5');
    assert.equal(sParsed.rows.find((r) => r.Name === '102')?.['Qto_SpaceBaseQuantities.NetVolume (m³)'], '0');
    assert.equal(sParsed.rows.find((r) => r.Name === '103')?.['Qto_SpaceBaseQuantities.NetVolume (m³)'], '');
  });

  it('keeps federated kg and g project mass units in separate unit-labelled CSV columns and omits unreadable mass (#15257)', async () => {
    const buildMassModel = (tag: string, massUnitLine: string, weight: number) => `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjFedM${tag}00000000001',$,'Fed-${tag}',$,$,$,$,(#2),#10);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCLOCALPLACEMENT($,#3);
#10=IFCUNITASSIGNMENT((#11,#12,#13,#14));
#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#13=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#14=${massUnitLine};
#20=IFCBUILDINGSTOREY('0StoreyFedM${tag}000000001',$,'L1',$,$,#5,$,$,.ELEMENT.,0.);
#21=IFCRELAGGREGATES('0RelAggFedM${tag}000000001',$,$,$,#1,(#20));
#30=IFCSPACE('0SpaceFedM${tag}0000000001',$,'S-${tag}',$,'Office',#5,$,'Room ${tag}',.ELEMENT.,.INTERNAL.,$);
#31=IFCQUANTITYAREA('NetFloorArea',$,$,10.,$);
#32=IFCQUANTITYWEIGHT('GrossWeight',$,$,${weight}.,$);
#33=IFCELEMENTQUANTITY('0QtoSpFedM${tag}0000000001',$,'Qto_SpaceBaseQuantities',$,$,(#31,#32));
#34=IFCRELDEFINESBYPROPERTIES('0RelSpFedM${tag}0000000001',$,$,$,(#30),#33);
#39=IFCRELAGGREGATES('0RelAggSpFM${tag}000000001',$,$,$,#20,(#30));
#40=IFCWALL('0WallFedM${tag}00000000001',$,'W-${tag}',$,$,#5,$,$,.SOLIDWALL.);
#41=IFCQUANTITYWEIGHT('GrossArea',$,$,${weight}.,$);
#42=IFCELEMENTQUANTITY('0QtoWlFedM${tag}0000000001',$,'Qto_WallBaseQuantities',$,$,(#41));
#43=IFCRELDEFINESBYPROPERTIES('0RelWlFedM${tag}0000000001',$,$,$,(#40),#42);
#49=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RelCtFedM${tag}000000001',$,$,$,(#40),#20);
ENDSEC;
END-ISO-10303-21;
`;
    const kgStore = await new IfcParser().parseColumnar(new TextEncoder().encode(buildMassModel('KG', 'IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.)', 1)).buffer as ArrayBuffer);
    const gStore = await new IfcParser().parseColumnar(new TextEncoder().encode(buildMassModel('GR', 'IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.)', 1000)).buffer as ArrayBuffer);
    const kgBackend = new HeadlessLikeBackend(kgStore, 'kg.ifc', 'm-kg');
    const gBackend = new HeadlessLikeBackend(gStore, 'g.ifc', 'm-g');
    const backends = new Map<string, HeadlessLikeBackend>([['m-kg', kgBackend], ['m-g', gBackend]]);
    const downloads = new Map<string, string>();
    const federatedBackend: BimBackend = {
      ...backendMethods(kgBackend),
      model: {
        list: () => [...kgBackend.model.list(), ...gBackend.model.list()],
        activeId: () => 'm-kg',
        units: (modelId?: string) => (modelId ? backends.get(modelId)?.model.units?.(modelId) ?? null : kgBackend.model.units?.('m-kg') ?? null),
        loadIfc: () => {},
      },
      query: {
        ...kgBackend.query,
        entities: (desc) => [...kgBackend.query.entities(desc), ...gBackend.query.entities(desc)],
        entityData: (ref) => backends.get(ref.modelId)?.query.entityData(ref) ?? null,
        attributes: (ref) => backends.get(ref.modelId)?.query.attributes(ref) ?? [],
        properties: (ref) => backends.get(ref.modelId)?.query.properties(ref) ?? [],
        quantities: (ref) => backends.get(ref.modelId)?.query.quantities(ref) ?? [],
        entityUnits: (ref) => backends.get(ref.modelId)?.query.entityUnits?.(ref) ?? null,
      },
      export: {
        ...kgBackend.export,
        download: (content: string | Uint8Array, filename: string) => {
          downloads.set(filename, typeof content === 'string' ? content : new TextDecoder().decode(content));
        },
      },
    };
    const runFed = async (name: string) => {
      downloads.clear();
      const template = SCRIPT_TEMPLATES.find((t) => t.name === name)!;
      const bim = createBimContext({ backend: federatedBackend });
      const sandbox = await createSandbox(bim, { permissions: { query: true, export: true, viewer: true, mutate: true, model: true } });
      const js = ts.transpileModule(template.code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
      try {
        const res = await sandbox.eval(js, { typescript: false });
        return { lines: (res.logs ?? []).map((l) => (l.args ?? []).map(String).join(' ')), csv: downloads.values().next().value ?? '' };
      } finally {
        sandbox.dispose();
      }
    };

    const spaceRes = await runFed('Space & room validation');
    const sParsed = parseSimpleCsv(spaceRes.csv);
    assert.ok(sParsed.headers.includes('Qto_SpaceBaseQuantities.GrossWeight (kg)'), sParsed.headers.join(','));
    assert.ok(sParsed.headers.includes('Qto_SpaceBaseQuantities.GrossWeight (g)'), sParsed.headers.join(','));
    assert.equal(sParsed.headers.includes('Qto_SpaceBaseQuantities.GrossWeight'), false);
    assert.equal(sParsed.rows.find((r) => r.Name === 'S-KG')?.['Qto_SpaceBaseQuantities.GrossWeight (kg)'], '1');
    assert.equal(sParsed.rows.find((r) => r.Name === 'S-KG')?.['Qto_SpaceBaseQuantities.GrossWeight (g)'], '');
    assert.equal(sParsed.rows.find((r) => r.Name === 'S-GR')?.['Qto_SpaceBaseQuantities.GrossWeight (g)'], '1000');
    assert.equal(sParsed.rows.find((r) => r.Name === 'S-GR')?.['Qto_SpaceBaseQuantities.GrossWeight (kg)'], '');

    const takeoffRes = await runFed('Quantity takeoff');
    const tParsed = parseSimpleCsv(takeoffRes.csv);
    assert.ok(tParsed.headers.includes('Qto_WallBaseQuantities.GrossArea (kg)'), tParsed.headers.join(','));
    assert.ok(tParsed.headers.includes('Qto_WallBaseQuantities.GrossArea (g)'), tParsed.headers.join(','));
    assert.equal(tParsed.headers.includes('Qto_WallBaseQuantities.GrossArea'), false);
    assert.equal(tParsed.rows.find((r) => r.Name === 'W-KG')?.['Qto_WallBaseQuantities.GrossArea (kg)'], '1');
    assert.equal(tParsed.rows.find((r) => r.Name === 'W-GR')?.['Qto_WallBaseQuantities.GrossArea (g)'], '1000');

    // Unreadable project MASSUNIT omits mass quantities from both templates and logs a warning.
    const badStore = await new IfcParser().parseColumnar(new TextEncoder().encode(buildMassModel('BD', "IFCCONTEXTDEPENDENTUNIT($,.MASSUNIT.,'stone')", 5)).buffer as ArrayBuffer);
    const badSpace = await runTemplateWithDownloads('Space & room validation', badStore);
    assert.ok(badSpace.lines.some((l) => l.includes('Omitted 1 quantity value with an unreadable unit.')), badSpace.lines.join('\n'));
    assert.equal(parseSimpleCsv(badSpace.downloads.get('room-schedule.csv') ?? '').headers.some((h) => h.includes('GrossWeight')), false);
    const badTakeoff = await runTemplateWithDownloads('Quantity takeoff', badStore);
    assert.ok(badTakeoff.lines.some((l) => l.includes('Omitted 1 quantity value with an unreadable unit.')), badTakeoff.lines.join('\n'));
    assert.equal(parseSimpleCsv(badTakeoff.downloads.get('quantity-takeoff.csv') ?? '').headers.some((h) => h.includes('GrossArea')), false);
  });

  it('preserves Door OverallWidth fallback in quantity-takeoff.csv and converts its unit (#15257)', async () => {
    const ifc = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjDoor0000000000001',$,'Doors',$,$,$,$,(#2),#10);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCLOCALPLACEMENT($,#3);
#10=IFCUNITASSIGNMENT((#11,#12,#13));
#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#13=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#20=IFCBUILDINGSTOREY('0StoreyDoor00000000001',$,'L1',$,$,#5,$,$,.ELEMENT.,0.);
#21=IFCRELAGGREGATES('0RelAggDoor00000000001',$,$,$,#1,(#20));
#30=IFCDOOR('0DoorQto00000000000001',$,'D-qto',$,$,#5,$,$,2.1,0.9,$,$,$);
#31=IFCQUANTITYLENGTH('Width',$,$,0.9,$);
#32=IFCELEMENTQUANTITY('0QtoDoor00000000000001',$,'Qto_DoorBaseQuantities',$,$,(#31));
#33=IFCRELDEFINESBYPROPERTIES('0RelDoor00000000000001',$,$,$,(#30),#32);
#40=IFCDOOR('0DoorAttr0000000000001',$,'D-attr',$,$,#5,$,$,2.1,0.8,$,$,$);
#49=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RelCtDoor000000000001',$,$,$,(#30,#40),#20);
ENDSEC;
END-ISO-10303-21;
`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(ifc).buffer as ArrayBuffer);
    const takeoff = await runTemplateWithDownloads('Quantity takeoff', store);
    const parsed = parseSimpleCsv(takeoff.downloads.get('quantity-takeoff.csv') ?? '');
    assert.ok(parsed.headers.includes('Qto_DoorBaseQuantities.Width (m)'), parsed.headers.join(','));
    assert.equal(parsed.rows.find((r) => r.Name === 'D-qto')?.['Qto_DoorBaseQuantities.Width (m)'], '0.9');
    assert.equal(parsed.rows.find((r) => r.Name === 'D-attr')?.['Qto_DoorBaseQuantities.Width (m)'], '0.8');
  });

  it('warns when non-picked space quantities (GrossPerimeter, GrossWallArea) or unsampled takeoff rows (>500) are omitted (#15257)', async () => {
    const spaceIfc = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjUnpick00000000001',$,'Unpicked',$,$,$,$,(#2),#10);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCLOCALPLACEMENT($,#3);
#10=IFCUNITASSIGNMENT((#11,#12,#13));
#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#13=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#14=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'cubit');
#15=IFCCONTEXTDEPENDENTUNIT($,.AREAUNIT.,'patch');
#20=IFCBUILDINGSTOREY('0StoreyUnpick000000001',$,'L1',$,$,#5,$,$,.ELEMENT.,0.);
#21=IFCRELAGGREGATES('0RelAggUnpick000000001',$,$,$,#1,(#20));
#30=IFCSPACE('0SpaceUnpick0000000001',$,'101',$,'Office',#5,$,'Room',.ELEMENT.,.INTERNAL.,$);
#31=IFCQUANTITYAREA('NetFloorArea',$,$,10.,$);
#32=IFCQUANTITYVOLUME('NetVolume',$,$,30.,$);
#33=IFCQUANTITYLENGTH('Height',$,$,3.,$);
#34=IFCQUANTITYLENGTH('GrossPerimeter',$,#14,14.,$);
#35=IFCQUANTITYAREA('GrossWallArea',$,#15,42.,$);
#36=IFCELEMENTQUANTITY('0QtoUnpick000000000001',$,'Qto_SpaceBaseQuantities',$,$,(#31,#32,#33,#34,#35));
#37=IFCRELDEFINESBYPROPERTIES('0RelUnpick000000000001',$,$,$,(#30),#36);
#39=IFCRELAGGREGATES('0RelAggSpUnp0000000001',$,$,$,#20,(#30));
ENDSEC;
END-ISO-10303-21;
`;
    const spaceStore = await new IfcParser().parseColumnar(new TextEncoder().encode(spaceIfc).buffer as ArrayBuffer);
    const spaceRes = await runTemplateWithDownloads('Space & room validation', spaceStore);
    assert.ok(spaceRes.lines.some((l) => l.includes('Omitted 2 quantity values with an unreadable unit.')), spaceRes.lines.join('\n'));
    const spaceHeaders = parseSimpleCsv(spaceRes.downloads.get('room-schedule.csv') ?? '').headers;
    assert.equal(spaceHeaders.some((h) => h.includes('GrossPerimeter') || h.includes('GrossWallArea')), false, spaceHeaders.join(','));

    // Takeoff past SAMPLE_CAP (500): walls 1..500 are readable, wall 501 has an unreadable unit -> blank cell AND warning.
    const baseStore = await new IfcParser().parseColumnar(buildModel());
    const baseBackend = new HeadlessLikeBackend(baseStore, 'model.ifc', 'm1');
    const wallCount = 505;
    const refs = Array.from({ length: wallCount }, (_, i) => ({ modelId: 'm1', expressId: i + 1 }));
    const downloads = new Map<string, string>();
    const largeSampleBackend: BimBackend = {
      ...backendMethods(baseBackend),
      model: {
        list: () => baseBackend.model.list(),
        activeId: () => 'm1',
        units: () => ({
          length: { symbol: 'm', siScale: 1 },
          area: { symbol: 'm²', siScale: 1 },
          volume: { symbol: 'm³', siScale: 1 },
        }),
        loadIfc: () => {},
      },
      query: {
        ...baseBackend.query,
        entities: (desc) => (desc.types?.includes('IfcWall')
          ? refs.map((ref) => ({
            ref, globalId: `g-${ref.expressId}`, name: `W${ref.expressId}`, type: 'IfcWall', description: '', objectType: '',
          }))
          : []),
        entityData: (ref) => ({
          ref, globalId: `g-${ref.expressId}`, name: `W${ref.expressId}`, type: 'IfcWall', description: '', objectType: '',
        }),
        properties: () => [],
        quantities: (ref) => [{
          name: 'Qto_WallBaseQuantities',
          quantities: ref.expressId > 500
            ? [{ name: 'GrossSideArea', type: QuantityType.Area, value: 50, explicitUnitUnresolved: true as const }]
            : [{ name: 'GrossSideArea', type: QuantityType.Area, value: 12 }],
        }],
        entityUnits: undefined,
        entitiesMatchingActiveFilter: () => null,
      },
      export: {
        ...baseBackend.export,
        download: (content: string | Uint8Array, filename: string) => {
          downloads.set(filename, typeof content === 'string' ? content : new TextDecoder().decode(content));
        },
      },
    };
    const takeoffTpl = SCRIPT_TEMPLATES.find((t) => t.name === 'Quantity takeoff')!;
    const takeoffBim = createBimContext({ backend: largeSampleBackend });
    const takeoffSandbox = await createSandbox(takeoffBim, { permissions: { query: true, export: true, viewer: true, mutate: true, model: true } });
    const takeoffJs = ts.transpileModule(takeoffTpl.code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
    try {
      const res = await takeoffSandbox.eval(takeoffJs, { typescript: false });
      const lines = (res.logs ?? []).map((l) => (l.args ?? []).map(String).join(' '));
      assert.ok(lines.some((l) => /omitted 5 quantity values with an unreadable unit/i.test(l)), lines.join('\n'));
      const csv = downloads.get('quantity-takeoff.csv') ?? '';
      const parsed = parseSimpleCsv(csv);
      assert.equal(parsed.rows.length, wallCount);
      assert.equal(parsed.rows[499]['Qto_WallBaseQuantities.GrossSideArea (m²)'], '12');
      assert.equal(parsed.rows[500]['Qto_WallBaseQuantities.GrossSideArea (m²)'], '');
    } finally {
      takeoffSandbox.dispose();
    }
  });

  it('exports quantity-takeoff.csv above 26,001 rows x 38 quantity columns without hitting QuickJS decode limits (#15257)', async () => {
    const baseStore = await new IfcParser().parseColumnar(buildModel());
    const baseBackend = new HeadlessLikeBackend(baseStore, 'large.ifc', 'm1');
    const rowCount = 27_001;
    const classes = ['IfcWall', 'IfcSlab', 'IfcColumn', 'IfcBeam', 'IfcDoor', 'IfcWindow'] as const;
    const qtyDefs = Array.from({ length: 38 }, (_, i) => ({
      name: i % 3 === 0 ? `GrossArea_${i}` : i % 3 === 1 ? `GrossVolume_${i}` : `Length_${i}`,
      type: i % 3 === 0 ? QuantityType.Area : i % 3 === 1 ? QuantityType.Volume : QuantityType.Length,
      value: i + 1,
    }));
    const entities = Array.from({ length: rowCount }, (_, i) => ({
      ref: { modelId: 'm1', expressId: i + 1 },
      globalId: `g-${i + 1}`,
      name: `E${i + 1}`,
      type: classes[i % classes.length],
      description: '',
      objectType: '',
    }));
    const qsets = [{ name: 'Qto_Large', quantities: qtyDefs }];
    let csv = '';
    const largeBackend: BimBackend = {
      ...backendMethods(baseBackend),
      model: {
        list: () => baseBackend.model.list(),
        activeId: () => 'm1',
        units: () => ({
          length: { symbol: 'm', siScale: 1 },
          area: { symbol: 'm²', siScale: 1 },
          volume: { symbol: 'm³', siScale: 1 },
        }),
        loadIfc: () => {},
      },
      query: {
        ...baseBackend.query,
        entities: (desc) => (desc.types?.length ? entities : []),
        entityData: (ref) => entities[ref.expressId - 1] ?? null,
        properties: () => [],
        quantities: () => qsets,
        entityUnits: undefined,
        entitiesMatchingActiveFilter: () => null,
      },
      export: {
        ...baseBackend.export,
        download: (content: string | Uint8Array) => {
          csv = typeof content === 'string' ? content : new TextDecoder().decode(content);
        },
      },
    };
    const template = SCRIPT_TEMPLATES.find((t) => t.name === 'Quantity takeoff')!;
    const bim = createBimContext({ backend: largeBackend });
    const sandbox = await createSandbox(bim, { permissions: { query: true, export: true, viewer: true, mutate: true, model: true } });
    const js = ts.transpileModule(template.code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
    try {
      await sandbox.eval(js, { typescript: false });
      const csvLines = csv.trim().split('\n');
      assert.equal(csvLines.length, rowCount + 1);
      assert.ok(csvLines[0].includes('Qto_Large.GrossArea_0 (m²)'), csvLines[0]);
      assert.ok(csvLines[0].includes('Qto_Large.GrossVolume_1 (m³)'), csvLines[0]);
      assert.ok(csvLines[0].includes('Qto_Large.Length_2 (m)'), csvLines[0]);
    } finally {
      sandbox.dispose();
    }
  });

  it('includes columns appearing past row 500, preserves all-zero columns, includes opening-only Door/Window OverallWidth/Height, and warns when space-validation truncates >15 columns (#15257)', async () => {
    const baseStore = await new IfcParser().parseColumnar(buildModel());
    const baseBackend = new HeadlessLikeBackend(baseStore, 'model.ifc', 'm1');

    // 1. Row 501 has NetVolume that rows 1..500 lack, and NetSideArea is 0 on every row.
    const wallRefs = Array.from({ length: 502 }, (_, i) => ({ modelId: 'm1', expressId: i + 1 }));
    const d1 = new Map<string, string>();
    const past500Backend: BimBackend = {
      ...backendMethods(baseBackend),
      model: {
        list: () => baseBackend.model.list(),
        activeId: () => 'm1',
        units: () => ({ length: { symbol: 'm', siScale: 1 }, area: { symbol: 'm²', siScale: 1 }, volume: { symbol: 'm³', siScale: 1 } }),
        loadIfc: () => {},
      },
      query: {
        ...baseBackend.query,
        entities: (desc) => (desc.types?.includes('IfcWall')
          ? wallRefs.map((ref) => ({ ref, globalId: `g-${ref.expressId}`, name: `W${ref.expressId}`, type: 'IfcWall', description: '', objectType: '' }))
          : []),
        entityData: (ref) => ({ ref, globalId: `g-${ref.expressId}`, name: `W${ref.expressId}`, type: 'IfcWall', description: '', objectType: '' }),
        properties: () => [],
        quantities: (ref) => [{
          name: 'Qto_WallBaseQuantities',
          quantities: ref.expressId === 501
            ? [{ name: 'NetSideArea', type: QuantityType.Area, value: 0 }, { name: 'NetVolume', type: QuantityType.Volume, value: 12 }]
            : [{ name: 'NetSideArea', type: QuantityType.Area, value: 0 }],
        }],
        entityUnits: undefined,
        entitiesMatchingActiveFilter: () => null,
      },
      export: { ...baseBackend.export, download: (c, f) => { d1.set(f, typeof c === 'string' ? c : new TextDecoder().decode(c)); } },
    };
    const takeoffTpl = SCRIPT_TEMPLATES.find((t) => t.name === 'Quantity takeoff')!;
    const takeoffJs = ts.transpileModule(takeoffTpl.code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
    const sb1 = await createSandbox(createBimContext({ backend: past500Backend }), { permissions: { query: true, export: true, viewer: true, mutate: true, model: true } });
    try {
      await sb1.eval(takeoffJs, { typescript: false });
      const parsed = parseSimpleCsv(d1.get('quantity-takeoff.csv') ?? '');
      assert.ok(parsed.headers.includes('Qto_WallBaseQuantities.NetVolume (m³)'), parsed.headers.join(','));
      assert.ok(parsed.headers.includes('Qto_WallBaseQuantities.NetSideArea (m²)'), parsed.headers.join(','));
      assert.equal(parsed.rows[0]['Qto_WallBaseQuantities.NetSideArea (m²)'], '0');
      assert.equal(parsed.rows[500]['Qto_WallBaseQuantities.NetVolume (m³)'], '12');
    } finally { sb1.dispose(); }

    // 2. Attribute-only Door and Window (no Qto_* anywhere in model) still emit Width & Height columns in quantity-takeoff.csv.
    const openingIfc = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjOpenOnly000000001',$,'OpenOnly',$,$,$,$,(#2),#10);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCLOCALPLACEMENT($,#3);
#10=IFCUNITASSIGNMENT((#11));
#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#20=IFCBUILDINGSTOREY('0StOpenOnly00000000001',$,'L1',$,$,#5,$,$,.ELEMENT.,0.);
#21=IFCRELAGGREGATES('0RaOpenOnly00000000001',$,$,$,#1,(#20));
#30=IFCDOOR('0DrOpenOnly00000000001',$,'D-only',$,$,#5,$,$,2100.,900.,$,$,$);
#31=IFCWINDOW('0WnOpenOnly00000000001',$,'W-only',$,$,#5,$,$,1400.,1200.,$,$,$);
#39=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RcOpenOnly00000000001',$,$,$,(#30,#31),#20);
ENDSEC;
END-ISO-10303-21;
`;
    const openStore = await new IfcParser().parseColumnar(new TextEncoder().encode(openingIfc).buffer as ArrayBuffer);
    const openRes = await runTemplateWithDownloads('Quantity takeoff', openStore);
    const openParsed = parseSimpleCsv(openRes.downloads.get('quantity-takeoff.csv') ?? '');
    assert.equal(openParsed.rows.find((r) => r.Name === 'D-only')?.['Qto_DoorBaseQuantities.Width (mm)'], '900');
    assert.equal(openParsed.rows.find((r) => r.Name === 'D-only')?.['Qto_DoorBaseQuantities.Height (mm)'], '2100');
    assert.equal(openParsed.rows.find((r) => r.Name === 'W-only')?.['Qto_WindowBaseQuantities.Width (mm)'], '1200');
    assert.equal(openParsed.rows.find((r) => r.Name === 'W-only')?.['Qto_WindowBaseQuantities.Height (mm)'], '1400');

    // 3. Space validation with all-zero column + >15 quantity columns keeps 0 and warns with cut-off column names.
    const d3 = new Map<string, string>();
    const manyQtySpaceBackend: BimBackend = {
      ...backendMethods(baseBackend),
      model: {
        list: () => baseBackend.model.list(),
        activeId: () => 'm1',
        units: () => ({ length: { symbol: 'm', siScale: 1 }, area: { symbol: 'm²', siScale: 1 }, volume: { symbol: 'm³', siScale: 1 } }),
        loadIfc: () => {},
      },
      query: {
        ...baseBackend.query,
        entities: (desc) => (desc.types?.includes('IfcSpace')
          ? [{ ref: { modelId: 'm1', expressId: 1 }, globalId: 'g-s1', name: '101', type: 'IfcSpace', description: 'Room', objectType: '' }]
          : []),
        entityData: () => ({ ref: { modelId: 'm1', expressId: 1 }, globalId: 'g-s1', name: '101', type: 'IfcSpace', description: 'Room', objectType: '' }),
        properties: () => [],
        attributes: () => [{ name: 'LongName', value: 'Office' }],
        quantities: () => [{
          name: 'Qto_SpaceBaseQuantities',
          quantities: Array.from({ length: 17 }, (_, i) => ({
            name: `Area_${String(i + 1).padStart(2, '0')}`,
            type: QuantityType.Area,
            value: i === 0 ? 0 : i + 1,
          })),
        }],
        entityUnits: undefined,
        entitiesMatchingActiveFilter: () => null,
      },
      export: { ...baseBackend.export, download: (c, f) => { d3.set(f, typeof c === 'string' ? c : new TextDecoder().decode(c)); } },
    };
    const spaceTpl = SCRIPT_TEMPLATES.find((t) => t.name === 'Space & room validation')!;
    const spaceJs = ts.transpileModule(spaceTpl.code, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
    const sb3 = await createSandbox(createBimContext({ backend: manyQtySpaceBackend }), { permissions: { query: true, export: true, viewer: true, mutate: true, model: true } });
    try {
      const res = await sb3.eval(spaceJs, { typescript: false });
      const lines = (res.logs ?? []).map((l) => (l.args ?? []).map(String).join(' '));
      assert.ok(lines.some((l) => l.includes('truncated 2 quantity columns due to maxColumns (15)') && l.includes('Qto_SpaceBaseQuantities.Area_16 (m²)') && l.includes('Qto_SpaceBaseQuantities.Area_17 (m²)')), lines.join('\n'));
      const parsed = parseSimpleCsv(d3.get('room-schedule.csv') ?? '');
      assert.equal(parsed.rows[0]['Qto_SpaceBaseQuantities.Area_01 (m²)'], '0');
      assert.equal(parsed.headers.includes('Qto_SpaceBaseQuantities.Area_16 (m²)'), false);
    } finally { sb3.dispose(); }

    // 4. ASTRA 2 PR 2 finding: explicitUnit ('ft²') WITHOUT explicitUnitSiScale in an m² project must be rejected in BOTH summaries and CSV (never counted as 900 m² or marking a room complete).
    const d4 = new Map<string, string>();
    const scalelessBackend: BimBackend = {
      ...backendMethods(baseBackend),
      model: {
        list: () => baseBackend.model.list(),
        activeId: () => 'm1',
        units: () => ({ length: { symbol: 'm', siScale: 1 }, area: { symbol: 'm²', siScale: 1 }, volume: { symbol: 'm³', siScale: 1 } }),
        loadIfc: () => {},
      },
      query: {
        ...baseBackend.query,
        entities: (desc) => {
          const out = [];
          if (desc.types?.includes('IfcSpace')) {
            out.push({ ref: { modelId: 'm1', expressId: 1 }, globalId: 'g-s1', name: '101', type: 'IfcSpace', description: 'Room', objectType: '' });
          }
          if (desc.types?.includes('IfcWall')) {
            out.push({ ref: { modelId: 'm1', expressId: 2 }, globalId: 'g-w1', name: 'W1', type: 'IfcWall', description: '', objectType: '' });
          }
          return out;
        },
        entityData: (ref) => (ref.expressId === 1
          ? { ref, globalId: 'g-s1', name: '101', type: 'IfcSpace', description: 'Room', objectType: '' }
          : { ref, globalId: 'g-w1', name: 'W1', type: 'IfcWall', description: '', objectType: '' }),
        properties: () => [],
        attributes: (ref) => (ref.expressId === 1 ? [{ name: 'LongName', value: 'Office' }] : []),
        quantities: (ref) => (ref.expressId === 1
          ? [{
            name: 'Qto_SpaceBaseQuantities',
            quantities: [
              { name: 'NetFloorArea', type: QuantityType.Area, value: 900, explicitUnit: 'ft²' },
              { name: 'NetVolume', type: QuantityType.Volume, value: 30 },
            ],
          }]
          : [{
            name: 'Qto_WallBaseQuantities',
            quantities: [
              { name: 'GrossSideArea', type: QuantityType.Area, value: 900, explicitUnit: 'ft²' },
            ],
          }]),
        entityUnits: undefined,
        entitiesMatchingActiveFilter: () => null,
      },
      export: { ...baseBackend.export, download: (c, f) => { d4.set(f, typeof c === 'string' ? c : new TextDecoder().decode(c)); } },
    };
    const sb4Space = await createSandbox(createBimContext({ backend: scalelessBackend }), { permissions: { query: true, export: true, viewer: true, mutate: true, model: true } });
    try {
      const res = await sb4Space.eval(spaceJs, { typescript: false });
      const lines = (res.logs ?? []).map((l) => (l.args ?? []).map(String).join(' '));
      assert.ok(lines.some((l) => l.includes('Omitted 1 quantity value with an unreadable unit.')), lines.join('\n'));
      assert.ok(lines.some((l) => l.includes('Missing Area: 1 spaces')), lines.join('\n'));
      assert.ok(lines.some((l) => l.includes('Complete:     0')), lines.join('\n'));
      assert.equal(lines.some((l) => l.includes('900.0')), false, lines.join('\n'));
      const csv = parseSimpleCsv(d4.get('room-schedule.csv') ?? '');
      assert.equal(csv.headers.some((h) => h.includes('NetFloorArea')), false, csv.headers.join(','));
    } finally { sb4Space.dispose(); }

    const sb4Takeoff = await createSandbox(createBimContext({ backend: scalelessBackend }), { permissions: { query: true, export: true, viewer: true, mutate: true, model: true } });
    try {
      const res = await sb4Takeoff.eval(takeoffJs, { typescript: false });
      const lines = (res.logs ?? []).map((l) => (l.args ?? []).map(String).join(' '));
      assert.ok(lines.some((l) => l.includes('Omitted 1 quantity value with an unreadable unit.')), lines.join('\n'));
      assert.equal(lines.some((l) => l.includes('900.0')), false, lines.join('\n'));
      const csv = parseSimpleCsv(d4.get('quantity-takeoff.csv') ?? '');
      assert.equal(csv.headers.some((h) => h.includes('GrossSideArea')), false, csv.headers.join(','));
    } finally { sb4Takeoff.dispose(); }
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
