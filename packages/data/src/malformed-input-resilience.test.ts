/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { firstProjAxis } from './axis2-placement.js';
import { EntityTableBuilder, entityTableFromColumns } from './entity-table.js';
import { createEpsgCrsCatalog } from './epsg-extents.js';
import { searchEpsgIndex } from './epsg-index.js';
import { groupPropertySetsByInstance } from './group-property-sets.js';
import { getAttributeXsdTypes } from './ifc-schema/attribute-xsd-types.js';
import { entitiesForVersion } from './ifc-schema/entities-by-version.js';
import { decodeSchemaTable } from './ifc-schema/table-codec.js';
import { PropertyTableBuilder, propertyTableFromColumns } from './property-table.js';
import { quantityTableFromColumns } from './quantity-table.js';
import { relationshipEdgesFromColumns } from './relationship-graph.js';
import { parseStepValue, serializeValue, toStepLineWithRegistry, type StepValue } from './step-serializers.js';
import { StringTable } from './string-table.js';
import { IfcTypeEnum, PropertyValueType, QuantityType } from './types.js';

describe('data malformed-input resilience', () => {
  describe('relationshipEdgesFromColumns', () => {
    it('rejects non-monotonic or out-of-bounds CSR starts', () => {
      expect(() => relationshipEdgesFromColumns({
        offsets: new Map(),
        counts: new Map(),
        rows: { ids: new Uint32Array([1, 2]), starts: new Uint32Array([0, 50, 1]) },
        edgeTargets: new Uint32Array([99]),
        edgeTypes: new Uint16Array([1]),
        edgeRelIds: new Uint32Array([10]),
      })).toThrow('Invalid relationship edge rows');

      expect(() => relationshipEdgesFromColumns({
        offsets: new Map(),
        counts: new Map(),
        rows: { ids: new Uint32Array([1]), starts: new Uint32Array([0, 2]) },
        edgeTargets: new Uint32Array([99, 100]),
        edgeTypes: new Uint16Array([1]),
        edgeRelIds: new Uint32Array([10, 11]),
      })).toThrow('Invalid relationship edge rows');
    });

    it('clamps map offsets/counts, aligns hasAnyEdges, and guards truncated shadowedGroupOffsets', () => {
      const edges = relationshipEdgesFromColumns({
        offsets: new Map([[1, 0], [2, -2], [3, 0], [4, 0], [5, 0], [6, 5]]),
        counts: new Map([[1, Number.NaN], [2, 3], [3, 50], [4, 1], [5, 0], [6, 2]]),
        edgeTargets: new Uint32Array([42, 43]),
        edgeTypes: new Uint16Array([1]),
        edgeRelIds: new Uint32Array([10, 11]),
        shadowedEdgeIndex: new Uint32Array([0]),
        shadowedGroupOffsets: new Uint32Array([0]),
        shadowedRelIds: new Uint32Array([100, 200]),
      });
      for (const emptyId of [1, 2, 5, 6]) {
        expect(edges.getTargets(emptyId)).toEqual([]);
        expect(edges.getEdges(emptyId)).toEqual([]);
        expect(edges.hasAnyEdges(emptyId)).toBe(false);
      }
      expect(edges.getTargets(3)).toEqual([42]);
      expect(edges.hasAnyEdges(3)).toBe(true);
      expect(edges.getEdges(4)).toEqual([{ target: 42, type: 1, relationshipId: 10 }]);
      expect(edges.hasAnyEdges(4)).toBe(true);
    });
  });

  describe('EPSG lookup and regex resilience', () => {
    it('does not crash on Object.prototype keys in searchEpsgIndex', async () => {
      await expect(searchEpsgIndex('constructor')).resolves.toBeInstanceOf(Array);
      await expect(searchEpsgIndex('__proto__')).resolves.toBeInstanceOf(Array);
    });

    it('matches CODE_FORM in linear time without ReDoS', async () => {
      const catalog = await createEpsgCrsCatalog();
      expect(catalog.resolveName('EPSG:2056')).toBe(2056);
      expect(catalog.resolveName('urn:ogc:def:crs:EPSG::2056')).toBe(2056);
      expect(catalog.resolveName('urn:ogc:def:crs:EPSG:9.9.1:2056')).toBe(2056);

      const t0 = performance.now();
      expect(catalog.resolveName(`epsg:${' '.repeat(40_000)}!`)).toBeUndefined();
      expect(performance.now() - t0).toBeLessThan(150);
    });
  });

  describe('STEP value parser & serializer', () => {
    it('preserves null/scalar values at depths 255-256 and throws RangeError above depth 256', () => {
      const nest = (depth: number, inner: string) => `${'('.repeat(depth)}${inner}${')'.repeat(depth)}`;
      const unwrap = (value: StepValue, depth: number): StepValue => {
        let cur: StepValue = value;
        for (let i = 0; i < depth - 1; i++) {
          expect(Array.isArray(cur)).toBe(true);
          cur = (cur as StepValue[])[0];
        }
        return cur;
      };

      expect(unwrap(parseStepValue(nest(255, '$,.U.,1')), 255)).toEqual([null, null, 1]);
      expect(unwrap(parseStepValue(nest(256, '$,.U.,1')), 256)).toEqual([null, null, 1]);

      expect(() => parseStepValue(nest(257, '1'))).toThrow(RangeError);
      expect(() => parseStepValue(nest(257, '1'))).toThrow(/nesting depth exceeds limit/i);
      expect(() => parseStepValue(nest(3000, ''))).toThrow(RangeError);
      expect(() => parseStepValue(nest(3000, ''))).toThrow(/nesting depth exceeds limit/i);
    });

    it.each([
      ['.', '.'],
      ['..', '..'],
      ['#', '#'],
      ['#abc', '#abc'],
      ['#12abc', '#12abc'],
      ['#-5', '#-5'],
      ['(1),(2)', '(1),(2)'],
      ["'a','b'", "'a','b'"],
    ])('keeps malformed token %j as raw string', (input, expected) => {
      expect(parseStepValue(input)).toBe(expected);
    });

    it('rejects cyclic lists, excessive depth, and invalid EntityRef values in serializeValue', () => {
      const cycle: StepValue[] = [];
      cycle.push(cycle);
      expect(() => serializeValue(cycle)).toThrow(/cyclic/i);

      let deep: StepValue = 1;
      for (let i = 0; i < 300; i++) deep = [deep];
      expect(() => serializeValue(deep)).toThrow(/depth/i);

      expect(() => serializeValue({ ref: Number.NaN })).toThrow(/Invalid STEP entity reference/);
      expect(() => serializeValue({ ref: Number.POSITIVE_INFINITY })).toThrow(/Invalid STEP entity reference/);
      expect(() => serializeValue({ ref: -1 })).toThrow(/Invalid STEP entity reference/);

      // Shared non-cyclic sub-arrays (DAG) remain valid.
      const pt: StepValue = [0, 0, 0];
      expect(serializeValue([pt, pt])).toBe('((0.,0.,0.),(0.,0.,0.))');
    });

    it('guards prototype properties in toStepLineWithRegistry', () => {
      expect(() => toStepLineWithRegistry({ entities: {} }, { expressId: 1, type: 'toString' }))
        .toThrow(/Unknown entity type: toString/);
      expect(() => toStepLineWithRegistry({ entities: {} }, { expressId: 1, type: 'constructor' }))
        .toThrow(/Unknown entity type: constructor/);
    });
  });

  describe('columnar builders, count validation & prototype guards', () => {
    it('grows EntityTableBuilder backing arrays past initial capacity and guards prototype names', () => {
      const strings = new StringTable();
      const builder = new EntityTableBuilder(1, strings);
      builder.add(10, 'IFCWALL', 'g1', 'W1', '', '');
      builder.add(20, 'toString', 'g2', 'W2', '', '');
      builder.add(30, 'constructor', 'g3', 'W3', '', '');
      const table = builder.build();

      expect(table.count).toBe(3);
      expect(table.expressId.length).toBe(3);
      expect(table.getName(30)).toBe('W3');
      expect(table.getTypeName(20)).toBe('toString');
      expect(table.getTypeName(30)).toBe('constructor');
      expect(table.getByType(IfcTypeEnum.IfcWall)).toEqual([10]);
    });

    it('validates count against column lengths in *TableFromColumns', () => {
      const strings = new StringTable();
      expect(() => entityTableFromColumns({
        count: 2,
        expressId: new Uint32Array([1]),
        typeEnum: new Uint16Array([1, 1]),
        globalId: new Uint32Array([0, 0]),
        name: new Uint32Array([0, 0]),
        description: new Uint32Array([0, 0]),
        objectType: new Uint32Array([0, 0]),
        flags: new Uint8Array([0, 0]),
        containedInStorey: new Int32Array([-1, -1]),
        definedByType: new Int32Array([-1, -1]),
        geometryIndex: new Int32Array([-1, -1]),
      }, strings)).toThrow(RangeError);

      expect(() => propertyTableFromColumns({
        count: 2,
        entityId: new Uint32Array([1, 2]),
        psetName: new Uint32Array([0]),
        psetGlobalId: new Uint32Array([0, 0]),
        propName: new Uint32Array([0, 0]),
        propType: new Uint8Array([0, 0]),
        valueString: new Uint32Array([0, 0]),
        valueReal: new Float64Array([0, 0]),
        valueInt: new Int32Array([0, 0]),
        valueBool: new Uint8Array([255, 255]),
        unitId: new Int32Array([-1, -1]),
      }, strings)).toThrow(RangeError);

      expect(() => quantityTableFromColumns({
        count: 2,
        entityId: new Uint32Array([1, 2]),
        qsetName: new Uint32Array([0, 0]),
        qsetGlobalId: new Uint32Array([0, 0]),
        quantityName: new Uint32Array([0, 0]),
        quantityType: new Uint8Array([QuantityType.Area, QuantityType.Area]),
        value: new Float64Array([1]),
        unitId: new Int32Array([-1, -1]),
        formula: new Uint32Array([0, 0]),
      }, strings)).toThrow(RangeError);
    });

    it('guards prototype keys in schema version lookups', () => {
      expect(getAttributeXsdTypes('constructor' as never, 'IFCWALL', 'Name')).toBeUndefined();
      expect(getAttributeXsdTypes('toString' as never, 'IFCWALL', 'Name')).toBeUndefined();
      expect(() => entitiesForVersion('constructor' as never)).toThrow(/Unsupported IFC schema version/);
      expect(() => entitiesForVersion('toString' as never)).toThrow(/Unsupported IFC schema version/);
    });
  });

  describe('StringTable, axis2-placement, property sets & schema table codec', () => {
    it('returns empty string for non-integer and out-of-range StringTable indices', () => {
      const strings = new StringTable();
      strings.intern('hello');
      expect(strings.get(Number.NaN)).toBe('');
      expect(strings.get(0.5)).toBe('');
      expect(strings.get(Number.POSITIVE_INFINITY)).toBe('');
      expect(strings.get(undefined as never)).toBe('');
    });

    it('handles non-finite and overflow-magnitude axes in firstProjAxis', () => {
      const fallback = firstProjAxis([0, 0, 1]);
      expect(firstProjAxis([Number.POSITIVE_INFINITY, 0, 0])).toEqual(fallback);
      expect(firstProjAxis([0, 0, Number.NEGATIVE_INFINITY])).toEqual(fallback);
      const hugeX = firstProjAxis([1e200, 0, 0]);
      expect(hugeX.every(Number.isFinite)).toBe(true);
      expect(hugeX[0]).toBeCloseTo(0);
      expect(hugeX[1]).toBeCloseTo(1);
      expect(hugeX[2]).toBeCloseTo(0);
    });

    it('avoids NUL delimiter collisions in groupSetRows and stores non-finite Integer rows as null', () => {
      const strings = new StringTable();
      const sets = groupPropertySetsByInstance(
        [0, 1],
        new Uint32Array([strings.intern('Pset\0A'), strings.intern('Pset')]),
        new Uint32Array([strings.intern('B'), strings.intern('A\0B')]),
        new Uint32Array([strings.intern('P1'), strings.intern('P2')]),
        new Uint8Array([PropertyValueType.String, PropertyValueType.String]),
        strings,
        () => 'v',
      );
      expect(sets).toHaveLength(2);
      expect(sets.map(s => [s.name, s.globalId])).toEqual([['Pset\0A', 'B'], ['Pset', 'A\0B']]);

      const pb = new PropertyTableBuilder(strings);
      pb.add({ entityId: 1, psetName: 'P', psetGlobalId: 'G', propName: 'IntNaN', propType: PropertyValueType.Integer, value: Number.NaN });
      pb.add({ entityId: 1, psetName: 'P', psetGlobalId: 'G', propName: 'IntInf', propType: PropertyValueType.Integer, value: Number.POSITIVE_INFINITY });
      const pt = pb.build();
      expect(pt.getPropertyValue(1, 'P', 'IntNaN')).toBeNull();
      expect(pt.getPropertyValue(1, 'P', 'IntInf')).toBeNull();
    });

    it('validates shape tags and defines __proto__ as an own property in decodeSchemaTable', () => {
      expect(() => decodeSchemaTable(JSON.stringify({ s: [], k: [], v: [99] }))).toThrow(/invalid shape tag/i);
      const decoded = decodeSchemaTable(JSON.stringify({ s: ['__proto__', 'pwn'], k: [[0]], v: [1, 1] })) as Record<string, unknown>;
      expect(Object.keys(decoded)).toEqual(['__proto__']);
      expect(Object.getOwnPropertyDescriptor(decoded, '__proto__')?.value).toBe('pwn');
      expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype);
    });
  });
});
