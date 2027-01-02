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

const STEP_WITH_UNSAFE_INT = `ISO-10303-21;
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
#22=IFCPROPERTYSET('0000000000000000000022',$,'Pset_Test',$,(#21));
#23=IFCRELDEFINESBYPROPERTIES('0000000000000000000023',$,$,$,(#20),#22);
ENDSEC;
END-ISO-10303-21;
`;

function idsForBigId(expectedValue: string, cardinality: 'required' | 'prohibited' = 'required'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>unsafe-integer-equality</title></info>
  <specifications>
    <specification name="BigId check" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
      </applicability>
      <requirements>
        <property dataType="IFCINTEGER" cardinality="${cardinality}">
          <propertySet><simpleValue>Pset_Test</simpleValue></propertySet>
          <baseName><simpleValue>BigId</simpleValue></baseName>
          <value><simpleValue>${expectedValue}</simpleValue></value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>`;
}

describe('exact integer equality beyond Number.MAX_SAFE_INTEGER (#16208)', () => {
  it('distinguishes 9007199254740992 from 9007199254740993 in simpleValue and enumeration constraints', () => {
    expect(matchConstraint(sv('9007199254740993'), '9007199254740992')).toBe(false);
    expect(matchConstraint(sv('9007199254740993'), 9007199254740992)).toBe(false);
    expect(matchConstraint(sv('9007199254740992'), '9007199254740993')).toBe(false);
    expect(matchConstraint(sv('9007199254740992'), '9007199254740992')).toBe(true);
    expect(matchConstraint(sv('+9007199254740992'), '9007199254740992')).toBe(true);
    expect(matchConstraint(sv('-9007199254740993'), '-9007199254740992')).toBe(false);
    expect(matchConstraint(sv('-9007199254740992'), '-9007199254740992')).toBe(true);

    expect(matchConstraint(enumC(['9007199254740993'], 'xs:integer'), '9007199254740992')).toBe(false);
    expect(matchConstraint(enumC(['9007199254740992'], 'xs:integer'), '9007199254740992')).toBe(true);
  });

  it('preserves safe integer comparisons and floating-point tolerance controls', () => {
    expect(matchConstraint(sv('5'), '9007199254740992')).toBe(false);
    expect(matchConstraint(sv('42'), 42)).toBe(true);
    expect(matchConstraint(sv('42'), 43)).toBe(false);
    expect(matchConstraint(sv('1000000'), 1000000.5)).toBe(true);
    expect(matchConstraint(sv('42'), '42.0000005')).toBe(true);
  });

  it('rejects IFCINTEGER(9007199254740992) against required 9007199254740993 end-to-end in validateIDS', async () => {
    const bytes = new TextEncoder().encode(STEP_WITH_UNSAFE_INT);
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(0), { disableWorkerScan: true });
    const modelInfo = {
      modelId: 'unsafe-int',
      schemaVersion: store.schemaVersion,
      entityCount: store.entityCount,
    };

    const run = async (expected: string, cardinality: 'required' | 'prohibited' = 'required') => {
      const report = await validateIDS(
        parseIDS(idsForBigId(expected, cardinality)),
        createDataAccessor(store),
        modelInfo,
        { includePassingEntities: true },
      );
      return report.specificationResults[0];
    };

    const offByOne = await run('9007199254740993');
    expect(offByOne.applicableCount).toBe(1);
    expect(offByOne.status).toBe('fail');
    expect(offByOne.entityResults[0].requirementResults[0].status).toBe('fail');
    expect(offByOne.entityResults[0].requirementResults[0].actualValue).toBe('9007199254740992');
    expect(offByOne.entityResults[0].requirementResults[0].failure?.type).toBe('PROPERTY_VALUE_MISMATCH');

    const exact = await run('9007199254740992');
    expect(exact.status).toBe('pass');

    const safeControl = await run('5');
    expect(safeControl.status).toBe('fail');
    expect(safeControl.entityResults[0].requirementResults[0].actualValue).toBe('9007199254740992');

    const prohibitedOffByOne = await run('9007199254740993', 'prohibited');
    expect(prohibitedOffByOne.status).toBe('pass');

    const prohibitedExact = await run('9007199254740992', 'prohibited');
    expect(prohibitedExact.status).toBe('fail');
    expect(prohibitedExact.entityResults[0].requirementResults[0].failure?.type).toBe('PROHIBITED_PROPERTY_EXISTS');
  });
});
