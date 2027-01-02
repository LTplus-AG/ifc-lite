/* SPDX-License-Identifier: MPL-2.0 */
/** #12564, as Rust `schema_georef_psets_tests.rs`: IfcProjectedCRS and IfcMapConversion downgrade to the two ePSet property sets. */
import { describe, expect, it } from 'vitest';
import { IfcParser, extractGeoreferencingOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter } from './step-exporter.js';
import { analyzeConversionLoss } from './schema-conversion-loss-report.js';

const model = (schema: string, data: string): string =>
  `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('${schema}'));\nENDSEC;\nDATA;\n${data}\nENDSEC;\nEND-ISO-10303-21;\n`;
const parse = (text: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);
const down = (store: IfcDataStore) => new StepExporter(store).export({ schema: 'IFC2X3' });
const text = (result: { content: string | Uint8Array }) => typeof result.content === 'string' ? result.content : new TextDecoder().decode(result.content);

const BASE = `#2=IFCOWNERHISTORY(#5,#6,$,.ADDED.,$,$,$,0);
#3=IFCPERSON($,'A',$,$,$,$,$,$);
#4=IFCORGANIZATION($,'O',$,$,$);
#5=IFCPERSONANDORGANIZATION(#3,#4,$);
#6=IFCAPPLICATION(#4,'1','App','A');
#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#8=IFCUNITASSIGNMENT((#14));
#9=IFCCARTESIANPOINT((0.,0.,0.));
#10=IFCAXIS2PLACEMENT3D(#9,$,$);
#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#10,$);
#14=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',#2,'P',$,$,$,$,(#11),#8);`;
const CRS = "#12=IFCPROJECTEDCRS('EPSG:2056','Swiss LV95','CH1903+','LN02','Transverse Mercator','Zone 1',#7);";
const MAP = '#13=IFCMAPCONVERSION(#11,#12,2600000.5,1200000.25,540.,0.8660254,0.5,1.0001);';
const IFC4 = `${BASE}\n${CRS}\n${MAP}`;

const record = (step: string, type: string): string[] => step.split('\n').filter((l) => new RegExp(`^#\\d+=${type}\\(`).test(l));
const property = (step: string, name: string): string | undefined =>
  step.split('\n').find((l) => l.includes(`IFCPROPERTYSINGLEVALUE('${name}',`));

describe('IfcProjectedCRS + IfcMapConversion to IFC2X3 (#12564)', () => {
  it('writes the two ePSet property sets on the IfcProject instead of refusing', async () => {
    const result = down(await parse(model('IFC4', IFC4)));
    const out = text(result);
    expect(out).not.toMatch(/IFCPROJECTEDCRS|IFCMAPCONVERSION/);
    const sets = record(out, 'IFCPROPERTYSET');
    expect(sets.map((l) => /,'(ePSet_\w+)',/.exec(l)?.[1])).toEqual(['ePSet_ProjectedCRS', 'ePSet_MapConversion']);
    const rels = record(out, 'IFCRELDEFINESBYPROPERTIES');
    expect(rels).toHaveLength(2);
    for (const rel of rels) expect(rel).toMatch(/,#2,\$,\$,\(#1\),#\d+\);$/);
    // The IfcProject's own owner history is reused, and the GlobalIds are derived, not random.
    for (const set of sets) expect(set).toMatch(/^#\d+=IFCPROPERTYSET\('[0-9A-Za-z_$]{22}',#2,/);
    expect(result.stats.warnings.join('\n')).toContain('written as the ePSet_ProjectedCRS and ePSet_MapConversion property sets of IfcProject #1');

    expect(property(out, 'Name')).toContain("IFCLABEL('EPSG:2056')");
    expect(property(out, 'Description')).toContain("IFCTEXT('Swiss LV95')");
    expect(property(out, 'GeodeticDatum')).toContain("IFCLABEL('CH1903+')");
    expect(property(out, 'VerticalDatum')).toContain("IFCLABEL('LN02')");
    expect(property(out, 'MapProjection')).toContain("IFCLABEL('Transverse Mercator')");
    expect(property(out, 'MapZone')).toContain("IFCLABEL('Zone 1')");
    expect(property(out, 'MapUnit')).toContain("IFCLABEL('METRE')");
    expect(property(out, 'Eastings')).toContain('IFCLENGTHMEASURE(2600000.5)');
    expect(property(out, 'Northings')).toContain('IFCLENGTHMEASURE(1200000.25)');
    expect(property(out, 'OrthogonalHeight')).toContain('IFCLENGTHMEASURE(540.)');
    expect(property(out, 'XAxisAbscissa')).toContain('IFCREAL(0.8660254)');
    expect(property(out, 'XAxisOrdinate')).toContain('IFCREAL(0.5)');
    expect(property(out, 'Scale')).toContain('IFCREAL(1.0001)');
    // Byte-identical DATA section on a second export (ignoring wall-clock FILE_NAME timestamp).
    expect(text(down(await parse(model('IFC4', IFC4)))).split('DATA;\n')[1]).toBe(out.split('DATA;\n')[1]);
  });

  it('is read back by the georeference reader as the same georeference', async () => {
    const source = extractGeoreferencingOnDemand(await parse(model('IFC4', IFC4)));
    const back = extractGeoreferencingOnDemand(await parse(text(down(await parse(model('IFC4', IFC4))))));
    expect(source?.source).toBe('mapConversion');
    expect(back?.source).toBe('ePSetMapConversion');
    const pick = ({ eastings, northings, orthogonalHeight, xAxisAbscissa, xAxisOrdinate, scale }: NonNullable<typeof source>['mapConversion'] & object) =>
      ({ eastings, northings, orthogonalHeight, xAxisAbscissa, xAxisOrdinate, scale });
    expect(pick(back!.mapConversion!)).toEqual(pick(source!.mapConversion!));
    expect(back!.transformMatrix).toEqual(source!.transformMatrix);
    const crs = ({ name, description, geodeticDatum, verticalDatum, mapProjection, mapZone, mapUnitScale }: NonNullable<typeof source>['projectedCRS'] & object) =>
      ({ name, description, geodeticDatum, verticalDatum, mapProjection, mapZone, mapUnitScale });
    expect(crs(back!.projectedCRS!)).toEqual(crs(source!.projectedCRS!));
    expect(back!.projectedCRS!.name).toBe('EPSG:2056');
  });

  it('carries a map unit other than the project unit as its label', async () => {
    const mm = IFC4.replace("'Zone 1',#7)", "'Zone 1',#14)");
    const out = text(down(await parse(model('IFC4', mm))));
    expect(property(out, 'MapUnit')).toContain("IFCLABEL('MILLIMETRE')");
    expect(extractGeoreferencingOnDemand(await parse(out))?.projectedCRS?.mapUnitScale).toBe(0.001);
  });

  it('carries an IFC4X3 IfcMapConversionScaled in ePSet_MapConversionScaled with its factors', async () => {
    const scaled = IFC4.replace(MAP, '#13=IFCMAPCONVERSIONSCALED(#11,#12,2600000.5,1200000.25,540.,0.8660254,0.5,1.0001,1.5,2.5,3.5);');
    const result = down(await parse(model('IFC4X3', scaled)));
    const out = text(result);
    expect(out).not.toMatch(/IFCPROJECTEDCRS|IFCMAPCONVERSION/);
    expect(record(out, 'IFCPROPERTYSET').map((l) => /,'(ePSet_\w+)',/.exec(l)?.[1])).toEqual(['ePSet_ProjectedCRS', 'ePSet_MapConversionScaled']);
    expect(property(out, 'FactorX')).toContain('IFCREAL(1.5)');
    expect(property(out, 'FactorZ')).toContain('IFCREAL(3.5)');
    expect(extractGeoreferencingOnDemand(await parse(out))?.mapConversion?.eastings).toBe(2600000.5);
  });

  it('round-trips a CRS alone and leaves unset values out (#12564)', async () => {
    const bare = IFC4.replace(MAP, '').replace("'EPSG:2056','Swiss LV95','CH1903+','LN02','Transverse Mercator','Zone 1',#7", "'EPSG:2056',$,$,$,$,$,$");
    const result = down(await parse(model('IFC4', bare)));
    const out = text(result);
    expect(record(out, 'IFCPROPERTYSET')).toHaveLength(1);
    expect(property(out, 'Description')).toBeUndefined();
    expect(property(out, 'MapUnit')).toBeUndefined();
    const warning = result.stats.warnings.join('\n');
    expect(warning).toContain('ePSet_ProjectedCRS');
    expect(warning).not.toContain('not returned on readback');
    const readback = extractGeoreferencingOnDemand(await parse(out));
    expect(readback?.projectedCRS?.name).toBe('EPSG:2056');
    expect(readback?.mapConversion).toBeUndefined();
  });

  it('rejects unknown SI prefixes on MapUnit while accepting unprefixed METRE and known prefixes', async () => {
    const unknownPrefix = IFC4.replace('#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#7=IFCSIUNIT(*,.LENGTHUNIT.,.FOO.,.METRE.);');
    await expect(Promise.resolve().then(async () => down(await parse(model('IFC4', unknownPrefix))))).rejects.toThrow(/Cannot convert #12=IFCPROJECTEDCRS/);
    const kilo = IFC4.replace('#7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#7=IFCSIUNIT(*,.LENGTHUNIT.,.KILO.,.METRE.);');
    expect(property(text(down(await parse(model('IFC4', kilo)))), 'MapUnit')).toContain("IFCLABEL('KILOMETRE')");
  });

  it('refuses admission when IfcProject lacks a readable project length unit in UnitsInContext', async () => {
    const refuses = async (schema: string, data: string) => {
      await expect(Promise.resolve().then(async () => down(await parse(model(schema, data))))).rejects.toThrow(/Cannot convert #12=IFCPROJECTEDCRS/);
    };
    const noUnitsInContext = IFC4.replace("'Zone 1',#7)", "'Zone 1',$)").replace('(#11),#8);', '(#11),$);');
    await refuses('IFC4X3', noUnitsInContext);
    const lossReport = analyzeConversionLoss(await parse(model('IFC4X3', noUnitsInContext)), 'IFC4X3', 'IFC2X3');
    expect(lossReport.hasBlocking).toBe(true);
    expect(lossReport.entries.find((e) => e.sourceType === 'IFCPROJECTEDCRS')?.kind).toBe('blocked');
    await refuses('IFC4', IFC4.replace('#8=IFCUNITASSIGNMENT((#14));', '#8=IFCUNITASSIGNMENT(());'));
    await refuses('IFC4', IFC4.replace('#14=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);', '#14=IFCSIUNIT(*,.LENGTHUNIT.,.FOO.,.METRE.);'));
  });

  it('accepts named imperial conversion-based project units and IFCPOSITIVELENGTHMEASURE factors, while refusing unnamed chains', async () => {
    const withProjectUnit = (unitRecords: string) =>
      `${IFC4.replace('#8=IFCUNITASSIGNMENT((#14));', '#8=IFCUNITASSIGNMENT((#15));')}\n${unitRecords}`;
    // Named imperial unit FOOT chained through INCH (12 INCH) resolves via CONVERSION_BASED_UNIT_FACTORS.
    const footChain = `#16=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#19=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(25.4),#14);
#18=IFCCONVERSIONBASEDUNIT(#16,.LENGTHUNIT.,'INCH',#19);
#17=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(12.),#18);
#15=IFCCONVERSIONBASEDUNIT(#16,.LENGTHUNIT.,'FOOT',#17);`;
    expect(record(text(down(await parse(model('IFC4', withProjectUnit(footChain))))), 'IFCPROPERTYSET')).toHaveLength(2);

    // Arbitrary unnamed chain (VENDOR_UNIT -> 12 INCH) is still refused.
    const vendorChain = footChain.replace("'FOOT'", "'VENDOR_UNIT'");
    await expect(Promise.resolve().then(async () => down(await parse(model('IFC4', withProjectUnit(vendorChain)))))).rejects.toThrow(/Cannot convert #12=IFCPROJECTEDCRS/);

    // Conversion-based project unit using IFCPOSITIVELENGTHMEASURE factor against an SI metre unit is accepted.
    const positiveFactor = `#16=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#17=IFCMEASUREWITHUNIT(IFCPOSITIVELENGTHMEASURE(0.5),#7);
#15=IFCCONVERSIONBASEDUNIT(#16,.LENGTHUNIT.,'CUSTOM_UNIT',#17);`;
    expect(record(text(down(await parse(model('IFC4', withProjectUnit(positiveFactor))))), 'IFCPROPERTYSET')).toHaveLength(2);

    // #14314. Identical component slots on a different record cannot establish a scale.
    const wrongType = positiveFactor.replace('IFCMEASUREWITHUNIT', 'IFCVECTOR');
    const invalid = await parse(model('IFC4', withProjectUnit(wrongType)));
    expect(() => down(invalid)).toThrow(/Cannot convert #12=IFCPROJECTEDCRS/);

    // Non-positive IFCPOSITIVELENGTHMEASURE factor is still refused.
    const zeroFactor = positiveFactor.replace('0.5', '0.');
    await expect(Promise.resolve().then(async () => down(await parse(model('IFC4', withProjectUnit(zeroFactor)))))).rejects.toThrow(/Cannot convert #12=IFCPROJECTEDCRS/);
  });

  it('refuses when IfcProjectedCRS or IfcMapConversion has all-unset attributes instead of silently dropping records', async () => {
    const emptyCrsBody = IFC4.replace(
      "'EPSG:2056','Swiss LV95','CH1903+','LN02','Transverse Mercator','Zone 1',#7",
      '$,$,$,$,$,$,$',
    );
    const emptyCrsAlone = emptyCrsBody.replace(MAP, '');
    await expect(Promise.resolve().then(async () => down(await parse(model('IFC4', emptyCrsAlone))))).rejects.toThrow(/Cannot convert #12=IFCPROJECTEDCRS/);
    const lossReport = analyzeConversionLoss(await parse(model('IFC4', emptyCrsAlone)), 'IFC4', 'IFC2X3');
    expect(lossReport.hasBlocking).toBe(true);
    expect(lossReport.entries.find((e) => e.sourceType === 'IFCPROJECTEDCRS')?.kind).toBe('blocked');

    // All-unset CRS paired with a populated conversion must also refuse rather than dropping #12 without ePSet_ProjectedCRS.
    await expect(Promise.resolve().then(async () => down(await parse(model('IFC4', emptyCrsBody))))).rejects.toThrow(/Cannot convert #12=IFCPROJECTEDCRS/);

    // Populated CRS paired with an all-unset conversion must also refuse rather than dropping #13 without ePSet_MapConversion.
    const emptyConversion = IFC4.replace(MAP, '#13=IFCMAPCONVERSION(#11,#12,$,$,$,$,$,$);');
    await expect(Promise.resolve().then(async () => down(await parse(model('IFC4', emptyConversion))))).rejects.toThrow(/Cannot convert #12=IFCPROJECTEDCRS/);
  });

  it('still refuses what it cannot carry whole: a second CRS, a CRS something else names, an unreadable map unit', async () => {
    const refuses = async (ifc4: string) => {
      await expect(Promise.resolve().then(async () => down(await parse(model('IFC4', ifc4))))).rejects.toThrow(/Cannot convert #12=IFCPROJECTEDCRS/);
    };
    await refuses(`${IFC4}\n#20=IFCPROJECTEDCRS('EPSG:21781',$,$,$,$,$,$);`);
    await refuses(`${IFC4}\n#20=IFCMAPCONVERSION(#11,#12,1.,2.,3.,$,$,$);`);
    await refuses(IFC4.replace("'Zone 1',#7)", "'Zone 1',#8)"));
    await refuses(IFC4.replace("'Zone 1',#7)", "'Zone 1',#99)"));
  });

  it('carries a conversion only on the project\'s sole 3D context: the IFC2X3 set georeferences the whole project', async () => {
    const plan = "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Plan',2,1.E-5,#10,$);";
    const model3d = "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model2',3,1.E-5,#10,$);";
    const listed = IFC4.replace('(#11),#8)', '(#11,#20),#8)');
    // A 2D Plan context beside the model context, the conversion on the model: carried.
    expect(record(text(down(await parse(model('IFC4', `${listed}\n${plan}`)))), 'IFCPROPERTYSET')).toHaveLength(2);
    // The model context listed twice, its dimension behind a comment: still the one 3D context.
    const twice = IFC4.replace('(#11),#8)', '(#11,#11),#8)').replace("'Model',3,", "'Model',3/*dim*/,");
    expect(record(text(down(await parse(model('IFC4', twice)))), 'IFCPROPERTYSET')).toHaveLength(2);
    // The model context's own dimension spelled +3: still 3D, still carried.
    expect(record(text(down(await parse(model('IFC4', IFC4.replace("'Model',3,", "'Model',+3,"))))), 'IFCPROPERTYSET')).toHaveLength(2);
    const refuses = async (ifc4: string) => {
      await expect(Promise.resolve().then(async () => down(await parse(model('IFC4', ifc4))))).rejects.toThrow(/Cannot convert #1[23]=IFC(PROJECTEDCRS|MAPCONVERSION)/);
    };
    await refuses(`${listed.replace('IFCMAPCONVERSION(#11,', 'IFCMAPCONVERSION(#20,')}\n${plan}`);
    await refuses(`${listed}\n${model3d}`);
    // A second 3D context whose dimension is spelled +3 or 03 is still 3D.
    for (const three of ['+3', '03']) await refuses(`${listed}\n${model3d.replace("'Model2',3,", `'Model2',${three},`)}`);
    await refuses(`${IFC4.replace('IFCMAPCONVERSION(#11,', 'IFCMAPCONVERSION(#20,')}\n${model3d}`);
  });

  it('derives the GlobalIds from the IfcProject, not from an express id: other projects get other ids', async () => {
    const guids = (step: string) => record(step, 'IFCPROPERTYSET').map((l) => /^#\d+=IFCPROPERTYSET\('([^']+)'/.exec(l)![1]);
    const first = text(down(await parse(model('IFC4', IFC4))));
    const other = text(down(await parse(model('IFC4', IFC4.replace('0YvctVUKr0kugbFTf53O9L', '1ZwdtWVLs1lvhcGUg64P0M')))));
    const rels = (step: string) => record(step, 'IFCRELDEFINESBYPROPERTIES').map((l) => /^#\d+=IFCRELDEFINESBYPROPERTIES\('([^']+)'/.exec(l)![1]);
    expect(guids(first)).toHaveLength(2);
    expect(guids(other).filter((g) => guids(first).includes(g))).toEqual([]);
    expect(rels(other).filter((g) => rels(first).includes(g))).toEqual([]);
    expect(guids(text(down(await parse(model('IFC4', IFC4)))))).toEqual(guids(first));
    // The same literals the Rust twin pins (written_global_ids_match_the_typescript_twin_12564): both seed from the unquoted IfcProject GlobalId.
    expect(guids(first)).toEqual(['1QwQGaqcYR_mI_EqiUOENM', '21UzSbR2Tu4D_zdr4Ayo_h']);
    expect(rels(first)).toEqual(['17fTJFWPY4nOW8kYUA23mn', '3UYtLgfGbK5qU4RCrDIq2Z']);
  });

  it('stays disarmed for an attribute edit with no property edit, on the IfcProject or elsewhere', async () => {
    // Twin of Rust an_attribute_edit_without_a_property_edit_does_not_arm_the_prepass_12564.
    for (const [id, index, value] of [[1, 0, '2aaaaaaaaaaaaaaaaaaaaa'], [11, 1, 'Plan']] as const) {
      const store = await parse(model('IFC4', IFC4));
      const view = new MutablePropertyView(null, 'm');
      view.setPositionalAttribute(id, index, value);
      expect(() => new StepExporter(store, view).export({ schema: 'IFC2X3', applyMutations: true })).toThrow(/Cannot convert #12=IFCPROJECTEDCRS/);
    }
  });

  it('reads a comment holding ( and the CRS id before a record\'s arguments as naming nothing', async () => {
    // Parity pin: the Rust scan was the one fixed.
    const out = text(down(await parse(model('IFC4', IFC4.replace('#9=IFCCARTESIANPOINT((0.,0.,0.));', '#9=IFCCARTESIANPOINT/* (#12 */((0.,0.,0.));')))));
    expect(record(out, 'IFCPROPERTYSET').map((l) => /,'(ePSet_\w+)',/.exec(l)?.[1])).toEqual(['ePSet_ProjectedCRS', 'ePSet_MapConversion']);
  });

  describe('a conversion based map unit', () => {
    const unit = (name: string, factor: string) => `#15=IFCCONVERSIONBASEDUNIT(#16,.LENGTHUNIT.,'${name}',#17);\n#16=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n#17=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(${factor}),#7);`;
    const withUnit = (name: string, factor: string) => `${IFC4.replace("'Zone 1',#7)", "'Zone 1',#15)")}\n${unit(name, factor)}`;

    it('is carried when the readers give its name the scale its ConversionFactor states, and read back at that scale', async () => {
      const out = text(down(await parse(model('IFC4', withUnit('FOOT', '0.3048')))));
      expect(property(out, 'MapUnit')).toContain("IFCLABEL('FOOT')");
      expect(extractGeoreferencingOnDemand(await parse(out))?.projectedCRS?.mapUnitScale).toBe(0.3048);
    });

    it.each(['\\X\\46OOT', '\\X2\\0046\\X0\\OOT'])('carries escaped MapUnit name %s with the decoded scale (#12564)', async (name) => {
      const out = text(down(await parse(model('IFC4', withUnit(name, '0.3048')))));
      expect(property(out, 'MapUnit')).toContain(`IFCLABEL('${name}')`);
      expect(extractGeoreferencingOnDemand(await parse(out))?.projectedCRS?.mapUnitScale).toBe(0.3048);
    });

    it("preserves Clarke's link on IFC2X3 export and rejects an ordinary link factor (#14603)", async () => {
      const crs = "#12=IFCPROJECTEDCRS('EPSG:2066',$,$,$,$,$,#15);";
      const source = (factor: string) => model('IFC4', [BASE, crs, MAP, unit("Clarke''s link", factor)].join('\n'));
      const out = text(down(await parse(source('0.201166195164'))));
      expect(property(out, 'MapUnit')).toContain("IFCLABEL('Clarke''s link')");
      const reopened = await parse(out);
      expect(reopened.lengthUnitScale).toBe(0.001);
      expect(extractGeoreferencingOnDemand(reopened)?.projectedCRS?.mapUnitScale).toBe(0.201166195164);

      const conflicting = await parse(source('0.201168'));
      expect(() => down(conflicting)).toThrow(/Cannot convert #12=IFCPROJECTEDCRS/);
    });

    it('requires an actual IfcMeasureWithUnit for the map unit (#14314)', async () => {
      // #14 is the project's millimetre. 304.8 mm is exactly one FOOT.
      const source = withUnit('FOOT', '304.8').replace('IFCLENGTHMEASURE(304.8),#7', 'IFCLENGTHMEASURE(304.8),#14');
      const out = text(down(await parse(model('IFC4', source))));
      expect(extractGeoreferencingOnDemand(await parse(out))?.projectedCRS?.mapUnitScale).toBe(0.3048);

      const invalid = await parse(model('IFC4', source.replace('IFCMEASUREWITHUNIT', 'IFCVECTOR')));
      expect(() => down(invalid)).toThrow(/Cannot convert #12=IFCPROJECTEDCRS/);
    });

    it('is refused when the name is one the readers do not know, so the model is not placed at the wrong scale', async () => {
      await expect(Promise.resolve().then(async () => down(await parse(model('IFC4', withUnit('SITE_FOOT', '0.3048')))))).rejects.toThrow(/Cannot convert #12=IFCPROJECTEDCRS/);
    });

    it.each([['on one line', ''], ['across LF', '\n'], ['across CRLF', '\r\n']])('reads a commented ConversionFactor value %s as the readers read it (#14048)', async (_, eol) => {
      const source = withUnit('FOOT', '0.3048').replace('IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048)', `IFCMEASUREWITHUNIT(/* ft */IFCLENGTHMEASURE(/* m */${eol}0.3048)`);
      const out = text(down(await parse(model('IFC4', source))));
      expect(property(out, 'MapUnit')).toContain("IFCLABEL('FOOT')");
      expect(extractGeoreferencingOnDemand(await parse(out))?.projectedCRS?.mapUnitScale).toBe(0.3048);
    });

    it('is refused when the name and the ConversionFactor disagree', async () => {
      await expect(Promise.resolve().then(async () => down(await parse(model('IFC4', withUnit('FOOT', '1.0')))))).rejects.toThrow(/Cannot convert #12=IFCPROJECTEDCRS/);
    });
  });

  it('refuses a source that already has a property set the export would write, on any object or none', async () => {
    const set = (name: string) => `${IFC4}\n#20=IFCPROPERTYSET('0aaaaaaaaaaaaaaaaaaaaa',#2,'${name}',$,(#21));\n#21=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(1.),$);`;
    const existing = (name: string) => `${set(name)}\n#22=IFCRELDEFINESBYPROPERTIES('0bbbbbbbbbbbbbbbbbbbbb',#2,$,$,(#1),#20);`;
    // The readers keep the first set of each georeferencing name anywhere, by its decoded name, and pair them:
    // an escaped spelling, an unattached set, or a rigid operation or geographic CRS set would change what they read.
    for (const data of [existing('ePSet_MapConversion'), existing('EPSET_PROJECTEDCRS'), existing('\\X2\\0065\\X0\\PSet_MapConversion'), set('ePSet_MapConversion'), set('ePSet_RigidOperation'), set('ePset_GeographicCRS')]) {
      await expect(Promise.resolve().then(async () => down(await parse(model('IFC4', data))))).rejects.toThrow(/Cannot convert #12=IFCPROJECTEDCRS/);
    }
    // A property set of another name is no conflict.
    expect(text(down(await parse(model('IFC4', existing('Pset_Other')))))).toContain("'ePSet_ProjectedCRS'");
  });

  it('refuses an IfcProject whose property set of that name is one of a list a relationship defines', async () => {
    // A bare list, or the IFC4 IfcPropertySetDefinitionSet written with its type.
    for (const sets of ['(#23,#20)', 'IFCPROPERTYSETDEFINITIONSET((#23,#20))']) {
      const listed = `${IFC4}\n#20=IFCPROPERTYSET('0aaaaaaaaaaaaaaaaaaaaa',#2,'ePSet_ProjectedCRS',$,(#21));\n#21=IFCPROPERTYSINGLEVALUE('Eastings',$,IFCLENGTHMEASURE(1.),$);\n#23=IFCPROPERTYSET('0cccccccccccccccccccc0',#2,'Pset_Other',$,(#21));\n#22=IFCRELDEFINESBYPROPERTIES('0bbbbbbbbbbbbbbbbbbbbb',#2,$,$,(#1),${sets});`;
      await expect(Promise.resolve().then(async () => down(await parse(model('IFC4', listed))))).rejects.toThrow(/Cannot convert #12=IFCPROJECTEDCRS/);
    }
  });

  it('reports a carried georeference as carried unless sourcePrePasses is false', async () => {
    const store = await parse(model('IFC4', IFC4));
    const report = analyzeConversionLoss(store, 'IFC4', 'IFC2X3');
    expect(report.hasBlocking).toBe(false);
    expect(report.entries.map((e) => e.sourceType)).not.toContain('IFCPROJECTEDCRS');
    const noPrePasses = analyzeConversionLoss(store, 'IFC4', 'IFC2X3', { sourcePrePasses: false });
    expect(noPrePasses.hasBlocking).toBe(true);
    expect(noPrePasses.entries.find((e) => e.sourceType === 'IFCPROJECTEDCRS')?.kind).toBe('blocked');
    expect(noPrePasses.entries.find((e) => e.sourceType === 'IFCMAPCONVERSION')?.kind).toBe('blocked');
    const second = analyzeConversionLoss(await parse(model('IFC4', `${IFC4}\n#20=IFCPROJECTEDCRS('EPSG:21781',$,$,$,$,$,$);`)), 'IFC4', 'IFC2X3');
    expect(second.entries.find((e) => e.sourceType === 'IFCPROJECTEDCRS')?.kind).toBe('blocked');
  });
});
