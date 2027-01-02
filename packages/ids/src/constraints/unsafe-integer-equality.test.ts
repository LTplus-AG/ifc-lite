/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import {
  checkAttributeFacet,
  checkPropertyFacet,
  getConstraintMismatchReason,
  matchConstraint,
  parseIDS,
  validateIDS,
  type IDSBoundsConstraint,
  type IDSEnumerationConstraint,
  type IDSPatternConstraint,
  type IDSSimpleValue,
  type IFCDataAccessor,
} from '../index.js';
import { createDataAccessor } from '../bridge/data-accessor.js';
import { createMockAccessor } from '../facets/test-helpers.js';

const sv = (value: string): IDSSimpleValue => ({ type: 'simpleValue', value });
const enumC = (values: string[], base?: string): IDSEnumerationConstraint => ({
  type: 'enumeration',
  values,
  ...(base ? { base } : {}),
});
const patC = (pattern: string, base?: string): IDSPatternConstraint => ({
  type: 'pattern',
  pattern,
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
#25=IFCPROPERTYSINGLEVALUE('FracLabel',$,IFCLABEL('1.5'),$);
#26=IFCPROPERTYSET('0000000000000000000026',$,'Pset_Test',$,(#21,#22,#23,#24,#25));
#27=IFCRELDEFINESBYPROPERTIES('0000000000000000000027',$,$,$,(#20),#26);
#30=IFCSTAIRFLIGHT('0000000000000000000030',$,'Stair-1',$,$,$,$,$,1000000,$,$,$,.STRAIGHT.);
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
    expect(prohibitedExact.notEvaluated).toBeUndefined();
    expect(prohibitedExact.entityResults[0].requirementResults[0].status).toBe('fail');
    expect(prohibitedExact.entityResults[0].requirementResults[0].actualValue).toBe('Pset_Test.BigId = 9007199254740992');
    expect(prohibitedExact.entityResults[0].requirementResults[0].failureReason).toBe(
      'Prohibited: found Pset_Test.BigId = 9007199254740992',
    );

    // Integer <simpleValue> accepts canonical integral decimal & scientific literals
    // across both property requirements and applicability, while rejecting non-integral
    // values, off-by-one values, and huge out-of-budget exponents.
    expect((await run('ExactMillionInt', '<simpleValue>1000000.0</simpleValue>', { dataType: 'IFCINTEGER' })).status).toBe('pass');
    expect((await run('ExactMillionInt', '<simpleValue>1e6</simpleValue>', { dataType: 'IFCINTEGER' })).status).toBe('pass');
    expect((await run('NearMillionInt', '<simpleValue>1000000.0</simpleValue>', { dataType: 'IFCINTEGER' })).status).toBe('fail');
    expect((await run('NearMillionInt', '<simpleValue>1e6</simpleValue>', { dataType: 'IFCINTEGER' })).status).toBe('fail');
    expect((await run('ExactMillionInt', '<simpleValue>1.5</simpleValue>', { dataType: 'IFCINTEGER' })).status).toBe('fail');
    expect((await run('ExactMillionInt', '<simpleValue>1e-1</simpleValue>', { dataType: 'IFCINTEGER' })).status).toBe('fail');
    expect((await run('ExactMillionInt', `<simpleValue>1e${'9'.repeat(25)}</simpleValue>`, { dataType: 'IFCINTEGER' })).status).toBe('fail');
    expect((await run('BigId', '<simpleValue>9.007199254740992e15</simpleValue>', { dataType: 'IFCINTEGER' })).status).toBe('pass');
    expect((await run('BigId', '<simpleValue>9.007199254740993e15</simpleValue>', { dataType: 'IFCINTEGER' })).status).toBe('fail');

    // Applicability path (`propertyFacetPasses`) agrees with requirement checking for <simpleValue>.
    const applicabilityXml = (valueText: string) => `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>int-simpleValue-applicability</title></info>
  <specifications>
    <specification name="App check" ifcVersion="IFC4">
      <applicability minOccurs="1" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
        <property dataType="IFCINTEGER">
          <propertySet><simpleValue>Pset_Test</simpleValue></propertySet>
          <baseName><simpleValue>ExactMillionInt</simpleValue></baseName>
          <value><simpleValue>${valueText}</simpleValue></value>
        </property>
      </applicability>
      <requirements>
        <attribute><name><simpleValue>Name</simpleValue></name></attribute>
      </requirements>
    </specification>
  </specifications>
</ids>`;
    for (const lit of ['1000000.0', '1e6']) {
      const appReport = await validateIDS(parseIDS(applicabilityXml(lit)), createDataAccessor(store), modelInfo);
      expect(appReport.specificationResults[0].applicableCount).toBe(1);
      expect(appReport.specificationResults[0].status).toBe('pass');
    }
    for (const lit of ['1000000.5', '1e-1', '1000001.0']) {
      const appReport = await validateIDS(parseIDS(applicabilityXml(lit)), createDataAccessor(store), modelInfo);
      expect(appReport.specificationResults[0].applicableCount).toBe(0);
    }

    // Integer-typed IFC attribute (`IfcStairFlight.NumberOfRisers = 1000000`) via <simpleValue>.
    const attrIds = (valueText: string) => `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS">
  <info><title>int-attr-simpleValue</title></info>
  <specifications>
    <specification name="Risers" ifcVersion="IFC4">
      <applicability minOccurs="1" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCSTAIRFLIGHT</simpleValue></name></entity>
      </applicability>
      <requirements>
        <attribute>
          <name><simpleValue>NumberOfRisers</simpleValue></name>
          <value><simpleValue>${valueText}</simpleValue></value>
        </attribute>
      </requirements>
    </specification>
  </specifications>
</ids>`;
    for (const lit of ['1000000', '1000000.0', '1e6']) {
      const r = await validateIDS(parseIDS(attrIds(lit)), createDataAccessor(store), modelInfo);
      expect(r.specificationResults[0].applicableCount).toBe(1);
      expect(r.specificationResults[0].status).toBe('pass');
    }
    for (const lit of ['1000000.5', '1e-1', '1000001', '1000001.0', `1e${'9'.repeat(25)}`]) {
      const r = await validateIDS(parseIDS(attrIds(lit)), createDataAccessor(store), modelInfo);
      expect(r.specificationResults[0].applicableCount).toBe(1);
      expect(r.specificationResults[0].status).toBe('fail');
    }

    // Direct attribute facet check with >2^53 scientific <simpleValue>.
    const bigAttrAccessor = {
      getEntityName: () => undefined,
      getDescription: () => undefined,
      getGlobalId: () => undefined,
      getAttribute: (_id: number, name: string) => (name === 'NumberOfRisers' ? '9007199254740992' : undefined),
      getAttributeXsdTypes: (_id: number, name: string) => (name === 'NumberOfRisers' ? ['xs:integer'] : undefined),
    } as unknown as IFCDataAccessor;
    expect(
      checkAttributeFacet(
        { type: 'attribute', name: sv('NumberOfRisers'), value: sv('9.007199254740992e15') },
        1,
        bigAttrAccessor,
      ).passed,
    ).toBe(true);
    expect(
      checkAttributeFacet(
        { type: 'attribute', name: sv('NumberOfRisers'), value: sv('9.007199254740993e15') },
        1,
        bigAttrAccessor,
      ).passed,
    ).toBe(false);

    // Integer bounds reject non-integral values and order >2^53 values exactly in validateIDS,
    // while float bounds preserve decimal acceptance.
    const fracVsIntBounds = await run(
      'FracLabel',
      '<xs:restriction base="xs:integer"><xs:minInclusive value="1"/><xs:maxInclusive value="2"/></xs:restriction>',
    );
    expect(fracVsIntBounds.status).toBe('fail');

    const fracVsDoubleBounds = await run(
      'FracLabel',
      '<xs:restriction base="xs:double"><xs:minInclusive value="1"/><xs:maxInclusive value="2"/></xs:restriction>',
    );
    expect(fracVsDoubleBounds.status).toBe('pass');

    const bigAboveSafeMax = await run(
      'BigId',
      '<xs:restriction base="xs:integer"><xs:maxInclusive value="9007199254740991"/></xs:restriction>',
      { dataType: 'IFCINTEGER' },
    );
    expect(bigAboveSafeMax.status).toBe('fail');

    const bigAboveSafeMinExcl = await run(
      'BigId',
      '<xs:restriction base="xs:integer"><xs:minExclusive value="9007199254740991"/></xs:restriction>',
      { dataType: 'IFCINTEGER' },
    );
    expect(bigAboveSafeMinExcl.status).toBe('pass');
  });

  it('rejects non-integral values and applies exact integer ordering in xs:integer bounds while keeping float bounds intact', () => {
    const intRange: IDSBoundsConstraint = {
      type: 'bounds',
      base: 'xs:integer',
      minInclusive: 1,
      maxInclusive: 2,
    };
    expect(matchConstraint(intRange, 1)).toBe(true);
    expect(matchConstraint(intRange, 2)).toBe(true);
    expect(matchConstraint(intRange, '1.0')).toBe(true);
    expect(matchConstraint(intRange, '2e0')).toBe(true);
    expect(matchConstraint(intRange, '1.5')).toBe(false);
    expect(matchConstraint(intRange, 1.5)).toBe(false);
    expect(matchConstraint(intRange, '1e-1')).toBe(false);
    expect(getConstraintMismatchReason(intRange, '1.5')).toContain('not a valid xs:integer');

    const floatRange: IDSBoundsConstraint = {
      type: 'bounds',
      base: 'xs:double',
      minInclusive: 1,
      maxInclusive: 2,
    };
    expect(matchConstraint(floatRange, '1.5')).toBe(true);
    expect(matchConstraint(floatRange, 1.5)).toBe(true);

    // Exact canonical integer ordering near and beyond 2^53 against safe bounds.
    const maxSafe: IDSBoundsConstraint = {
      type: 'bounds',
      base: 'xs:integer',
      maxInclusive: 9007199254740991,
    };
    expect(matchConstraint(maxSafe, '9007199254740991')).toBe(true);
    expect(matchConstraint(maxSafe, '9007199254740991.1')).toBe(false);
    expect(matchConstraint(maxSafe, '9007199254740992')).toBe(false);
    expect(matchConstraint(maxSafe, '9007199254740993')).toBe(false);
    expect(matchConstraint(maxSafe, '9.007199254740993e15')).toBe(false);

    const minSafeExcl: IDSBoundsConstraint = {
      type: 'bounds',
      base: 'xs:integer',
      minExclusive: 9007199254740991,
    };
    expect(matchConstraint(minSafeExcl, '9007199254740991')).toBe(false);
    expect(matchConstraint(minSafeExcl, '9007199254740992')).toBe(true);
    expect(matchConstraint(minSafeExcl, '9007199254740993')).toBe(true);
    expect(matchConstraint(minSafeExcl, '9.007199254740993e15')).toBe(true);

    const maxNegSafeExcl: IDSBoundsConstraint = {
      type: 'bounds',
      base: 'xs:integer',
      maxExclusive: -9007199254740991,
    };
    expect(matchConstraint(maxNegSafeExcl, '-9007199254740991')).toBe(false);
    expect(matchConstraint(maxNegSafeExcl, '-9007199254740992')).toBe(true);
    expect(matchConstraint(maxNegSafeExcl, '-9007199254740993')).toBe(true);
  });

  it('rejects non-finite overflow literals in float, untyped, and bounds comparisons instead of producing false matches', () => {
    expect(matchConstraint(sv('1e9999999'), 1)).toBe(false);
    expect(matchConstraint(sv('1'), '1e9999999')).toBe(false);
    expect(matchConstraint(sv('-1e9999999'), -1)).toBe(false);
    expect(matchConstraint(sv('1e9999999'), '2e9999999')).toBe(false);
    expect(matchConstraint(enumC(['1e9999999'], 'xs:double'), 1)).toBe(false);
    expect(matchConstraint(enumC(['1e9999999'], 'xs:decimal'), 1)).toBe(false);
    expect(matchConstraint(enumC(['1e9999999'], 'xs:integer'), 1)).toBe(false);
    expect(matchConstraint({ type: 'bounds', base: 'xs:double', minInclusive: 1 }, '1e9999999')).toBe(false);
    expect(matchConstraint({ type: 'bounds', base: 'xs:double', minInclusive: 1 }, Infinity)).toBe(false);
    expect(matchConstraint({ type: 'bounds', base: 'xs:decimal', minInclusive: 1 }, '+INF')).toBe(false);
    expect(matchConstraint({ type: 'bounds', base: 'xs:integer', maxInclusive: 100 }, '1e9999999')).toBe(false);
    expect(matchConstraint({ type: 'bounds', base: 'xs:integer', minInclusive: 1 }, '1e9999999')).toBe(false);
  });

  it('rejects non-finite values before exact-string shortcuts in numeric contexts while preserving plain text equality', () => {
    // Identical non-finite / overflow strings must not bypass numeric guards via exact-string shortcuts.
    expect(matchConstraint(enumC(['1e9999999'], 'xs:double'), '1e9999999')).toBe(false);
    expect(matchConstraint(enumC(['+INF'], 'xs:decimal'), '+INF')).toBe(false);
    expect(matchConstraint(sv('Infinity'), Infinity)).toBe(false);

    for (const base of ['xs:integer', 'xs:decimal', 'xs:float', 'xs:double']) {
      expect(matchConstraint(enumC(['1e9999999'], base), '1e9999999')).toBe(false);
      expect(matchConstraint(enumC(['-1e9999999'], base), '-1e9999999')).toBe(false);
      expect(matchConstraint(enumC(['+INF'], base), '+INF')).toBe(false);
      expect(matchConstraint(enumC(['-INF'], base), '-INF')).toBe(false);
      expect(matchConstraint(enumC(['NaN'], base), 'NaN')).toBe(false);
      expect(matchConstraint(enumC(['Infinity'], base), 'Infinity')).toBe(false);
      expect(matchConstraint(enumC(['-Infinity'], base), '-Infinity')).toBe(false);
    }

    // Non-finite JS numbers never match simpleValue or enumeration constraints.
    expect(matchConstraint(sv('-Infinity'), -Infinity)).toBe(false);
    expect(matchConstraint(sv('NaN'), NaN)).toBe(false);
    expect(matchConstraint(sv('infinity'), Infinity, { caseInsensitive: true })).toBe(false);
    expect(matchConstraint(enumC(['Infinity']), Infinity)).toBe(false);
    expect(matchConstraint(enumC(['-Infinity']), -Infinity)).toBe(false);
    expect(matchConstraint(enumC(['NaN']), NaN)).toBe(false);
    expect(matchConstraint(enumC(['Infinity'], 'xs:double'), Infinity)).toBe(false);
    expect(matchConstraint(enumC(['-Infinity'], 'xs:double'), -Infinity)).toBe(false);
    expect(matchConstraint(enumC(['NaN'], 'xs:double'), NaN)).toBe(false);
    expect(matchConstraint(enumC(['Infinity'], 'xs:string'), Infinity)).toBe(false);

    // Positive controls: plain text / xs:string / label contexts preserve exact string equality.
    expect(matchConstraint(enumC(['Infinity'], 'xs:string'), 'Infinity')).toBe(true);
    expect(matchConstraint(enumC(['+INF'], 'xs:string'), '+INF')).toBe(true);
    expect(matchConstraint(enumC(['NaN'], 'xs:string'), 'NaN')).toBe(true);
    expect(matchConstraint(sv('Infinity'), 'Infinity')).toBe(true);
    expect(matchConstraint(sv('Infinity'), 'Infinity', { stringOnly: true })).toBe(true);
    expect(matchConstraint(sv('+INF'), '+INF', { stringOnly: true })).toBe(true);
  });

  it('rejects whitespace-padded overflow literals, non-finite xs:double/xs:float bounds, and numeric-base pattern/length non-finites (#16208)', () => {
    // Whitespace-padded overflow literals must not bypass numeric guards via exact-string shortcuts on IFCREAL.
    const propAccessor = createMockAccessor([
      {
        expressId: 1,
        type: 'IfcWall',
        properties: [
          { psetName: 'Pset_Test', propName: 'OverflowPos', value: ' 1e9999999 ', dataType: 'IFCREAL' },
          { psetName: 'Pset_Test', propName: 'OverflowNeg', value: ' -1e9999999 ', dataType: 'IFCREAL' },
          { psetName: 'Pset_Test', propName: 'FiniteReal', value: '42', dataType: 'IFCREAL' },
          { psetName: 'Pset_Test', propName: 'LabelText', value: ' 1e9999999 ', dataType: 'IFCLABEL' },
          { psetName: 'Pset_Test', propName: 'StampIso', value: '2024-06-15T12:00:00Z', dataType: 'IFCTIMESTAMP' },
        ],
      },
    ]);
    expect(
      checkPropertyFacet(
        {
          type: 'property',
          propertySet: sv('Pset_Test'),
          baseName: sv('OverflowPos'),
          dataType: sv('IFCREAL'),
          value: enumC([' 1e9999999 ']),
        },
        1,
        propAccessor,
      ).passed,
    ).toBe(false);
    expect(
      checkPropertyFacet(
        {
          type: 'property',
          propertySet: sv('Pset_Test'),
          baseName: sv('OverflowNeg'),
          dataType: sv('IFCREAL'),
          value: enumC([' -1e9999999 ']),
        },
        1,
        propAccessor,
      ).passed,
    ).toBe(false);
    // Positive controls: finite numeric IFCREAL, IFCLABEL text, and IfcTimeStamp ISO dateTime union stay intact.
    expect(
      checkPropertyFacet(
        {
          type: 'property',
          propertySet: sv('Pset_Test'),
          baseName: sv('FiniteReal'),
          dataType: sv('IFCREAL'),
          value: enumC(['42']),
        },
        1,
        propAccessor,
      ).passed,
    ).toBe(true);
    expect(
      checkPropertyFacet(
        {
          type: 'property',
          propertySet: sv('Pset_Test'),
          baseName: sv('LabelText'),
          dataType: sv('IFCLABEL'),
          value: enumC([' 1e9999999 ']),
        },
        1,
        propAccessor,
      ).passed,
    ).toBe(true);
    expect(
      checkPropertyFacet(
        {
          type: 'property',
          propertySet: sv('Pset_Test'),
          baseName: sv('StampIso'),
          dataType: sv('IFCTIMESTAMP'),
          value: enumC(['2024-06-15T12:00:00Z']),
        },
        1,
        propAccessor,
      ).passed,
    ).toBe(true);

    // xs:double and xs:float bounds must reject +INF / -INF / NaN / overflow actuals.
    for (const base of ['xs:double', 'xs:float']) {
      expect(matchConstraint({ type: 'bounds', base, minInclusive: 1 }, '+INF')).toBe(false);
      expect(matchConstraint({ type: 'bounds', base, minInclusive: 1 }, ' +INF ')).toBe(false);
      expect(matchConstraint({ type: 'bounds', base, maxExclusive: 1 }, '-INF')).toBe(false);
      expect(matchConstraint({ type: 'bounds', base, maxExclusive: 1 }, ' -INF ')).toBe(false);
      expect(matchConstraint({ type: 'bounds', base, minInclusive: 1 }, 'NaN')).toBe(false);
      expect(matchConstraint({ type: 'bounds', base, minInclusive: 1 }, '1e9999999')).toBe(false);
      expect(matchConstraint({ type: 'bounds', base, minInclusive: 1 }, ' 1e9999999 ')).toBe(false);
      // Finite positive controls remain passing.
      expect(matchConstraint({ type: 'bounds', base, minInclusive: 1 }, '5')).toBe(true);
      expect(matchConstraint({ type: 'bounds', base, maxExclusive: 1 }, '0.5')).toBe(true);
    }

    // Numeric-base pattern and length-only restrictions reject non-finite actuals while passing finite literals.
    for (const base of ['xs:double', 'xs:integer']) {
      expect(matchConstraint(patC('.*', base), 'NaN')).toBe(false);
      expect(matchConstraint(patC('.*', base), '+INF')).toBe(false);
      expect(matchConstraint(patC('.*', base), '-INF')).toBe(false);
      expect(matchConstraint(patC('.*', base), '1e9999999')).toBe(false);
      expect(matchConstraint(patC('.*', base), ' 1e9999999 ')).toBe(false);
      expect(matchConstraint(patC('[0-9]+', base), '123')).toBe(true);

      expect(matchConstraint({ type: 'bounds', base, length: 3 }, 'NaN')).toBe(false);
      expect(matchConstraint({ type: 'bounds', base, length: 4 }, '+INF')).toBe(false);
      expect(matchConstraint({ type: 'bounds', base, minLength: 1, maxLength: 20 }, '1e9999999')).toBe(false);
      expect(matchConstraint({ type: 'bounds', base, length: 3 }, '123')).toBe(true);
      expect(matchConstraint({ type: 'bounds', base, minLength: 1, maxLength: 5 }, '123')).toBe(true);
    }
    // Positive controls for xs:string pattern/length restrictions stay unaffected.
    expect(matchConstraint(patC('.*', 'xs:string'), 'NaN')).toBe(true);
    expect(matchConstraint({ type: 'bounds', base: 'xs:string', length: 3 }, 'NaN')).toBe(true);
    expect(matchConstraint({ type: 'bounds', base: 'xs:string', length: 4 }, '+INF')).toBe(true);
  });

  it('enforces exact text equality for explicit xs:string enumerations while preserving untyped numeric tolerance (#16208)', () => {
    expect(matchConstraint(enumC(['42'], 'xs:string'), '42.0000005')).toBe(false);
    expect(matchConstraint(enumC(['42'], 'xs:string'), '42.0')).toBe(false);
    expect(matchConstraint(enumC(['42'], 'xs:string'), '42')).toBe(true);
    expect(matchConstraint(enumC(['42'], 'xsd:string'), '42.0000005')).toBe(false);
    expect(matchConstraint(enumC(['42'], 'xsd:string'), '42')).toBe(true);

    // Untyped enumerations preserve standard IDS numeric tolerance while still blocking leading-zero coercion.
    expect(matchConstraint(enumC(['42']), '42.0000005')).toBe(true);
    expect(matchConstraint(enumC(['42']), '42')).toBe(true);
    expect(matchConstraint(enumC(['42']), '042')).toBe(false);
  });
});
