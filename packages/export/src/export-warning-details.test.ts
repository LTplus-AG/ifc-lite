/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { georefRefusal, leftOutDetail, warningDetail } from './export-warning-details.js';
import { MergedExporter } from './merged-exporter.js';
import type { MergeModelInput } from './merged-exporter-types.js';
import { StepExporter, type StepExportOptions } from './step-exporter.js';

const model = (extra: readonly string[] = [], schema = 'IFC4', prefix = '$', units = '') => new IfcParser().parseColumnar(new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('m.ifc','',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjectM000000000000m',$,'M',$,$,$,$,(#14),#9);
#2=IFCSIUNIT(*,.LENGTHUNIT.,${prefix},.METRE.);
#9=IFCUNITASSIGNMENT((#2${units}));
#10=IFCCARTESIANPOINT((0.,0.,0.));
#13=IFCAXIS2PLACEMENT3D(#10,$,$);
#14=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#13,$);
${extra.join('\n')}
ENDSEC;
END-ISO-10303-21;
`).buffer, { disableWorkerScan: true });

const POSITION = { eastings: 1, northings: 2, orthogonalHeight: 3 };
const CRS = "#40=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#2);";

describe('stats.warningDetails (#14777)', () => {
  beforeEach(() => { vi.spyOn(console, 'warn').mockImplementation(() => {}); });
  afterEach(() => { vi.restoreAllMocks(); });

  const cases: [string, readonly string[], StepExportOptions, object][] = [
    ['a map unit that has no spelling', [], { schema: 'IFC4', georefMutations: { projectedCRS: { name: 'EPSG:1', mapUnit: 'VEN"DOR UNIT' }, mapConversion: POSITION } },
      { code: 'georefMapUnit', params: { unit: 'VEN"DOR UNIT' } }],
    ['factors a schema has no class for', [], { schema: 'IFC4', georefMutations: { projectedCRS: { name: 'EPSG:1' }, mapConversion: { ...POSITION, factorX: 1, factorY: 1, factorZ: 1 } } },
      { code: 'georefScaledUndeclared', params: { schema: 'IFC4' } }],
    ['some of the factors', [], { schema: 'IFC4X3', georefMutations: { projectedCRS: { name: 'EPSG:1' }, mapConversion: { ...POSITION, factorX: 1 } } },
      { code: 'georefPartialFactors' }],
    ['factors for a conversion without them', [CRS, '#41=IFCMAPCONVERSION(#14,#40,1.,2.,3.,$,$,$);'], { schema: 'IFC4', georefMutations: { mapConversion: { factorX: 1, factorY: 1, factorZ: 1 } } },
      { code: 'georefFactorsOnUnscaled' }],
    ['map units that cannot be read', ["#40=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#99);", '#41=IFCMAPCONVERSION(#14,#40,1.,2.,3.,$,$,$);'], { schema: 'IFC4', normalizeMapUnitsToMetres: true },
      { code: 'mapUnitsUnknownUnit', params: { id: 40 } }],
    ['legacy georeferencing sets kept beside written records', [
      "#40=IFCSITE('0Site00000000000000001',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);",
      "#50=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(1.),#2);",
      "#51=IFCPROPERTYSET('0Conv00000000000000001',$,'ePSet_MapConversion',$,(#50));",
      "#52=IFCRELDEFINESBYPROPERTIES('0ConvRel00000000000001',$,$,$,(#40),#51);",
    ], { schema: 'IFC4', georefMutations: { projectedCRS: { name: 'EPSG:2056', mapUnit: 'METRE' }, mapConversion: POSITION } },
      { code: 'georefSetsExplicitUnit', params: { sets: 'ePSet_MapConversion' } }],
  ];
  it.each(cases)('says which warning a line is: %s', async (_name, records, options, expected) => {
    const { stats } = new StepExporter(await model(records)).export(options);
    const [detail] = stats.warningDetails ?? [];
    expect(detail).toEqual({ ...expected, message: expect.any(String) });
    expect(stats.warnings).toContain(detail.message);
    expect(stats.warningDetails).toHaveLength(1);
  });

  it('an export without such a warning has no details', async () => {
    expect(new StepExporter(await model()).export({ schema: 'IFC4' }).stats.warningDetails ?? []).toEqual([]);
  });

  it('takes only the refusals of this package for one, not another error with a detail', () => {
    expect(leftOutDetail('line', Object.assign(new Error('Georeferencing service is down'), { detail: 'HTTP 500' }))).toEqual([]);
    expect(leftOutDetail('line', georefRefusal('georefNoPosition'))).toEqual([{ code: 'georefNoPosition', editsLeftOut: true, message: 'line' }]);
  });

  it('a merge names the model, also when its name looks like a part of the line', async () => {
    const edits: MergeModelInput['georefMutations'] = { projectedCRS: { name: 'EPSG:1', mapUnit: 'VENDOR UNIT' }, mapConversion: POSITION };
    const inputs: MergeModelInput[] = [
      { id: 'a', name: 'North: wing', dataStore: await model(), georefMutations: edits },
      { id: 'b', name: 'South', dataStore: await model(), georefMutations: { projectedCRS: { name: 'EPSG:1' } } },
    ];
    const { stats } = await new MergedExporter(inputs).exportAsync({ schema: 'IFC4' });
    expect(stats.warningDetails).toEqual([
      { code: 'georefMapUnit', params: { unit: 'VENDOR UNIT' }, model: 'North: wing', message: expect.stringMatching(/^North: wing: Cannot express map unit "VENDOR UNIT"/) },
      { code: 'georefNoPosition', editsLeftOut: true, model: 'South', message: 'South: Georeferencing edits were not written. Georeferencing was not exported: no position was given for the new IfcProjectedCRS.' },
    ]);
    for (const { message } of stats.warningDetails ?? []) expect(stats.warnings).toContain(message);

    const ifc2x3 = await new MergedExporter(inputs.slice(0, 1)).exportAsync({ schema: 'IFC2X3' });
    expect(ifc2x3.stats.warningDetails).toContainEqual(expect.objectContaining({ code: 'georefIfc2x3', editsLeftOut: true, model: 'North: wing' }));
  });

  it('a merge that converts models to one length unit says which model each advisory is about', async () => {
    // Millimetre models, the second with a Scale that the viewer cannot keep in metres.
    const conversion = (scale: string) => [CRS, `#41=IFCMAPCONVERSION(#14,#40,1.,2.,3.,1.,0.,${scale});`];
    const inputs: MergeModelInput[] = [
      { id: 'p', name: 'Primary', dataStore: await model() },
      { id: 'a', name: 'Same', dataStore: await model(conversion('1.'), 'IFC4', '.MILLI.') },
      { id: 'b', name: 'Same', dataStore: await model(conversion('0.001'), 'IFC4', '.MILLI.') },
      { id: 'c', name: 'Rail', dataStore: await model([], 'IFC4X3', '.MILLI.') },
    ];
    const kept = (name: string) => `Model "${name}" carries georeferencing, whose offsets normalize leaves in the CRS unit (a CRS without one is written in metres). If the model was georeferenced in its own unit, review the merged georeference.`;
    const scale = 'The viewer cannot show its map conversion #41 (an id in "Same (b)") at its own scale in the merged unit, so its Scale is written as the IFC specification reads it.';
    const options = { schema: 'IFC4', unitReconciliation: 'normalize' } as const;
    const merger = new MergedExporter(inputs);
    for (const { stats } of [merger.export(options), await merger.exportAsync(options)]) {
      expect(stats.warningDetails).toEqual([
        { code: 'mergeGeorefKept', params: { model: 'Same (a)' }, message: kept('Same (a)') },
        { code: 'mergeGeorefKept', params: { model: 'Same (b)' }, message: `${kept('Same (b)')} ${scale}`,
          also: [{ code: 'mergeConversionScale', params: { ids: '#41', model: 'Same (b)' }, message: scale }] },
        { code: 'mergeUncoveredSchema', params: { model: 'Rail', schema: 'IFC4X3' }, message: 'Model "Rail" (IFC4X3) was normalized using the IFC4 length-attribute schema; length values on IFC4X3-specific entities (e.g. alignment / linear-referencing segment lengths and radii) may not have been rescaled. Verify infrastructure geometry.' },
      ]);
      for (const { message } of stats.warningDetails ?? []) expect(stats.warnings).toContain(message);
    }
    expect(warningDetail('mergeConversionScale', { ids: '#1, #2', model: 'b' }).message)
      .toBe('The viewer cannot show its map conversions #1, #2 (ids in "b") at their own scale in the merged unit, so their Scale is written as the IFC specification reads it.');
  });

  it('a merge of models with different units says how many models and which units', async () => {
    const GRAM = '#3=IFCSIUNIT(*,.MASSUNIT.,$,.GRAM.);', KILOGRAM = '#3=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);';
    // Angles in degrees, with a value in them.
    const DEGREES = ["#4=IFCCONVERSIONBASEDUNIT(#5,.PLANEANGLEUNIT.,'DEGREE',#6);", '#5=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);', '#6=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),#7);',
      '#7=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);', "#50=IFCPROPERTYSINGLEVALUE('Slope',$,IFCPLANEANGLEMEASURE(30.),$);"];
    const first: MergeModelInput = { id: 'p', name: 'Primary', dataStore: await model([KILOGRAM], 'IFC4', '$', ',#3') };
    const metres: MergeModelInput = { id: 'g', name: 'Grams', dataStore: await model([GRAM], 'IFC4', '$', ',#3') };
    const millimetres: MergeModelInput = { id: 'm', name: 'Millimetres', dataStore: await model([KILOGRAM], 'IFC4', '.MILLI.', ',#3') };
    const degrees: MergeModelInput = { id: 'd', name: 'Degrees', dataStore: await model([KILOGRAM, ...DEGREES], 'IFC4', '.MILLI.', ',#3,#4') };
    const apart = (count: number, units: string, advice: string) => [
      { code: 'mergeFederated', params: { count, units }, message: expect.any(String), also: [
        { code: 'mergeSeveralProjects', params: { projects: count + 1 }, message: expect.any(String) },
        { code: advice, message: expect.any(String) },
      ] },
    ];
    for (const [models, expected] of [
      [[first, metres], [{ code: 'mergeUnitsNotConverted', params: { count: 1, units: 'MASSUNIT' }, message: expect.any(String) }]],
      [[first, millimetres], apart(1, 'length', 'mergeFederatedNormalize')],
      [[first, millimetres, degrees], apart(2, 'length, plane angle', 'mergeFederatedAngle')],
    ] as const) {
      const merger = new MergedExporter([...models]);
      for (const { stats } of [merger.export({ schema: 'IFC4' }), await merger.exportAsync({ schema: 'IFC4' })]) {
        expect(stats.warningDetails).toEqual(expected);
        expect(stats.warningDetails?.map(({ message }) => message)).toEqual(stats.warnings);
      }
    }
  });
});
