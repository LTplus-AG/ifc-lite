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

function ifc(schema: 'IFC4' | 'IFC2X3'): string {
  const mat = schema === 'IFC2X3' ? `#20=IFCMATERIAL('Concrete');` : `#20=IFCMATERIAL('Concrete',$,$);`;
  const props = schema === 'IFC2X3'
    ? `#30=IFCEXTENDEDMATERIALPROPERTIES(#20,(#31,#32),$,'Probe_Material');`
    : `#30=IFCMATERIALPROPERTIES('Probe_Material',$,(#31,#32),#20);`;
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('m.ifc','2026-11-16T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('1hqIFTRjfV6AWq_bMtnZwI',$,'P',$,$,$,$,$,#6);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#6=IFCUNITASSIGNMENT((#2));
#9=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
${mat}
${props}
#31=IFCPROPERTYSINGLEVALUE('Thickness',$,IFCPOSITIVELENGTHMEASURE(200.),#9);
#32=IFCPROPERTYSINGLEVALUE('Width',$,IFCPOSITIVELENGTHMEASURE(300.),$);
ENDSEC;
END-ISO-10303-21;
`;
}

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
  const b = new TextEncoder().encode(ifc(schema));
  const store = await new IfcParser().parseColumnar(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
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
});
