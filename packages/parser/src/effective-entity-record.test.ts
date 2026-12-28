/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { IfcParser } from './ifc-parser.js';
import { resolveEffectiveEntityRecord } from './effective-entity-record.js';
import { effectiveMetadataRecord, type MetadataReadView } from './effective-metadata-record.js';

describe('resolveEffectiveEntityRecord (#5009 review)', () => {
  const wall = {
    type: 'IfcWall',
    attributes: ["'0000000000000000000009'", null, "'Authored'", "'Desc'", "'Kind'", '#40', '#41', "'tag'", '.SOLIDWALL.'],
  };

  it('keeps the authored layout without a retype and applies named then positional edits', () => {
    const record = resolveEffectiveEntityRecord(wall, {
      named: [['Name', "'Renamed'"], ['Description', "'Named desc'"]],
      positional: [[3, "'Positional wins'"]],
    }, 'IFC4');
    expect(record.type).toBe('IfcWall');
    expect(record.attributes[2]).toBe("'Renamed'");
    expect(record.attributes[3]).toBe("'Positional wins'");
    expect(record.attributes[8]).toBe('.SOLIDWALL.');
  });

  it('re-lays a retyped entity out by attribute name into the effective class', () => {
    // IfcWall → IfcRelAggregates: only the IfcRoot slots are shared by name;
    // the wall's placement/representation must not leak into RelatingObject/RelatedObjects.
    const record = resolveEffectiveEntityRecord(wall, {
      retype: 'IfcRelAggregates',
      named: [['RelatingObject', '#2']],
      positional: [],
    }, 'IFC4');
    expect(record.type).toBe('IfcRelAggregates');
    expect(record.names).toEqual(['GlobalId', 'OwnerHistory', 'Name', 'Description', 'RelatingObject', 'RelatedObjects']);
    expect(record.attributes).toEqual(["'0000000000000000000009'", null, "'Authored'", "'Desc'", '#2', null]);
  });

  it('reports a retype to a class with a different header layout from the right slots', () => {
    const rel = { type: 'IfcRelAggregates', attributes: ["'000000000000000000000A'", null, "'Rel'", null, '#2', ['#3']] };
    const record = resolveEffectiveEntityRecord(rel, { retype: 'IfcRelDefinesByType', named: [], positional: [] }, 'IFC4');
    expect(record.names.indexOf('RelatedObjects')).toBe(4);
    expect(record.attributes[4]).toEqual(['#3']);
    expect(record.attributes[5]).toBeNull();
  });

  it('#15086: retyping to known 0-attribute IfcVertex emits an empty record across IFC2X3/IFC4/IFC4X3, while unknown and non-entity types keep source attributes', () => {
    const nonEntityTypes = [
      'IfcLengthMeasure',
      'IfcBinary',
      'IfcArcIndex',
      'IfcLineIndex',
      'IfcComplexNumber',
      'IfcCompoundPlaneAngleMeasure',
      'IfcPropertySetDefinitionSet',
    ];

    for (const schema of ['IFC2X3', 'IFC4', 'IFC4X3', undefined] as const) {
      const vertex = resolveEffectiveEntityRecord(wall, {
        retype: 'IfcVertex',
        named: [['Name', "'ShouldNotApply'"]],
        positional: [],
      }, schema);
      expect(vertex.type, String(schema)).toBe('IfcVertex');
      expect(vertex.names, String(schema)).toEqual([]);
      expect(vertex.attributes, String(schema)).toEqual([]);

      const fromVertexToWall = resolveEffectiveEntityRecord(
        { type: 'IfcVertex', attributes: [] },
        { retype: 'IfcWall', named: [], positional: [] },
        schema,
      );
      expect(fromVertexToWall.type, String(schema)).toBe('IfcWall');
      expect(fromVertexToWall.attributes, String(schema)).toEqual(Array(fromVertexToWall.names.length).fill(null));

      const unknown = resolveEffectiveEntityRecord(wall, {
        retype: 'IfcUnknownVendorClass',
        named: [],
        positional: [],
      }, schema);
      expect(unknown.type, String(schema)).toBe('IfcUnknownVendorClass');
      expect(unknown.names, String(schema)).toEqual([]);
      expect(unknown.attributes, String(schema)).toEqual(wall.attributes);

      for (const definedType of nonEntityTypes) {
        const res = resolveEffectiveEntityRecord(wall, {
          retype: definedType,
          named: [],
          positional: [],
        }, schema);
        expect(res.names, `${String(schema)}:${definedType}`).toEqual([]);
        expect(res.attributes, `${String(schema)}:${definedType}`).toEqual(wall.attributes);
      }
    }
  });
});

describe('resolveEffectiveEntityRecord predefinedType parity (#14891, #14993)', () => {
  const slab = {
    type: 'IfcSlab',
    attributes: ['0000000000000000000001', null, 'Slab', null, null, '#40', '#41', null, '.FLOOR.'],
  };

  it('applies a known PredefinedType on same-class and cross-class retypes', () => {
    const sameClass = resolveEffectiveEntityRecord(slab, {
      retype: 'IfcSlab', predefinedType: 'ROOF', named: [], positional: [],
    }, 'IFC4');
    expect(sameClass.type).toBe('IfcSlab');
    expect(sameClass.attributes[8]).toBe('.ROOF.');

    const dotted = resolveEffectiveEntityRecord(slab, {
      retype: 'IfcSlab', predefinedType: '.roof.', named: [], positional: [],
    }, 'IFC4');
    expect(dotted.attributes[8]).toBe('.ROOF.');

    const crossClass = resolveEffectiveEntityRecord(slab, {
      retype: 'IfcRoof', predefinedType: 'FLAT_ROOF', named: [], positional: [],
    }, 'IFC4');
    expect(crossClass.type).toBe('IfcRoof');
    expect(crossClass.attributes[8]).toBe('.FLAT_ROOF.');
  });

  it('clears an out-of-domain carried PredefinedType when no predefinedType override is given', () => {
    const slabToRoof = resolveEffectiveEntityRecord(slab, {
      retype: 'IfcRoof', predefinedType: null, named: [], positional: [],
    }, 'IFC4');
    expect(slabToRoof.type).toBe('IfcRoof');
    expect(slabToRoof.attributes[8]).toBeNull();

    const wallToSlab = resolveEffectiveEntityRecord(
      { type: 'IfcWall', attributes: ['0000000000000000000002', null, 'Wall', null, null, '#40', '#41', null, '.SOLIDWALL.'] },
      { retype: 'IfcSlab', named: [], positional: [] },
      'IFC4',
    );
    expect(wallToSlab.type).toBe('IfcSlab');
    expect(wallToSlab.attributes[8]).toBeNull();
  });

  it('falls back an unknown PredefinedType to .USERDEFINED. plus ObjectType or ElementType', () => {
    const customSlab = resolveEffectiveEntityRecord(slab, {
      retype: 'IfcSlab', predefinedType: 'GreenDeck', named: [], positional: [],
    }, 'IFC4');
    expect(customSlab.attributes[4]).toBe('GreenDeck');
    expect(customSlab.attributes[8]).toBe('.USERDEFINED.');

    const tokenLike = resolveEffectiveEntityRecord(slab, {
      retype: 'IfcSlab', predefinedType: '#12', named: [], positional: [],
    }, 'IFC4');
    expect(tokenLike.attributes[4]).toBe('#12');
    expect(tokenLike.attributes[8]).toBe('.USERDEFINED.');

    const slabType = {
      type: 'IfcSlabType',
      attributes: ['0000000000000000000003', null, 'Type', null, null, null, null, null, null, '.FLOOR.'],
    };
    const customType = resolveEffectiveEntityRecord(slabType, {
      retype: 'IfcSlabType', predefinedType: 'CustomDeckType', named: [], positional: [],
    }, 'IFC4');
    expect(customType.attributes[8]).toBe('CustomDeckType');
    expect(customType.attributes[9]).toBe('.USERDEFINED.');
  });

  it('applies retype before named edits and positional edits, and leaves IFC2X3 classes without PredefinedType unchanged', () => {
    const overridden = resolveEffectiveEntityRecord(slab, {
      retype: 'IfcSlab',
      predefinedType: 'Custom',
      named: [['ObjectType', 'NamedWins'], ['PredefinedType', '.LANDING.']],
      positional: [[8, '.BASESLAB.']],
    }, 'IFC4');
    expect(overridden.attributes[4]).toBe('NamedWins');
    expect(overridden.attributes[8]).toBe('.BASESLAB.');

    const ifc2x3Wall = {
      type: 'IfcWall',
      attributes: ['0000000000000000000004', null, 'W', null, null, '#40', '#41', null],
    };
    const retyped2x3 = resolveEffectiveEntityRecord(ifc2x3Wall, {
      retype: 'IfcWall', predefinedType: 'SOLIDWALL', named: [], positional: [],
    }, 'IFC2X3');
    expect(retyped2x3.attributes).toHaveLength(8);

    const unknownSource = resolveEffectiveEntityRecord(
      { type: 'IfcUnknownVendorSlab', attributes: ['0000000000000000000005', null, 'U', null, null, null, null, null, '.FLOOR.'] },
      { retype: 'IfcSlab', predefinedType: 'ROOF', named: [], positional: [] },
      'IFC4',
    );
    expect(unknownSource.attributes[8]).toBe('.FLOOR.');
  });

  it('forwards predefinedType through effectiveMetadataRecord for both getEntityTypeMutation and getTypeMutations', async () => {
    const step = `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#10=IFCSLAB('0000000000000000000010',$,'S',$,$,$,$,$,.FLOOR.);\nENDSEC;\nEND-ISO-10303-21;\n`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(step).buffer as ArrayBuffer, { disableWorkerScan: true });
    const baseView = (revision: number): MetadataReadView => ({
      isDeleted: () => false,
      getNewEntities: () => [],
      getNewEntity: () => null,
      getPositionalMutationsForEntity: () => null,
      getAttributeMutationsForEntity: () => [],
      getMutationRevision: () => revision,
    });

    const viaPoint: MetadataReadView = {
      ...baseView(1),
      getEntityTypeMutation: id => id === 10 ? { newType: 'IfcSlab', predefinedType: 'ROOF' } : null,
    };
    expect(effectiveMetadataRecord(store, 10, viaPoint)?.attributes[8]).toBe('.ROOF.');

    const viaMap: MetadataReadView = {
      ...baseView(2),
      getTypeMutations: () => new Map([[10, { newType: 'IfcRoof', predefinedType: null }]]),
    };
    const roofRecord = effectiveMetadataRecord(store, 10, viaMap);
    expect(roofRecord?.type).toBe('IfcRoof');
    expect(roofRecord?.attributes[8]).toBeNull();
  });

  it('trims and uppercases padded positional enum tokens while keeping literal strings verbatim (#14993)', () => {
    const unit = { type: 'IfcSIUnit', attributes: ['*', '.LENGTHUNIT.', null, '.METRE.'] };
    const edited = resolveEffectiveEntityRecord(unit, {
      named: [],
      positional: [[1, ' .timeunit. '], [3, ' .second. ']],
    }, 'IFC4');
    expect(edited.attributes[1]).toBe('.TIMEUNIT.');
    expect(edited.attributes[3]).toBe('.SECOND.');

    const wallWithLiteral = {
      type: 'IfcWall',
      attributes: ['0000000000000000000006', null, ' .second. ', null, null, null, null, null, null],
    };
    const untouched = resolveEffectiveEntityRecord(wallWithLiteral, { named: [], positional: [] }, 'IFC4');
    expect(untouched.attributes[2]).toBe(' .second. ');

    const literalPositional = resolveEffectiveEntityRecord(wallWithLiteral, {
      named: [],
      positional: [[2, { literal: ' .second. ' }]],
    }, 'IFC4');
    expect(literalPositional.attributes[2]).toBe(' .second. ');
  });
});
