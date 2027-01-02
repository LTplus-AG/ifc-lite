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

const STEP_WITH_NUMERIC_PROPS = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('unsafe-int.ifc','2026-10-10T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Project',$,$,$,$,(#4),#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#6,$);
#5=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#5,$,$);
#20=IFCWALL('0000000000000000000020',$,'W-1',$,$,$,$,$,$);
#21=IFCPROPERTYSINGLEVALUE('BigId',$,IFCINTEGER(9007199254740992),$);
#22=IFCPROPERTYSINGLEVALUE('BigReal',$,IFCREAL(1000001.),$);
#23=IFCPROPERTYSINGLEVALUE('NearMillionInt',$,IFCINTEGER(1000001),$);
#24=IFCPROPERTYSINGLEVALUE('ExactMillionInt',$,IFCINTEGER(1000000),$);
#25=IFCPROPERTYSET('0000000000000000000025',$,'Pset_Test',$,(#21,#22,#23,#24));
#26=IFCRELDEFINESBYPROPERTIES('0000000000000000000026',$,$,$,(#20),#25);
ENDSEC;
END-ISO-10303-21;
`;

function idsForProperty(
  baseName: string,
  valueXml: string,
  options: { dataType?: string; cardinality?: 'required' | 'prohibited' } = {},
): string {
  const dtAttr = options.dataType ? ` dataType="${options.dataType}"` : '';
  const cardAttr = options.cardinality ? ` cardinality="${options.cardinality}"` : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>datatype-aware-numeric-equality</title></info>
  <specifications>
    <specification name="${baseName} check" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property${dtAttr}${cardAttr}>
          <propertySet><simpleValue>Pset_Test</simpleValue></propertySet>
          <baseName><simpleValue>${baseName}</simpleValue></baseName>
          <value>${valueXml}</value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>`;
}

describe('datatype-aware exact integer vs float-tolerance equality (#16208)', () => {
  it('uses exact BigInt comparison for integer datatypes across plain, decimal, scientific, and >2^53 forms', () => {
    expect(matchConstraint(enumC(['9007199254740993'], 'xs:integer'), '9007199254740992')).toBe(false);
    expect(matchConstraint(enumC(['9007199254740993'], 'xs:integer'), 9007199254740992)).toBe(false);
    expect(matchConstraint(enumC(['9007199254740992'], 'xs:integer'), '9007199254740993')).toBe(false);
    expect(matchConstraint(enumC(['9007199254740992'], 'xs:integer'), '9007199254740992')).toBe(true);
    expect(matchConstraint(enumC(['+9007199254740992'], 'xs:integer'), '9007199254740992')).toBe(true);
    expect(matchConstraint(enumC(['-9007199254740993'], 'xs:integer'), '-9007199254740992')).toBe(false);
    expect(matchConstraint(enumC(['-9007199254740992'], 'xs:integer'), '-9007199254740992')).toBe(true);

    // Exact integral decimal and scientific forms match exact integers, never via float tolerance.
    expect(matchConstraint(enumC(['1000000.0'], 'xs:integer'), 1000000)).toBe(true);
    expect(matchConstraint(enumC(['1000000.0'], 'xs:integer'), 1000001)).toBe(false);
    expect(matchConstraint(enumC(['1e6'], 'xs:integer'), 1000000)).toBe(true);
    expect(matchConstraint(enumC(['1e6'], 'xs:integer'), 1000001)).toBe(false);
    expect(matchConstraint(enumC(['1000000'], 'xs:integer'), 1000001)).toBe(false);
    expect(matchConstraint(enumC(['9007199254740992.0'], 'xs:integer'), '9007199254740992')).toBe(true);
    expect(matchConstraint(enumC(['9007199254740993.0'], 'xs:integer'), '9007199254740992')).toBe(false);
    expect(matchConstraint(enumC(['9.007199254740992e15'], 'xs:integer'), '9007199254740992')).toBe(true);
    expect(matchConstraint(enumC(['9.007199254740993e15'], 'xs:integer'), '9007199254740992')).toBe(false);

    // Non-integral values are rejected under integer datatypes.
    expect(matchConstraint(enumC(['1.5'], 'xs:integer'), 1)).toBe(false);
    expect(matchConstraint(enumC(['1'], 'xs:integer'), 1.5)).toBe(false);
    expect(matchConstraint(enumC(['1'], 'xs:integer'), '1.5')).toBe(false);
    expect(matchConstraint(enumC(['1.5'], 'xs:integer'), 1.5)).toBe(false);
    expect(matchConstraint(enumC(['1e-1'], 'xs:integer'), 0)).toBe(false);
  });

  it('preserves floating-point tolerance for floating-point/real datatypes regardless of literal form', () => {
    expect(matchConstraint(enumC(['1000000'], 'xs:double'), 1000001)).toBe(true);
    expect(matchConstraint(enumC(['1000000.0'], 'xs:double'), 1000001)).toBe(true);
    expect(matchConstraint(enumC(['1000000'], 'xs:float'), 1000001)).toBe(true);
    expect(matchConstraint(enumC(['1000000'], 'xs:decimal'), 1000001)).toBe(true);
    expect(matchConstraint(enumC(['999999'], 'xs:double'), 1000001)).toBe(false);

    expect(matchConstraint(sv('5'), '9007199254740992')).toBe(false);
    expect(matchConstraint(sv('42'), 42)).toBe(true);
    expect(matchConstraint(sv('42'), 43)).toBe(false);
    expect(matchConstraint(sv('1000000'), 1000000.5)).toBe(true);
    expect(matchConstraint(sv('42'), '42.0000005')).toBe(true);
  });

  it('enforces exact integer equality for IFCINTEGER while preserving float tolerance for IFCREAL end-to-end in validateIDS', async () => {
    const bytes = new TextEncoder().encode(STEP_WITH_NUMERIC_PROPS);
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(0), { disableWorkerScan: true });
    const modelInfo = {
      modelId: 'unsafe-int',
      schemaVersion: store.schemaVersion,
      entityCount: store.entityCount,
    };

    const run = async (
      baseName: string,
      valueXml: string,
      options: { dataType?: string; cardinality?: 'required' | 'prohibited' } = {},
    ) => {
      const report = await validateIDS(
        parseIDS(idsForProperty(baseName, valueXml, options)),
        createDataAccessor(store),
        modelInfo,
        { includePassingEntities: true },
      );
      return report.specificationResults[0];
    };

    // IFCREAL(1000001.) vs "1000000" AND "1000000.0" — both within 1e-6 float tolerance!
    const realVsPlain = await run('BigReal', '<simpleValue>1000000</simpleValue>', {
      dataType: 'IFCREAL',
    });
    expect(realVsPlain.applicableCount).toBe(1);
    expect(realVsPlain.status).toBe('pass');

    const realVsDecimal = await run('BigReal', '<simpleValue>1000000.0</simpleValue>', {
      dataType: 'IFCREAL',
    });
    expect(realVsDecimal.status).toBe('pass');

    const realOutOfTolerance = await run('BigReal', '<simpleValue>999999</simpleValue>', {
      dataType: 'IFCREAL',
    });
    expect(realOutOfTolerance.status).toBe('fail');

    // IFCINTEGER(1000001) vs "1000000", "1000000.0", "1e6" — exact integer rejects off-by-one.
    const nearIntPlain = await run('NearMillionInt', '<simpleValue>1000000</simpleValue>', {
      dataType: 'IFCINTEGER',
    });
    expect(nearIntPlain.status).toBe('fail');

    const nearIntDecimal = await run(
      'NearMillionInt',
      '<xs:restriction base="xs:integer"><xs:enumeration value="1000000.0"/></xs:restriction>',
      { dataType: 'IFCINTEGER' },
    );
    expect(nearIntDecimal.status).toBe('fail');

    const nearIntSci = await run(
      'NearMillionInt',
      '<xs:restriction base="xs:integer"><xs:enumeration value="1e6"/></xs:restriction>',
      { dataType: 'IFCINTEGER' },
    );
    expect(nearIntSci.status).toBe('fail');

    // IFCINTEGER(1000000) matches exact integral decimal and scientific forms.
    const exactIntDecimal = await run(
      'ExactMillionInt',
      '<xs:restriction base="xs:integer"><xs:enumeration value="1000000.0"/></xs:restriction>',
      { dataType: 'IFCINTEGER' },
    );
    expect(exactIntDecimal.status).toBe('pass');

    const exactIntSci = await run(
      'ExactMillionInt',
      '<xs:restriction base="xs:integer"><xs:enumeration value="1e6"/></xs:restriction>',
      { dataType: 'IFCINTEGER' },
    );
    expect(exactIntSci.status).toBe('pass');

    // IFCINTEGER(9007199254740992) vs >2^53 off-by-one and exact forms.
    const offByOne = await run('BigId', '<simpleValue>9007199254740993</simpleValue>', {
      dataType: 'IFCINTEGER',
    });
    expect(offByOne.applicableCount).toBe(1);
    expect(offByOne.status).toBe('fail');
    expect(offByOne.entityResults[0].requirementResults[0].status).toBe('fail');
    expect(offByOne.entityResults[0].requirementResults[0].actualValue).toBe('9007199254740992');
    expect(offByOne.entityResults[0].requirementResults[0].failure?.type).toBe('PROPERTY_VALUE_MISMATCH');

    const exact = await run('BigId', '<simpleValue>9007199254740992</simpleValue>', {
      dataType: 'IFCINTEGER',
    });
    expect(exact.status).toBe('pass');

    const exactSci = await run(
      'BigId',
      '<xs:restriction base="xs:integer"><xs:enumeration value="9.007199254740992e15"/></xs:restriction>',
      { dataType: 'IFCINTEGER' },
    );
    expect(exactSci.status).toBe('pass');

    const offByOneSci = await run(
      'BigId',
      '<xs:restriction base="xs:integer"><xs:enumeration value="9.007199254740993e15"/></xs:restriction>',
      { dataType: 'IFCINTEGER' },
    );
    expect(offByOneSci.status).toBe('fail');

    const safeControl = await run('BigId', '<simpleValue>5</simpleValue>', {
      dataType: 'IFCINTEGER',
    });
    expect(safeControl.status).toBe('fail');
    expect(safeControl.entityResults[0].requirementResults[0].actualValue).toBe('9007199254740992');

    const prohibitedOffByOne = await run('BigId', '<simpleValue>9007199254740993</simpleValue>', {
      dataType: 'IFCINTEGER',
      cardinality: 'prohibited',
    });
    expect(prohibitedOffByOne.status).toBe('pass');

    const prohibitedExact = await run('BigId', '<simpleValue>9007199254740992</simpleValue>', {
      dataType: 'IFCINTEGER',
      cardinality: 'prohibited',
    });
    expect(prohibitedExact.status).toBe('fail');
    expect(prohibitedExact.entityResults[0].requirementResults[0].failure?.type).toBe('PROHIBITED_PROPERTY_EXISTS');
  });
});
