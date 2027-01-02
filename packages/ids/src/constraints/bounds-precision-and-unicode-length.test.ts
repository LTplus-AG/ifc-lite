/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import {
  auditIDSDocument,
  formatConstraint,
  getConstraintMismatchReason,
  matchConstraint,
  parseIDS,
  validateIDS,
  writeIdsXml,
  type IDSBoundsConstraint,
  type IDSDocument,
} from '../index.js';
import { createDataAccessor } from '../bridge/data-accessor.js';

const idsWithRestriction = (base: string, facets: string, propName = 'Val'): string => `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>bounds-check</title></info>
  <specifications>
    <specification name="Spec" ifcVersion="IFC4">
      <applicability><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>
      <requirements>
        <property>
          <propertySet><simpleValue>Pset_Test</simpleValue></propertySet>
          <baseName><simpleValue>${propName}</simpleValue></baseName>
          <value><xs:restriction base="${base}">${facets}</xs:restriction></value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>`;

function boundsConstraintOf(doc: IDSDocument): IDSBoundsConstraint {
  const facet = doc.specifications[0].requirements[0].facet;
  if (facet.type !== 'property' || facet.value?.type !== 'bounds') {
    throw new Error('expected property bounds constraint');
  }
  return facet.value;
}

describe('XSD integer bounds beyond Number.MAX_SAFE_INTEGER fail closed (#15613)', () => {
  it('fails closed on parse, validation, diagnostics, audit, and write for minInclusive="9007199254740993"', async () => {
    const xml = idsWithRestriction('xs:integer', '<xs:minInclusive value="9007199254740993"/>');
    const doc = parseIDS(xml);
    const bounds = boundsConstraintOf(doc);

    expect(bounds.minInclusive).toBeUndefined();
    expect(bounds.unparseableFacets).toEqual([{ facet: 'minInclusive', rawValue: '9007199254740993' }]);

    expect(matchConstraint(bounds, 9007199254740992)).toBe(false);
    expect(matchConstraint(bounds, '9007199254740992')).toBe(false);
    expect(matchConstraint(bounds, '9007199254740993')).toBe(false);

    const reason = getConstraintMismatchReason(bounds, 9007199254740992);
    expect(reason).toContain('9007199254740993');
    expect(formatConstraint(bounds)).toContain('9007199254740993');

    const audit = await auditIDSDocument(xml);
    expect(audit.issues.some((issue) => issue.code === 'E_RESTRICTION_FACET_UNPARSEABLE')).toBe(true);

    expect(() => writeIdsXml(doc)).toThrow(/unparseable/);
  });

  it('rejects negative and derived unsafe integer bounds while keeping safe integer bounds exact', () => {
    for (const [base, value] of [
      ['xs:integer', '-9007199254740993'],
      ['xs:long', '9007199254740992'],
      ['xs:unsignedLong', '9007199254740993'],
    ] as const) {
      const doc = parseIDS(idsWithRestriction(base, `<xs:maxInclusive value="${value}"/>`));
      const bounds = boundsConstraintOf(doc);
      expect(bounds.maxInclusive).toBeUndefined();
      expect(bounds.unparseableFacets).toEqual([{ facet: 'maxInclusive', rawValue: value }]);
      expect(matchConstraint(bounds, 0)).toBe(false);
      expect(() => writeIdsXml(doc)).toThrow(/unparseable/);
    }

    const safeDoc = parseIDS(
      idsWithRestriction('xs:integer', '<xs:minInclusive value="-9007199254740991"/><xs:maxInclusive value="9007199254740991"/>'),
    );
    const safeBounds = boundsConstraintOf(safeDoc);
    expect(safeBounds.minInclusive).toBe(-9007199254740991);
    expect(safeBounds.maxInclusive).toBe(9007199254740991);
    expect(safeBounds.unparseableFacets).toBeUndefined();
    expect(matchConstraint(safeBounds, 9007199254740991)).toBe(true);
    expect(matchConstraint(safeBounds, -9007199254740991)).toBe(true);
    expect(matchConstraint(safeBounds, '9007199254740992')).toBe(false);
    const written = writeIdsXml(safeDoc);
    expect(written).toContain('value="9007199254740991"');
    expect(written).toContain('value="-9007199254740991"');
  });

  it('rejects programmatic unsafe integer bounds in match, diagnostics, and writer, and unsafe count facets on parse', () => {
    const programmatic: IDSBoundsConstraint = {
      type: 'bounds',
      base: 'xs:integer',
      minInclusive: 9007199254740992,
    };
    expect(matchConstraint(programmatic, 9007199254740992)).toBe(false);
    expect(getConstraintMismatchReason(programmatic, 9007199254740992)).toContain('safe integer');
    expect(formatConstraint(programmatic)).toContain('safe integer');

    const doc: IDSDocument = {
      info: { title: 'unsafe' },
      specifications: [{
        id: 's1',
        name: 'Unsafe',
        ifcVersions: ['IFC4'],
        applicability: { facets: [{ type: 'entity', name: { type: 'simpleValue', value: 'IFCWALL' } }] },
        requirements: [{
          id: 'r1',
          optionality: 'required',
          facet: {
            type: 'property',
            propertySet: { type: 'simpleValue', value: 'Pset_Test' },
            baseName: { type: 'simpleValue', value: 'Val' },
            value: programmatic,
          },
        }],
      }],
    };
    expect(() => writeIdsXml(doc)).toThrow(/safe integer/);

    const unsafeLengthDoc = parseIDS(idsWithRestriction('xs:string', '<xs:minLength value="9007199254740993"/>'));
    const unsafeLength = boundsConstraintOf(unsafeLengthDoc);
    expect(unsafeLength.minLength).toBeUndefined();
    expect(unsafeLength.unparseableFacets).toEqual([{ facet: 'minLength', rawValue: '9007199254740993' }]);
    expect(matchConstraint(unsafeLength, 'abc')).toBe(false);
  });
});

describe('XSD string length facets count Unicode code points (#15614)', () => {
  it('counts surrogate pairs as one Unicode character in length, minLength, maxLength, and diagnostics', () => {
    const exact2: IDSBoundsConstraint = { type: 'bounds', base: 'xs:string', length: 2 };
    const min3: IDSBoundsConstraint = { type: 'bounds', base: 'xs:string', minLength: 3 };
    const max2: IDSBoundsConstraint = { type: 'bounds', base: 'xs:string', maxLength: 2 };

    expect(matchConstraint(exact2, 'A😀')).toBe(true);
    expect(matchConstraint(exact2, '😀🚀')).toBe(true);
    expect(matchConstraint(exact2, 'A😀B')).toBe(false);

    expect(matchConstraint(min3, 'A😀')).toBe(false);
    expect(matchConstraint(min3, 'A😀B')).toBe(true);
    expect(getConstraintMismatchReason(min3, 'A😀')).toBe('"A😀" (2 characters) must have at least 3 characters');

    expect(matchConstraint(max2, 'A😀')).toBe(true);
    expect(matchConstraint(max2, 'A😀B')).toBe(false);
    expect(getConstraintMismatchReason(max2, 'A😀B')).toBe('"A😀B" (3 characters) must have at most 2 characters');
  });

  it('applies Unicode code-point counting in end-to-end validateIDS for both applicability and requirement facets', async () => {
    const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('unicode.ifc','2026-10-10T00:00:00',(''),(''),'','','');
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
#21=IFCPROPERTYSINGLEVALUE('Code',$,IFCLABEL('A\\X4\\0001F600\\X0\\'),$);
#22=IFCPROPERTYSET('0000000000000000000022',$,'Pset_Test',$,(#21));
#23=IFCRELDEFINESBYPROPERTIES('0000000000000000000023',$,$,$,(#20),#22);
ENDSEC;
END-ISO-10303-21;
`;
    const ids = `<?xml version="1.0" encoding="UTF-8"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>unicode-length</title></info>
  <specifications>
    <specification name="Length 2 in applicability and minLength 3 in requirement" ifcVersion="IFC4">
      <applicability minOccurs="0" maxOccurs="unbounded">
        <entity><name><simpleValue>IFCWALL</simpleValue></name></entity>
        <property>
          <propertySet><simpleValue>Pset_Test</simpleValue></propertySet>
          <baseName><simpleValue>Code</simpleValue></baseName>
          <value><xs:restriction base="xs:string"><xs:length value="2"/></xs:restriction></value>
        </property>
      </applicability>
      <requirements>
        <property>
          <propertySet><simpleValue>Pset_Test</simpleValue></propertySet>
          <baseName><simpleValue>Code</simpleValue></baseName>
          <value><xs:restriction base="xs:string"><xs:minLength value="3"/></xs:restriction></value>
        </property>
      </requirements>
    </specification>
  </specifications>
</ids>`;

    const bytes = new TextEncoder().encode(ifc);
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(0), { disableWorkerScan: true });
    const report = await validateIDS(
      parseIDS(ids),
      createDataAccessor(store),
      { modelId: 'unicode', schemaVersion: store.schemaVersion, entityCount: store.entityCount },
      { includePassingEntities: true },
    );
    const [spec] = report.specificationResults;
    expect(spec.applicableCount).toBe(1);
    expect(spec.status).toBe('fail');
    expect(spec.entityResults[0].passed).toBe(false);
    expect(spec.entityResults[0].requirementResults[0].status).toBe('fail');
    expect(spec.entityResults[0].requirementResults[0].actualValue).toBe('A😀');
  });
});
