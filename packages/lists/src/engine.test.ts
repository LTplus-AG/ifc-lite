/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it, expect } from 'vitest';
import { IfcTypeEnum, PropertyValueType, type PropertySet } from '@ifc-lite/data';
import { Rule } from '@ifc-lite/rules';
import { executeList, listResultToCSV, summariseListRows, groupPathKey, toScheduleRows } from './engine.js';
import { discoverColumns } from './discovery.js';
import { LIST_PRESETS } from './presets.js';
import type { ListDataProvider, ListDefinition } from './types.js';

// ============================================================================
// Mock Data Provider
// ============================================================================

function createMockProvider(): ListDataProvider {
  const entities = new Map<number, { name: string; globalId: string; type: string; desc: string; objType: string }>([
    [1, { name: 'Wall-01', globalId: '0abc', type: 'IfcWall', desc: 'Exterior wall', objType: 'Basic Wall' }],
    [2, { name: 'Wall-02', globalId: '1def', type: 'IfcWall', desc: 'Interior wall', objType: 'Basic Wall' }],
    [3, { name: 'Slab-01', globalId: '2ghi', type: 'IfcSlab', desc: 'Floor slab', objType: 'Floor' }],
  ]);

  const typeIndex = new Map<IfcTypeEnum, number[]>([
    [IfcTypeEnum.IfcWall, [1, 2]],
    [IfcTypeEnum.IfcSlab, [3]],
  ]);

  const propertySets = new Map<number, PropertySet[]>([
    [1, [
      { name: 'Pset_WallCommon', globalId: 'pset-1', properties: [
        { name: 'IsExternal', type: PropertyValueType.Boolean, value: ['IFCBOOLEAN', '.T.'] },
        { name: 'FireRating', type: PropertyValueType.Label, value: 'REI 90' },
        { name: 'LoadBearing', type: PropertyValueType.Boolean, value: ['IFCBOOLEAN', '.T.'] },
        // A measure property carrying its raw IFC dataType — used to prove
        // executeList surfaces it onto the result column (#1573).
        { name: 'ThermalTransmittance', type: PropertyValueType.Real, value: 0.24, dataType: 'IFCTHERMALTRANSMITTANCEMEASURE' },
      ]},
    ]],
    [2, [
      { name: 'Pset_WallCommon', globalId: 'pset-2', properties: [
        { name: 'IsExternal', type: PropertyValueType.Boolean, value: ['IFCBOOLEAN', '.F.'] },
        { name: 'FireRating', type: PropertyValueType.Label, value: 'EI 30' },
        { name: 'LoadBearing', type: PropertyValueType.Boolean, value: ['IFCBOOLEAN', '.F.'] },
      ]},
    ]],
    [3, []],
  ]);

  const quantitySets = new Map<number, Array<{ name: string; quantities: Array<{ name: string; value: number; type: number }> }>>([
    [1, [
      { name: 'Qto_WallBaseQuantities', quantities: [
        { name: 'Length', value: 5.0, type: 0 },
        { name: 'Height', value: 2.8, type: 0 },
        { name: 'Width', value: 0.2, type: 0 },
        // NetVolume lives in a DIFFERENT set per element type (wall vs slab);
        // a `/Qto_.*BaseQuantities/` pattern spans both (#1591).
        { name: 'NetVolume', value: 0.28, type: 2 },
      ]},
    ]],
    [2, [
      { name: 'Qto_WallBaseQuantities', quantities: [
        { name: 'Length', value: 3.5, type: 0 },
        { name: 'Height', value: 2.8, type: 0 },
        { name: 'Width', value: 0.15, type: 0 },
        { name: 'NetVolume', value: 0.147, type: 2 },
      ]},
    ]],
    [3, [
      { name: 'Qto_SlabBaseQuantities', quantities: [
        { name: 'GrossArea', value: 45.2, type: 1 },
        { name: 'GrossVolume', value: 9.04, type: 2 },
        { name: 'NetVolume', value: 8.5, type: 2 },
      ]},
    ]],
  ]);

  const materialNames = new Map<number, string[]>([
    [1, ['Concrete C30/37']],
    [2, ['Brick', 'Rigid Insulation']],
    [3, ['Concrete C30/37']],
  ]);

  const classifications = new Map<number, Array<{ system?: string; code?: string; name?: string }>>([
    [1, [{ system: 'Uniclass 2015', code: 'Pr_20_93', name: 'External wall' }]],
    [2, []],
    [3, [{ system: 'Uniclass 2015', code: 'Ss_30_10', name: 'Floor slab' }]],
  ]);

  const storeyNames = new Map<number, string>([
    [1, 'Level 0'],
    [2, 'Level 1'],
    [3, 'Level 0'],
  ]);

  // Federation-identity fixtures (#1591): both walls sit in Building A, the
  // slab in Building B; all share one site and one source model.
  const buildingNames = new Map<number, string>([
    [1, 'Building A'],
    [2, 'Building A'],
    [3, 'Building B'],
  ]);
  const siteNames = new Map<number, string>([
    [1, 'Main Site'],
    [2, 'Main Site'],
    [3, 'Main Site'],
  ]);

  // Immediate spatial containers (#1591 follow-up): Wall-01 sits directly in
  // its storey; Wall-02 in a NON-storey container (an IfcBridgePart-style
  // part); the slab is uncontained, so its container is '' (a blank cell).
  const containerNames = new Map<number, string>([
    [1, 'Level 0'],
    [2, 'Abutment East'],
  ]);

  const predefinedTypes = new Map<number, string>([
    [1, 'SOLIDWALL'],
    // entity 2 intentionally has no PredefinedType
    [3, 'FLOOR'],
  ]);

  return {
    getEntitiesByType: (type) => typeIndex.get(type) ?? [],
    getEntityName: (id) => entities.get(id)?.name ?? '',
    getEntityGlobalId: (id) => entities.get(id)?.globalId ?? '',
    getEntityDescription: (id) => entities.get(id)?.desc ?? '',
    getEntityObjectType: (id) => entities.get(id)?.objType ?? '',
    getEntityTag: () => '',
    getEntityTypeName: (id) => entities.get(id)?.type ?? '',
    getPropertySets: (id) => propertySets.get(id) ?? [],
    getQuantitySets: (id) => quantitySets.get(id) ?? [],
    getAllEntityIds: () => Array.from(entities.keys()),
    getMaterialNames: (id) => materialNames.get(id) ?? [],
    getClassifications: (id) => classifications.get(id) ?? [],
    getStoreyName: (id) => storeyNames.get(id) ?? '',
    getContainerName: (id) => containerNames.get(id) ?? '',
    getBuildingName: (id) => buildingNames.get(id) ?? '',
    getSiteName: (id) => siteNames.get(id) ?? '',
    getProjectName: () => 'Sample Project',
    getModelName: () => 'model-a.ifc',
    getEntityPredefinedType: (id) => predefinedTypes.get(id) ?? '',
  };
}

// ============================================================================
// Tests
// ============================================================================

describe('executeList', () => {
  it('rejects unevaluated Rules groups instead of silently widening a list (#5894)', () => {
    const definition: ListDefinition = {
      ...LIST_PRESETS[0],
      groups: [{ combinator: 'AND', rules: [Rule.property('Pset_WallCommon', 'FireRating', 'eq', 'REI 90')] }],
    };
    expect(() => executeList(definition, createMockProvider())).toThrow(/Rules groups.*evaluated/);
  });

  it('returns rows for matching entity types', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'test-1',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'name', source: 'attribute', propertyName: 'Name' },
        { id: 'class', source: 'attribute', propertyName: 'Class' },
      ],
    };

    const result = executeList(def, provider);
    expect(result.totalCount).toBe(2);
    expect(result.rows[0].values[0]).toBe('Wall-01');
    expect(result.rows[1].values[0]).toBe('Wall-02');
    expect(result.rows[0].values[1]).toBe('IfcWall');
  });

  // #1364: PredefinedType is selectable as an entity attribute column.
  it('resolves the PredefinedType attribute column', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'predef',
      name: 'PredefinedType',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall, IfcTypeEnum.IfcSlab],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'name', source: 'attribute', propertyName: 'Name' },
        { id: 'predef', source: 'attribute', propertyName: 'PredefinedType' },
      ],
    };

    const result = executeList(def, provider);
    const byName = new Map(result.rows.map(r => [r.values[0], r.values[1]]));
    expect(byName.get('Wall-01')).toBe('SOLIDWALL');
    expect(byName.get('Slab-01')).toBe('FLOOR');
    // Element without a PredefinedType yields null, not a fabricated value.
    expect(byName.get('Wall-02')).toBe(null);
  });

  it('extracts property values with IFC type resolution', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'test-2',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'name', source: 'attribute', propertyName: 'Name' },
        { id: 'ext', source: 'property', psetName: 'Pset_WallCommon', propertyName: 'IsExternal' },
        { id: 'fire', source: 'property', psetName: 'Pset_WallCommon', propertyName: 'FireRating' },
      ],
    };

    const result = executeList(def, provider);
    expect(result.totalCount).toBe(2);
    // IsExternal should be resolved from ['IFCBOOLEAN', '.T.'] to 'True'
    expect(result.rows[0].values[1]).toBe('True');
    expect(result.rows[1].values[1]).toBe('False');
    // FireRating is a plain string
    expect(result.rows[0].values[2]).toBe('REI 90');
  });

  it('extracts quantity values with unit formatting', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'test-3',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'name', source: 'attribute', propertyName: 'Name' },
        { id: 'len', source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'Length' },
      ],
    };

    const result = executeList(def, provider);
    expect(result.totalCount).toBe(2);
    // Length = 5.0, returned as raw number for sortability
    expect(result.rows[0].values[1]).toBe(5.0);
  });

  // #1573: the display-unit converter needs to know what unit-KIND a raw
  // numeric cell is in, so `executeList` annotates the RESULT's columns
  // (never the persisted ListDefinition) with the QuantityType / measure
  // dataType of the first matching entry.
  it('annotates quantity columns with the resolved QuantityType', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'meta-1',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcSlab],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'area', source: 'quantity', psetName: 'Qto_SlabBaseQuantities', propertyName: 'GrossArea' },
      ],
    };

    const result = executeList(def, provider);
    expect(result.columns[0].quantityType).toBe(1); // QuantityType.Area
    // The persisted definition itself is never mutated.
    expect(def.columns[0].quantityType).toBeUndefined();
  });

  it('annotates property columns with the measure dataType', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'meta-3',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'u', source: 'property', psetName: 'Pset_WallCommon', propertyName: 'ThermalTransmittance' },
      ],
    };

    const result = executeList(def, provider);
    expect(result.columns[0].dataType).toBe('IFCTHERMALTRANSMITTANCEMEASURE');
  });

  it('leaves quantityType unset when no entity has a matching quantity', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'meta-2',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'missing', source: 'quantity', psetName: 'Qto_SlabBaseQuantities', propertyName: 'GrossArea' },
      ],
    };

    const result = executeList(def, provider);
    expect(result.columns[0].quantityType).toBeUndefined();
  });

  it('extracts material, classification and storey columns', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'test-cols',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'name', source: 'attribute', propertyName: 'Name' },
        { id: 'mat', source: 'material', propertyName: 'Material' },
        { id: 'cls', source: 'classification', propertyName: 'Classification' },
        { id: 'sto', source: 'spatial', propertyName: 'Storey' },
      ],
    };

    const result = executeList(def, provider);
    // Wall-01: single material, one classification (code), Level 0.
    expect(result.rows[0].values).toEqual(['Wall-01', 'Concrete C30/37', 'Pr_20_93', 'Level 0']);
    // Wall-02: two material layers joined; no classification → null; Level 1.
    expect(result.rows[1].values).toEqual(['Wall-02', 'Brick, Rigid Insulation', null, 'Level 1']);
  });

  // #1591: federation-identity columns — the source model plus the spatial
  // container at each level (Project / Site / Building / Storey), so a list over
  // several models can be grouped and sorted by where each row comes from.
  it('extracts the model and leveled spatial columns', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'fed-cols',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall, IfcTypeEnum.IfcSlab],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'name', source: 'attribute', propertyName: 'Name' },
        { id: 'model', source: 'model', propertyName: 'Model' },
        { id: 'project', source: 'spatial', propertyName: 'Project' },
        { id: 'site', source: 'spatial', propertyName: 'Site' },
        { id: 'building', source: 'spatial', propertyName: 'Building' },
        { id: 'storey', source: 'spatial', propertyName: 'Storey' },
      ],
    };

    const result = executeList(def, provider);
    const byName = new Map(result.rows.map((r) => [r.values[0], r.values]));
    expect(byName.get('Wall-01')).toEqual(['Wall-01', 'model-a.ifc', 'Sample Project', 'Main Site', 'Building A', 'Level 0']);
    expect(byName.get('Slab-01')).toEqual(['Slab-01', 'model-a.ifc', 'Sample Project', 'Main Site', 'Building B', 'Level 0']);
  });

  // #1591 follow-up: the Container column is the element's IMMEDIATE spatial
  // container — the storey when directly contained there, a non-storey
  // container (IfcBridgePart / IfcRoadPart / IfcSpatialZone) for infra, and a
  // blank cell (null) when the element is uncontained.
  it('extracts the immediate-container spatial column, blank when uncontained', () => {
    const provider = createMockProvider();
    const result = executeList({
      id: 'container-col',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall, IfcTypeEnum.IfcSlab],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'name', source: 'attribute', propertyName: 'Name' },
        { id: 'container', source: 'spatial', propertyName: 'Container' },
      ],
    }, provider);
    const byName = new Map(result.rows.map((r) => [r.values[0], r.values[1]]));
    expect(byName.get('Wall-01')).toBe('Level 0'); // contained in its storey
    expect(byName.get('Wall-02')).toBe('Abutment East'); // non-storey container
    expect(byName.get('Slab-01')).toBeNull(); // uncontained -> blank
  });

  // A `spatial` column authored before the level existed carries an empty
  // propertyName; it must still resolve the storey name (back-compat with
  // persisted lists / the pre-#1591 Storey chip).
  it('defaults a level-less spatial column to Storey', () => {
    const provider = createMockProvider();
    const result = executeList({
      id: 'sp-default',
      name: 'T',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [], legacyConditions: [],
      columns: [{ id: 'sp', source: 'spatial', propertyName: '' }],
    }, provider);
    expect(result.rows[0].values[0]).toBe('Level 0');
  });

  // Condition filtering across every condition source. entityTypes: []
  // targets all elements the provider can enumerate (no class constraint),
  // so these rows also pin the class-less targeting semantics.
  it.each([
    { source: 'attribute', propertyName: 'Name', operator: 'contains', value: '01', expected: ['Slab-01', 'Wall-01'] },
    { source: 'attribute', propertyName: 'Class', operator: 'equals', value: 'IfcWall', expected: ['Wall-01', 'Wall-02'] },
    // Only Wall-02 has an insulation layer (multi-valued, any-match).
    { source: 'material', propertyName: 'Material', operator: 'contains', value: 'insulation', expected: ['Wall-02'] },
    // Multi-valued equals: Wall-02's material list is ['Brick', 'Rigid
    // Insulation'] — equals must match on ANY candidate ('some'), not
    // require ALL of them to equal the target ('every' would drop it).
    { source: 'material', propertyName: 'Material', operator: 'equals', value: 'Brick', expected: ['Wall-02'] },
    // Multi-valued notEquals: must exclude an entity when ANY candidate
    // equals the target ('every' semantics) — 'some' would wrongly keep
    // Wall-02 because its OTHER material ('Rigid Insulation') still
    // differs from 'Brick'.
    { source: 'material', propertyName: 'Material', operator: 'notEquals', value: 'Brick', expected: ['Slab-01', 'Wall-01'] },
    // Classification matches by code or by name.
    { source: 'classification', propertyName: 'Classification', operator: 'contains', value: 'Pr_20', expected: ['Wall-01'] },
    { source: 'classification', propertyName: 'Classification', operator: 'contains', value: 'slab', expected: ['Slab-01'] },
    // Wall-02 has no classification, so `exists` excludes it.
    { source: 'classification', propertyName: 'Classification', operator: 'exists', value: '', expected: ['Slab-01', 'Wall-01'] },
    { source: 'spatial', propertyName: 'Storey', operator: 'equals', value: 'Level 0', expected: ['Slab-01', 'Wall-01'] },
    // #1591: leveled spatial + model filters. Building B holds only the slab;
    // every element shares one site and one source model.
    { source: 'spatial', propertyName: 'Building', operator: 'equals', value: 'Building B', expected: ['Slab-01'] },
    // Immediate container: only Wall-02 sits in the non-storey container.
    { source: 'spatial', propertyName: 'Container', operator: 'equals', value: 'Abutment East', expected: ['Wall-02'] },
    { source: 'spatial', propertyName: 'Site', operator: 'equals', value: 'Main Site', expected: ['Slab-01', 'Wall-01', 'Wall-02'] },
    { source: 'model', propertyName: 'Model', operator: 'equals', value: 'model-a.ifc', expected: ['Slab-01', 'Wall-01', 'Wall-02'] },
    { source: 'model', propertyName: 'Model', operator: 'equals', value: 'other.ifc', expected: [] },
  ] as const)('filters by $source $operator "$value"', ({ source, propertyName, operator, value, expected }) => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'cond',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [],
      groups: [], legacyConditions: [{ source, propertyName, operator, value }],
      columns: [{ id: 'name', source: 'attribute', propertyName: 'Name' }],
    };

    const result = executeList(def, provider);
    expect(result.rows.map((r) => r.values[0]).sort()).toEqual([...expected]);
  });

  // Bug: `equals`/`notEquals` were case-SENSITIVE while their sibling
  // `contains` (line ~318) is case-insensitive. An IFC boolean property
  // decodes and displays as "True"/"False" (resolvePropertyValue), so a user
  // filtering on the natural lowercase "true"/"false" got no match — and
  // `notEquals` silently INCLUDED rows that differed only by letter case.
  // IsExternal: Wall-01=['IFCBOOLEAN','.T.'] -> "True", Wall-02=['IFCBOOLEAN','.F.'] -> "False",
  // Slab-01 has no Pset_WallCommon at all (null -> excluded from every operator).
  it.each([
    // equals must match across case for boolean-like values.
    { operator: 'equals', value: 'true', expected: ['Wall-01'] },
    { operator: 'equals', value: 'TRUE', expected: ['Wall-01'] },
    // Bounding control: a genuinely DIFFERENT boolean value must still NOT
    // match — proves the fix didn't loosen equals into "match everything".
    { operator: 'equals', value: 'false', expected: ['Wall-02'] },
    // notEquals must NOT report "not equal" purely on letter case (Wall-01
    // is "True", condition is 'true' -> they ARE equal -> excluded).
    { operator: 'notEquals', value: 'true', expected: ['Wall-02'] },
  ] as const)('boolean property $operator "$value" is case-insensitive', ({ operator, value, expected }) => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'cond-bool-case',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [],
      groups: [], legacyConditions: [{ source: 'property', psetName: 'Pset_WallCommon', propertyName: 'IsExternal', operator, value }],
      columns: [{ id: 'name', source: 'attribute', propertyName: 'Name' }],
    };

    const result = executeList(def, provider);
    expect(result.rows.map((r) => r.values[0]).sort()).toEqual([...expected]);
  });

  // Bounding control: GlobalId is a base64-ish IFC GUID where case IS
  // significant (two distinct GUIDs can differ only by case). `equals` must
  // stay case-sensitive here even after the boolean fix above, or a list
  // could match the WRONG entity. Mock GlobalIds are lowercase hex
  // ('0abc' for Wall-01) so an uppercase condition must NOT match.
  it.each([
    { operator: 'equals', value: '0abc', expected: ['Wall-01'] },
    { operator: 'equals', value: '0ABC', expected: [] },
    { operator: 'notEquals', value: '0ABC', expected: ['Slab-01', 'Wall-01', 'Wall-02'] },
  ] as const)('GlobalId $operator "$value" stays case-sensitive', ({ operator, value, expected }) => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'cond-globalid-case',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [],
      groups: [], legacyConditions: [{ source: 'attribute', propertyName: 'GlobalId', operator, value }],
      columns: [{ id: 'name', source: 'attribute', propertyName: 'Name' }],
    };

    const result = executeList(def, provider);
    expect(result.rows.map((r) => r.values[0]).sort()).toEqual([...expected]);
  });

  // Numeric operators (gt/lt/gte/lte/notEquals) plus the property/quantity
  // condition sources (getConditionValue's 'property'/'quantity' branches),
  // which the coverage above only exercises via columns, never via
  // conditions. Qto_WallBaseQuantities.Length: Wall-01=5.0, Wall-02=3.5,
  // Slab-01 has no Qto_WallBaseQuantities (null, so it never matches).
  it.each([
    { source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'Length', operator: 'gt', value: 4, expected: ['Wall-01'] },
    { source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'Length', operator: 'lt', value: 4, expected: ['Wall-02'] },
    { source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'Length', operator: 'gte', value: 5.0, expected: ['Wall-01'] },
    { source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'Length', operator: 'lte', value: 3.5, expected: ['Wall-02'] },
    // Boundary pin for gt/lt (strict): value exactly equal to a wall's own
    // Length must NOT match — `>`/`<` mutated to `>=`/`<=` would wrongly
    // include it. gte/lte at the same values (above) already cover the
    // inclusive side, so this isolates strictness specifically.
    { source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'Length', operator: 'gt', value: 5.0, expected: [] },
    { source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'Length', operator: 'lt', value: 3.5, expected: [] },
    // FireRating: Wall-01='REI 90', Wall-02='EI 30', Slab-01 has no
    // Pset_WallCommon at all (null actualValue is excluded, not a match).
    { source: 'property', psetName: 'Pset_WallCommon', propertyName: 'FireRating', operator: 'notEquals', value: 'EI 30', expected: ['Wall-01'] },
    // #1591: a regex qset pattern in a condition. NetVolume: Wall-01=0.28,
    // Wall-02=0.147, Slab-01=8.5 — only the slab exceeds 1.
    { source: 'quantity', psetName: '/Qto_.*BaseQuantities/', propertyName: 'NetVolume', operator: 'gt', value: 1, expected: ['Slab-01'] },
  ] as const)('filters by $source $operator against $value (psetName=$psetName)', ({ source, psetName, propertyName, operator, value, expected }) => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'cond-numeric',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [],
      groups: [], legacyConditions: [{ source, psetName, propertyName, operator, value }],
      columns: [{ id: 'name', source: 'attribute', propertyName: 'Name' }],
    };

    const result = executeList(def, provider);
    expect(result.rows.map((r) => r.values[0]).sort()).toEqual([...expected]);
  });

  // #1591: a `/regex/` qset-name pattern pulls the same quantity from whichever
  // matching set an element carries — NetVolume from Qto_WallBaseQuantities for
  // walls AND Qto_SlabBaseQuantities for the slab, in one column.
  it('resolves a quantity via a regex qset-name pattern across sets', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'regex-qty',
      name: 'T',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall, IfcTypeEnum.IfcSlab],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'name', source: 'attribute', propertyName: 'Name' },
        { id: 'vol', source: 'quantity', psetName: '/Qto_.*BaseQuantities/', propertyName: 'NetVolume' },
      ],
    };

    const result = executeList(def, provider);
    const byName = new Map(result.rows.map((r) => [r.values[0], r.values[1]]));
    expect(byName.get('Wall-01')).toBe(0.28);
    expect(byName.get('Wall-02')).toBe(0.147);
    expect(byName.get('Slab-01')).toBe(8.5);
  });

  it('returns null for missing properties', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'test-5',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcSlab],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'name', source: 'attribute', propertyName: 'Name' },
        { id: 'ext', source: 'property', psetName: 'Pset_WallCommon', propertyName: 'IsExternal' },
      ],
    };

    const result = executeList(def, provider);
    expect(result.totalCount).toBe(1);
    expect(result.rows[0].values[0]).toBe('Slab-01');
    expect(result.rows[0].values[1]).toBeNull();
  });

  it('handles multiple entity types', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'test-6',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall, IfcTypeEnum.IfcSlab],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'name', source: 'attribute', propertyName: 'Name' },
      ],
    };

    const result = executeList(def, provider);
    expect(result.totalCount).toBe(3);
  });

  it('targets an explicit per-model snapshot: drops foreign ids, honours conditions on top', () => {
    const provider = createMockProvider();
    // 1=Wall-01, 3=Slab-01 exist; 999 is foreign and silently dropped.
    const noConditions = executeList({
      id: 'snap',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [],
      groups: [], legacyConditions: [],
      columns: [{ id: 'name', source: 'attribute', propertyName: 'Name' }],
      expressIdsByModel: { default: [1, 3, 999] },
    }, provider);
    expect(noConditions.rows.map(r => r.values[0]).sort()).toEqual(['Slab-01', 'Wall-01']);

    // All three ids in the snapshot, condition keeps only walls.
    const withConditions = executeList({
      id: 'snap2',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [],
      groups: [], legacyConditions: [{ source: 'attribute', propertyName: 'Class', operator: 'equals', value: 'IfcWall' }],
      columns: [{ id: 'name', source: 'attribute', propertyName: 'Name' }],
      expressIdsByModel: { default: [1, 2, 3] },
    }, provider);
    expect(withConditions.rows.map(r => r.values[0]).sort()).toEqual(['Wall-01', 'Wall-02']);
  });

  it('uses only the snapshot for the current model (no cross-model bleed)', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'snap-multi',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [],
      groups: [], legacyConditions: [],
      columns: [{ id: 'name', source: 'attribute', propertyName: 'Name' }],
      // Same local id 1 means different elements in model a vs b — picking by
      // modelId keeps them apart.
      expressIdsByModel: { a: [1], b: [2] },
    };
    expect(executeList(def, provider, 'a').rows.map(r => r.values[0])).toEqual(['Wall-01']);
    expect(executeList(def, provider, 'b').rows.map(r => r.values[0])).toEqual(['Wall-02']);
    // A model with no snapshot entry contributes nothing.
    expect(executeList(def, provider, 'c').rows).toEqual([]);
  });

  it('class-less targeting yields nothing when the provider cannot enumerate', () => {
    const provider = createMockProvider();
    // Simulate an older provider without getAllEntityIds.
    delete (provider as { getAllEntityIds?: unknown }).getAllEntityIds;
    const result = executeList({
      id: 'noall', name: 'T', createdAt: 0, updatedAt: 0, entityTypes: [],
      groups: [], legacyConditions: [],
      columns: [{ id: 'name', source: 'attribute', propertyName: 'Name' }],
    }, provider);
    expect(result.totalCount).toBe(0);
  });

  it('sorts results when sortBy is configured', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'test-7',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'name', source: 'attribute', propertyName: 'Name' },
      ],
      sortBy: { columnId: 'name', direction: 'desc' },
    };

    const result = executeList(def, provider);
    expect(result.rows[0].values[0]).toBe('Wall-02');
    expect(result.rows[1].values[0]).toBe('Wall-01');
  });

  // Mutation: compareCellValues() special-cases null so it always sorts
  // first regardless of direction (`a === null` -> -1). Swapping the two
  // returned constants (null sorting last instead) left the whole suite
  // green, because the only existing sortBy tests compare two non-null
  // values. Wall-02 has no PredefinedType (resolves to null); pin that it
  // sorts ahead of Wall-01's 'SOLIDWALL' under an ascending sort.
  it('sorts null values first, ahead of non-null values', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'test-null-sort',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'name', source: 'attribute', propertyName: 'Name' },
        { id: 'predef', source: 'attribute', propertyName: 'PredefinedType' },
      ],
      sortBy: { columnId: 'predef', direction: 'asc' },
    };

    const result = executeList(def, provider);
    expect(result.rows[0].values[0]).toBe('Wall-02'); // null PredefinedType
    expect(result.rows[1].values[0]).toBe('Wall-01'); // 'SOLIDWALL'
  });
});

describe('grouping & summary', () => {
  it('groups rows, counts members, and sums numeric columns per group + overall', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'grp-1',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall, IfcTypeEnum.IfcSlab],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'class', source: 'attribute', propertyName: 'Class' },
        { id: 'len', source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'Length' },
      ],
      grouping: { columnId: 'class', sumColumnIds: ['len'] },
    };

    const result = executeList(def, provider);

    // Two groups, largest first: IfcWall (2), IfcSlab (1).
    expect(result.groups?.map(g => [g.label, g.count])).toEqual([
      ['IfcWall', 2],
      ['IfcSlab', 1],
    ]);
    // Wall lengths 5.0 + 3.5 = 8.5; slab has no Qto_WallBaseQuantities → 0.
    expect(result.groups?.find(g => g.label === 'IfcWall')?.sums.len).toBeCloseTo(8.5);
    expect(result.groups?.find(g => g.label === 'IfcSlab')?.sums.len).toBe(0);
    // Whole-result summary.
    expect(result.summary?.count).toBe(3);
    expect(result.summary?.sums.len).toBeCloseTo(8.5);
  });

  it('buckets empty group-by values under "(none)"', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'grp-2',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'fire', source: 'property', psetName: 'Pset_WallCommon', propertyName: 'NonExistent' },
      ],
      grouping: { columnId: 'fire', sumColumnIds: [] },
    };
    const result = executeList(def, provider);
    expect(result.groups).toEqual([{ key: groupPathKey(['(none)']), label: '(none)', count: 2, sums: {}, level: 0, path: ['(none)'] }]);
  });

  // Multi-criteria grouping + per-group Count (issue #1790).
  it('groups by several columns in order, counting instances per group at every level', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'grp-multi',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall, IfcTypeEnum.IfcSlab],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'class', source: 'attribute', propertyName: 'Class' },
        { id: 'name', source: 'attribute', propertyName: 'Name' },
        { id: 'len', source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'Length' },
      ],
      grouping: { columnId: 'class', columnIds: ['class', 'name'], sumColumnIds: ['len'] },
    };

    const result = executeList(def, provider);

    // Pre-order flat list: parent group immediately followed by its subgroups.
    expect(result.groups?.map(g => [g.level, g.label, g.count])).toEqual([
      [0, 'IfcWall', 2],
      [1, 'Wall-01', 1],
      [1, 'Wall-02', 1],
      [0, 'IfcSlab', 1],
      [1, 'Slab-01', 1],
    ]);
    // Composite keys are unique and carry the full path.
    const sub = result.groups?.find(g => g.level === 1 && g.label === 'Wall-01');
    expect(sub?.path).toEqual(['IfcWall', 'Wall-01']);
    expect(sub?.key).toBe(groupPathKey(['IfcWall', 'Wall-01']));
    // Sums subtotal at every level.
    expect(result.groups?.find(g => g.level === 0 && g.label === 'IfcWall')?.sums.len).toBeCloseTo(8.5);
    expect(sub?.sums.len).toBeCloseTo(5.0);
    // Whole-result summary is unaffected by nesting depth (no double count).
    expect(result.summary?.count).toBe(3);
    expect(result.summary?.sums.len).toBeCloseTo(8.5);
  });

  it('columnIds takes precedence over columnId; a lone columnId still works', () => {
    const provider = createMockProvider();
    const base: ListDefinition = {
      id: 'grp-compat',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'class', source: 'attribute', propertyName: 'Class' },
        { id: 'name', source: 'attribute', propertyName: 'Name' },
      ],
      grouping: { columnId: 'class', columnIds: ['name'], sumColumnIds: [] },
    };
    // columnIds wins: two name groups, not one class group.
    expect(executeList(base, provider).groups?.map(g => g.label)).toEqual(['Wall-01', 'Wall-02']);
    // Legacy single columnId (no columnIds) unchanged.
    const legacy = { ...base, grouping: { columnId: 'class', sumColumnIds: [] } };
    expect(executeList(legacy, provider).groups?.map(g => [g.label, g.count, g.level])).toEqual([['IfcWall', 2, 0]]);
  });

  it('buckets rows with an empty value at a sub-level under "(none)" and counts them', () => {
    const def: ListDefinition = {
      id: 'grp-none-sub',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'a', source: 'attribute', propertyName: 'Name' },
        { id: 'b', source: 'attribute', propertyName: 'Tag' },
      ],
      grouping: { columnId: 'a', columnIds: ['a', 'b'], sumColumnIds: [] },
    };
    const rows = [
      { entityId: 1, modelId: 'm', values: ['X', 'T1'] },
      { entityId: 2, modelId: 'm', values: ['X', null] },
      { entityId: 3, modelId: 'm', values: ['X', ''] },
    ];
    const { groups, summary } = summariseListRows(def, rows);
    expect(groups?.map(g => [g.level, g.label, g.count])).toEqual([
      [0, 'X', 3],
      [1, '(none)', 2],
      [1, 'T1', 1],
    ]);
    expect(summary?.count).toBe(3);
  });

  it('keeps a repeated child label under different parents as two distinct groups', () => {
    const def: ListDefinition = {
      id: 'grp-shared-child',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'a', source: 'attribute', propertyName: 'Class' },
        { id: 'b', source: 'attribute', propertyName: 'Name' },
      ],
      grouping: { columnId: 'a', columnIds: ['a', 'b'], sumColumnIds: [] },
    };
    const { groups } = summariseListRows(def, [
      { entityId: 10, modelId: 'm', values: ['IfcWall', 'Shared'] },
      { entityId: 11, modelId: 'm', values: ['IfcSlab', 'Shared'] },
    ]);
    const children = groups?.filter(g => g.level === 1) ?? [];
    expect(new Set(children.map(g => g.key))).toEqual(new Set([
      groupPathKey(['IfcWall', 'Shared']),
      groupPathKey(['IfcSlab', 'Shared']),
    ]));
    expect(children.map(g => g.path)).toEqual(expect.arrayContaining([
      ['IfcWall', 'Shared'],
      ['IfcSlab', 'Shared'],
    ]));
  });

  it('composite keys stay collision-free when a label contains separator-like characters', () => {
    const def: ListDefinition = {
      id: 'grp-key-collision',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'a', source: 'attribute', propertyName: 'Class' },
        { id: 'b', source: 'attribute', propertyName: 'Name' },
      ],
      grouping: { columnId: 'a', columnIds: ['a', 'b'], sumColumnIds: [] },
    };
    // Labels crafted so a naive join would collide: "A|B"+"C" vs "A"+"B|C".
    const { groups } = summariseListRows(def, [
      { entityId: 1, modelId: 'm', values: ['A|B', 'C'] },
      { entityId: 2, modelId: 'm', values: ['A', 'B|C'] },
    ]);
    const keys = (groups ?? []).map(g => g.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('returns empty groups and a zero-count summary for an empty row set', () => {
    const def: ListDefinition = {
      id: 'grp-empty',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'a', source: 'attribute', propertyName: 'Name' },
        { id: 'n', source: 'quantity', propertyName: 'Length' },
      ],
      grouping: { columnId: 'a', columnIds: ['a'], sumColumnIds: ['n'] },
    };
    const { groups, summary } = summariseListRows(def, []);
    expect(groups).toEqual([]);
    expect(summary).toEqual({ count: 0, sums: { n: 0 } });
  });

  it('a group column id that matches no column still yields a single "(none)" level', () => {
    const def: ListDefinition = {
      id: 'grp-missing-col',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [],
      groups: [], legacyConditions: [],
      columns: [{ id: 'a', source: 'attribute', propertyName: 'Name' }],
      grouping: { columnId: 'gone', columnIds: ['gone'], sumColumnIds: [] },
    };
    const { groups } = summariseListRows(def, [
      { entityId: 1, modelId: 'm', values: ['X'] },
      { entityId: 2, modelId: 'm', values: ['Y'] },
    ]);
    expect(groups?.map(g => [g.label, g.count])).toEqual([['(none)', 2]]);
  });

  it('omits groups/summary when grouping is not configured', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'grp-3',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [], legacyConditions: [],
      columns: [{ id: 'name', source: 'attribute', propertyName: 'Name' }],
    };
    const result = executeList(def, provider);
    expect(result.groups).toBeUndefined();
    expect(result.summary).toBeUndefined();
  });
});

// Schedule/pivot presentation (issue #1790 round 2): one row per group-value
// tuple (leaf group), Count + sums as first-class fields — the projection
// that feeds the viewer's Bonsai-style "Building | Storey | Type | Count"
// table and its CSV export.
describe('toScheduleRows', () => {
  it('single-criterion grouping: every group IS a leaf, one schedule row each', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'sched-1',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall, IfcTypeEnum.IfcSlab],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'class', source: 'attribute', propertyName: 'Class' },
        { id: 'len', source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'Length' },
      ],
      grouping: { columnId: 'class', sumColumnIds: ['len'] },
    };
    const result = executeList(def, provider);
    const rows = toScheduleRows(result.groups, 1);
    expect(rows).toEqual([
      { key: groupPathKey(['IfcWall']), path: ['IfcWall'], count: 2, sums: { len: expect.closeTo(8.5) } },
      { key: groupPathKey(['IfcSlab']), path: ['IfcSlab'], count: 1, sums: { len: 0 } },
    ]);
  });

  it('multi-criteria grouping: only LEAF (deepest-level) tuples become rows, contiguous per parent', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'sched-multi',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall, IfcTypeEnum.IfcSlab],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'class', source: 'attribute', propertyName: 'Class' },
        { id: 'name', source: 'attribute', propertyName: 'Name' },
        { id: 'len', source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'Length' },
      ],
      grouping: { columnId: 'class', columnIds: ['class', 'name'], sumColumnIds: ['len'] },
    };
    const result = executeList(def, provider);
    const rows = toScheduleRows(result.groups, 2);

    // Parent-level ('IfcWall'/'IfcSlab' alone) groups are dropped — only the
    // 2-level tuples remain, and they stay grouped by their parent (Wall rows
    // before the Slab row) even though the tree itself is never rendered.
    expect(rows.map(r => r.path)).toEqual([
      ['IfcWall', 'Wall-01'],
      ['IfcWall', 'Wall-02'],
      ['IfcSlab', 'Slab-01'],
    ]);
    expect(rows.every(r => r.count === 1)).toBe(true);
    expect(rows.find(r => r.path[1] === 'Wall-01')?.sums.len).toBeCloseTo(5.0);
    // Every row's key matches the collision-free path encoding, and all keys
    // in the schedule are unique (tuple-key stability).
    for (const r of rows) expect(r.key).toBe(groupPathKey(r.path));
    expect(new Set(rows.map(r => r.key)).size).toBe(rows.length);
  });

  it('returns [] when there is no grouping (levelCount 0) even if groups happen to be present', () => {
    expect(toScheduleRows([{ key: 'x', label: 'x', count: 1, sums: {}, level: 0, path: ['x'] }], 0)).toEqual([]);
  });

  it('returns [] for an empty/absent group list', () => {
    expect(toScheduleRows(undefined, 2)).toEqual([]);
    expect(toScheduleRows([], 1)).toEqual([]);
  });

  it('a group with no path falls back to a single-entry path built from its label (defensive for older callers)', () => {
    const rows = toScheduleRows([{ key: 'k', label: 'Solo', count: 4, sums: {}, level: 0 }], 1);
    expect(rows).toEqual([{ key: 'k', path: ['Solo'], count: 4, sums: {} }]);
  });

  it('a hand-built group with `level` omitted derives it from `path.length - 1`, not `path.length`', () => {
    // `level` is optional on the public ListGroup type; `summariseListRows`
    // always fills it, but a caller assembling groups by hand (the
    // documented "hand-built multi-level set" case) may only supply `path`.
    // For a 3-level tuple ['A','B','C'], the leaf level is 2 (path.length -
    // 1), matching `levelCount=3`'s `leafLevel = levelCount - 1 = 2`. Using
    // `path.length` (3) instead would never equal `leafLevel`, so every
    // hand-built leaf group would be filtered out and the schedule would
    // come back empty.
    const rows = toScheduleRows(
      [{ key: groupPathKey(['A', 'B', 'C']), label: 'C', count: 2, sums: {}, path: ['A', 'B', 'C'] }],
      3,
    );
    expect(rows).toEqual([{ key: groupPathKey(['A', 'B', 'C']), path: ['A', 'B', 'C'], count: 2, sums: {} }]);
  });
});

describe('listResultToCSV', () => {
  it('produces valid CSV output', () => {
    const provider = createMockProvider();
    const def: ListDefinition = {
      id: 'csv-test',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [], legacyConditions: [],
      columns: [
        { id: 'name', source: 'attribute', propertyName: 'Name' },
        { id: 'fire', source: 'property', psetName: 'Pset_WallCommon', propertyName: 'FireRating', label: 'Fire Rating' },
      ],
    };

    const result = executeList(def, provider);
    const csv = listResultToCSV(result);
    const lines = csv.split('\r\n');

    expect(lines[0]).toBe('Name,Fire Rating');
    expect(lines.length).toBe(3); // header + 2 rows
  });

  it('escapes values with commas and quotes', () => {
    const csv = listResultToCSV({
      columns: [{ id: 'a', source: 'attribute', propertyName: 'Name' }],
      rows: [{ entityId: 1, modelId: 'default', values: ['Hello, "World"'] }],
      totalCount: 1,
      executionTime: 0,
    });

    expect(csv).toContain('"Hello, ""World"""');
  });

  // CWE-1236 formula-injection guard: a cell that starts with a spreadsheet
  // formula trigger char gets a leading apostrophe so Excel/Sheets render it
  // as text instead of evaluating it as a formula when the CSV is opened.
  // Genuine numeric cells (including a leading `-`/`+` sign) are EXEMPT so
  // `-0.35` / `+1` stay summable in Excel; only non-numeric trigger cells quote.
  it.each([
    ['=SUM(A1:A10)', "'=SUM(A1:A10)"],
    ['-2+3', "'-2+3"], // starts numeric but is a formula, not a plain number
    ['-cmd', "'-cmd"],
    ['@x', "'@x"],
    // Plain signed numbers are NOT quoted — they carry no formula payload.
    // "Genuine numeric" = optionally signed decimal literal with optional
    // exponent. Hex (0x10), Infinity and NaN are NOT exempt numerics, but the
    // last three never start with a trigger char so the guard ignores them
    // anyway; '-Infinity' DOES start with '-' and is quoted (Excel would not
    // sum it either, so nothing summable is lost).
    ['-0.35', '-0.35'],
    ['+1', '+1'],
    ['+41', '+41'],
    ['+1234567890', '+1234567890'],
    ['-0', '-0'],
    ['-1e5', '-1e5'],
    ['+1.5E-7', '+1.5E-7'],
    ['-.5', '-.5'],
    // Non-numeric trigger-prefixed cells still quote.
    ['=1+1', "'=1+1"],
    ['-cmd|foo', "'-cmd|foo"],
    ['\t=cmd', "'\t=cmd"],
    ['-Infinity', "'-Infinity"],
    ['-1.', '-1.'], // trailing-dot literal is a plain number
    ['- 1', "'- 1"], // interior whitespace disqualifies the exemption
    ['+1e', "'+1e"], // dangling exponent is not a number
    // No leading trigger char: guard does not touch these at all.
    ['0x10', '0x10'],
    ['1e5', '1e5'],
    ['Infinity', 'Infinity'],
    ['NaN', 'NaN'],
    // Contains a delimiter comma too, so the apostrophe-prefixed value is
    // also quote-wrapped by the general CSV-escaping rule below it.
    ['@SUM(1,2)', '"\'@SUM(1,2)"'],
    ['Normal value', 'Normal value'],
  ])('escapes %j as %j', (input, escaped) => {
    const csv = listResultToCSV({
      columns: [{ id: 'a', source: 'attribute', propertyName: 'Name' }],
      rows: [{ entityId: 1, modelId: 'default', values: [input] }],
      totalCount: 1,
      executionTime: 0,
    });

    const dataLine = csv.split('\r\n')[1];
    expect(dataLine).toBe(escaped);
  });
});

describe('discoverColumns', () => {
  it('discovers attributes, properties and quantities', () => {
    const provider = createMockProvider();
    const result = discoverColumns(provider, [IfcTypeEnum.IfcWall]);

    expect(result.attributes).toContain('Name');
    expect(result.attributes).toContain('GlobalId');

    expect(result.properties.has('Pset_WallCommon')).toBe(true);
    expect(result.properties.get('Pset_WallCommon')).toContain('IsExternal');
    expect(result.properties.get('Pset_WallCommon')).toContain('FireRating');

    expect(result.quantities.has('Qto_WallBaseQuantities')).toBe(true);
    expect(result.quantities.get('Qto_WallBaseQuantities')).toContain('Length');
  });

  it('returns property/quantity names sorted alphabetically, not in discovery order', () => {
    // Discovery-order for Pset_WallCommon (entity 1's properties, in
    // fixture order) is IsExternal, FireRating, LoadBearing,
    // ThermalTransmittance — alphabetically it's FireRating, IsExternal,
    // LoadBearing, ThermalTransmittance. An order-blind `toContain`
    // assertion can't tell these apart; `toEqual` pins the exact order.
    const provider = createMockProvider();
    const result = discoverColumns(provider, [IfcTypeEnum.IfcWall]);

    expect(result.properties.get('Pset_WallCommon')).toEqual([
      'FireRating',
      'IsExternal',
      'LoadBearing',
      'ThermalTransmittance',
    ]);
  });

  it('aggregates discovery across multiple providers and multiple types', () => {
    const p1 = createMockProvider();
    const p2 = createMockProvider();
    const result = discoverColumns([p1, p2], [IfcTypeEnum.IfcWall, IfcTypeEnum.IfcSlab]);

    expect(result.properties.has('Pset_WallCommon')).toBe(true);
    expect(result.quantities.has('Qto_WallBaseQuantities')).toBe(true);
    expect(result.quantities.has('Qto_SlabBaseQuantities')).toBe(true);
  });

  // Mutation: discovery.ts sorts property/quantity names before returning
  // them ("for stable UI"), but every prior assertion here used toContain(),
  // which is order-insensitive. Dropping the .sort() call in discoverColumns
  // left the whole suite green. Pin the exact alphabetical order using
  // fixture data whose insertion order differs from sorted order (entity 1's
  // Pset_WallCommon is inserted IsExternal/FireRating/LoadBearing/..., and
  // its Qto_WallBaseQuantities is inserted Length/Height/Width/NetVolume).
  it('sorts property and quantity names alphabetically, independent of insertion order', () => {
    const provider = createMockProvider();
    const result = discoverColumns(provider, [IfcTypeEnum.IfcWall]);

    expect(result.properties.get('Pset_WallCommon')).toEqual([
      'FireRating',
      'IsExternal',
      'LoadBearing',
      'ThermalTransmittance',
    ]);

    expect(result.quantities.get('Qto_WallBaseQuantities')).toEqual(['Height', 'Length', 'NetVolume', 'Width']);
  });
});

describe('LIST_PRESETS', () => {
  it('every preset is well-formed and executes without throwing', () => {
    const provider = createMockProvider();
    expect(LIST_PRESETS.length).toBeGreaterThan(0);
    for (const preset of LIST_PRESETS) {
      expect(preset.id).toBeTruthy();
      expect(preset.name).toBeTruthy();
      expect(preset.entityTypes.length).toBeGreaterThan(0);
      expect(preset.columns.length).toBeGreaterThan(0);
      // Presets are full ListDefinitions — they must run against any provider.
      const result = executeList(preset, provider);
      expect(result.columns.length).toBe(preset.columns.length);
    }
  });
});

describe('material layer schedules', () => {
  const definition: ListDefinition = {
    id: 'layers', name: 'Layers', createdAt: 0, updatedAt: 0, groups: [],
    entityTypes: [IfcTypeEnum.IfcWall], materialLayers: true,
    columns: [
      { id: 'guid', source: 'attribute', propertyName: 'GlobalId' },
      { id: 'mat', source: 'material', propertyName: 'Material' },
      { id: 'i', source: 'material', propertyName: 'LayerIndex' },
      { id: 't', source: 'material', propertyName: 'LayerThickness' },
      { id: 'area', source: 'quantity', psetName: 'Qto_WallBaseQuantities', propertyName: 'NetSideArea' },
    ],
    grouping: { columnId: 'mat', sumColumnIds: ['t', 'area'] },
  };

  it('preserves repeated materials, distinct sets, zero vs missing and the parent identity', () => {
    const provider = createMockProvider();
    provider.getMaterialLayerSets = id => id === 1 ? [
      { layers: [{ materialName: 'A', thickness: 0 }, { materialName: 'A' }] },
      { layers: [{ materialName: 'A', thickness: 0.2 }] },
    ] : [];
    const result = executeList(definition, provider, 'model');
    expect(result.rows.map(r => [r.modelId, r.entityId, r.layer, ...r.values])).toEqual([
      ['model', 1, { set: 1, index: 1 }, '0abc', 'A', 1, 0, null],
      ['model', 1, { set: 1, index: 2 }, '0abc', 'A', 2, null, null],
      ['model', 1, { set: 2, index: 1 }, '0abc', 'A', 1, 0.2, null],
    ]);
    expect(result.groups?.[0]).toMatchObject({ label: 'A', count: 3, sums: { t: 0.2 } });
    expect(executeList({ ...definition, materialLayers: false }, provider).rows).toHaveLength(2);
  });

  it('reports an unreadable layer set even when no readable layer survives', () => {
    const provider = createMockProvider();
    provider.getMaterialLayerSets = () => [{ unresolved: true, layers: [] }];
    expect(executeList(definition, provider)).toMatchObject({ incompleteMaterials: true, rows: [], totalCount: 0 });
    provider.getMaterialLayerSets = () => [];
    expect(executeList(definition, provider).incompleteMaterials).toBeUndefined();
  });

  it('refuses unsupported providers and excessive expansion instead of reporting a partial total', () => {
    const provider = createMockProvider();
    expect(() => executeList(definition, provider)).toThrow(/cannot read material layers/);
    provider.getMaterialLayerSets = () => [{ layers: new Array(1_000_001) }];
    expect(() => executeList(definition, provider)).toThrow(/too large/);
  });
});
