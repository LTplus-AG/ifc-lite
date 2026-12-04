/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * #12550: a material property that declares its own `Unit` is compared in
 * that unit, not the project unit, as an ordinary property already is.
 */

import { describe, it, expect } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { parseIDS } from '../parser/xml-parser.js';
import { validateIDS } from '../validation/validator.js';
import { createDataAccessor } from './index.js';

const MATERIAL = 20;
const WALL = 50;

// `#2` is the project length unit. The material set and, as the control, the
// wall's ordinary set each hold their own records of the same properties. The
// list, the unresolvable unit (#99) and the IFC4 Fahrenheit unit come from
// madsik's fix.
function records(schema: 'IFC4' | 'IFC2X3', base: number): { step: string; list: string } {
  const rows = [
    `IFCPROPERTYSINGLEVALUE('Thickness',$,IFCPOSITIVELENGTHMEASURE(200.),#9)`,
    `IFCPROPERTYSINGLEVALUE('Width',$,IFCPOSITIVELENGTHMEASURE(300.),$)`,
    `IFCPROPERTYLISTVALUE('Offsets',$,(IFCLENGTHMEASURE(250.),IFCLENGTHMEASURE(500.)),#9)`,
    `IFCPROPERTYSINGLEVALUE('Odd',$,IFCLENGTHMEASURE(7.),#99)`,
    ...(schema === 'IFC4' ? [`IFCPROPERTYSINGLEVALUE('Melting',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(68.),#43)`] : []),
  ];
  return {
    step: rows.map((row, i) => `#${base + i}=${row};`).join('\n'),
    list: rows.map((_, i) => `#${base + i}`).join(','),
  };
}

function ifc(schema: 'IFC4' | 'IFC2X3', projectLength = '$'): string {
  const material = records(schema, 31);
  const ordinary = records(schema, 61);
  const mat = schema === 'IFC2X3' ? `#20=IFCMATERIAL('Concrete');` : `#20=IFCMATERIAL('Concrete',$,$);`;
  const props = schema === 'IFC2X3'
    ? `#30=IFCEXTENDEDMATERIALPROPERTIES(#20,(${material.list}),$,'Probe_Material');`
    : `#30=IFCMATERIALPROPERTIES('Probe_Material',$,(${material.list}),#20);`;
  const wall = schema === 'IFC2X3'
    ? `#50=IFCWALL('2nJrDaLQfJ1QPhdJR0o97J',$,'W',$,$,$,$,$);`
    : `#50=IFCWALL('2nJrDaLQfJ1QPhdJR0o97J',$,'W',$,$,$,$,$,$);`;
  const fahrenheit = schema === 'IFC4' ? `
#40=IFCDIMENSIONALEXPONENTS(0,0,0,0,1,0,0);
#41=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);
#42=IFCMEASUREWITHUNIT(IFCTHERMODYNAMICTEMPERATUREMEASURE(0.5555555555555556),#41);
#43=IFCCONVERSIONBASEDUNITWITHOFFSET(#40,.THERMODYNAMICTEMPERATUREUNIT.,'Fahrenheit',#42,-459.67);` : '';
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('m.ifc','2026-11-16T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,'P',$,$,$,$,$,#6);
#2=IFCSIUNIT(*,.LENGTHUNIT.,${projectLength},.METRE.);
#6=IFCUNITASSIGNMENT((#2));
#9=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);${fahrenheit}
${mat}
${props}
${material.step}
${wall}
#51=IFCPROPERTYSET('0aF8zX9mT1Hx2V3cP4kL5n',$,'Probe_Material',$,(${ordinary.list}));
#52=IFCRELDEFINESBYPROPERTIES('1xdwj8qGXK4hzoNbvMdXJW',$,$,$,(#50),#51);
${ordinary.step}
ENDSEC;
END-ISO-10303-21;
`;
}

async function parse(source: string) {
  const b = new TextEncoder().encode(source);
  return new IfcParser().parseColumnar(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
}

type Accessor = ReturnType<typeof createDataAccessor>;
const propOf = (accessor: Accessor, expressId: number, name: string) =>
  accessor.getPropertySets(expressId).find(p => p.name === 'Probe_Material')?.properties.find(p => p.name === name);
const prop = async (source: string, expressId: number, name: string) =>
  propOf(createDataAccessor(await parse(source)), expressId, name);

const sv = (v: string) => `<simpleValue>${v}</simpleValue>`;
const bound = (max: number) => `<xs:restriction base="xs:double"><xs:maxInclusive value="${max}"/></xs:restriction>`;
function ids(baseName: string, value: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>Material property own unit</title></info>
  <specifications>
    <specification name="s" ifcVersion="IFC2X3 IFC4">
      <applicability maxOccurs="unbounded"><entity><name>${sv('IFCMATERIAL')}</name></entity></applicability>
      <requirements>
        <property dataType="IFCPOSITIVELENGTHMEASURE"><propertySet>${sv('Probe_Material')}</propertySet><baseName>${sv(baseName)}</baseName><value>${value}</value></property>
      </requirements>
    </specification>
  </specifications>
</ids>`;
}

async function status(schema: 'IFC4' | 'IFC2X3', baseName: string, value: string): Promise<string> {
  const store = await parse(ifc(schema));
  const report = await validateIDS(parseIDS(ids(baseName, value)), createDataAccessor(store), {
    modelId: 'm', schemaVersion: store.schemaVersion, entityCount: store.entityCount,
  });
  expect(report.specificationResults[0].applicableCount).toBe(1);
  return report.specificationResults[0].status;
}

describe.each(['IFC4', 'IFC2X3'] as const)('material property own unit in IDS (%s, #12550)', (schema) => {
  it('200 mm thickness equals 0.2 (metres)', async () => { expect(await status(schema, 'Thickness', sv('0.2'))).toBe('pass'); });
  it('200 mm thickness is at most 1 metre', async () => { expect(await status(schema, 'Thickness', bound(1))).toBe('pass'); });
  it('200 mm thickness is not 200 metres', async () => { expect(await status(schema, 'Thickness', sv('200'))).toBe('fail'); });
  it('a property without an own unit stays in the project unit', async () => { expect(await status(schema, 'Width', sv('300'))).toBe('pass'); });

  it('reads a material property the same as its ordinary property set twin', async () => {
    for (const projectLength of ['$', '.MILLI.']) {
      const accessor = createDataAccessor(await parse(ifc(schema, projectLength)));
      const ordinary = accessor.getPropertySets(WALL).find(p => p.name === 'Probe_Material')?.properties ?? [];
      expect(ordinary).toHaveLength(schema === 'IFC4' ? 5 : 4);
      for (const twin of ordinary) {
        expect(propOf(accessor, MATERIAL, twin.name), `${projectLength} ${twin.name}`).toEqual(twin);
      }
    }
  });
});

describe('material property own unit in the IDS bridge, edge cases (#12550)', () => {
  it('converts list members with their own millimetre unit to metres', async () => {
    const values = (await prop(ifc('IFC4'), MATERIAL, 'Offsets'))?.values?.map(Number);
    expect(values?.[0]).toBeCloseTo(0.25, 12);
    expect(values?.[1]).toBeCloseTo(0.5, 12);
  });

  it('converts 68 in an own Fahrenheit unit to 293.15 K', async () => {
    expect(Number((await prop(ifc('IFC4'), MATERIAL, 'Melting'))?.value)).toBeCloseTo(293.15, 9);
  });

  it('applies the project unit to a material property without its own unit', async () => {
    expect((await prop(ifc('IFC4', '.MILLI.'), MATERIAL, 'Width'))?.value).toBeCloseTo(0.3, 12);
  });

  it('does not scale a value whose own unit cannot be resolved by the project factor', async () => {
    expect((await prop(ifc('IFC4', '.MILLI.'), MATERIAL, 'Odd'))?.value).toBe(7);
  });
});
