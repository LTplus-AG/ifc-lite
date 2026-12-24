/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it } from 'vitest';
import { resolveEffectiveEntityRecord } from './effective-entity-record.js';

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
