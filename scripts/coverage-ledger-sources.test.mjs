/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The coverage ledger's text parsers on small synthetic sources. The
 * generator's vacuity guards over the real sources are covered in
 * generate-coverage-ledger.test.mjs.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractGeometryTypes, extractRelationshipClasses, extractRenameMap } from './coverage-ledger-sources.mjs';

test('relationships: the IfcRel* values of NAMES, which must precede relationshipTypeName', () => {
  const extract = extractRelationshipClasses;
  const src = [
    "const NAMES: Record<RelationshipType, string> = {",
    "  [RelationshipType.ContainsElements]: 'IfcRelContainedInSpatialStructure',",
    "  [RelationshipType.Aggregates]: 'IfcRelAggregates',",
    "  [RelationshipType.Other]: 'NotARel',",
    "};",
    "export function relationshipTypeName(t) { return NAMES[t] ?? 'IfcRelNests'; }",
  ].join('\n');
  assert.deepEqual([...extract(src)], ['IfcRelContainedInSpatialStructure', 'IfcRelAggregates']);
  assert.throws(() => extract(src.replace('relationshipTypeName', 'other')), /relationshipTypeName not found/);
  const after = `export function relationshipTypeName() {}\nconst NAMES: X = { a: 'IfcRelA' };`;
  assert.throws(() => extract(after), /could not bound the `NAMES` map/);
});

test('geometry: each invocation row of processor_families!, uppercased, comments ignored', () => {
  const extract = extractGeometryTypes;
  const src = [
    'macro_rules! processor_families { ($ifc_type:ident) => {} }',
    'processor_families! {',
    '    schema;',
    '    Extruded => [IfcExtrudedAreaSolid] => ExtrudedProcessor::new;',
    '    // Retired => [IfcRetired] => Gone::new;',
    '    Mesh => [IfcFacetedBrep, IfcTriangulatedFaceSet] => MeshProcessor::new;',
    '}',
    'fn later() { let _ = [IfcNotATypesRow] => 1; }',
  ].join('\n');
  assert.deepEqual([...extract(src)], ['IFCEXTRUDEDAREASOLID', 'IFCFACETEDBREP', 'IFCTRIANGULATEDFACESET']);
  assert.throws(() => extract('fn main() {}'), /invocation not found/);
});

test('convertible: the named rename map only', () => {
  const extract = extractRenameMap;
  const src = [
    "const IFC2X3_TO_IFC4 = new Map<string, string>([",
    "  ['IFCWALLSTANDARDCASE', 'IFCWALL'],",
    "  ['IFCBEAMSTANDARDCASE','IFCBEAM'],",
    "]);",
    "const IFC4_TO_IFC2X3 = new Map([['IFCWALL', 'IFCWALLSTANDARDCASE']]);",
  ].join('\n');
  assert.deepEqual(Object.fromEntries(extract(src, 'IFC2X3_TO_IFC4')), { IFCWALLSTANDARDCASE: 'IFCWALL', IFCBEAMSTANDARDCASE: 'IFCBEAM' });
  assert.deepEqual(Object.fromEntries(extract(src, 'IFC4_TO_IFC2X3')), { IFCWALL: 'IFCWALLSTANDARDCASE' });
  assert.throws(() => extract(src, 'IFC4X3_TO_IFC4'), /const IFC4X3_TO_IFC4 not found/);
});
