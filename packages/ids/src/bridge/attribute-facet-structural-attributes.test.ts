/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { ColumnarParser, StepTokenizer } from '@ifc-lite/parser';
import type { EntityRef } from '@ifc-lite/parser';
import { parseIDS } from '../parser/xml-parser.js';
import type { IDSConstraint } from '../types.js';
import { checkAttributeFacet } from '../facets/attribute-facet.js';
import { createDataAccessor } from './data-accessor.js';
import { validateIDS } from '../validation/validator.js';
import { overlayEntityLookup } from './entity-visibility.js';

const schemas = ['IFC2X3', 'IFC4', 'IFC4X3_ADD2'];

async function accessorFor(schema: string, wallPlacement = '#30') {
  const ifc = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('ids-attribute.ifc','2026-01-01T00:00:00',(''),(''),'','', '');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#10=IFCWALL('2vN9xgHqv3jR8tKm6LpQwA',#20,'W-1',$,'',${wallPlacement},#40,'W-1',.NOTDEFINED.);
#11=IFCWALLTYPE('0eA6m4fELI9QBIhP3wiLAp',#20,'Wall type',$,'IfcWall',(#50),(#60),'WT-1','ElementType',.NOTDEFINED.);
ENDSEC;
END-ISO-10303-21;`;
  const source = new TextEncoder().encode(ifc);
  const tokenizer = new StepTokenizer(source);
  const refs: EntityRef[] = Array.from(tokenizer.scanEntitiesFast(), (ref) => ({
    expressId: ref.expressId,
    type: ref.type,
    byteOffset: ref.offset,
    byteLength: ref.length,
    lineNumber: ref.line,
  }));
  const store = await new ColumnarParser().parseLite(
    source.buffer.slice(0) as ArrayBuffer,
    refs,
    {}
  );
  return createDataAccessor(store);
}

const attribute = (name: IDSConstraint) => ({
  type: 'attribute' as const,
  name,
});

describe('IDS attribute facets read structural attributes (#10543)', () => {
  it('keeps authored structural references visible on overlay-created entities', () => {
    const lookup = overlayEntityLookup({
      isDeleted: () => false,
      getNewEntities: () => [{
        expressId: 90,
        type: 'IfcWall',
        attributes: ['2vN9xgHqv3jR8tKm6LpQwA', '#20', 'W-1', null, '', '#30', '#40', 'W-1', '.NOTDEFINED.'],
      }],
    }, 'IFC4');
    const attributes = lookup.createdAttributes(90);
    expect(attributes).toContainEqual({ name: 'GlobalId', value: '2vN9xgHqv3jR8tKm6LpQwA' });
    expect(attributes).toContainEqual({ name: 'OwnerHistory', value: 20 });
    expect(attributes).toContainEqual({ name: 'ObjectPlacement', value: 30 });
    expect(attributes).toContainEqual({ name: 'Representation', value: 40 });
  });

  it.each(schemas)('%s exposes root and type references as set attributes', async (schema) => {
    const accessor = await accessorFor(schema);
    expect(accessor.getAttributeNames?.(10)).toContain('GlobalId');
    expect(accessor.getAttributeNames?.(10)).toContain('OwnerHistory');
    expect(accessor.getAttributeNames?.(10)).toContain('ObjectPlacement');
    expect(accessor.getAttributeNames?.(10)).toContain('Representation');
    expect(accessor.getAttributeNames?.(11)).toContain('HasPropertySets');
    expect(accessor.getAttributeNames?.(11)).toContain('RepresentationMaps');

    for (const [expressId, name] of [
      [10, 'OwnerHistory'],
      [10, 'ObjectPlacement'],
      [10, 'Representation'],
      [11, 'HasPropertySets'],
      [11, 'RepresentationMaps'],
    ] as const) {
      expect(checkAttributeFacet(attribute({ type: 'simpleValue', value: name }), expressId, accessor).passed).toBe(true);
    }
    expect(accessor.getAttribute?.(10, 'OwnerHistory')).toBe(20);
    expect(accessor.getAttribute?.(10, 'ObjectPlacement')).toBe(30);
    expect(accessor.getAttribute?.(10, 'Representation')).toBe(40);
    expect(accessor.getAttribute?.(11, 'HasPropertySets')).toBe('50');
    expect(accessor.getAttribute?.(11, 'RepresentationMaps')).toBe('60');
  });

  it.each(schemas)('%s omits unset structural references from attribute names', async (schema) => {
    const accessor = await accessorFor(schema, '$');
    expect(accessor.getAttributeNames?.(10)).not.toContain('ObjectPlacement');
    expect(accessor.getAttribute?.(10, 'ObjectPlacement')).toBeUndefined();
    expect(
      checkAttributeFacet(attribute({ type: 'pattern', pattern: 'ObjectPlacement' }), 10, accessor).passed
    ).toBe(false);
  });

  it('matches GlobalId by pattern and enumeration', async () => {
    const accessor = await accessorFor('IFC4');
    expect(checkAttributeFacet(attribute({ type: 'pattern', pattern: 'Global.*' }), 10, accessor).passed).toBe(true);
    expect(checkAttributeFacet(attribute({ type: 'enumeration', values: ['GlobalId'] }), 10, accessor).passed).toBe(true);
  });

  it('uses set structural attributes in applicability and prohibited requirements', async () => {
    const accessor = await accessorFor('IFC4');
    const validate = async (applicability: string, requirement: string) => {
      const document = parseIDS(`<?xml version="1.0"?>
<ids xmlns="http://standards.buildingsmart.org/IDS" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <info><title>Structural attributes</title></info>
  <specifications><specification name="Structural attributes" ifcVersion="IFC4">
    <applicability><entity><name><simpleValue>IFCWALL</simpleValue></name></entity>${applicability}</applicability>
    <requirements>${requirement}</requirements>
  </specification></specifications>
</ids>`);
      const report = await validateIDS(document, accessor, {
        modelId: 'm',
        schemaVersion: 'IFC4',
        entityCount: 2,
      });
      return report.specificationResults[0].status;
    };

    expect(await validate(
      '<attribute><name><simpleValue>ObjectPlacement</simpleValue></name></attribute>',
      '<attribute><name><simpleValue>Name</simpleValue></name><value><simpleValue>W-1</simpleValue></value></attribute>'
    )).toBe('pass');
    expect(await validate(
      '<attribute><name><xs:restriction base="xs:string"><xs:pattern value="Global.*"/></xs:restriction></name></attribute>',
      '<attribute><name><simpleValue>Name</simpleValue></name><value><simpleValue>W-1</simpleValue></value></attribute>'
    )).toBe('pass');
    expect(await validate(
      '',
      '<attribute cardinality="prohibited"><name><simpleValue>OwnerHistory</simpleValue></name></attribute>'
    )).toBe('fail');
  });
});
