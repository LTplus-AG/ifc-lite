/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * End-to-end headless CSV unit conversion matrix (`bim.export.csv` with
 * `targetUnits` & `onWarnings`) over real parsed STEP models:
 * - Unreadable LENGTHUNIT / omitted vs declared AREAUNIT/VOLUMEUNIT (Cases A1-A10)
 * - Joined / federated models with differing units & `declareProjectUnits` (Cases B1-B10)
 * - Multi-project single STEP files, column-order dedup, and exact properties (Cases C1-C5)
 */

import { describe, expect, it } from 'vitest';
import { IfcCreator } from '@ifc-lite/create';
import { declareProjectUnits, parseModel } from '@ifc-lite/parser';
import { createBimContext, type BimBackend } from '../index.js';
import { HeadlessBackend, openModel } from '../headless.js';

const TARGET_SI = {
  length: { symbol: 'm', siScale: 1 },
  area: { symbol: 'm²', siScale: 1 },
  volume: { symbol: 'm³', siScale: 1 },
};

const TARGET_MM = {
  length: { symbol: 'mm', siScale: 0.001 },
  area: { symbol: 'mm²', siScale: 1e-6 },
  volume: { symbol: 'mm³', siScale: 1e-9 },
};

const TARGET_FT = {
  length: { symbol: 'ft', siScale: 0.3048 },
  area: { symbol: 'ft²', siScale: 0.09290304 },
  volume: { symbol: 'ft³', siScale: 0.028316846592 },
};

function buildStep(body: string): Uint8Array {
  return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
${body}
ENDSEC;
END-ISO-10303-21;
`);
}

function buildSingleProjectModel(opts: {
  unitsInContext?: string;
  unitLines?: string;
  extraLines?: string;
  wallName?: string;
  length?: number;
  area?: number;
  volume?: number;
  lengthUnitRef?: string;
  areaUnitRef?: string;
  volumeUnitRef?: string;
  weight?: number;
  includeDoor?: { name: string; overallWidth: number; qtoWidth?: number; qtoWidthUnitRef?: string };
}): Uint8Array {
  const unitsRef = opts.unitsInContext ?? '#10';
  const wallName = opts.wallName ?? 'W1';
  const qtys: string[] = [];
  const qRefs: string[] = [];
  if (opts.length !== undefined) {
    qtys.push(`#31=IFCQUANTITYLENGTH('Length',$,${opts.lengthUnitRef ?? '$'},${opts.length},$);`);
    qRefs.push('#31');
  }
  if (opts.area !== undefined) {
    qtys.push(`#32=IFCQUANTITYAREA('GrossSideArea',$,${opts.areaUnitRef ?? '$'},${opts.area},$);`);
    qRefs.push('#32');
  }
  if (opts.volume !== undefined) {
    qtys.push(`#33=IFCQUANTITYVOLUME('NetVolume',$,${opts.volumeUnitRef ?? '$'},${opts.volume},$);`);
    qRefs.push('#33');
  }
  if (opts.weight !== undefined) {
    qtys.push(`#34=IFCQUANTITYWEIGHT('GrossWeight',$,$,${opts.weight},$);`);
    qRefs.push('#34');
  }
  const qtoBlock = qRefs.length > 0
    ? `${qtys.join('\n')}
#35=IFCELEMENTQUANTITY('0QtoWall00000000000001',$,'Qto_WallBaseQuantities',$,$,(${qRefs.join(',')}));
#36=IFCRELDEFINESBYPROPERTIES('0RelWallQto00000000001',$,$,$,(#30),#35);`
    : '';
  const doorBlock = opts.includeDoor
    ? `#40=IFCDOOR('0Door00000000000000001',$,'${opts.includeDoor.name}',$,$,#5,$,$,2.1,${opts.includeDoor.overallWidth},$,$,$);
${opts.includeDoor.qtoWidth !== undefined ? `#41=IFCQUANTITYLENGTH('Width',$,${opts.includeDoor.qtoWidthUnitRef ?? '$'},${opts.includeDoor.qtoWidth},$);
#42=IFCELEMENTQUANTITY('0QtoDoor00000000000001',$,'Qto_DoorBaseQuantities',$,$,(#41));
#43=IFCRELDEFINESBYPROPERTIES('0RelDoorQto00000000001',$,$,$,(#40),#42);` : ''}`
    : '';
  const contained = opts.includeDoor ? '(#30,#40)' : '(#30)';
  return buildStep(`#1=IFCPROJECT('0Proj00000000000000001',$,'P',$,$,$,$,(#2),${unitsRef});
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCLOCALPLACEMENT($,#3);
${opts.unitLines ?? ''}
#20=IFCBUILDINGSTOREY('0Storey000000000000001',$,'L1',$,$,#5,$,$,.ELEMENT.,0.);
#21=IFCRELAGGREGATES('0RelAgg000000000000001',$,$,$,#1,(#20));
#30=IFCWALL('0Wall00000000000000001',$,'${wallName}',$,$,#5,$,$,.SOLIDWALL.);
${qtoBlock}
${doorBlock}
${opts.extraLines ?? ''}
#49=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RelCt0000000000000001',$,$,$,${contained},#20);`);
}

function createFederatedBim(models: ReadonlyArray<{ id: string; backend: HeadlessBackend }>) {
  const byId = new Map(models.map((m) => [m.id, m.backend]));
  const primary = models[0].backend;
  const federated: BimBackend = {
    ...primary,
    subscribe: primary.subscribe.bind(primary),
    model: {
      list: () => models.flatMap((m) => m.backend.model.list()),
      activeId: () => models[0].id,
      units: (modelId?: string) => (modelId ? byId.get(modelId)?.model.units?.(modelId) ?? null : primary.model.units?.(models[0].id) ?? null),
      loadIfc: () => {},
    },
    query: {
      ...primary.query,
      entities: (desc) => models.flatMap((m) => m.backend.query.entities(desc)),
      entityData: (ref) => byId.get(ref.modelId)?.query.entityData(ref) ?? null,
      attributes: (ref) => byId.get(ref.modelId)?.query.attributes(ref) ?? [],
      properties: (ref) => byId.get(ref.modelId)?.query.properties(ref) ?? [],
      quantities: (ref) => byId.get(ref.modelId)?.query.quantities(ref) ?? [],
      entityUnits: (ref) => byId.get(ref.modelId)?.query.entityUnits?.(ref) ?? null,
    },
    export: {
      ...primary.export,
      download: () => {},
    },
  };
  return createBimContext({ backend: federated });
}

function parseCsvRows(csv: string): Array<Record<string, string>> {
  const [headerLine, ...dataLines] = csv.trim().split('\n');
  const headers = headerLine.split(',');
  return dataLines.map((line) => {
    const cells = line.split(',');
    return Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? '']));
  });
}

describe('headless CSV targetUnits matrix (#15257)', () => {
  it('exports an authored wall in SI when the project declares only millimetres (#14995, #15257)', async () => {
    const session = await openModel(buildSingleProjectModel({
      unitLines: `#10=IFCUNITASSIGNMENT((#11));
#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);`,
    }), { disableWorkerScan: true });
    try {
      const { bim } = session;
      // Storey #20 belongs to the millimetre project. The authoring API takes metres.
      const wall = bim.store.addWall(bim.model.activeId()!, 20, {
        Start: [0, 0, 0], End: [8, 0, 0], Height: 3, Thickness: 0.2,
      });
      const warnings: string[] = [];
      const csv = bim.export.csv([wall], {
        columns: ['Qto_WallBaseQuantities.GrossSideArea (m²)', 'Qto_WallBaseQuantities.NetVolume (m³)'],
        targetUnits: TARGET_SI,
        onWarnings: (messages) => warnings.push(...messages),
      });
      expect(parseCsvRows(csv)).toEqual([{
        'Qto_WallBaseQuantities.GrossSideArea (m²)': '24',
        'Qto_WallBaseQuantities.NetVolume (m³)': '4.8',
      }]);
      expect(warnings).toEqual([]);
    } finally { session.close(); }
  });

  it('handles unreadable LENGTHUNIT variants, declared vs omitted A/V, explicit units, SI defaults, and Door fallbacks (Cases A1-A10)', async () => {
    const colsLAV = [
      'Name',
      'Qto_WallBaseQuantities.Length (m)',
      'Qto_WallBaseQuantities.GrossSideArea (m²)',
      'Qto_WallBaseQuantities.NetVolume (m³)',
    ];

    // A1 (ELL), A2 (.BANANA. unknown prefix), A3 (SMOOT dangling factor), A7 (empty IFCUNITASSIGNMENT)
    const unreadableCases = [
      ['A1 ELL', `#10=IFCUNITASSIGNMENT((#11));\n#11=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'ELL');`],
      ['A2 BANANA', `#10=IFCUNITASSIGNMENT((#11));\n#11=IFCSIUNIT(*,.LENGTHUNIT.,.BANANA.,.METRE.);`],
      ['A3 SMOOT', `#10=IFCUNITASSIGNMENT((#11));\n#11=IFCCONVERSIONBASEDUNIT(#12,.LENGTHUNIT.,'SMOOT',#999);\n#12=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);`],
      ['A7 empty', `#10=IFCUNITASSIGNMENT(());`],
    ] as const;

    for (const [label, unitLines] of unreadableCases) {
      const session = await openModel(buildSingleProjectModel({ unitLines, length: 10, area: 24, volume: 4.8 }), { disableWorkerScan: true });
      try {
        const warnings: string[] = [];
        const wall = session.bim.query().byType('IfcWall').toArray()[0].ref;
        const csv = session.bim.export.csv([wall], { columns: colsLAV, targetUnits: TARGET_SI, onWarnings: (w) => warnings.push(...w) });
        const row = parseCsvRows(csv)[0];
        expect(row, label).toEqual({
          Name: 'W1',
          'Qto_WallBaseQuantities.Length (m)': '',
          'Qto_WallBaseQuantities.GrossSideArea (m²)': '',
          'Qto_WallBaseQuantities.NetVolume (m³)': '',
        });
        expect(warnings, label).toEqual(['CSV export omitted 3 quantity values with an unreadable unit.']);
      } finally { session.close(); }
    }

    // A4: ELL length + declared AREAUNIT = m² + omitted VOLUMEUNIT -> '', '24', '' + 2 omitted.
    {
      const session = await openModel(buildSingleProjectModel({
        unitLines: `#10=IFCUNITASSIGNMENT((#11,#12));\n#11=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'ELL');\n#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);`,
        length: 10, area: 24, volume: 4.8,
      }), { disableWorkerScan: true });
      try {
        const warnings: string[] = [];
        const wall = session.bim.query().byType('IfcWall').toArray()[0].ref;
        const csv = session.bim.export.csv([wall], { columns: colsLAV, targetUnits: TARGET_SI, onWarnings: (w) => warnings.push(...w) });
        expect(parseCsvRows(csv)[0]).toEqual({
          Name: 'W1',
          'Qto_WallBaseQuantities.Length (m)': '',
          'Qto_WallBaseQuantities.GrossSideArea (m²)': '24',
          'Qto_WallBaseQuantities.NetVolume (m³)': '',
        });
        expect(warnings).toEqual(['CSV export omitted 2 quantity values with an unreadable unit.']);
      } finally { session.close(); }
    }

    // A5: ELL length, quantities carry own readable explicit #mm / #cm² / #cm³ -> '2', '24', '4.8', 0 warnings.
    {
      const session = await openModel(buildSingleProjectModel({
        unitLines: `#10=IFCUNITASSIGNMENT((#11));
#11=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'ELL');
#12=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#13=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);
#14=IFCSIUNIT(*,.VOLUMEUNIT.,.CENTI.,.CUBIC_METRE.);`,
        length: 2000, lengthUnitRef: '#12',
        area: 240000, areaUnitRef: '#13',
        volume: 4800000, volumeUnitRef: '#14',
      }), { disableWorkerScan: true });
      try {
        const warnings: string[] = [];
        const wall = session.bim.query().byType('IfcWall').toArray()[0].ref;
        const csv = session.bim.export.csv([wall], { columns: colsLAV, targetUnits: TARGET_SI, onWarnings: (w) => warnings.push(...w) });
        expect(parseCsvRows(csv)[0]).toEqual({
          Name: 'W1',
          'Qto_WallBaseQuantities.Length (m)': '2',
          'Qto_WallBaseQuantities.GrossSideArea (m²)': '24',
          'Qto_WallBaseQuantities.NetVolume (m³)': '4.8',
        });
        expect(warnings).toEqual([]);
      } finally { session.close(); }
    }

    // A6: readable mm project, quantity with own unreadable explicit #ell -> '', 1 omitted.
    {
      const session = await openModel(buildSingleProjectModel({
        unitLines: `#10=IFCUNITASSIGNMENT((#11));
#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#12=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'ell');`,
        length: 2000, lengthUnitRef: '#12',
      }), { disableWorkerScan: true });
      try {
        const warnings: string[] = [];
        const wall = session.bim.query().byType('IfcWall').toArray()[0].ref;
        const csv = session.bim.export.csv([wall], { columns: ['Name', 'Qto_WallBaseQuantities.Length (m)'], targetUnits: TARGET_SI, onWarnings: (w) => warnings.push(...w) });
        expect(parseCsvRows(csv)[0]).toEqual({ Name: 'W1', 'Qto_WallBaseQuantities.Length (m)': '' });
        expect(warnings).toEqual(['CSV export omitted 1 quantity value with an unreadable unit.']);
      } finally { session.close(); }
    }

    // A8: single project with UnitsInContext = $ -> SI defaults ('8', '24', '4.8'), 0 warnings.
    {
      const session = await openModel(buildSingleProjectModel({
        unitsInContext: '$',
        length: 8, area: 24, volume: 4.8,
      }), { disableWorkerScan: true });
      try {
        const warnings: string[] = [];
        const wall = session.bim.query().byType('IfcWall').toArray()[0].ref;
        const csv = session.bim.export.csv([wall], { columns: colsLAV, targetUnits: TARGET_SI, onWarnings: (w) => warnings.push(...w) });
        expect(parseCsvRows(csv)[0]).toEqual({
          Name: 'W1',
          'Qto_WallBaseQuantities.Length (m)': '8',
          'Qto_WallBaseQuantities.GrossSideArea (m²)': '24',
          'Qto_WallBaseQuantities.NetVolume (m³)': '4.8',
        });
        expect(warnings).toEqual([]);
      } finally { session.close(); }
    }

    // A9 & A10: Door OverallWidth in ELL file without and with bare Qto Width -> '', 1 omitted each (never 2).
    for (const includeQto of [false, true]) {
      const session = await openModel(buildSingleProjectModel({
        unitLines: `#10=IFCUNITASSIGNMENT((#11));\n#11=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'ELL');`,
        includeDoor: { name: 'D1', overallWidth: 900, ...(includeQto ? { qtoWidth: 900 } : {}) },
      }), { disableWorkerScan: true });
      try {
        const warnings: string[] = [];
        const door = session.bim.query().byType('IfcDoor').toArray()[0].ref;
        const csv = session.bim.export.csv([door], {
          columns: ['Name', 'Qto_DoorBaseQuantities.Width (m)'],
          targetUnits: TARGET_SI,
          onWarnings: (w) => warnings.push(...w),
        });
        expect(parseCsvRows(csv)[0]).toEqual({ Name: 'D1', 'Qto_DoorBaseQuantities.Width (m)': '' });
        expect(warnings).toEqual(['CSV export omitted 1 quantity value with an unreadable unit.']);
      } finally { session.close(); }
    }
  });

  it('converts joined/federated models with differing units, declareProjectUnits, weight columns, and unit-edit drift (Cases B1-B10)', async () => {
    const loadBackend = async (id: string, bytes: Uint8Array) => {
      const parsed = await parseModel(bytes, { disableWorkerScan: true });
      return { id, store: parsed.store, backend: new HeadlessBackend(parsed.store, `${id}.ifc`, id) };
    };

    // B1: mm-only + m-only -> both '8', '24', '4.8' in SI and '8000', '24000000', '4800000000' in mm.
    {
      const a = await loadBackend('m-mm', buildSingleProjectModel({
        wallName: 'W-mm',
        unitLines: `#10=IFCUNITASSIGNMENT((#11));\n#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);`,
        length: 8000, area: 24000000, volume: 4800000000,
      }));
      const b = await loadBackend('m-m', buildSingleProjectModel({
        wallName: 'W-m',
        unitLines: `#10=IFCUNITASSIGNMENT((#11));\n#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`,
        length: 8, area: 24, volume: 4.8,
      }));
      const bim = createFederatedBim([a, b]);
      const refs = bim.query().byType('IfcWall').toArray().map((e) => e.ref);
      const wSi: string[] = [];
      const csvSi = bim.export.csv(refs, {
        columns: ['Name', 'Qto_WallBaseQuantities.Length (m)', 'Qto_WallBaseQuantities.GrossSideArea (m²)', 'Qto_WallBaseQuantities.NetVolume (m³)'],
        targetUnits: TARGET_SI,
        onWarnings: (w) => wSi.push(...w),
      });
      expect(parseCsvRows(csvSi)).toEqual([
        { Name: 'W-mm', 'Qto_WallBaseQuantities.Length (m)': '8', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '24', 'Qto_WallBaseQuantities.NetVolume (m³)': '4.8' },
        { Name: 'W-m', 'Qto_WallBaseQuantities.Length (m)': '8', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '24', 'Qto_WallBaseQuantities.NetVolume (m³)': '4.8' },
      ]);
      expect(wSi).toEqual([]);

      const csvMm = bim.export.csv(refs, {
        columns: ['Name', 'Qto_WallBaseQuantities.Length (mm)', 'Qto_WallBaseQuantities.GrossSideArea (mm²)', 'Qto_WallBaseQuantities.NetVolume (mm³)'],
        targetUnits: TARGET_MM,
      });
      expect(parseCsvRows(csvMm)).toEqual([
        { Name: 'W-mm', 'Qto_WallBaseQuantities.Length (mm)': '8000', 'Qto_WallBaseQuantities.GrossSideArea (mm²)': '24000000', 'Qto_WallBaseQuantities.NetVolume (mm³)': '4800000000' },
        { Name: 'W-m', 'Qto_WallBaseQuantities.Length (mm)': '8000', 'Qto_WallBaseQuantities.GrossSideArea (mm²)': '24000000', 'Qto_WallBaseQuantities.NetVolume (mm³)': '4800000000' },
      ]);
      a.backend.dispose();
      b.backend.dispose();
    }

    // B2: mm derived mm² vs mm declared m² + both derive mm³.
    {
      const a = await loadBackend('m-a', buildSingleProjectModel({
        wallName: 'W-A',
        unitLines: `#10=IFCUNITASSIGNMENT((#11));\n#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);`,
        area: 24000000, volume: 4800000000,
      }));
      const b = await loadBackend('m-b', buildSingleProjectModel({
        wallName: 'W-B',
        unitLines: `#10=IFCUNITASSIGNMENT((#11,#12));\n#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);`,
        area: 24, volume: 4800000000,
      }));
      const bim = createFederatedBim([a, b]);
      const refs = bim.query().byType('IfcWall').toArray().map((e) => e.ref);
      const csv = bim.export.csv(refs, {
        columns: ['Name', 'Qto_WallBaseQuantities.GrossSideArea (m²)', 'Qto_WallBaseQuantities.NetVolume (m³)'],
        targetUnits: TARGET_SI,
      });
      expect(parseCsvRows(csv)).toEqual([
        { Name: 'W-A', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '24', 'Qto_WallBaseQuantities.NetVolume (m³)': '4.8' },
        { Name: 'W-B', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '24', 'Qto_WallBaseQuantities.NetVolume (m³)': '4.8' },
      ]);
      a.backend.dispose();
      b.backend.dispose();
    }

    // B3: ft-only + mm-only + Door OverallWidth fallback per ref.modelId.
    {
      const ftUnits = `#10=IFCUNITASSIGNMENT((#11));
#11=IFCCONVERSIONBASEDUNIT(#12,.LENGTHUNIT.,'FOOT',#13);
#12=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#13=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#14);
#14=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`;
      const a = await loadBackend('m-ft', buildSingleProjectModel({
        wallName: 'W-ft', unitLines: ftUnits, length: 10, area: 100, volume: 1000,
        includeDoor: { name: 'D-ft', overallWidth: 3 },
      }));
      const b = await loadBackend('m-mm', buildSingleProjectModel({
        wallName: 'W-mm', unitLines: `#10=IFCUNITASSIGNMENT((#11));\n#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);`,
        length: 3048, area: 9290304, volume: 28316846592,
        includeDoor: { name: 'D-mm', overallWidth: 914.4 },
      }));
      const bim = createFederatedBim([a, b]);
      const refs = bim.query().byType('IfcWall', 'IfcDoor').toArray().map((e) => e.ref);
      const csv = bim.export.csv(refs, {
        columns: ['Name', 'Qto_WallBaseQuantities.Length (m)', 'Qto_WallBaseQuantities.GrossSideArea (m²)', 'Qto_WallBaseQuantities.NetVolume (m³)', 'Qto_DoorBaseQuantities.Width (m)'],
        targetUnits: TARGET_SI,
      });
      expect(parseCsvRows(csv)).toEqual([
        { Name: 'W-ft', 'Qto_WallBaseQuantities.Length (m)': '3.048', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '9.290304', 'Qto_WallBaseQuantities.NetVolume (m³)': '28.316846592', 'Qto_DoorBaseQuantities.Width (m)': '' },
        { Name: 'D-ft', 'Qto_WallBaseQuantities.Length (m)': '', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '', 'Qto_WallBaseQuantities.NetVolume (m³)': '', 'Qto_DoorBaseQuantities.Width (m)': '0.9144' },
        { Name: 'W-mm', 'Qto_WallBaseQuantities.Length (m)': '3.048', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '9.290304', 'Qto_WallBaseQuantities.NetVolume (m³)': '28.316846592', 'Qto_DoorBaseQuantities.Width (m)': '' },
        { Name: 'D-mm', 'Qto_WallBaseQuantities.Length (m)': '', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '', 'Qto_WallBaseQuantities.NetVolume (m³)': '', 'Qto_DoorBaseQuantities.Width (m)': '0.9144' },
      ]);
      a.backend.dispose();
      b.backend.dispose();
    }

    // B4: ELL (bare Area + explicit #mm Length) + mm -> no cross-poisoning, 1 omitted (A's bare Area).
    {
      const a = await loadBackend('m-ell', buildSingleProjectModel({
        wallName: 'W-ell',
        unitLines: `#10=IFCUNITASSIGNMENT((#11));\n#11=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'ELL');\n#12=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);`,
        length: 2000, lengthUnitRef: '#12', area: 24,
      }));
      const b = await loadBackend('m-mm', buildSingleProjectModel({
        wallName: 'W-mm',
        unitLines: `#10=IFCUNITASSIGNMENT((#11));\n#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);`,
        length: 2000, area: 24000000,
      }));
      const bim = createFederatedBim([a, b]);
      const warnings: string[] = [];
      const csv = bim.export.csv(bim.query().byType('IfcWall').toArray().map((e) => e.ref), {
        columns: ['Name', 'Qto_WallBaseQuantities.Length (m)', 'Qto_WallBaseQuantities.GrossSideArea (m²)'],
        targetUnits: TARGET_SI,
        onWarnings: (w) => warnings.push(...w),
      });
      expect(parseCsvRows(csv)).toEqual([
        { Name: 'W-ell', 'Qto_WallBaseQuantities.Length (m)': '2', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '' },
        { Name: 'W-mm', 'Qto_WallBaseQuantities.Length (m)': '2', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '24' },
      ]);
      expect(warnings).toEqual(['CSV export omitted 1 quantity value with an unreadable unit.']);
      a.backend.dispose();
      b.backend.dispose();
    }

    // B5: ELL + declared AREAUNIT=m² + ft targeting ft²/ft³ -> A: '100', '' / B: '100', '1000' + 1 omitted.
    {
      const ftUnits = `#10=IFCUNITASSIGNMENT((#11));
#11=IFCCONVERSIONBASEDUNIT(#12,.LENGTHUNIT.,'FOOT',#13);
#12=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#13=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#14);
#14=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`;
      const a = await loadBackend('m-a', buildSingleProjectModel({
        wallName: 'W-A',
        unitLines: `#10=IFCUNITASSIGNMENT((#11,#12));\n#11=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'ELL');\n#12=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);`,
        area: 9.290304, volume: 10,
      }));
      const b = await loadBackend('m-b', buildSingleProjectModel({
        wallName: 'W-B', unitLines: ftUnits, area: 100, volume: 1000,
      }));
      const bim = createFederatedBim([a, b]);
      const warnings: string[] = [];
      const csv = bim.export.csv(bim.query().byType('IfcWall').toArray().map((e) => e.ref), {
        columns: ['Name', 'Qto_WallBaseQuantities.GrossSideArea (ft²)', 'Qto_WallBaseQuantities.NetVolume (ft³)'],
        targetUnits: TARGET_FT,
        onWarnings: (w) => warnings.push(...w),
      });
      expect(parseCsvRows(csv)).toEqual([
        { Name: 'W-A', 'Qto_WallBaseQuantities.GrossSideArea (ft²)': '100', 'Qto_WallBaseQuantities.NetVolume (ft³)': '' },
        { Name: 'W-B', 'Qto_WallBaseQuantities.GrossSideArea (ft²)': '100', 'Qto_WallBaseQuantities.NetVolume (ft³)': '1000' },
      ]);
      expect(warnings).toEqual(['CSV export omitted 1 quantity value with an unreadable unit.']);
      a.backend.dispose();
      b.backend.dispose();
    }

    // B6 & B7: declareProjectUnits(idx, new Map()) (unknown -> '') vs declareProjectUnits(idx, LENGTHUNIT=mm -> '24').
    {
      const unknownParsed = await parseModel(buildSingleProjectModel({ wallName: 'W-unk', unitsInContext: '$', area: 24 }), { disableWorkerScan: true });
      declareProjectUnits(unknownParsed.store.entityIndex, new Map());
      const aUnk = { id: 'm-unk', backend: new HeadlessBackend(unknownParsed.store, 'unk.ifc', 'm-unk') };

      const mmStatedParsed = await parseModel(buildSingleProjectModel({ wallName: 'W-stated', unitsInContext: '$', area: 24000000 }), { disableWorkerScan: true });
      declareProjectUnits(mmStatedParsed.store.entityIndex, new Map([['LENGTHUNIT', { symbol: 'mm', siScale: 0.001 }]]));
      const aStated = { id: 'm-stated', backend: new HeadlessBackend(mmStatedParsed.store, 'stated.ifc', 'm-stated') };

      const b = await loadBackend('m-ref', buildSingleProjectModel({
        wallName: 'W-ref', unitLines: `#10=IFCUNITASSIGNMENT((#11));\n#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`, area: 24,
      }));

      const bimB6 = createFederatedBim([aUnk, b]);
      const w6: string[] = [];
      const csv6 = bimB6.export.csv(bimB6.query().byType('IfcWall').toArray().map((e) => e.ref), {
        columns: ['Name', 'Qto_WallBaseQuantities.GrossSideArea (m²)'], targetUnits: TARGET_SI, onWarnings: (w) => w6.push(...w),
      });
      expect(parseCsvRows(csv6)).toEqual([
        { Name: 'W-unk', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '' },
        { Name: 'W-ref', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '24' },
      ]);
      expect(w6).toEqual(['CSV export omitted 1 quantity value with an unreadable unit.']);

      const bimB7 = createFederatedBim([aStated, b]);
      const w7: string[] = [];
      const csv7 = bimB7.export.csv(bimB7.query().byType('IfcWall').toArray().map((e) => e.ref), {
        columns: ['Name', 'Qto_WallBaseQuantities.GrossSideArea (m²)'], targetUnits: TARGET_SI, onWarnings: (w) => w7.push(...w),
      });
      expect(parseCsvRows(csv7)).toEqual([
        { Name: 'W-stated', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '24' },
        { Name: 'W-ref', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '24' },
      ]);
      expect(w7).toEqual([]);
      aUnk.backend.dispose();
      aStated.backend.dispose();
      b.backend.dispose();
    }

    // B8 & B9: federated MASSUNIT=kg (500) + MASSUNIT=t (0.5), suffixed vs unsuffixed.
    {
      const a = await loadBackend('m-kg', buildSingleProjectModel({
        wallName: 'W-kg',
        unitLines: `#10=IFCUNITASSIGNMENT((#11,#12));\n#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#12=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);`,
        weight: 500,
      }));
      const b = await loadBackend('m-t', buildSingleProjectModel({
        wallName: 'W-t',
        unitLines: `#10=IFCUNITASSIGNMENT((#11,#12));
#11=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#12=IFCCONVERSIONBASEDUNIT(#13,.MASSUNIT.,'tonne',#14);
#13=IFCDIMENSIONALEXPONENTS(0,1,0,0,0,0,0);
#14=IFCMEASUREWITHUNIT(IFCMASSMEASURE(1000.),#15);
#15=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);`,
        weight: 0.5,
      }));
      const bim = createFederatedBim([a, b]);
      const refs = bim.query().byType('IfcWall').toArray().map((e) => e.ref);

      const w8: string[] = [];
      const csv8 = bim.export.csv(refs, {
        columns: ['Name', 'Qto_WallBaseQuantities.GrossWeight (kg)', 'Qto_WallBaseQuantities.GrossWeight (t)'],
        targetUnits: TARGET_SI,
        onWarnings: (w) => w8.push(...w),
      });
      expect(parseCsvRows(csv8)).toEqual([
        { Name: 'W-kg', 'Qto_WallBaseQuantities.GrossWeight (kg)': '500', 'Qto_WallBaseQuantities.GrossWeight (t)': '' },
        { Name: 'W-t', 'Qto_WallBaseQuantities.GrossWeight (kg)': '', 'Qto_WallBaseQuantities.GrossWeight (t)': '0.5' },
      ]);
      expect(w8).toEqual([]);

      const w9: string[] = [];
      const csv9 = bim.export.csv(refs, {
        columns: ['Name', 'Qto_WallBaseQuantities.GrossWeight'],
        targetUnits: TARGET_SI,
        onWarnings: (w) => w9.push(...w),
      });
      expect(parseCsvRows(csv9)).toEqual([
        { Name: 'W-kg', 'Qto_WallBaseQuantities.GrossWeight': '' },
        { Name: 'W-t', 'Qto_WallBaseQuantities.GrossWeight': '' },
      ]);
      expect(w9).toEqual([
        'CSV export omitted 2 quantity values in mixed units (add a unit suffix to the column header to keep them separate).',
      ]);
      a.backend.dispose();
      b.backend.dispose();
    }

    // B10: a unit edit changes the meaning of native lengths, but invalidates derived areas (#15257).
    {
      const creator = new IfcCreator({ Schema: 'IFC4' });
      const storey = creator.addIfcBuildingStorey({ Name: 'L1', Elevation: 0 });
      const { content } = creator.toIfc();
      const lengthUnitId = Number(/#(\d+)=IFCSIUNIT\(\*,\.LENGTHUNIT\.,/.exec(content)![1]);
      const session = await openModel(new TextEncoder().encode(content), { disableWorkerScan: true });
      try {
        const modelId = session.bim.model.activeId()!;
        const wall = session.bim.store.addWall(modelId, storey, { Start: [0, 0, 0], End: [8, 0, 0], Height: 3, Thickness: 0.2 });
        const columns = ['Name', 'Qto_WallBaseQuantities.Length (m)', 'Qto_WallBaseQuantities.GrossSideArea (m²)'];
        const beforeCsv = session.bim.export.csv([wall], {
          columns,
          targetUnits: TARGET_SI,
        });
        expect(parseCsvRows(beforeCsv)[0]['Qto_WallBaseQuantities.Length (m)']).toBe('8');
        expect(parseCsvRows(beforeCsv)[0]['Qto_WallBaseQuantities.GrossSideArea (m²)']).toBe('24');

        // The placement still spans 8 native units, now 8 mm. The cached area cannot be reinterpreted.
        session.bim.store.setPositionalAttribute({ modelId, expressId: lengthUnitId }, 2, '.MILLI.');
        const warnings: string[] = [];
        const afterCsv = session.bim.export.csv([wall], {
          columns,
          targetUnits: TARGET_SI,
          onWarnings: (w) => warnings.push(...w),
        });
        expect(parseCsvRows(afterCsv)[0]['Qto_WallBaseQuantities.Length (m)']).toBe('0.008');
        expect(parseCsvRows(afterCsv)[0]['Qto_WallBaseQuantities.GrossSideArea (m²)']).toBe('');
        expect(warnings).toEqual(['CSV export omitted 1 quantity value with an unreadable unit.']);
      } finally { session.close(); }
    }
  });

  it('handles multi-project STEP files (C1-C3, including owning-project Door OverallWidth) and exact property precedence in ELL models (C5)', async () => {
    // C1: P1 (mm, omitted A/V) & P2 (m, omitted A/V); W1 owned by P1 (24000000), W2 owned by P2 (24),
    // Door1 owned by P1 (OverallWidth=900 -> '0.9' m via entityUnits), DoorUnowned (unowned -> '' + 1 omitted).
    {
      const step = buildStep(`#1=IFCPROJECT('0ProjC1A00000000000001',$,'P1',$,$,$,$,(#3),#10);
#2=IFCPROJECT('0ProjC1B00000000000001',$,'P2',$,$,$,$,(#3),#20);
#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);
#4=IFCAXIS2PLACEMENT3D(#5,$,$);
#5=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCLOCALPLACEMENT($,#4);
#10=IFCUNITASSIGNMENT((#11));
#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#30=IFCBUILDINGSTOREY('0StC1A0000000000000001',$,'S1',$,$,#6,$,$,.ELEMENT.,0.);
#31=IFCRELAGGREGATES('0RelC1A000000000000001',$,$,$,#1,(#30));
#40=IFCBUILDINGSTOREY('0StC1B0000000000000001',$,'S2',$,$,#6,$,$,.ELEMENT.,0.);
#41=IFCRELAGGREGATES('0RelC1B000000000000001',$,$,$,#2,(#40));
#50=IFCWALL('0WlC1A0000000000000001',$,'Wall1',$,$,#6,$,$,.SOLIDWALL.);
#51=IFCQUANTITYAREA('GrossSideArea',$,$,24000000.,$);
#52=IFCELEMENTQUANTITY('0QtC1A0000000000000001',$,'Qto_WallBaseQuantities',$,$,(#51));
#53=IFCRELDEFINESBYPROPERTIES('0RdC1A0000000000000001',$,$,$,(#50),#52);
#54=IFCDOOR('0DrC1A0000000000000001',$,'Door1',$,$,#6,$,$,2100.,900.,$,$,$);
#55=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RcC1A0000000000000001',$,$,$,(#50,#54),#30);
#60=IFCWALL('0WlC1B0000000000000001',$,'Wall2',$,$,#6,$,$,.SOLIDWALL.);
#61=IFCQUANTITYAREA('GrossSideArea',$,$,24.,$);
#62=IFCELEMENTQUANTITY('0QtC1B0000000000000001',$,'Qto_WallBaseQuantities',$,$,(#61));
#63=IFCRELDEFINESBYPROPERTIES('0RdC1B0000000000000001',$,$,$,(#60),#62);
#65=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RcC1B0000000000000001',$,$,$,(#60),#40);
#70=IFCDOOR('0DrC1U0000000000000001',$,'DoorUnowned',$,$,#6,$,$,2100.,900.,$,$,$);`);
      const session = await openModel(step, { disableWorkerScan: true });
      try {
        // Supply refs in STEP id order regardless of how the query groups types.
        const refs = session.bim.query().byType('IfcWall', 'IfcDoor').toArray()
          .map((e) => e.ref).sort((a, b) => a.expressId - b.expressId);
        const warnings: string[] = [];
        const csv = session.bim.export.csv(refs, {
          columns: ['Name', 'Qto_WallBaseQuantities.GrossSideArea (m²)', 'Qto_DoorBaseQuantities.Width (m)'],
          targetUnits: TARGET_SI,
          onWarnings: (w) => warnings.push(...w),
        });
        expect(parseCsvRows(csv)).toEqual([
          { Name: 'Wall1', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '24', 'Qto_DoorBaseQuantities.Width (m)': '' },
          { Name: 'Door1', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '', 'Qto_DoorBaseQuantities.Width (m)': '0.9' },
          { Name: 'Wall2', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '24', 'Qto_DoorBaseQuantities.Width (m)': '' },
          { Name: 'DoorUnowned', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '', 'Qto_DoorBaseQuantities.Width (m)': '' },
        ]);
        expect(warnings).toEqual(['CSV export omitted 1 quantity value with an unreadable unit.']);

        // Same result via host-planned quantityColumns (includes Door1 Width & Height; omits unowned DoorUnowned Width & Height = 2).
        const planWarnings: string[] = [];
        const planCsv = session.bim.export.csv(refs, {
          columns: ['Name'],
          targetUnits: TARGET_SI,
          quantityColumns: { includeOpeningDimensions: true },
          onWarnings: (w) => planWarnings.push(...w),
        });
        expect(parseCsvRows(planCsv)).toEqual([
          { Name: 'Wall1', 'Qto_DoorBaseQuantities.Height (m)': '', 'Qto_DoorBaseQuantities.Width (m)': '', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '24' },
          { Name: 'Door1', 'Qto_DoorBaseQuantities.Height (m)': '2.1', 'Qto_DoorBaseQuantities.Width (m)': '0.9', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '' },
          { Name: 'Wall2', 'Qto_DoorBaseQuantities.Height (m)': '', 'Qto_DoorBaseQuantities.Width (m)': '', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '24' },
          { Name: 'DoorUnowned', 'Qto_DoorBaseQuantities.Height (m)': '', 'Qto_DoorBaseQuantities.Width (m)': '', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '' },
        ]);
        expect(planWarnings).toEqual(['CSV export omitted 2 quantity values with an unreadable unit.']);

        // Move storey #30 from the mm project to a session-created metre project.
        // Deleting that owner leaves the door unowned while the source projects disagree.
        const { modelId } = refs[0];
        const project = session.bim.store.addEntity(modelId, {
          type: 'IfcProject',
          attributes: ['0ProjC1C00000000000001', null, 'P3', null, null, null, null, ['#3'], '#20'],
        });
        session.bim.store.setPositionalAttribute({ modelId, expressId: 31 }, 4, `#${project.expressId}`);
        const width = () => session.bim.export.csv([{ modelId, expressId: 54 }], {
          columns: ['Qto_DoorBaseQuantities.Width (m)'],
          targetUnits: TARGET_SI,
        });
        expect(width()).toBe('Qto_DoorBaseQuantities.Width (m)\n900');
        session.bim.store.removeEntity(project);
        expect(width()).toBe('Qto_DoorBaseQuantities.Width (m)\n');
      } finally { session.close(); }
    }

    // C2: P1 (mm, omitted A -> mm²) & P2 (mm, declared AREAUNIT = m²); W1 (P1), W2 (P2), W3 (unowned -> '').
    {
      const step = buildStep(`#1=IFCPROJECT('0ProjC2A00000000000001',$,'P1',$,$,$,$,(#3),#10);
#2=IFCPROJECT('0ProjC2B00000000000001',$,'P2',$,$,$,$,(#3),#20);
#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);
#4=IFCAXIS2PLACEMENT3D(#5,$,$);
#5=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCLOCALPLACEMENT($,#4);
#10=IFCUNITASSIGNMENT((#11));
#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#20=IFCUNITASSIGNMENT((#21,#22));
#21=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#22=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#30=IFCBUILDINGSTOREY('0StC2A0000000000000001',$,'S1',$,$,#6,$,$,.ELEMENT.,0.);
#31=IFCRELAGGREGATES('0RelC2A000000000000001',$,$,$,#1,(#30));
#40=IFCBUILDINGSTOREY('0StC2B0000000000000001',$,'S2',$,$,#6,$,$,.ELEMENT.,0.);
#41=IFCRELAGGREGATES('0RelC2B000000000000001',$,$,$,#2,(#40));
#50=IFCWALL('0WlC2A0000000000000001',$,'Wall1',$,$,#6,$,$,.SOLIDWALL.);
#51=IFCQUANTITYAREA('GrossSideArea',$,$,24000000.,$);
#52=IFCELEMENTQUANTITY('0QtC2A0000000000000001',$,'Qto_WallBaseQuantities',$,$,(#51));
#53=IFCRELDEFINESBYPROPERTIES('0RdC2A0000000000000001',$,$,$,(#50),#52);
#55=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RcC2A0000000000000001',$,$,$,(#50),#30);
#60=IFCWALL('0WlC2B0000000000000001',$,'Wall2',$,$,#6,$,$,.SOLIDWALL.);
#61=IFCQUANTITYAREA('GrossSideArea',$,$,24.,$);
#62=IFCELEMENTQUANTITY('0QtC2B0000000000000001',$,'Qto_WallBaseQuantities',$,$,(#61));
#63=IFCRELDEFINESBYPROPERTIES('0RdC2B0000000000000001',$,$,$,(#60),#62);
#65=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RcC2B0000000000000001',$,$,$,(#60),#40);
#70=IFCWALL('0WlC2U0000000000000001',$,'Wall3',$,$,#6,$,$,.SOLIDWALL.);
#71=IFCQUANTITYAREA('GrossSideArea',$,$,24.,$);
#72=IFCELEMENTQUANTITY('0QtC2U0000000000000001',$,'Qto_WallBaseQuantities',$,$,(#71));
#73=IFCRELDEFINESBYPROPERTIES('0RdC2U0000000000000001',$,$,$,(#70),#72);`);
      const session = await openModel(step, { disableWorkerScan: true });
      try {
        const warnings: string[] = [];
        const refs = session.bim.query().byType('IfcWall').toArray().map((e) => e.ref);
        const csv = session.bim.export.csv(refs, {
          columns: ['Name', 'Qto_WallBaseQuantities.GrossSideArea (m²)'],
          targetUnits: TARGET_SI,
          onWarnings: (w) => warnings.push(...w),
        });
        expect(parseCsvRows(csv)).toEqual([
          { Name: 'Wall1', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '24' },
          { Name: 'Wall2', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '24' },
          { Name: 'Wall3', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '' },
        ]);
        expect(warnings).toEqual(['CSV export omitted 1 quantity value with an unreadable unit.']);
      } finally { session.close(); }
    }

    // C3: P1 (mm, omitted A/V) & P2 (UnitsInContext = $) -> Wall1: '24', Wall2: '', 1 omitted.
    {
      const step = buildStep(`#1=IFCPROJECT('0ProjC3A00000000000001',$,'P1',$,$,$,$,(#3),#10);
#2=IFCPROJECT('0ProjC3B00000000000001',$,'P2',$,$,$,$,(#3),$);
#3=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);
#4=IFCAXIS2PLACEMENT3D(#5,$,$);
#5=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCLOCALPLACEMENT($,#4);
#10=IFCUNITASSIGNMENT((#11));
#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#30=IFCBUILDINGSTOREY('0StC3A0000000000000001',$,'S1',$,$,#6,$,$,.ELEMENT.,0.);
#31=IFCRELAGGREGATES('0RelC3A000000000000001',$,$,$,#1,(#30));
#40=IFCBUILDINGSTOREY('0StC3B0000000000000001',$,'S2',$,$,#6,$,$,.ELEMENT.,0.);
#41=IFCRELAGGREGATES('0RelC3B000000000000001',$,$,$,#2,(#40));
#50=IFCWALL('0WlC3A0000000000000001',$,'Wall1',$,$,#6,$,$,.SOLIDWALL.);
#51=IFCQUANTITYAREA('GrossSideArea',$,$,24000000.,$);
#52=IFCELEMENTQUANTITY('0QtC3A0000000000000001',$,'Qto_WallBaseQuantities',$,$,(#51));
#53=IFCRELDEFINESBYPROPERTIES('0RdC3A0000000000000001',$,$,$,(#50),#52);
#55=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RcC3A0000000000000001',$,$,$,(#50),#30);
#60=IFCWALL('0WlC3B0000000000000001',$,'Wall2',$,$,#6,$,$,.SOLIDWALL.);
#61=IFCQUANTITYAREA('GrossSideArea',$,$,24.,$);
#62=IFCELEMENTQUANTITY('0QtC3B0000000000000001',$,'Qto_WallBaseQuantities',$,$,(#61));
#63=IFCRELDEFINESBYPROPERTIES('0RdC3B0000000000000001',$,$,$,(#60),#62);
#65=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RcC3B0000000000000001',$,$,$,(#60),#40);`);
      const session = await openModel(step, { disableWorkerScan: true });
      try {
        const warnings: string[] = [];
        const refs = session.bim.query().byType('IfcWall').toArray().map((e) => e.ref);
        const csv = session.bim.export.csv(refs, {
          columns: ['Name', 'Qto_WallBaseQuantities.GrossSideArea (m²)'],
          targetUnits: TARGET_SI,
          onWarnings: (w) => warnings.push(...w),
        });
        expect(parseCsvRows(csv)).toEqual([
          { Name: 'Wall1', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '24' },
          { Name: 'Wall2', 'Qto_WallBaseQuantities.GrossSideArea (m²)': '' },
        ]);
        expect(warnings).toEqual(['CSV export omitted 1 quantity value with an unreadable unit.']);
      } finally { session.close(); }
    }

    // C5: exact property Pset_Custom.Load (kN) = 12.5 in ELL model -> '12.5', 0 warnings.
    {
      const session = await openModel(buildSingleProjectModel({
        unitLines: `#10=IFCUNITASSIGNMENT((#11));\n#11=IFCCONTEXTDEPENDENTUNIT($,.LENGTHUNIT.,'ELL');`,
        extraLines: `#60=IFCPROPERTYSINGLEVALUE('Load (kN)',$,IFCREAL(12.5),$);
#61=IFCPROPERTYSET('0PsetC5000000000000001',$,'Pset_Custom',$,(#60));
#62=IFCRELDEFINESBYPROPERTIES('0RelPsetC5000000000001',$,$,$,(#30),#61);`,
      }), { disableWorkerScan: true });
      try {
        const warnings: string[] = [];
        const wall = session.bim.query().byType('IfcWall').toArray()[0].ref;
        const csv = session.bim.export.csv([wall], {
          columns: ['Name', 'Pset_Custom.Load (kN)'],
          targetUnits: TARGET_SI,
          onWarnings: (w) => warnings.push(...w),
        });
        expect(parseCsvRows(csv)[0]).toEqual({ Name: 'W1', 'Pset_Custom.Load (kN)': '12.5' });
        expect(warnings).toEqual([]);
      } finally { session.close(); }
    }

    // READER D Finding 1 (real parsed IFC2X3 file): BaseQuantities.Width=900, GrossWeight=10 kg, OverallWidth=1000 in mm.
    {
      const ifc2x3 = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('door2x3.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC2X3'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj2x300000000000001',$,'P2x3',$,$,$,$,(#2),#10);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#3,$);
#3=IFCAXIS2PLACEMENT3D(#4,$,$);
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCLOCALPLACEMENT($,#3);
#10=IFCUNITASSIGNMENT((#11,#12));
#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#12=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);
#20=IFCBUILDINGSTOREY('0St2x30000000000000001',$,'L1',$,$,#5,$,$,.ELEMENT.,0.);
#21=IFCRELAGGREGATES('0Ra2x30000000000000001',$,$,$,#1,(#20));
#30=IFCDOOR('0Dr2x30000000000000001',$,'D1',$,$,#5,$,$,2100.,1000.);
#31=IFCQUANTITYLENGTH('Width',$,$,900.);
#32=IFCQUANTITYWEIGHT('GrossWeight',$,$,10.);
#33=IFCELEMENTQUANTITY('0Qt2x30000000000000001',$,'BaseQuantities',$,$,(#31,#32));
#34=IFCRELDEFINESBYPROPERTIES('0Rd2x30000000000000001',$,$,$,(#30),#33);
#39=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Rc2x30000000000000001',$,$,$,(#30),#20);
ENDSEC;
END-ISO-10303-21;
`);
      const session = await openModel(ifc2x3, { disableWorkerScan: true });
      try {
        const door = session.bim.query().byType('IfcDoor').toArray()[0].ref;
        const w1: string[] = [];
        const explicitCsv = session.bim.export.csv([door], {
          columns: ['Name', 'Qto_DoorBaseQuantities.Width (m)', 'Qto_DoorBaseQuantities.GrossWeight (kg)'],
          targetUnits: TARGET_SI,
          onWarnings: (w) => w1.push(...w),
        });
        expect(parseCsvRows(explicitCsv)).toEqual([
          { Name: 'D1', 'Qto_DoorBaseQuantities.Width (m)': '0.9', 'Qto_DoorBaseQuantities.GrossWeight (kg)': '10' },
        ]);
        expect(w1).toEqual([]);

        const w2: string[] = [];
        const plannedCsv = session.bim.export.csv([door], {
          columns: ['Name'],
          targetUnits: TARGET_SI,
          quantityColumns: { includeOpeningDimensions: true },
          onWarnings: (w) => w2.push(...w),
        });
        expect(parseCsvRows(plannedCsv)).toEqual([
          { Name: 'D1', 'BaseQuantities.GrossWeight (kg)': '10', 'BaseQuantities.Width (m)': '0.9', 'Qto_DoorBaseQuantities.Height (m)': '2.1' },
        ]);
        expect(w2).toEqual([]);
      } finally { session.close(); }
    }
  });
});
