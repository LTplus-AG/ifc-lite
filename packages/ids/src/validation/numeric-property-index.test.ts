/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { createMockAccessor } from '../facets/test-helpers.js';
import type {
  IDSFacet, IDSPropertyFacet, IDSSimpleValue, IDSSpecification, IFCDataAccessor, ValidatorOptions,
} from '../types.js';
import { validateIDS } from './validator.js';

const literal = (value: string): IDSSimpleValue => ({ type: 'simpleValue', value });
const code = (value: string): IDSPropertyFacet => ({
  type: 'property', propertySet: literal('Pset_Asset'), baseName: literal('Code'), value: literal(value),
});

function spec(id: string, ...facets: IDSFacet[]): IDSSpecification {
  return { id, name: id, ifcVersions: ['IFC4'], applicability: { facets }, requirements: [], minOccurs: 0 };
}

async function validate(
  specifications: IDSSpecification[],
  ids: number[],
  getPropertySets: IFCDataAccessor['getPropertySets'],
  options: ValidatorOptions = {},
) {
  const report = await validateIDS(
    { info: { title: 'Product codes' }, specifications },
    {
      ...createMockAccessor(ids.map(expressId => ({ expressId, type: 'IfcPump' }))),
      getEntitiesWithProperties: () => ids,
      getPropertySets,
      getSchemaVersion: () => 'IFC4',
    },
    { modelId: 'assets', schemaVersion: 'IFC4', entityCount: ids.length },
    options,
  );
  return report.specificationResults;
}

describe('numeric property applicability (#15259)', () => {
  it('walks properties once to index the pack and only confirms matching codes', async () => {
    const ids = Array.from({ length: 96 }, (_, i) => (i * 17) % 96 + 1);
    const codes = Array.from({ length: 12 }, (_, i) => String(100000 + i));
    let reads = 0;
    const results = await validate(codes.map(c => spec(c, code(c))), ids, id => {
      const properties = [{ name: 'Code', value: codes[id % codes.length], dataType: 'IFCIDENTIFIER' }];
      return [{ name: 'Pset_Asset', get properties() { reads++; return properties; } }];
    });

    expect(results.map(r => r.entityResults.map(e => e.expressId))).toEqual(
      codes.map((_, i) => ids.filter(id => id % codes.length === i)),
    );
    // The cached accessor hides repeat getPropertySets calls. Counting the
    // actual walks distinguishes two passes from one per specification.
    expect(reads).toBeLessThanOrEqual(2 * ids.length);
  });

  it('confirms every matching property and preserves order, duplicates, caps and failures', async () => {
    const check = spec('codes', code('007'));
    check.requirements.push({
      id: 'serial', optionality: 'required', facet: { ...code('x'), baseName: literal('SerialNumber') },
    });
    const [result] = await validate([check], [7, 4, 2, 5, 4, 1], id => {
      const plain = { name: 'Code', value: '007', dataType: undefined };
      const unpadded = { name: 'Code', value: '7', dataType: 'IFCLABEL' };
      const list = { name: 'Code', value: 'A', values: ['A', '007'], dataType: 'IFCLABEL' };
      if (id === 7) return [{ name: 'Pset_Asset', properties: [unpadded] }];
      if (id === 2) return [{ name: 'Pset_Asset', properties: [plain, unpadded] }];
      return [{ name: 'Pset_Asset', properties: [id === 5 ? list : plain] }];
    }, { maxEntities: 3, includePassingEntities: false });
    expect(result.applicableCount).toBe(4);
    expect(result.entityResults.map(e => e.expressId)).toEqual([4, 5, 4]);
    expect(result.entityResults[0].requirementResults[0].failure?.type).toBe('PROPERTY_MISSING');
  });

  it.each([
    { value: 1.0000001, dataType: 'IFCREAL' },
    { value: true, dataType: 'IFCBOOLEAN' },
  ])('retains $dataType coercion even after a string occurrence', async measure => {
    const properties = [
      { name: 'Code', value: '01', dataType: 'IFCIDENTIFIER' },
      { name: 'Code', ...measure },
      { name: 'Code', value: '1', dataType: 'IFCLABEL' },
    ];
    const [result] = await validate([spec('mixed', code('1'))], [1, 2, 3], id => [
      { name: 'Pset_Asset', properties: [properties[id - 1]] },
    ]);
    expect(result.entityResults.map(e => e.expressId)).toEqual([2, 3]);
  });

  it('keeps a dataType-constrained facet separate on the same key', async () => {
    const results = await validate([
      spec('plain', code('42.0')),
      spec('typed', { ...code('42.0'), dataType: literal('IFCREAL') }),
    ], [1], () => [{
      name: 'Pset_Asset',
      properties: [{ name: 'Code', value: 42, dataType: undefined, dataTypeMixed: true }],
    }]);
    expect(results.map(r => r.applicableCount)).toEqual([0, 1]);
  });

  it('leaves errors with the facet that reads the measure, including before a code miss', async () => {
    const results = await validate([
      spec('code', code('1')),
      spec('both', { ...code('2'), baseName: literal('Other') }, code('1')),
      spec('other', { ...code('2'), baseName: literal('Other') }),
    ], [1], () => [{
      name: 'Pset_Asset',
      properties: [
        { name: 'Code', value: '01', dataType: 'IFCIDENTIFIER' },
        { name: 'Other', value: '3', get dataType(): string { throw new Error('unknown measure'); } },
      ],
    }]);
    expect(results[0].error).toBeUndefined();
    expect(results[1].error).toContain('unknown measure');
    expect(results[2].error).toContain('unknown measure');
  });

  it('keeps filtering progress over all property candidates when observed', async () => {
    const filtering: number[][] = [];
    // Repeated IDs exercise the confirmation threshold without a cold index scan.
    const ids = Array<number>(8193).fill(1);
    const [result] = await validate([spec('progress', code('7'))], ids, () => [{
      name: 'Pset_Asset', properties: [{ name: 'Code', value: '007', dataType: 'IFCIDENTIFIER' }],
    }], {
      onProgress: p => {
        if (p.phase === 'filtering') filtering.push([p.entitiesProcessed, p.totalEntities]);
      },
    });
    expect(result.applicableCount).toBe(0);
    expect(filtering).toEqual([[0, 0], [0, 8193], [8192, 8193]]);
  });
});
