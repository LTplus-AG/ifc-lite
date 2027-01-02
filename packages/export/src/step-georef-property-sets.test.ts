/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `ePSet_MapConversion` / `ePSet_ProjectedCRS` beside the records an edit writes (#14603): the sets take the records'
 * values, or stay as they are with a warning. Where a model lands on the map is checked in
 * `step-georef-unit-reopen.test.ts` and the viewer's `georef-map-unit.test.ts`; these are the cases one position cannot show.
 */

import { describe, expect, it } from 'vitest';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { PropertyValueType } from '@ifc-lite/data';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { StepExporter, type StepExportOptions } from './step-exporter.js';

type Edits = NonNullable<StepExportOptions['georefMutations']>;
const NOT_UPDATED = 'were not updated and still state their earlier values';

const CONVERSION = `#50=IFCPROPERTYSINGLEVALUE('Eastings','measured',IFCLENGTHMEASURE(1000.),$);
#51=IFCPROPERTYSINGLEVALUE('Northings',$,IFCLENGTHMEASURE(2000.),$);
#52=IFCPROPERTYSINGLEVALUE('OrthogonalHeight',$,IFCLENGTHMEASURE(3000.),$);
#53=IFCPROPERTYSINGLEVALUE('Surveyor',$,IFCLABEL('J. Doe'),$);
#54=IFCPROPERTYSET('0Conversion00000000001',$,'ePSet_MapConversion','from site',(#50,#51,#52,#53));
#55=IFCRELDEFINESBYPROPERTIES('0ConversionRel00000001',$,$,$,(#40),#54);`;
const CRS = `#60=IFCPROPERTYSINGLEVALUE('Name',$,IFCLABEL('EPSG:2056'),$);
#61=IFCPROPERTYSINGLEVALUE('MapUnit',$,IFCLABEL('MILLIMETRE'),$);
#64=IFCPROPERTYSET('0Projected000000000001',$,'ePSet_ProjectedCRS',$,(#60,#61));
#65=IFCRELDEFINESBYPROPERTIES('0ProjectedRel000000001',$,$,$,(#40),#64);`;

const file = (records: string) => `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'P',$,$,$,$,(#10),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#40=IFCSITE('0Site00000000000000001',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#41=IFCRELAGGREGATES('0Aggregates00000000001',$,$,$,#1,(#40));
${records}
ENDSEC;
END-ISO-10303-21;
`;

const parse = (text: string): Promise<IfcDataStore> => new IfcParser().parseColumnar(new TextEncoder().encode(text).buffer as ArrayBuffer);

async function write(records: string, georefMutations: Edits, session?: (view: MutablePropertyView) => void) {
  const store = await parse(file(records));
  const view = new MutablePropertyView(null, 'model');
  view.setOnDemandExtractor((id, current = view, occurrenceId = id) => extractPropertiesOnDemand(store, id, current, occurrenceId));
  session?.(view);
  const { content, stats } = new StepExporter(store, view).export({ schema: 'IFC4', applyMutations: true, georefMutations });
  return { text: new TextDecoder().decode(content), stats };
}

/** The records of a set by its Name: its own line, and Name -> NominalValue of its members. */
function sets(text: string, name: string) {
  const lines = new Map([...text.matchAll(/^#(\d+)=(.*);$/gm)].map((m) => [m[1], m[2]]));
  return [...lines].filter(([, line]) => line.startsWith('IFCPROPERTYSET(') && line.includes(`,'${name}',`)).map(([id, line]) => ({
    id: Number(id), line,
    values: Object.fromEntries([.../\(([#\d,]*)\)\)$/.exec(line)![1].matchAll(/#(\d+)/g)].map(([, member]) => {
      const [, key, rest] = /^IFCPROPERTYSINGLEVALUE\('([^']*)',(.*),\$\)$/.exec(lines.get(member)!)!;
      return [key, rest];
    })),
  }));
}

const METRE_EDIT: Edits = {
  projectedCRS: { name: 'EPSG:2056', mapUnit: 'METRE' },
  mapConversion: { eastings: 5, northings: 6, orthogonalHeight: 7, scale: 0.001 },
};

describe('georeferencing property sets beside written records (#14603)', () => {
  it('states the values of the records, and keeps the set, its other properties and its descriptions', async () => {
    const { text, stats } = await write(`${CONVERSION}\n${CRS}`, METRE_EDIT);
    const [conversion, ...more] = sets(text, 'ePSet_MapConversion');
    expect(more).toEqual([]);
    expect(conversion.id).toBe(54);
    expect(conversion.line).toMatch(/^IFCPROPERTYSET\('0Conversion00000000001',\$,'ePSet_MapConversion','from site',/);
    expect(conversion.values).toEqual({
      Eastings: "'measured',IFCLENGTHMEASURE(5.)", Northings: '$,IFCLENGTHMEASURE(6.)', OrthogonalHeight: '$,IFCLENGTHMEASURE(7.)',
      Surveyor: "$,IFCLABEL('J. Doe')", Scale: '$,IFCREAL(0.001)',
    });
    expect(sets(text, 'ePSet_ProjectedCRS').map(({ id, values }) => ({ id, values }))).toEqual([
      { id: 64, values: { Name: "$,IFCLABEL('EPSG:2056')", MapUnit: "$,IFCLABEL('METRE')" } },
    ]);
    // The replaced properties are gone, not left behind without a set.
    expect(text).not.toMatch(/^#(50|51|52|61)=/m);
    expect(text).toMatch(/^#60=/m);
    expect(stats.warnings.join('\n')).not.toContain(NOT_UPDATED);
  });

  it('creates no property set in a file without one', async () => {
    const { text, stats } = await write('', METRE_EDIT);
    expect(text).toContain('IFCMAPCONVERSION(');
    expect(text).not.toContain('IFCPROPERTYSET(');
    expect(stats.warnings).toEqual([]);
  });

  it('writes sets that already state the records unchanged', async () => {
    const same = `${CONVERSION.replace("#50,#51,#52,#53", "#50,#51,#52")}\n${CRS}`;
    const { text } = await write(same, {
      projectedCRS: { name: 'EPSG:2056', mapUnit: 'MILLIMETRE' }, mapConversion: { eastings: 1000, northings: 2000, orthogonalHeight: 3000 },
    });
    for (const line of same.split('\n')) if (!line.startsWith('#53')) expect(text).toContain(line);
  });

  it('leaves a property another set lists as it was, for that set', async () => {
    const other = "#70=IFCPROPERTYSET('0Other0000000000000001',$,'Pset_Survey',$,(#50));\n#71=IFCRELDEFINESBYPROPERTIES('0OtherRel0000000000001',$,$,$,(#40),#70);";
    const { text } = await write(`${CONVERSION}\n${CRS}\n${other}`, METRE_EDIT);
    expect(sets(text, 'Pset_Survey')[0].values).toEqual({ Eastings: "'measured',IFCLENGTHMEASURE(1000.)" });
    expect(sets(text, 'ePSet_MapConversion')[0].values.Eastings).toBe("'measured',IFCLENGTHMEASURE(5.)");
  });

  it('updates an equal copy of a set and leaves one with another georeference, with a warning', async () => {
    const copy = (easting: string) => CONVERSION.replace(/#5(\d)/g, '#8$1').replace(/0Conversion/g, '1Conversion').replace('1000.', easting);
    const equal = await write(`${CONVERSION}\n${CRS}\n${copy('1000.')}`, METRE_EDIT);
    expect(sets(equal.text, 'ePSet_MapConversion').map((set) => set.values.Eastings)).toEqual(Array(2).fill("'measured',IFCLENGTHMEASURE(5.)"));
    expect(equal.stats.warnings.join('\n')).not.toContain(NOT_UPDATED);

    const other = await write(`${CONVERSION}\n${CRS}\n${copy('9999.')}`, METRE_EDIT);
    expect(sets(other.text, 'ePSet_MapConversion').sort((a, b) => a.id - b.id).map((set) => set.values.Eastings))
      .toEqual(["'measured',IFCLENGTHMEASURE(5.)", "'measured',IFCLENGTHMEASURE(9999.)"]);
    expect(other.stats.warnings.join('\n')).toContain('another set of the same name states another georeference');
  });

  it('writes a set edited in this session as edited, with a warning', async () => {
    const { text, stats } = await write(`${CONVERSION}\n${CRS}`, METRE_EDIT,
      (view) => { view.setProperty(40, 'ePSet_MapConversion', 'Eastings', 42, PropertyValueType.Real); });
    expect(sets(text, 'ePSet_MapConversion')[0].values.Eastings).toMatch(/\(42\.\)$/);
    expect(sets(text, 'ePSet_ProjectedCRS')[0].values.MapUnit).toBe("$,IFCLABEL('MILLIMETRE')");
    expect(stats.warnings.join('\n')).toContain('they were edited in this session');
    // The edit itself is written, so a caller that refuses unwritten georeferencing has nothing to refuse.
    expect(stats.georeferencingWarnings).toEqual([]);
  });

  it('leaves a rigid operation set, which has no place for a map conversion, with a warning', async () => {
    const rigid = CONVERSION.replace('ePSet_MapConversion', 'ePSet_RigidOperation');
    const { text, stats } = await write(rigid, METRE_EDIT);
    for (const line of rigid.split('\n')) expect(text).toContain(line);
    expect(stats.warnings.join('\n')).toContain('(ePSet_RigidOperation) were not updated');
  });

  it('takes no property from a comment in the list of a set', async () => {
    const commented = CONVERSION.replace('(#50,#51,', '(#50,/* was #999, #98 */#51,');
    const { text, stats } = await write(`${commented}\n${CRS}\n#98=IFCPROPERTYSINGLEVALUE('Removed',$,IFCLABEL('x'),$);`, METRE_EDIT);
    const [{ line, values }] = sets(text, 'ePSet_MapConversion');
    expect(Object.keys(values).sort()).toEqual(['Eastings', 'Northings', 'OrthogonalHeight', 'Scale', 'Surveyor']);
    expect(line).not.toMatch(/#(98|999)\b/);
    expect(stats.warnings.join('\n')).not.toContain(NOT_UPDATED);
  });

  for (const [what, records] of [
    ['a list of values', CONVERSION.replace("IFCPROPERTYSINGLEVALUE('Eastings','measured',IFCLENGTHMEASURE(1000.),$)", "IFCPROPERTYLISTVALUE('Eastings','measured',(IFCLENGTHMEASURE(1000.),IFCLENGTHMEASURE(1001.)),$)")],
    ['a property that is not in the file', CONVERSION.replace(/#50=.*\n/, '')],
    ['a list that is no list of references', CONVERSION.replace('(#50,#51,#52,#53)', "(#50,'x')")],
  ]) {
    it(`leaves every set as it is, with a warning, beside ${what}`, async () => {
      const source = `${records}\n${CRS}`;
      const { text, stats } = await write(source, METRE_EDIT);
      for (const line of source.split('\n')) expect(text).toContain(line);
      expect(text).toContain('IFCMAPCONVERSION(');
      expect(stats.warnings.filter((warning) => warning.includes(NOT_UPDATED) && warning.includes('other than an IfcPropertySingleValue'))).toHaveLength(1);
    });
  }

  it('still updates a set whose other property holds a list of values', async () => {
    const records = CONVERSION.replace("IFCPROPERTYSINGLEVALUE('Surveyor',$,IFCLABEL('J. Doe'),$)", "IFCPROPERTYLISTVALUE('Surveyor',$,(IFCLABEL('J. Doe'),IFCLABEL('R. Roe')),$)");
    const { text, stats } = await write(`${records}\n${CRS}`, METRE_EDIT);
    expect(text).toContain("IFCPROPERTYSINGLEVALUE('Eastings','measured',IFCLENGTHMEASURE(5.),$)");
    expect(text).toContain("#53=IFCPROPERTYLISTVALUE('Surveyor',$,(IFCLABEL('J. Doe'),IFCLABEL('R. Roe')),$);");
    expect(stats.warnings.join('\n')).not.toContain(NOT_UPDATED);
  });

  it('leaves the sets when the unit of the records has no name to state', async () => {
    const records = `${CONVERSION}\n${CRS}
#90=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#91=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#92=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.7),#91);
#93=IFCCONVERSIONBASEDUNIT(#90,.LENGTHUNIT.,'CUBIT',#92);
#94=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#93);
#95=IFCMAPCONVERSION(#10,#94,1.,2.,3.,$,$,$);`;
    const { text, stats } = await write(records, { mapConversion: { eastings: 8 } });
    expect(text).toContain('IFCMAPCONVERSION(#10,#94,8.,2.,3.,$,$,$)');
    expect(sets(text, 'ePSet_MapConversion')[0].values.Eastings).toBe("'measured',IFCLENGTHMEASURE(1000.)");
    expect(stats.warnings.join('\n')).toContain('the length unit of the map coordinates cannot be named or read');
  });
});

describe('preserving georeferencing property sets when synchronization cannot proceed (#14603)', () => {
  it('leaves existing property sets alone for an empty georeferencing edit', async () => {
    const records = [
      CONVERSION, CRS, "#90=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$);",
      '#91=IFCMAPCONVERSION(#10,#90,5.,6.,7.,$,$,$);',
    ].join('\n');
    const { text, stats } = await write(records, {});
    expect(sets(text, 'ePSet_MapConversion')[0].values.Eastings).toBe("'measured',IFCLENGTHMEASURE(1000.)");
    expect(stats.warnings).toEqual([]);
  });

  it('preserves the earlier values and warns when the requested map unit cannot be written', async () => {
    const { text, stats } = await write([CONVERSION, CRS].join('\n'), {
      ...METRE_EDIT, projectedCRS: { name: 'EPSG:2056', mapUnit: 'UNKNOWN' },
    });
    expect(text).toContain("IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,$)");
    expect(sets(text, 'ePSet_ProjectedCRS')[0].values.MapUnit).toBe("$,IFCLABEL('MILLIMETRE')");
    expect(stats.warnings.join('\n')).toContain('the length unit of the map coordinates cannot be named or read');
  });

  it('preserves the earlier values and warns when a named property carries its own Unit', async () => {
    const source = CONVERSION.replace('IFCLENGTHMEASURE(1000.),$)', 'IFCLENGTHMEASURE(1000.),#3)');
    const { text, stats } = await write([source, CRS].join('\n'), METRE_EDIT);
    expect(text).toContain("#50=IFCPROPERTYSINGLEVALUE('Eastings','measured',IFCLENGTHMEASURE(1000.),#3);");
    expect(sets(text, 'ePSet_ProjectedCRS')[0].values.MapUnit).toBe("$,IFCLABEL('MILLIMETRE')");
    expect(stats.warnings.join('\n')).toContain('one of their georeferencing properties carries its own Unit');
    expect(stats.warningDetails).toMatchObject([{ code: 'georefSetsExplicitUnit', params: { sets: 'ePSet_MapConversion, ePSet_ProjectedCRS' } }]);
    expect(stats.georeferencingWarnings).toEqual([]);
  });

  it('preserves CRS-set-only fields on an unrelated edit and clears them when the CRS Name changes or clears them', async () => {
    const crsWithDatums = `${CRS.replace('(#60,#61)', '(#60,#61,#62,#63)')}
#62=IFCPROPERTYSINGLEVALUE('VerticalDatum',$,IFCLABEL('LN02'),$);
#63=IFCPROPERTYSINGLEVALUE('GeodeticDatum',$,IFCLABEL('CH1903+'),$);
#90=IFCPROJECTEDCRS('EPSG:2056',$,$,$,$,$,#3);
#91=IFCMAPCONVERSION(#10,#90,1000.,2000.,3000.,$,$,$);`;
    const kept = await write(`${CONVERSION}\n${crsWithDatums}`, { mapConversion: { eastings: 2000 } });
    expect(sets(kept.text, 'ePSet_ProjectedCRS')[0].values).toEqual({
      Name: "$,IFCLABEL('EPSG:2056')", MapUnit: "$,IFCLABEL('MILLIMETRE')",
      VerticalDatum: "$,IFCLABEL('LN02')", GeodeticDatum: "$,IFCLABEL('CH1903+')",
    });

    const clearedOne = await write(`${CONVERSION}\n${crsWithDatums}`, { projectedCRS: { verticalDatum: '' } });
    expect(sets(clearedOne.text, 'ePSet_ProjectedCRS')[0].values).toEqual({
      Name: "$,IFCLABEL('EPSG:2056')", MapUnit: "$,IFCLABEL('MILLIMETRE')",
      VerticalDatum: '$,$', GeodeticDatum: "$,IFCLABEL('CH1903+')",
    });

    const renamed = await write(`${CONVERSION}\n${crsWithDatums}`, { projectedCRS: { name: 'EPSG:3857' } });
    expect(sets(renamed.text, 'ePSet_ProjectedCRS')[0].values).toEqual({
      Name: "$,IFCLABEL('EPSG:3857')", MapUnit: "$,IFCLABEL('MILLIMETRE')",
      VerticalDatum: '$,$', GeodeticDatum: '$,$',
    });
  });

  it('warns with georefSetsDeltaOnly when a delta export writes new records beside existing legacy sets', async () => {
    const store = await parse(file(`${CONVERSION}\n${CRS}`));
    const { content, stats } = new StepExporter(store).export({ schema: 'IFC4', deltaOnly: true, georefMutations: METRE_EDIT });
    const text = new TextDecoder().decode(content);
    expect(text).toContain('IFCMAPCONVERSION(');
    expect(text).not.toContain('IFCPROPERTYSET(');
    expect(stats.warningDetails).toMatchObject([{ code: 'georefSetsDeltaOnly', params: { sets: 'ePSet_MapConversion, ePSet_ProjectedCRS' } }]);
    expect(stats.georeferencingWarnings).toEqual([]);
  });
});
