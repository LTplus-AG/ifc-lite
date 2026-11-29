/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { createMockAccessor } from './test-helpers.js';
import { checkEntityFacet, filterByEntityFacet } from './entity-facet.js';
import { checkAttributeFacet } from './attribute-facet.js';
import { checkPropertyFacet } from './property-facet.js';
import { checkClassificationFacet } from './classification-facet.js';
import { checkMaterialFacet } from './material-facet.js';
import { checkPartOfFacet } from './partof-facet.js';
import type {
  IDSEntityFacet,
  IDSAttributeFacet,
  IDSPropertyFacet,
  IDSClassificationFacet,
  IDSMaterialFacet,
  IDSPartOfFacet,
  IDSSimpleValue,
  IDSConstraint,
  IFCDataAccessor,
} from '../types.js';

const sv = (value: string): IDSSimpleValue => ({ type: 'simpleValue', value });

// ============================================================================
// Entity Facet
// ============================================================================

describe('checkEntityFacet', () => {
  const accessor = createMockAccessor([
    { expressId: 1, type: 'IfcWall', objectType: 'STANDARD' },
    { expressId: 2, type: 'IfcSlab' },
    { expressId: 3, type: 'IfcWall', objectType: 'SHEAR' },
  ]);

  it('passes when entity type matches', () => {
    const facet: IDSEntityFacet = { type: 'entity', name: sv('IFCWALL') };
    const result = checkEntityFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('matches entity patterns and enumerations against uppercase IFC class names', () => {
    expect(checkEntityFacet({ type: 'entity', name: { type: 'pattern', pattern: 'IFCWALL' } }, 1, accessor).passed).toBe(true);
    expect(checkEntityFacet({ type: 'entity', name: { type: 'pattern', pattern: 'IfcWall' } }, 1, accessor).passed).toBe(false);
    expect(checkEntityFacet({ type: 'entity', name: { type: 'pattern', pattern: 'IFC[a-z]+' } }, 1, accessor).passed).toBe(false);
    expect(checkEntityFacet({ type: 'entity', name: { type: 'enumeration', values: ['IFCWALL', 'IFCSLAB'] } }, 1, accessor).passed).toBe(true);
    expect(checkEntityFacet({ type: 'entity', name: { type: 'enumeration', values: ['IfcWall', 'IfcSlab'] } }, 1, accessor).passed).toBe(false);
    expect(checkEntityFacet({ type: 'entity', name: { type: 'enumeration', values: ['IFCWALL', 'IfcSlab'] } }, 1, accessor).passed).toBe(true);
  });

  it('matches IFC2X3 mapping aliases only with uppercase facet values', () => {
    const base = createMockAccessor([{ expressId: 1, type: 'IfcFurnishingElement' }]);
    const ifc2x3Accessor: IFCDataAccessor = {
      ...base,
      getSchemaVersion: () => 'IFC2X3',
      getTypeEntityType: () => 'IfcFurnitureType',
    };
    expect(checkEntityFacet({ type: 'entity', name: sv('IFCFURNITURE') }, 1, ifc2x3Accessor).passed).toBe(true);
    expect(checkEntityFacet({ type: 'entity', name: sv('IfcFurniture') }, 1, ifc2x3Accessor).passed).toBe(false);
    expect(checkEntityFacet({ type: 'entity', name: { type: 'pattern', pattern: 'IFCFURNITURE' } }, 1, ifc2x3Accessor).passed).toBe(true);
    expect(checkEntityFacet({ type: 'entity', name: { type: 'pattern', pattern: 'IfcFurniture' } }, 1, ifc2x3Accessor).passed).toBe(false);
    expect(checkEntityFacet({ type: 'entity', name: { type: 'enumeration', values: ['IFCFURNITURE'] } }, 1, ifc2x3Accessor).passed).toBe(true);
    expect(checkEntityFacet({ type: 'entity', name: { type: 'enumeration', values: ['IfcFurniture'] } }, 1, ifc2x3Accessor).passed).toBe(false);
  });

  it('fails when entity type does not match', () => {
    const facet: IDSEntityFacet = { type: 'entity', name: sv('IFCBEAM') };
    const result = checkEntityFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('ENTITY_TYPE_MISMATCH');
  });

  it('fails for unknown entity', () => {
    const facet: IDSEntityFacet = { type: 'entity', name: sv('IFCWALL') };
    const result = checkEntityFacet(facet, 999, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('ENTITY_TYPE_MISMATCH');
  });

  it('passes with matching predefined type', () => {
    const facet: IDSEntityFacet = {
      type: 'entity',
      name: sv('IFCWALL'),
      predefinedType: sv('STANDARD'),
    };
    const result = checkEntityFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('fails when predefined type does not match', () => {
    const facet: IDSEntityFacet = {
      type: 'entity',
      name: sv('IFCWALL'),
      predefinedType: sv('CURTAIN'),
    };
    const result = checkEntityFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PREDEFINED_TYPE_MISMATCH');
  });

  it('fails when predefined type is missing on entity', () => {
    const facet: IDSEntityFacet = {
      type: 'entity',
      name: sv('IFCSLAB'),
      predefinedType: sv('FLOOR'),
    };
    const result = checkEntityFacet(facet, 2, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PREDEFINED_TYPE_MISSING');
  });
});

describe('filterByEntityFacet', () => {
  const accessor = createMockAccessor([
    { expressId: 1, type: 'IfcWall' },
    { expressId: 2, type: 'IfcWall' },
    { expressId: 3, type: 'IfcSlab' },
  ]);

  it('filters by simpleValue type name', () => {
    const facet: IDSEntityFacet = { type: 'entity', name: sv('IFCWALL') };
    const ids = filterByEntityFacet(facet, accessor);
    expect(ids).toEqual([1, 2]);
  });

  it('filters by enumeration type names', () => {
    const facet: IDSEntityFacet = {
      type: 'entity',
      name: { type: 'enumeration', values: ['IFCWALL', 'IFCSLAB'] },
    };
    const ids = filterByEntityFacet(facet, accessor);
    expect(ids).toEqual([1, 2, 3]);
  });

  it('returns undefined for pattern (needs full scan)', () => {
    const facet: IDSEntityFacet = {
      type: 'entity',
      name: { type: 'pattern', pattern: 'IFC.*' },
    };
    const ids = filterByEntityFacet(facet, accessor);
    expect(ids).toBeUndefined();
  });
});

// ============================================================================
// Attribute Facet
// ============================================================================

describe('checkAttributeFacet', () => {
  const accessor = createMockAccessor([
    {
      expressId: 1,
      type: 'IfcWall',
      name: 'Wall_001',
      description: 'Exterior wall',
      globalId: '2hJPBR_uf8qhEjxMvzJXOP',
      objectType: 'STANDARD',
    },
    { expressId: 2, type: 'IfcSlab' },
    {
      expressId: 3,
      type: 'IfcWall',
      name: 'Wall_002',
      attributes: { Tag: 'W-002', LongName: 'My Long Wall' },
    },
  ]);

  it('passes when attribute exists (existence check only)', () => {
    const facet: IDSAttributeFacet = { type: 'attribute', name: sv('Name') };
    const result = checkAttributeFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
    expect(result.actualValue).toBe('Wall_001');
  });

  it('fails when attribute is missing', () => {
    const facet: IDSAttributeFacet = { type: 'attribute', name: sv('Name') };
    const result = checkAttributeFacet(facet, 2, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('ATTRIBUTE_MISSING');
  });

  it('passes when attribute value matches', () => {
    const facet: IDSAttributeFacet = {
      type: 'attribute',
      name: sv('Name'),
      value: sv('Wall_001'),
    };
    const result = checkAttributeFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('fails when attribute value does not match', () => {
    const facet: IDSAttributeFacet = {
      type: 'attribute',
      name: sv('Name'),
      value: sv('WrongName'),
    };
    const result = checkAttributeFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('ATTRIBUTE_VALUE_MISMATCH');
  });

  it('uses generic getAttribute for non-standard attributes', () => {
    const facet: IDSAttributeFacet = {
      type: 'attribute',
      name: sv('Tag'),
      value: sv('W-002'),
    };
    const result = checkAttributeFacet(facet, 3, accessor);
    expect(result.passed).toBe(true);
  });

  it('supports pattern constraint on attribute value', () => {
    const facet: IDSAttributeFacet = {
      type: 'attribute',
      name: sv('Name'),
      value: { type: 'pattern', pattern: 'Wall_.*' },
    };
    const result = checkAttributeFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('returns ATTRIBUTE_PATTERN_MISMATCH for pattern mismatch', () => {
    const facet: IDSAttributeFacet = {
      type: 'attribute',
      name: sv('Name'),
      value: { type: 'pattern', pattern: 'Slab_.*' },
    };
    const result = checkAttributeFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('ATTRIBUTE_PATTERN_MISMATCH');
  });

  it('handles pattern constraint on attribute name', () => {
    // Pattern matching on which attribute to check
    const facet: IDSAttributeFacet = {
      type: 'attribute',
      name: { type: 'pattern', pattern: 'N.*' },
    };
    const result = checkAttributeFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('fails when no standard attribute matches the name pattern', () => {
    const facet: IDSAttributeFacet = {
      type: 'attribute',
      name: { type: 'pattern', pattern: 'ZZZ.*' },
    };
    const result = checkAttributeFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('ATTRIBUTE_MISSING');
  });

  it('checks all matching attributes for pattern name (not just first)', () => {
    // Entity 1 has Name and Description — pattern ".*tion" matches Description only
    // Entity 1 has description 'Exterior wall', which exists → should pass existence check
    const facet: IDSAttributeFacet = {
      type: 'attribute',
      name: { type: 'pattern', pattern: 'Desc.*' },
    };
    const result = checkAttributeFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
    expect(result.actualValue).toBe('Exterior wall');
  });

  it('returns value mismatch over attribute missing when pattern name matches multiple attrs', () => {
    // Create an accessor where Name exists but Description is missing
    const partialAccessor = createMockAccessor([
      { expressId: 10, type: 'IfcWall', name: 'W1' }, // has Name, no Description
    ]);
    // Pattern matches both 'Name' and ... nothing else starting with 'N'
    // Use enumeration to check multiple: Name + Description
    const facet: IDSAttributeFacet = {
      type: 'attribute',
      name: { type: 'enumeration', values: ['Name', 'Description'] },
      value: sv('W1'),
    };
    const result = checkAttributeFacet(facet, 10, partialAccessor);
    // Name='W1' matches value constraint 'W1' → should pass
    expect(result.passed).toBe(true);
    expect(result.actualValue).toBe('W1');
  });

  it('returns most specific failure across multiple attribute candidates', () => {
    // Entity has Name='Wall_001' but Description is missing
    // Checking enumeration [Name, Description] with value constraint 'WRONG'
    const facet: IDSAttributeFacet = {
      type: 'attribute',
      name: { type: 'enumeration', values: ['Name', 'Description'] },
      value: sv('WRONG'),
    };
    const result = checkAttributeFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    // Name exists but value doesn't match → VALUE_MISMATCH (more specific than Description's MISSING)
    expect(result.failure?.type).toBe('ATTRIBUTE_VALUE_MISMATCH');
    expect(result.failure?.actual).toBe('Wall_001');
  });
});

// ============================================================================
// Attribute Facet — strict XSD-cast gate
// ============================================================================

describe('checkAttributeFacet — XSD strict-cast gate', () => {
  it('rejects integer-typed attribute when IDS literal carries a decimal', () => {
    const accessor = createMockAccessor([
      {
        expressId: 1,
        type: 'IfcStairFlight',
        attributes: { NumberOfRisers: 42 },
        attributeXsdTypes: { NumberOfRisers: ['xs:integer'] },
      },
    ]);
    const result = checkAttributeFacet(
      {
        type: 'attribute',
        name: { type: 'simpleValue', value: 'NumberOfRisers' },
        value: { type: 'simpleValue', value: '42.0' },
      },
      1,
      accessor
    );
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('ATTRIBUTE_VALUE_MISMATCH');
  });

  it('passes integer-typed attribute when IDS literal is an integer', () => {
    const accessor = createMockAccessor([
      {
        expressId: 1,
        type: 'IfcStairFlight',
        attributes: { NumberOfRisers: 42 },
        attributeXsdTypes: { NumberOfRisers: ['xs:integer'] },
      },
    ]);
    const result = checkAttributeFacet(
      {
        type: 'attribute',
        name: { type: 'simpleValue', value: 'NumberOfRisers' },
        value: { type: 'simpleValue', value: '42' },
      },
      1,
      accessor
    );
    expect(result.passed).toBe(true);
  });

  it('passes double-typed attribute with either integer or decimal literal', () => {
    const accessor = createMockAccessor([
      {
        expressId: 1,
        type: 'IfcSurfaceStyleRefraction',
        attributes: { RefractionIndex: 42 },
        attributeXsdTypes: { RefractionIndex: ['xs:double'] },
      },
    ]);
    const intLit = checkAttributeFacet(
      {
        type: 'attribute',
        name: { type: 'simpleValue', value: 'RefractionIndex' },
        value: { type: 'simpleValue', value: '42' },
      },
      1,
      accessor
    );
    const floatLit = checkAttributeFacet(
      {
        type: 'attribute',
        name: { type: 'simpleValue', value: 'RefractionIndex' },
        value: { type: 'simpleValue', value: '42.0' },
      },
      1,
      accessor
    );
    expect(intLit.passed).toBe(true);
    expect(floatLit.passed).toBe(true);
  });

  it('passes when at least one type in a union accepts the literal', () => {
    // Mirrors `Width` on shape profiles: union [xs:double, xs:integer]
    // accepts both `42` and `42.5`. With actual=42.5 and IDS=42.5 the
    // value matches and the cast gate doesn't reject.
    const accessor = createMockAccessor([
      {
        expressId: 1,
        type: 'IfcCShapeProfileDef',
        attributes: { Width: 42.5 },
        attributeXsdTypes: { Width: ['xs:double', 'xs:integer'] },
      },
    ]);
    const decimal = checkAttributeFacet(
      {
        type: 'attribute',
        name: { type: 'simpleValue', value: 'Width' },
        value: { type: 'simpleValue', value: '42.5' },
      },
      1,
      accessor
    );
    // 42.5 casts under xs:double; the gate is satisfied and the value
    // matches numerically.
    expect(decimal.passed).toBe(true);
  });

  it('rejects when no type in the union accepts the literal', () => {
    // Boolean-only slot rejects a numeric IDS literal outright.
    const accessor = createMockAccessor([
      {
        expressId: 1,
        type: 'IfcPresentationLayerWithStyle',
        attributes: { LayerOn: true },
        attributeXsdTypes: { LayerOn: ['xs:boolean'] },
      },
    ]);
    const result = checkAttributeFacet(
      {
        type: 'attribute',
        name: { type: 'simpleValue', value: 'LayerOn' },
        value: { type: 'simpleValue', value: '42.0' },
      },
      1,
      accessor
    );
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('ATTRIBUTE_VALUE_MISMATCH');
  });

  it('falls back to permissive comparison when XSD types are unknown', () => {
    // Accessor without `attributeXsdTypes` — gate should no-op so the
    // existing numeric-tolerance path can still match.
    const accessor = createMockAccessor([
      {
        expressId: 1,
        type: 'IfcStairFlight',
        attributes: { NumberOfRisers: 42 },
      },
    ]);
    const result = checkAttributeFacet(
      {
        type: 'attribute',
        name: { type: 'simpleValue', value: 'NumberOfRisers' },
        value: { type: 'simpleValue', value: '42.0' },
      },
      1,
      accessor
    );
    // Without schema info we keep the old behaviour (passes by tolerance).
    expect(result.passed).toBe(true);
  });

  it('rejects non-date string for xs:date typed attribute', () => {
    const accessor = createMockAccessor([
      {
        expressId: 1,
        type: 'IfcClassification',
        attributes: { EditionDate: '2022-01-01' },
        attributeXsdTypes: { EditionDate: ['xs:date'] },
      },
    ]);
    const result = checkAttributeFacet(
      {
        type: 'attribute',
        name: { type: 'simpleValue', value: 'EditionDate' },
        value: { type: 'simpleValue', value: 'not-a-date' },
      },
      1,
      accessor
    );
    expect(result.passed).toBe(false);
  });
});

// ============================================================================
// Property Facet — strict XSD-cast gate against the EXPRESS base
// ============================================================================

describe('checkPropertyFacet — XSD strict-cast gate follows the EXPRESS base', () => {
  const accessor = createMockAccessor([
    {
      expressId: 1,
      type: 'IfcWall',
      properties: [
        {
          psetName: 'Pset_Custom',
          propName: 'Roughness',
          value: 'Rough',
          dataType: 'IFCDESCRIPTIVEMEASURE',
        },
        {
          psetName: 'Pset_Custom',
          propName: 'Rate',
          value: 3,
          dataType: 'IFCINTEGERCOUNTRATEMEASURE',
        },
        {
          psetName: 'Pset_Custom',
          propName: 'Ratio',
          value: 0.5,
          dataType: 'IFCPARAMETERVALUE',
        },
      ],
    },
  ]);

  const check = (propName: string, literal: string) =>
    checkPropertyFacet(
      {
        type: 'property',
        propertySet: sv('Pset_Custom'),
        baseName: sv(propName),
        value: sv(literal),
      },
      1,
      accessor
    );

  it('accepts a text literal for IfcDescriptiveMeasure — EXPRESS says STRING', () => {
    // `IfcDescriptiveMeasure` ends in `MEASURE` but is `TYPE
    // IfcDescriptiveMeasure = STRING;`. Gating it as `xs:double` made a
    // matching text value report as a failure — a false FAIL.
    expect(check('Roughness', 'Rough').passed).toBe(true);
  });

  it('still fails IfcDescriptiveMeasure when the text genuinely differs', () => {
    // Negative control: the fix must not turn the gate into a blanket pass.
    const result = check('Roughness', 'Smooth');
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PROPERTY_VALUE_MISMATCH');
  });

  it('rejects a decimal literal for IfcIntegerCountRateMeasure — EXPRESS says INTEGER', () => {
    expect(check('Rate', '3.0').passed).toBe(false);
  });

  it('accepts an integer literal for IfcIntegerCountRateMeasure', () => {
    expect(check('Rate', '3').passed).toBe(true);
  });

  it('gates IfcParameterValue, which the MEASURE/RATIO suffix rule never reached', () => {
    expect(check('Ratio', '0.5').passed).toBe(true);
    expect(check('Ratio', 'half').passed).toBe(false);
  });
});


// ============================================================================
// Property Facet
// ============================================================================

describe('checkPropertyFacet', () => {
  const accessor = createMockAccessor([
    {
      expressId: 1,
      type: 'IfcWall',
      properties: [
        { psetName: 'Pset_WallCommon', propName: 'IsExternal', value: true, dataType: 'IFCBOOLEAN' },
        { psetName: 'Pset_WallCommon', propName: 'FireRating', value: 'REI60', dataType: 'IFCLABEL' },
        { psetName: 'Pset_WallCommon', propName: 'ThermalTransmittance', value: 0.25, dataType: 'IFCREAL' },
      ],
    },
    { expressId: 2, type: 'IfcSlab' }, // no properties at all
    {
      expressId: 3,
      type: 'IfcBeam',
      properties: [
        { psetName: 'Pset_BeamCommon', propName: 'Span', value: 6.0, dataType: 'IFCREAL' },
      ],
    },
  ]);

  it('passes when property exists (no value constraint)', () => {
    const facet: IDSPropertyFacet = {
      type: 'property',
      propertySet: sv('Pset_WallCommon'),
      baseName: sv('IsExternal'),
    };
    const result = checkPropertyFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('fails when entity has no property sets', () => {
    const facet: IDSPropertyFacet = {
      type: 'property',
      propertySet: sv('Pset_WallCommon'),
      baseName: sv('IsExternal'),
    };
    const result = checkPropertyFacet(facet, 2, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PSET_MISSING');
  });

  it('fails when property set does not match', () => {
    const facet: IDSPropertyFacet = {
      type: 'property',
      propertySet: sv('Pset_SlabCommon'),
      baseName: sv('IsExternal'),
    };
    const result = checkPropertyFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PSET_MISSING');
  });

  it('fails when property is missing from matching pset', () => {
    const facet: IDSPropertyFacet = {
      type: 'property',
      propertySet: sv('Pset_WallCommon'),
      baseName: sv('LoadBearing'),
    };
    const result = checkPropertyFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PROPERTY_MISSING');
  });

  it('passes when property value matches', () => {
    const facet: IDSPropertyFacet = {
      type: 'property',
      propertySet: sv('Pset_WallCommon'),
      baseName: sv('FireRating'),
      value: sv('REI60'),
    };
    const result = checkPropertyFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('fails when property value does not match', () => {
    const facet: IDSPropertyFacet = {
      type: 'property',
      propertySet: sv('Pset_WallCommon'),
      baseName: sv('FireRating'),
      value: sv('REI120'),
    };
    const result = checkPropertyFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PROPERTY_VALUE_MISMATCH');
  });

  it('passes when data type matches', () => {
    const facet: IDSPropertyFacet = {
      type: 'property',
      propertySet: sv('Pset_WallCommon'),
      baseName: sv('FireRating'),
      dataType: sv('IFCLABEL'),
    };
    const result = checkPropertyFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('fails when data type does not match', () => {
    const facet: IDSPropertyFacet = {
      type: 'property',
      propertySet: sv('Pset_WallCommon'),
      baseName: sv('FireRating'),
      dataType: sv('IFCREAL'),
    };
    const result = checkPropertyFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PROPERTY_DATATYPE_MISMATCH');
  });

  it('passes bounds check on numeric property', () => {
    const facet: IDSPropertyFacet = {
      type: 'property',
      propertySet: sv('Pset_WallCommon'),
      baseName: sv('ThermalTransmittance'),
      value: { type: 'bounds', minInclusive: 0, maxInclusive: 1.0 },
    };
    const result = checkPropertyFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('fails bounds check when out of range', () => {
    const facet: IDSPropertyFacet = {
      type: 'property',
      propertySet: sv('Pset_WallCommon'),
      baseName: sv('ThermalTransmittance'),
      value: { type: 'bounds', maxExclusive: 0.2 },
    };
    const result = checkPropertyFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PROPERTY_OUT_OF_BOUNDS');
  });

  it('requires ALL matching properties to satisfy value (not just first)', () => {
    // Per IDS spec — when baseName is a pattern that matches multiple
    // properties, every match must satisfy the value constraint.
    // Mirrors buildingSMART fixture
    // `property/fail-all_matching_properties_must_satisfy_requirements_3_3`.
    const multiPropAccessor = createMockAccessor([
      {
        expressId: 20,
        type: 'IfcWall',
        properties: [
          { psetName: 'Custom', propName: 'Rating_A', value: 'LOW', dataType: 'IFCLABEL' },
          { psetName: 'Custom', propName: 'Rating_B', value: 'HIGH', dataType: 'IFCLABEL' },
        ],
      },
    ]);
    const facet: IDSPropertyFacet = {
      type: 'property',
      propertySet: sv('Custom'),
      baseName: { type: 'pattern', pattern: 'Rating_.*' },
      value: sv('HIGH'),
    };
    // Rating_A=LOW fails the value constraint → spec-level fail.
    const result = checkPropertyFacet(facet, 20, multiPropAccessor);
    expect(result.passed).toBe(false);

    // Sanity check: when every matching property satisfies the value,
    // we get a pass.
    const allMatchAccessor = createMockAccessor([
      {
        expressId: 20,
        type: 'IfcWall',
        properties: [
          { psetName: 'Custom', propName: 'Rating_A', value: 'HIGH', dataType: 'IFCLABEL' },
          { psetName: 'Custom', propName: 'Rating_B', value: 'HIGH', dataType: 'IFCLABEL' },
        ],
      },
    ]);
    expect(checkPropertyFacet(facet, 20, allMatchAccessor).passed).toBe(true);
  });

  it('returns value mismatch (not property missing) when property found but value wrong', () => {
    // Single matching property, value doesn't match
    const facet: IDSPropertyFacet = {
      type: 'property',
      propertySet: sv('Pset_WallCommon'),
      baseName: sv('IsExternal'),
      value: sv('false'),
    };
    const result = checkPropertyFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PROPERTY_VALUE_MISMATCH');
  });

  it('handles null property value', () => {
    const accessorWithNull = createMockAccessor([
      {
        expressId: 10,
        type: 'IfcWall',
        properties: [
          { psetName: 'Pset_WallCommon', propName: 'FireRating', value: null, dataType: 'IFCLABEL' },
        ],
      },
    ]);
    const facet: IDSPropertyFacet = {
      type: 'property',
      propertySet: sv('Pset_WallCommon'),
      baseName: sv('FireRating'),
      value: sv('REI60'),
    };
    const result = checkPropertyFacet(facet, 10, accessorWithNull);
    expect(result.passed).toBe(false);
    // Absent (null) is "no value", distinct from a wrong value —
    // `PROPERTY_EMPTY` lets `optional`/`prohibited` cardinality read it
    // as "not present", matching upstream ifctester (#6117).
    expect(result.failure?.type).toBe('PROPERTY_EMPTY');
  });

  it('keeps IFCLABEL("UNKNOWN") distinct from an unknown IfcLogical (#6117)', () => {
    const accessor = createMockAccessor([
      { expressId: 11, type: 'IfcWall', properties: [
        { psetName: 'Pset_WallCommon', propName: 'Status', value: 'UNKNOWN', dataType: 'IFCLABEL' },
      ] },
      { expressId: 12, type: 'IfcWall', properties: [
        { psetName: 'Pset_WallCommon', propName: 'Status', value: 'UNKNOWN', dataType: 'IFCLOGICAL' },
      ] },
    ]);
    const facet: IDSPropertyFacet = {
      type: 'property', propertySet: sv('Pset_WallCommon'), baseName: sv('Status'), value: sv('UNKNOWN'),
    };
    expect(checkPropertyFacet(facet, 11, accessor).passed).toBe(true);
    expect(checkPropertyFacet(facet, 12, accessor).failure?.type).toBe('PROPERTY_EMPTY');
  });
});

// ============================================================================
// Classification Facet
// ============================================================================

describe('checkClassificationFacet', () => {
  const accessor = createMockAccessor([
    {
      expressId: 1,
      type: 'IfcWall',
      classifications: [
        { system: 'Uniclass', value: 'EF_25_10' },
        { system: 'OmniClass', value: '21-02 10 10' },
      ],
    },
    { expressId: 2, type: 'IfcSlab' }, // no classifications
    {
      expressId: 3,
      type: 'IfcBeam',
      classifications: [{ system: 'Uniclass', value: 'EF_25_30' }],
    },
  ]);

  it('passes when any classification exists (no constraints)', () => {
    const facet: IDSClassificationFacet = { type: 'classification' };
    const result = checkClassificationFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('fails when no classification exists', () => {
    const facet: IDSClassificationFacet = { type: 'classification' };
    const result = checkClassificationFacet(facet, 2, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('CLASSIFICATION_MISSING');
  });

  it('passes when system matches', () => {
    const facet: IDSClassificationFacet = {
      type: 'classification',
      system: sv('Uniclass'),
    };
    const result = checkClassificationFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('fails when system does not match', () => {
    const facet: IDSClassificationFacet = {
      type: 'classification',
      system: sv('MasterFormat'),
    };
    const result = checkClassificationFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('CLASSIFICATION_SYSTEM_MISMATCH');
  });

  it('passes when system and value both match', () => {
    const facet: IDSClassificationFacet = {
      type: 'classification',
      system: sv('Uniclass'),
      value: sv('EF_25_10'),
    };
    const result = checkClassificationFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('fails when system matches but value does not', () => {
    const facet: IDSClassificationFacet = {
      type: 'classification',
      system: sv('Uniclass'),
      value: sv('EF_99_99'),
    };
    const result = checkClassificationFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('CLASSIFICATION_VALUE_MISMATCH');
  });

  it('passes with value-only constraint', () => {
    const facet: IDSClassificationFacet = {
      type: 'classification',
      value: sv('EF_25_10'),
    };
    const result = checkClassificationFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('fails with value-only constraint when no value matches', () => {
    const facet: IDSClassificationFacet = {
      type: 'classification',
      value: sv('XX_YY_ZZ'),
    };
    const result = checkClassificationFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('CLASSIFICATION_VALUE_MISMATCH');
  });

  it('returns CLASSIFICATION_MISSING when entity has no classifications (with system constraint)', () => {
    const facet: IDSClassificationFacet = {
      type: 'classification',
      system: sv('Uniclass'),
    };
    const result = checkClassificationFacet(facet, 2, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('CLASSIFICATION_MISSING');
    expect(result.actualValue).toBe('(none)');
  });

  it('returns CLASSIFICATION_MISSING when entity has no classifications (with value constraint)', () => {
    const facet: IDSClassificationFacet = {
      type: 'classification',
      value: sv('EF_25_10'),
    };
    const result = checkClassificationFacet(facet, 2, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('CLASSIFICATION_MISSING');
    expect(result.actualValue).toBe('(none)');
  });

  it('returns CLASSIFICATION_MISSING when entity has no classifications (with system + value constraint)', () => {
    const facet: IDSClassificationFacet = {
      type: 'classification',
      system: sv('Uniclass'),
      value: sv('EF_25_10'),
    };
    const result = checkClassificationFacet(facet, 2, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('CLASSIFICATION_MISSING');
    expect(result.actualValue).toBe('(none)');
  });
});

// ============================================================================
// Material Facet
// ============================================================================

describe('checkMaterialFacet', () => {
  const accessor = createMockAccessor([
    {
      expressId: 1,
      type: 'IfcWall',
      materials: [
        { name: 'Concrete', category: 'Structural' },
        { name: 'Insulation' },
      ],
    },
    { expressId: 2, type: 'IfcSlab' }, // no materials
    {
      expressId: 3,
      type: 'IfcBeam',
      materials: [{ name: 'Steel', category: 'Structural' }],
    },
  ]);

  it('passes when any material exists (no value constraint)', () => {
    const facet: IDSMaterialFacet = { type: 'material' };
    const result = checkMaterialFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('fails when no material is assigned', () => {
    const facet: IDSMaterialFacet = { type: 'material' };
    const result = checkMaterialFacet(facet, 2, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('MATERIAL_MISSING');
  });

  it('passes when material name matches value constraint', () => {
    const facet: IDSMaterialFacet = { type: 'material', value: sv('Concrete') };
    const result = checkMaterialFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('passes when material category matches value constraint', () => {
    const facet: IDSMaterialFacet = { type: 'material', value: sv('Structural') };
    const result = checkMaterialFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('fails when no material matches value constraint', () => {
    const facet: IDSMaterialFacet = { type: 'material', value: sv('Wood') };
    const result = checkMaterialFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('MATERIAL_VALUE_MISMATCH');
  });

  it('returns MATERIAL_MISSING when value constraint present but no materials', () => {
    const facet: IDSMaterialFacet = { type: 'material', value: sv('Concrete') };
    const result = checkMaterialFacet(facet, 2, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('MATERIAL_MISSING');
  });

  it('matches material with pattern constraint', () => {
    const facet: IDSMaterialFacet = {
      type: 'material',
      value: { type: 'pattern', pattern: 'Con.*' },
    };
    const result = checkMaterialFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });
});

// ============================================================================
// PartOf Facet
// ============================================================================

describe('checkPartOfFacet', () => {
  const accessor = createMockAccessor([
    {
      expressId: 1,
      type: 'IfcWall',
      parent: {
        expressId: 100,
        type: 'IfcBuildingStorey',
        relation: 'IfcRelContainedInSpatialStructure',
      },
    },
    { expressId: 2, type: 'IfcSlab' }, // no parent
    {
      expressId: 3,
      type: 'IfcWindow',
      parent: {
        expressId: 200,
        type: 'IfcWall',
        relation: 'IfcRelFillsElement',
        predefinedType: 'STANDARD',
      },
    },
    {
      expressId: 4,
      type: 'IfcBeam',
      parent: {
        expressId: 300,
        type: 'IfcBuilding',
        relation: 'IfcRelAggregates',
      },
    },
    {
      // Window connected to its host wall through an opening — the IDS
      // merged voids/fills relation (issue #1205).
      expressId: 5,
      type: 'IfcWindow',
      parent: {
        expressId: 400,
        type: 'IfcWall',
        relation: 'IfcRelVoidsElement IfcRelFillsElement',
      },
    },
  ]);

  it('passes when parent exists via specified relation', () => {
    const facet: IDSPartOfFacet = {
      type: 'partOf',
      relation: 'IfcRelContainedInSpatialStructure',
    };
    const result = checkPartOfFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('fails when no parent exists', () => {
    const facet: IDSPartOfFacet = {
      type: 'partOf',
      relation: 'IfcRelContainedInSpatialStructure',
    };
    const result = checkPartOfFacet(facet, 2, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PARTOF_RELATION_MISSING');
  });

  it('fails when relation type does not match', () => {
    const facet: IDSPartOfFacet = {
      type: 'partOf',
      relation: 'IfcRelAggregates',
    };
    // entity 1 has IfcRelContainedInSpatialStructure, not IfcRelAggregates
    const result = checkPartOfFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PARTOF_RELATION_MISSING');
  });

  it('passes when parent entity type matches constraint', () => {
    const facet: IDSPartOfFacet = {
      type: 'partOf',
      relation: 'IfcRelContainedInSpatialStructure',
      entity: { type: 'entity', name: sv('IFCBUILDINGSTOREY') },
    };
    const result = checkPartOfFacet(facet, 1, accessor);
    expect(result.passed).toBe(true);
  });

  it('preserves PascalCase simpleValue matching for partOf entity names', () => {
    const facet: IDSPartOfFacet = {
      type: 'partOf',
      relation: 'IfcRelContainedInSpatialStructure',
      entity: { type: 'entity', name: sv('IfcBuildingStorey') },
    };
    expect(checkPartOfFacet(facet, 1, accessor).passed).toBe(true);
  });

  it('fails when parent entity type does not match constraint', () => {
    const facet: IDSPartOfFacet = {
      type: 'partOf',
      relation: 'IfcRelContainedInSpatialStructure',
      entity: { type: 'entity', name: sv('IFCBUILDING') },
    };
    const result = checkPartOfFacet(facet, 1, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PARTOF_ENTITY_MISMATCH');
  });

  it('matches partOf entity patterns and enumerations case-sensitively', () => {
    const makeFacet = (name: IDSConstraint): IDSPartOfFacet => ({
      type: 'partOf',
      relation: 'IfcRelContainedInSpatialStructure',
      entity: { type: 'entity', name },
    });
    expect(checkPartOfFacet(makeFacet({ type: 'pattern', pattern: 'IFCBUILDINGSTOREY' }), 1, accessor).passed).toBe(true);
    expect(checkPartOfFacet(makeFacet({ type: 'pattern', pattern: 'IfcBuildingStorey' }), 1, accessor).passed).toBe(false);
    expect(checkPartOfFacet(makeFacet({ type: 'enumeration', values: ['IFCBUILDINGSTOREY'] }), 1, accessor).passed).toBe(true);
    expect(checkPartOfFacet(makeFacet({ type: 'enumeration', values: ['IfcBuildingStorey'] }), 1, accessor).passed).toBe(false);
  });

  it('passes when parent entity type and predefined type match', () => {
    const facet: IDSPartOfFacet = {
      type: 'partOf',
      relation: 'IfcRelFillsElement',
      entity: {
        type: 'entity',
        name: sv('IFCWALL'),
        predefinedType: sv('STANDARD'),
      },
    };
    const result = checkPartOfFacet(facet, 3, accessor);
    expect(result.passed).toBe(true);
  });

  it('fails when parent predefined type does not match', () => {
    const facet: IDSPartOfFacet = {
      type: 'partOf',
      relation: 'IfcRelFillsElement',
      entity: {
        type: 'entity',
        name: sv('IFCWALL'),
        predefinedType: sv('CURTAIN'),
      },
    };
    const result = checkPartOfFacet(facet, 3, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PARTOF_PREDEFINED_TYPE_MISMATCH');
    expect(result.failure?.actual).toBe('STANDARD');
    expect(result.failure?.expected).toContain('CURTAIN');
  });

  it('fails when parent has no predefined type but one is required', () => {
    const facet: IDSPartOfFacet = {
      type: 'partOf',
      relation: 'IfcRelAggregates',
      entity: {
        type: 'entity',
        name: sv('IFCBUILDING'),
        predefinedType: sv('COMPLEX'),
      },
    };
    const result = checkPartOfFacet(facet, 4, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PARTOF_PREDEFINED_TYPE_MISSING');
    expect(result.failure?.field).toBe('predefinedType');
  });

  it('passes for the merged voids/fills relation through an opening (issue #1205)', () => {
    const facet: IDSPartOfFacet = {
      type: 'partOf',
      relation: 'IfcRelVoidsElement IfcRelFillsElement',
      entity: { type: 'entity', name: sv('IFCWALL') },
    };
    const result = checkPartOfFacet(facet, 5, accessor);
    expect(result.passed).toBe(true);
  });

  it('prefers a specific failure over a generic entity mismatch across multiple ancestors', () => {
    // Two ancestors, neither passing, so the loop never returns early —
    // it must run the full tie-break. The nearer ancestor (100) is the
    // wrong entity type entirely (generic PARTOF_ENTITY_MISMATCH); the
    // further one (200) is the right entity type but the wrong
    // predefinedType (more specific PARTOF_PREDEFINED_TYPE_MISMATCH).
    // The reported failure must be the specific one, not whichever
    // ancestor happened to be checked first.
    const multiAncestorAccessor = {
      ...accessor,
      getAncestors(
        expressId: number,
        relationType: string
      ) {
        if (expressId !== 6 || relationType !== 'IfcRelContainedInSpatialStructure') {
          return [];
        }
        return [
          { expressId: 100, entityType: 'IfcSpace' }, // generic entity mismatch
          {
            expressId: 200,
            entityType: 'IfcBuildingStorey',
            predefinedType: 'GROUND_FLOOR',
          }, // right entity, wrong predefinedType
        ];
      },
    } as typeof accessor;

    const facet: IDSPartOfFacet = {
      type: 'partOf',
      relation: 'IfcRelContainedInSpatialStructure',
      entity: {
        type: 'entity',
        name: sv('IFCBUILDINGSTOREY'),
        predefinedType: sv('BASEMENT'),
      },
    };
    const result = checkPartOfFacet(facet, 6, multiAncestorAccessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PARTOF_PREDEFINED_TYPE_MISMATCH');
  });
});


// ============================================================================
// Entity ↔ partOf predefined-type agreement
// ============================================================================

/**
 * `checkEntityFacet` and `checkPartOfFacet` evaluate the SAME nested
 * `<entity><predefinedType>` construct — the IDS XSD gives partOf's
 * `entity` element the identical complex type an entity facet uses — so
 * a given (rawType, objectType, literal) triple must produce the same
 * verdict on both paths.
 *
 * The buildingSMART corpus pins case sensitivity on the entity path
 * (`entity/fail-user_defined_types_are_checked_case_sensitively.ids`:
 * an `IfcWall` whose `ObjectType` is `waldo` must FAIL a facet asking
 * for `WALDO`). It carries no partOf analogue, which is exactly how the
 * partOf copy drifted to a case-INSENSITIVE comparison.
 *
 * Fixture note: the cases below vary the literal's casing against the
 * model value in BOTH directions (lower literal vs upper model value,
 * and upper literal vs lower model value) and keep matching-case
 * controls that must still pass, so "ignores case" and "never matches"
 * are each observable. The raw-enum branch and the user-defined-name
 * branch are exercised separately — they are distinct branches of the
 * match, and a fixture touching only one cannot see the other drift.
 */
describe('predefinedType matching agrees between entity and partOf facets', () => {
  const cases = [
    {
      label: 'user-defined name, lowercase model value vs uppercase literal',
      objectType: 'bunny',
      literal: 'BUNNY',
      shouldPass: false,
    },
    {
      label: 'user-defined name, uppercase model value vs lowercase literal',
      objectType: 'BUNNY',
      literal: 'bunny',
      shouldPass: false,
    },
    {
      label: 'user-defined name, exact uppercase casing (control)',
      objectType: 'BUNNY',
      literal: 'BUNNY',
      shouldPass: true,
    },
    {
      label: 'user-defined name, exact mixed casing (control)',
      objectType: 'BunnyHutch',
      literal: 'BunnyHutch',
      shouldPass: true,
    },
  ];

  for (const c of cases) {
    it(`entity facet: ${c.label} → ${c.shouldPass ? 'pass' : 'fail'}`, () => {
      const accessor = createMockAccessor([
        { expressId: 11, type: 'IfcInventory', objectType: c.objectType },
      ]);
      const facet: IDSEntityFacet = {
        type: 'entity',
        name: sv('IFCINVENTORY'),
        predefinedType: sv(c.literal),
      };
      expect(checkEntityFacet(facet, 11, accessor).passed).toBe(c.shouldPass);
    });

    it(`partOf facet: ${c.label} → ${c.shouldPass ? 'pass' : 'fail'}`, () => {
      const accessor = createMockAccessor([
        {
          expressId: 21,
          type: 'IfcElementAssembly',
          parent: {
            expressId: 22,
            type: 'IfcInventory',
            relation: 'IfcRelAssignsToGroup',
            objectType: c.objectType,
          },
        },
      ]);
      const facet: IDSPartOfFacet = {
        type: 'partOf',
        relation: 'IfcRelAssignsToGroup',
        entity: {
          type: 'entity',
          name: sv('IFCINVENTORY'),
          predefinedType: sv(c.literal),
        },
      };
      expect(checkPartOfFacet(facet, 21, accessor).passed).toBe(c.shouldPass);
    });
  }

  it('partOf facet: a raw enum token is compared case-sensitively', () => {
    const accessor = createMockAccessor([
      {
        expressId: 31,
        type: 'IfcWindow',
        parent: {
          expressId: 32,
          type: 'IfcWall',
          relation: 'IfcRelFillsElement',
          predefinedType: 'STANDARD',
        },
      },
    ]);
    const lower: IDSPartOfFacet = {
      type: 'partOf',
      relation: 'IfcRelFillsElement',
      entity: {
        type: 'entity',
        name: sv('IFCWALL'),
        predefinedType: sv('standard'),
      },
    };
    const result = checkPartOfFacet(lower, 31, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PARTOF_PREDEFINED_TYPE_MISMATCH');
    expect(result.failure?.actual).toBe('STANDARD');

    const exact: IDSPartOfFacet = {
      ...lower,
      entity: {
        type: 'entity',
        name: sv('IFCWALL'),
        predefinedType: sv('STANDARD'),
      },
    };
    expect(checkPartOfFacet(exact, 31, accessor).passed).toBe(true);
  });

  it('partOf facet: the literal USERDEFINED still matches the raw token, not the custom name (#2316)', () => {
    const accessor = createMockAccessor([
      {
        expressId: 41,
        type: 'IfcWindow',
        parent: {
          expressId: 42,
          type: 'IfcWall',
          relation: 'IfcRelFillsElement',
          predefinedType: 'USERDEFINED',
          objectType: 'CustomWallType',
        },
      },
    ]);
    const asToken: IDSPartOfFacet = {
      type: 'partOf',
      relation: 'IfcRelFillsElement',
      entity: {
        type: 'entity',
        name: sv('IFCWALL'),
        predefinedType: sv('USERDEFINED'),
      },
    };
    expect(checkPartOfFacet(asToken, 41, accessor).passed).toBe(true);

    const asName: IDSPartOfFacet = {
      ...asToken,
      entity: {
        type: 'entity',
        name: sv('IFCWALL'),
        predefinedType: sv('CustomWallType'),
      },
    };
    expect(checkPartOfFacet(asName, 41, accessor).passed).toBe(true);

    const asWrongCaseName: IDSPartOfFacet = {
      ...asToken,
      entity: {
        type: 'entity',
        name: sv('IFCWALL'),
        predefinedType: sv('customwalltype'),
      },
    };
    expect(checkPartOfFacet(asWrongCaseName, 41, accessor).passed).toBe(false);
  });


  /**
   * Branch ORDER and its guard, not just values: the user-defined name is
   * consulted ONLY when the raw enum token is literally `USERDEFINED`. An
   * entity carrying a concrete enum token (`FLOOR`) plus an `ObjectType`
   * must NOT match a facet naming that `ObjectType` — otherwise every
   * element with a stray `ObjectType` silently satisfies a predefined-type
   * requirement it does not meet. Dropping the guard makes the fallback
   * branch reachable for any raw token, which is invisible to a fixture
   * whose raw token happens to be `USERDEFINED`.
   */
  it('partOf facet: a concrete enum token does not fall back to the objectType', () => {
    const accessor = createMockAccessor([
      {
        expressId: 51,
        type: 'IfcWindow',
        parent: {
          expressId: 52,
          type: 'IfcSlab',
          relation: 'IfcRelAggregates',
          predefinedType: 'FLOOR',
          objectType: 'SpecialSlab',
        },
      },
    ]);
    const byObjectType: IDSPartOfFacet = {
      type: 'partOf',
      relation: 'IfcRelAggregates',
      entity: {
        type: 'entity',
        name: sv('IFCSLAB'),
        predefinedType: sv('SpecialSlab'),
      },
    };
    const result = checkPartOfFacet(byObjectType, 51, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PARTOF_PREDEFINED_TYPE_MISMATCH');
    // The display form prefers the user-defined name over the raw token.
    expect(result.failure?.actual).toBe('SpecialSlab');

    const byRawToken: IDSPartOfFacet = {
      ...byObjectType,
      entity: {
        type: 'entity',
        name: sv('IFCSLAB'),
        predefinedType: sv('FLOOR'),
      },
    };
    expect(checkPartOfFacet(byRawToken, 51, accessor).passed).toBe(true);
  });

  it('entity facet: a concrete enum token does not fall back to the objectType', () => {
    const base = createMockAccessor([
      { expressId: 61, type: 'IfcSlab', objectType: 'SpecialSlab' },
    ]);
    const accessor = {
      ...base,
      getPredefinedTypeRaw: (expressId: number) =>
        expressId === 61 ? 'FLOOR' : undefined,
    };

    const byObjectType: IDSEntityFacet = {
      type: 'entity',
      name: sv('IFCSLAB'),
      predefinedType: sv('SpecialSlab'),
    };
    const result = checkEntityFacet(byObjectType, 61, accessor);
    expect(result.passed).toBe(false);
    expect(result.failure?.type).toBe('PREDEFINED_TYPE_MISMATCH');
    expect(result.failure?.actual).toBe('SpecialSlab');

    const byRawToken: IDSEntityFacet = {
      type: 'entity',
      name: sv('IFCSLAB'),
      predefinedType: sv('FLOOR'),
    };
    expect(checkEntityFacet(byRawToken, 61, accessor).passed).toBe(true);
  });
});

// ============================================================================
// Property facet — EXPRESS-base string-only classification (#6153 review)
// ============================================================================

describe('checkPropertyFacet: string-only classification by EXPRESS base', () => {
  it('an IfcDuration value does not numerically match an enumeration option (cast gate only guards simpleValue, not enumeration)', () => {
    const accessor = createMockAccessor([
      {
        expressId: 70,
        type: 'IfcWall',
        properties: [{ psetName: 'Foo_Bar', propName: 'Dur', value: '5.0', dataType: 'IFCDURATION' }],
      },
    ]);
    const facet: IDSPropertyFacet = {
      type: 'property',
      propertySet: sv('Foo_Bar'),
      baseName: sv('Dur'),
      value: { type: 'enumeration', values: ['5'] },
    };
    // ifctester: '5.0' is not string-equal to '5', and IfcDuration is
    // EXPRESS STRING (an ISO-8601 duration lexical form), not numeric —
    // so numeric coercion must not apply.
    expect(checkPropertyFacet(facet, 70, accessor).passed).toBe(false);
  });

  it('an unrecognised dataType name falls to exact-string comparison, not numeric coercion', () => {
    const accessor = createMockAccessor([
      {
        expressId: 71,
        type: 'IfcWall',
        properties: [
          { psetName: 'Foo_Bar', propName: 'Weird', value: '1.0000001', dataType: 'IFCNOTAREALTYPE' },
        ],
      },
    ]);
    const facet: IDSPropertyFacet = {
      type: 'property',
      propertySet: sv('Foo_Bar'),
      baseName: sv('Weird'),
      value: sv('1'),
    };
    expect(checkPropertyFacet(facet, 71, accessor).passed).toBe(false);
  });

  it('control: a real numeric measure (IfcReal) still gets the 1e-6 tolerance', () => {
    const accessor = createMockAccessor([
      {
        expressId: 72,
        type: 'IfcWall',
        properties: [{ psetName: 'Foo_Bar', propName: 'Num', value: '1.0000001', dataType: 'IFCREAL' }],
      },
    ]);
    const facet: IDSPropertyFacet = {
      type: 'property',
      propertySet: sv('Foo_Bar'),
      baseName: sv('Num'),
      value: sv('1'),
    };
    expect(checkPropertyFacet(facet, 72, accessor).passed).toBe(true);
  });
});
