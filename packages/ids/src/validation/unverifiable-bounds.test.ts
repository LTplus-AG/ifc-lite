/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser } from '@ifc-lite/parser';
import { createDataAccessor } from '../bridge/data-accessor.js';
import { parseIDS } from '../parser/xml-parser.js';
import { createTranslationService } from '../translation/index.js';
import type { IDSBoundsConstraint, IDSDocument, IDSFacet, RequirementOptionality } from '../types.js';
import { validateIDS } from './validator.js';

const ifc = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#10=IFCWALL('0000000000000000000010',$,'Wall',$,$,$,$,$,$);
#11=IFCPROPERTYSINGLEVALUE('Bigger',$,IFCINTEGER(9007199254740996),$);
#12=IFCPROPERTYSINGLEVALUE('Smaller',$,IFCINTEGER(-9007199254740996),$);
#13=IFCPROPERTYSINGLEVALUE('Five',$,IFCINTEGER(5),$);
#20=IFCPROPERTYSET('0000000000000000000020',$,'My',$,(#11,#12,#13));
#21=IFCRELDEFINESBYPROPERTIES('0000000000000000000021',$,$,$,(#10),#20);
ENDSEC;
END-ISO-10303-21;`;

function property(cardinality: RequirementOptionality, name: string, facets: string) {
  return parseIDS(`<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
    <info><title>Bound checks</title></info>
    <specifications><specification name="Wall" ifcVersion="IFC4">
      <applicability><entity><name><simpleValue>IFCWALL</simpleValue></name></entity></applicability>
      <requirements><property cardinality="${cardinality}">
        <propertySet><simpleValue>My</simpleValue></propertySet>
        <baseName><simpleValue>${name}</simpleValue></baseName>
        <value><xs:restriction base="xs:integer">${facets}</xs:restriction></value>
      </property></requirements>
    </specification></specifications>
  </ids>`);
}

async function check(doc: IDSDocument, translated = false) {
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(ifc).buffer, { disableWorkerScan: true });
  const report = await validateIDS(doc, createDataAccessor(store), {
    modelId: 'wall', schemaVersion: store.schemaVersion, entityCount: store.entityCount,
  }, translated ? { translator: createTranslationService('en') } : undefined);
  const [spec] = report.specificationResults;
  expect(spec.applicableCount).toBe(1);
  const [entity] = spec.entityResults;
  const [result] = entity.requirementResults;
  expect(entity.passed).toBe(result.status === 'pass');
  expect(spec.status).toBe(result.status);
  return result;
}

describe('an unverifiable restriction cannot satisfy a prohibition (#15686)', () => {
  for (const cardinality of ['prohibited', 'required', 'optional'] as const) {
    it.each([
      ['Bigger', 'minInclusive', '9007199254740993'],
      ['Bigger', 'minExclusive', '9007199254740993'],
      ['Smaller', 'maxInclusive', '-9007199254740993'],
      ['Smaller', 'maxExclusive', '-9007199254740993'],
      ['Five', 'maxInclusive', '9007199254740993'],
      ['Five', 'minInclusive', '6,5'],
    ])(`${cardinality} rejects %s with xs:%s="%s"`, async (name, facet, raw) => {
      const result = await check(property(cardinality, name, `<xs:${facet} value="${raw}"/>`));
      expect(result.status).toBe('fail');
      expect(result.failureReason).toContain(`xs:${facet}="${raw}"`);
      expect(result.failureReason).toMatch(/cannot be evaluated|unparseable|unsafe integer/i);
    });
  }

  it.each([
    ['minInclusive', 5, 'fail'], ['minInclusive', 6, 'pass'],
    ['maxInclusive', 5, 'fail'], ['maxInclusive', 4, 'pass'],
    ['minExclusive', 5, 'pass'], ['maxExclusive', 5, 'pass'],
  ] as const)('inverts an ordinary forbidden range on 5 (%s %i)', async (facet, bound, status) => {
    const result = await check(property('prohibited', 'Five', `<xs:${facet} value="${bound}"/>`));
    expect(result.status).toBe(status);
  });

  it('reports the broken conjunct even when a different family rejects the value first', async () => {
    const doc = property('prohibited', 'Five', '<xs:pattern value="99"/><xs:totalDigits value="oops"/>');
    const result = await check(doc, true);
    expect(result.status).toBe('fail');
    expect(result.failureReason).toContain('xs:totalDigits="oops"');
  });

  const unsafe: IDSBoundsConstraint = { type: 'bounds', base: 'xs:integer', minInclusive: 2 ** 53 };
  const facets: IDSFacet[] = [
    { type: 'entity', name: unsafe },
    { type: 'attribute', name: { type: 'simpleValue', value: 'Name' }, value: unsafe },
    { type: 'property', propertySet: unsafe, baseName: { type: 'simpleValue', value: 'Five' } },
    { type: 'classification', system: unsafe },
    { type: 'material', value: unsafe },
    { type: 'partOf', relation: 'IfcRelAggregates', entity: { type: 'entity', name: unsafe } },
  ];
  for (const facet of facets) {
    it(`rejects unsafe programmatic ${facet.type} bounds even when the target is absent`, async () => {
      const doc = property('prohibited', 'Five', '<xs:minInclusive value="5"/>');
      doc.specifications[0].requirements[0].facet = facet;
      const result = await check(doc);
      expect(result.status).toBe('fail');
      expect(result.failureReason).toMatch(/safe integer/i);
      expect(result.failureReason).toContain('minInclusive');
    });
  }
});
