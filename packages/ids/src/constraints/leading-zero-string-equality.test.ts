/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import {
  matchConstraint,
  parseIDS,
  validateIDS,
  type IDSEnumerationConstraint,
  type IDSSimpleValue,
} from '../index.js';
import { createDataAccessor } from '../bridge/data-accessor.js';

const sv = (value: string): IDSSimpleValue => ({ type: 'simpleValue', value });
const enumC = (values: string[], base?: string): IDSEnumerationConstraint => ({
  type: 'enumeration',
  values,
  ...(base ? { base } : {}),
});

const STEP_WITH_LEADING_ZERO = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('leading-zero.ifc','2026-10-10T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,(#4),#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);
#5=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#5,$,$);
#20=IFCWALL('0000000000000000000020',$,'001',$,$,$,$,$,$);
#21=IFCPROPERTYSINGLEVALUE('LabelCode',$,IFCLABEL('001'),$);
#22=IFCPROPERTYSINGLEVALUE('TextCode',$,IFCTEXT('001'),$);
#23=IFCPROPERTYSINGLEVALUE('Count',$,IFCINTEGER(1),$);
#24=IFCPROPERTYSINGLEVALUE('FracLabel',$,IFCLABEL('1.5'),$);
#25=IFCPROPERTYSET('0000000000000000000025',$,'Pset_Test',$,(#21,#22,#23,#24));
#26=IFCRELDEFINESBYPROPERTIES('0000000000000000000026',$,$,$,(#20),#25);
ENDSEC;
END-ISO-10303-21;
`;

function attributeNameIds(valueXml: string, cardinality: 'required' | 'prohibited' = 'required'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>leading-zero-attribute</title></info>
  <specifications>
    <specification name="Wall Name check" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
      </applicability>
      <requirements>
        <attribute cardinality="${cardinality}">
          <name><simpleValue>Name</simpleValue></name>
          <value>${valueXml}</value>
        </attribute>
      </requirements>
    </specification>
  </specifications>
</ids>`;
}

function propertyIds(baseName: string, valueXml: string, dataType?: string): string {
  const dtAttr = dataType ? ` dataType="${dataType}"` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>leading-zero-property</title></info>
  <specifications>
    <specification name="Property check" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property${dtAttr}>
          <propertySet><simpleValue>Pset_Test</simpleValue></propertySet>
          <baseName><simpleValue>${baseName}</simpleValue></baseName>
          <value>${valueXml}</value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>`;
}

describe('exact text equality for leading-zero strings (#16208)', () => {
  it('does not coerce leading-zero plain strings in matchConstraint unless an explicit numeric base applies', () => {
    expect(matchConstraint(sv('1'), '001')).toBe(false);
    expect(matchConstraint(sv('001'), '1')).toBe(false);
    expect(matchConstraint(sv('002'), '001')).toBe(false);
    expect(matchConstraint(sv('001'), '001')).toBe(true);

    expect(matchConstraint(enumC(['1'], 'xs:string'), '001')).toBe(false);
    expect(matchConstraint(enumC(['1']), '001')).toBe(false);

    // Explicit numeric datatype controls keep numeric comparison.
    expect(matchConstraint(enumC(['1'], 'xs:integer'), '001')).toBe(true);
    expect(matchConstraint(enumC(['1'], 'xs:decimal'), '001')).toBe(true);
    expect(matchConstraint(sv('001'), 1)).toBe(true);
    expect(matchConstraint(sv('1'), 1)).toBe(true);
  });

  it('keeps Name = "001" distinct from "1" while preserving explicit numeric datatype controls in validateIDS', async () => {
    const bytes = new TextEncoder().encode(STEP_WITH_LEADING_ZERO);
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(0), { disableWorkerScan: true });
    const modelInfo = {
      modelId: 'leading-zero',
      schemaVersion: store.schemaVersion,
      entityCount: store.entityCount,
    };

    const run = async (ids: string) =>
      (
        await validateIDS(parseIDS(ids), createDataAccessor(store), modelInfo, {
          includePassingEntities: true,
        })
      ).specificationResults[0];

    const nameVsOne = await run(attributeNameIds('<simpleValue>1</simpleValue>'));
    expect(nameVsOne.applicableCount).toBe(1);
    expect(nameVsOne.status).toBe('fail');
    expect(nameVsOne.entityResults[0].requirementResults[0].actualValue).toBe('001');
    expect(nameVsOne.entityResults[0].requirementResults[0].failure?.type).toBe('ATTRIBUTE_VALUE_MISMATCH');

    const nameVsControl = await run(attributeNameIds('<simpleValue>002</simpleValue>'));
    expect(nameVsControl.status).toBe('fail');
    expect(nameVsControl.entityResults[0].requirementResults[0].actualValue).toBe('001');

    const nameExact = await run(attributeNameIds('<simpleValue>001</simpleValue>'));
    expect(nameExact.status).toBe('pass');

    const nameStringEnum = await run(
      attributeNameIds('<xs:restriction base="xs:string"><xs:enumeration value="1"/></xs:restriction>'),
    );
    expect(nameStringEnum.status).toBe('fail');

    const nameIntegerEnum = await run(
      attributeNameIds('<xs:restriction base="xs:integer"><xs:enumeration value="1"/></xs:restriction>'),
    );
    expect(nameIntegerEnum.status).toBe('pass');

    const nameDecimalEnum = await run(
      attributeNameIds('<xs:restriction base="xs:decimal"><xs:enumeration value="1"/></xs:restriction>'),
    );
    expect(nameDecimalEnum.status).toBe('pass');

    const labelProp = await run(propertyIds('LabelCode', '<simpleValue>1</simpleValue>'));
    expect(labelProp.status).toBe('fail');

    const labelStringEnum = await run(
      propertyIds('LabelCode', '<xs:restriction base="xs:string"><xs:enumeration value="1"/></xs:restriction>'),
    );
    expect(labelStringEnum.status).toBe('fail');

    const labelUntypedEnum = await run(
      propertyIds('LabelCode', '<xs:restriction><xs:enumeration value="1"/></xs:restriction>'),
    );
    expect(labelUntypedEnum.status).toBe('fail');

    // Explicit numeric restriction base takes precedence over IFCLABEL text classification.
    const labelIntegerEnum = await run(
      propertyIds('LabelCode', '<xs:restriction base="xs:integer"><xs:enumeration value="1"/></xs:restriction>'),
    );
    expect(labelIntegerEnum.status).toBe('pass');

    const labelIntegerEnumTypedFacet = await run(
      propertyIds(
        'LabelCode',
        '<xs:restriction base="xs:integer"><xs:enumeration value="1"/></xs:restriction>',
        'IFCLABEL',
      ),
    );
    expect(labelIntegerEnumTypedFacet.status).toBe('pass');

    const labelDecimalEnum = await run(
      propertyIds('LabelCode', '<xs:restriction base="xs:decimal"><xs:enumeration value="1"/></xs:restriction>'),
    );
    expect(labelDecimalEnum.status).toBe('pass');

    const labelDoubleEnum = await run(
      propertyIds('LabelCode', '<xs:restriction base="xs:double"><xs:enumeration value="1"/></xs:restriction>'),
    );
    expect(labelDoubleEnum.status).toBe('pass');

    const labelFloatEnum = await run(
      propertyIds('LabelCode', '<xs:restriction base="xs:float"><xs:enumeration value="1"/></xs:restriction>'),
    );
    expect(labelFloatEnum.status).toBe('pass');

    // Non-integral text still fails an explicit xs:integer restriction.
    const fracLabelIntegerEnum = await run(
      propertyIds('FracLabel', '<xs:restriction base="xs:integer"><xs:enumeration value="1"/></xs:restriction>'),
    );
    expect(fracLabelIntegerEnum.status).toBe('fail');

    // Applicability path (propertyFacetPasses) matches checkPropertyFacet semantics.
    const applicabilityCheck = await run(`<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>applicability-numeric-base</title></info>
  <specifications>
    <specification name="Applicability xs:integer on IFCLABEL" ifcVersion="IFC4">
      <applicability minOccurs="1" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
        <property>
          <propertySet><simpleValue>Pset_Test</simpleValue></propertySet>
          <baseName><simpleValue>LabelCode</simpleValue></baseName>
          <value><xs:restriction base="xs:integer"><xs:enumeration value="1"/></xs:restriction></value>
        </property>
      </applicability>
      <requirements>
        <attribute><name><simpleValue>Name</simpleValue></name></attribute>
      </requirements>
    </specification>
  </specifications>
</ids>`);
    expect(applicabilityCheck.applicableCount).toBe(1);
    expect(applicabilityCheck.status).toBe('pass');

    const textProp = await run(propertyIds('TextCode', '<simpleValue>1</simpleValue>'));
    expect(textProp.status).toBe('fail');

    const numericProp = await run(propertyIds('Count', '<simpleValue>001</simpleValue>', 'IFCINTEGER'));
    expect(numericProp.status).toBe('pass');
  });
});
