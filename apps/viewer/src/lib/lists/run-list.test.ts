/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * `runListFederated` (#5142) is the federation run `ListPanel` used to do
 * inline; a document table block now runs a list through the same function.
 * These pin the three things a caller relies on: rows of every model in
 * scope come back merged, the execution-time unit annotation survives the
 * merge (the #1573 P0 that `mergeResultColumns` exists for), and a scope
 * that selects nothing throws instead of returning an empty result.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { executeList, migrateLegacyListConditions, migrateLegacyListDefinition, type ConditionOperator, type ListDataProvider, type ListDefinition, type PropertyCondition } from '@ifc-lite/lists';
import { IfcTypeEnum, QuantityType, type QuantitySet } from '@ifc-lite/data';
import { IfcParser, extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { Rule, type ModelTag } from '@ifc-lite/rules';
import { IFC, IDS, listCases } from '../lens/__fixtures__/legacy-operator.js';
import { createListDataProvider } from './adapter.js';
import { runListFederated, type ModelProviderPair } from './run-list.js';

/** One IfcWall per model, named after the model, with a NetVolume quantity. */
function pair(modelId: string, qsets: QuantitySet[] = []): ModelProviderPair {
  const provider: ListDataProvider = {
    getEntitiesByType: (t) => (t === IfcTypeEnum.IfcWall ? [1] : []),
    getEntityName: () => `Wall of ${modelId}`,
    getEntityGlobalId: (id) => `${modelId}-${id}`,
    getEntityDescription: () => '',
    getEntityObjectType: () => '',
    getEntityTag: () => '',
    getEntityTypeName: () => 'IfcWall',
    getPropertySets: () => [],
    getQuantitySets: () => qsets,
    getStoreyName: () => (modelId === 'a' ? 'Level 1' : 'Level 2'),
  };
  // The runner never reads the store; it only travels with the pair.
  return { modelId, provider, store: {} as IfcDataStore };
}

const definition = (extra: Partial<ListDefinition> = {}): ListDefinition => ({
  id: 'l1',
  name: 'Walls',
  createdAt: 0,
  updatedAt: 0,
  entityTypes: [IfcTypeEnum.IfcWall],
  groups: [],
  columns: [
    { id: 'name', source: 'attribute', propertyName: 'Name' },
    { id: 'vol', source: 'quantity', psetName: 'Qto', propertyName: 'NetVolume' },
    { id: 'storey', source: 'spatial', propertyName: 'Storey' },
  ],
  ...extra,
});

async function parsedPairs(): Promise<ModelProviderPair[]> {
  const bytes = new TextEncoder().encode(IFC);
  const store = await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const edited = new MutablePropertyView(store.properties, 'm2');
  edited.setOnDemandExtractor((id) => extractPropertiesOnDemand(store, id));
  edited.setProperty(10, 'Pset_Test', 'Text', 'Blue');
  return [
    { modelId: 'm1', store, provider: createListDataProvider(store, 'Model 1') },
    { modelId: 'm2', store, provider: createListDataProvider(store, 'Model 2', undefined, edited), mutationView: edited },
  ];
}

describe('#5894 Rules-backed Lists over parsed IFC', () => {
  const state = {
    models: new Map([['m1', {}], ['m2', {}]]),
    modelTags: new Map<string, ModelTag>(),
    modelTagAssignments: new Map<string, ReadonlySet<string>>(),
  };
  const property: PropertyCondition = {
    source: 'property', psetName: 'Pset_Test', propertyName: 'Text', operator: 'equals', value: 'Blue',
  };
  const name: PropertyCondition = { source: 'attribute', propertyName: 'Name', operator: 'contains', value: 'wall' };

  it('keeps authored zone and exact Building filters scoped to the owning model at 1 and N (#5894, #6190)', async () => {
    const zone: PropertyCondition = { source: 'zone', psetName: 'sections', propertyName: 'Zone', operator: 'equals', value: 'Section A' };
    const building: PropertyCondition = { source: 'spatial', propertyName: 'Building', operator: 'contains', value: 'East' };
    const pairs = (await parsedPairs()).map((pair) => ({
      ...pair,
      provider: {
        ...pair.provider,
        getZoneAssignment: (id: number, setId: string) => setId === 'sections'
          ? { zoneName: id === (pair.modelId === 'm1' ? 20 : 10) ? 'Section A' : 'Section B', straddles: false, touchedZoneNames: [] }
          : null,
        getBuildingName: (id: number) => id === (pair.modelId === 'm1' ? 20 : 10) ? 'East Wing' : 'West Wing',
      },
    }));
    const def = definition({
      entityTypes: [IfcTypeEnum.IfcWall],
      groups: [{ rules: [Rule.listCondition(zone), Rule.listCondition(building)], combinator: 'AND' }],
      columns: [{ id: 'name', source: 'attribute', propertyName: 'Name' }],
    });
    for (const selected of [pairs.slice(0, 1), pairs]) {
      const result = await runListFederated(def, selected, state);
      const expected = selected.map(({ modelId }) => [modelId, modelId === 'm1' ? 20 : 10]);
      assert.deepEqual(result.rows.map(({ modelId, entityId }) => [modelId, entityId]), expected);
    }
  });

  it('preserves saved v1 rows and order in one and two models, including a live property edit', async () => {
    const pairs = await parsedPairs();
    const conditions = [property, name];
    const migrated = migrateLegacyListConditions(conditions);
    const def = definition({
      entityTypes: [IfcTypeEnum.IfcWall], ...migrated,
      columns: [
        { id: 'name', source: 'attribute', propertyName: 'Name' },
        { id: 'text', source: 'property', psetName: 'Pset_Test', propertyName: 'Text' },
      ],
    });
    for (const selected of [pairs.slice(0, 1), pairs]) {
      const old = selected.flatMap(({ modelId, provider }) => executeList({ ...def, groups: [], legacyConditions: conditions }, provider, modelId).rows);
      const result = await runListFederated(def, selected, state, {
        evaluatorModels: selected.map(({ modelId, store, mutationView }) => ({ id: modelId, store, mutationView })),
      });
      assert.deepEqual(result.rows, old, 'Rules groups, the migrated Name predicate, and live edit retain each model’s rows');
      assert.equal(result.rows[0]?.modelId, 'm1');
      assert.equal(result.rows[0]?.entityId, 20);
      if (selected.length === 2) {
        assert.ok(result.rows.some(({ modelId, entityId }) => modelId === 'm2' && entityId === 10),
          'the edited property also matches in the second model');
        assert.ok(result.rows.some(({ modelId, entityId }) => modelId === 'm2' && entityId === 20),
          'an untouched base property remains visible beside the live edit');
      }
    }
  });

  it('keeps all eight migrated v1 operator results through the actual federated runner', async () => {
    const [model] = await parsedPairs();
    for (const [operator, [field, value]] of Object.entries(listCases) as [ConditionOperator, [string, string]][]) {
      const conditions: PropertyCondition[] = [{
        source: 'property', psetName: 'Pset_Test', propertyName: field, operator, value,
      }];
      const def = definition({ expressIdsByModel: { m1: IDS }, ...migrateLegacyListConditions(conditions) });
      const old = executeList({ ...def, groups: [], legacyConditions: conditions }, model.provider, model.modelId).rows.map(({ entityId }) => entityId);
      const result = await runListFederated(def, [model], state);
      assert.deepEqual(result.rows.map(({ entityId }) => entityId), old, operator);
    }
  });

  it('applies model tags and snapshot IDs without cross-model Express ID mixing', async () => {
    const pairs = await parsedPairs();
    const tagged = {
      ...state,
      modelTags: new Map<string, ModelTag>([['architecture', { id: 'architecture', name: 'Architecture' }]]),
      modelTagAssignments: new Map<string, ReadonlySet<string>>([['m2', new Set(['architecture'])]]),
    };
    const def = definition({
      entityTypes: [IfcTypeEnum.IfcWall],
      expressIdsByModel: { m1: [10], m2: [20] },
      groups: [{ combinator: 'AND', rules: [Rule.modelTag('hasAny', ['architecture'])] }],
    });
    const result = await runListFederated(def, pairs, tagged, {
      evaluatorModels: pairs.map(({ modelId, store, mutationView }) => ({ id: modelId, store, mutationView })),
    });
    assert.deepEqual(result.rows.map(({ modelId, entityId }) => [modelId, entityId]), [['m2', 20]]);
  });

  it('uses edited Rules groups instead of stale readable v1 conditions', async () => {
    const [model] = await parsedPairs();
    const def = definition({
      groups: [{ combinator: 'AND', rules: [Rule.property('Pset_Test', 'Text', 'eq', 'Red')] }],
    });
    const result = await runListFederated(def, [model], state);
    assert.deepEqual(result.rows.map(({ entityId }) => entityId), [10, 30]);
    for (const groups of [[], [{ combinator: 'AND' as const, rules: [] }]]) {
      const cleared = await runListFederated({ ...def, groups }, [model], state);
      assert.deepEqual(cleared.rows.map(({ entityId }) => entityId), [10, 20, 30, 40],
        'clearing Rules filters cannot reapply stale readable v1 conditions');
    }
  });

  it('keeps a migrated Lists predicate ANDed with existing Rules groups (#6190)', async () => {
    const [model] = await parsedPairs();
    const def = migrateLegacyListDefinition({ ...definition(),
      groups: [{ combinator: 'AND', rules: [Rule.property('Pset_Test', 'Text', 'eq', 'Blue')] }],
      conditions: [{ source: 'attribute', propertyName: 'Name', operator: 'contains', value: 'Missing' }],
    });
    const result = await runListFederated(def, [model], state);
    assert.deepEqual(result.rows, [], 'the Name predicate still excludes the Blue wall');
    const without = await runListFederated({ ...def, groups: [{ combinator: 'AND', rules: [Rule.property('Pset_Test', 'Text', 'eq', 'Blue')] }] }, [model], state);
    assert.equal(without.rows.length, 1, 'positive control: the Blue wall exists');
  });

  it('narrows existing OR groups with mixed saved v1 conditions in one and two parsed IFC models (#5894, #6190)', async () => {
    const pairs = await parsedPairs();
    const original = [
      { combinator: 'AND' as const, rules: [Rule.property('Pset_Test', 'Text', 'eq', 'Red')] },
      { combinator: 'AND' as const, rules: [Rule.property('Pset_Test', 'Text', 'eq', 'Blue')] },
    ];
    const mixed = migrateLegacyListDefinition({ ...definition(), groups: original, conditions: [property] });
    assert.equal(mixed.unreadableConditions, undefined, 'every saved condition converts');
    for (const selected of [pairs.slice(0, 1), pairs]) {
      const expected = selected.flatMap(({ modelId, provider }) => executeList({
        ...mixed, groups: [], unreadableConditions: [], legacyConditions: [property],
      }, provider, modelId).rows.map(({ entityId }) => [modelId, entityId]));
      const result = await runListFederated(mixed, selected, state, {
        evaluatorModels: selected.map(({ modelId, store, mutationView }) => ({ id: modelId, store, mutationView })),
      });
      const unconstrained = await runListFederated({ ...mixed, groups: original }, selected, state);
      assert.ok(unconstrained.rows.length > result.rows.length, 'the saved v1 row narrows the OR union');
      assert.deepEqual(result.rows.map(({ modelId, entityId }) => [modelId, entityId]), expected);
    }
  });

  it('runs a mixed saved numeric geometry predicate through the Lists engine in one and two parsed IFC models (#5894, #6190)', async () => {
    const pairs = (await parsedPairs()).map((pair) => ({
      ...pair,
      provider: { ...pair.provider, getWorldPosition: (id: number) => ({ x: id / 10, y: 0, z: 0 }) },
    }));
    const mixed = migrateLegacyListDefinition({ ...definition(),
      groups: [
        { combinator: 'AND', rules: [Rule.property('Pset_Test', 'Text', 'eq', 'Red')] },
        { combinator: 'AND', rules: [Rule.property('Pset_Test', 'Text', 'eq', 'Blue')] },
      ],
      conditions: [{ source: 'geometry', propertyName: 'X', operator: 'gt', value: 1.5 }],
    });
    assert.ok(mixed.groups.every((group) => group.rules.some((rule) => rule.kind === 'listCondition' && rule.source === 'geometry')));
    for (const selected of [pairs.slice(0, 1), pairs]) {
      const result = await runListFederated(mixed, selected, state);
      assert.deepEqual(result.rows.map(({ modelId, entityId }) => [modelId, entityId]),
        selected.flatMap(({ modelId }) => [[modelId, 20], [modelId, 30]]));
    }
  });

  it('reports a malformed saved condition for removal instead of evaluating it (#5894)', async () => {
    const [model] = await parsedPairs();
    const migrated = migrateLegacyListConditions([null]);
    const def = definition({ unreadableConditions: migrated.unreadableConditions });
    await assert.rejects(() => runListFederated(def, [model], state),
      /malformed condition.*Remove it in the list editor/);
  });
});

const noTags = { modelTags: new Map<string, ModelTag>(), modelTagAssignments: new Map<string, ReadonlySet<string>>() };

describe('runListFederated (#5142)', () => {
  it('rejects null and invalid-value saved List rows with a removable-filter message (#5894)', async () => {
    const state = { models: new Map([['a', {}]]), ...noTags };
    const malformed = [
      null,
      { condition: { source: 'property', psetName: 'Pset_Test', propertyName: 'Code', operator: 'equals', value: { raw: 1 } }, reason: 'invalid-value' },
      { condition: { source: 'property', psetName: 'Pset_Test', propertyName: 'Code', operator: 'equals', value: { raw: 1 } }, reason: 'unsupported-source' },
      { condition: { source: 'property', psetName: 'Pset_Test', propertyName: 'Code', operator: 'equals', value: 'A' }, reason: 'future-reason' },
    ];
    for (const row of malformed) {
      const def = definition({ groups: [{ rules: [], combinator: 'AND' }],
        unreadableConditions: [row] as ListDefinition['unreadableConditions'] });
      await assert.rejects(() => runListFederated(def, [pair('a')], state), /malformed condition.*Remove it in the list editor/);
    }
  });

  it('merges the rows of every model in scope and sums execution time', async () => {
    const pairs = [pair('a'), pair('b')];
    const result = await runListFederated(definition(), pairs, { models: new Map([['a', {}], ['b', {}]]), ...noTags });
    assert.deepEqual(result.rows.map((r) => [r.modelId, r.values[0]]), [['a', 'Wall of a'], ['b', 'Wall of b']]);
    assert.equal(result.totalCount, 2);
    assert.ok(Number.isFinite(result.executionTime) && result.executionTime >= 0);
  });

  it('carries the unit annotation executeList resolved onto the result columns (#1573)', async () => {
    const qto: QuantitySet[] = [{ name: 'Qto', quantities: [{ name: 'NetVolume', value: 2.5, type: QuantityType.Volume }] }];
    // Only the second model carries the quantity — first-defined-wins across parts.
    const def = definition();
    const result = await runListFederated(def, [pair('a'), pair('b', qto)], { models: new Map([['a', {}], ['b', {}]]), ...noTags });
    assert.equal(result.columns[1].quantityType, QuantityType.Volume);
    assert.equal(def.columns[1].quantityType, undefined, 'the authoring definition is never annotated');
  });

  it('derives groups and the summary over the merged rows, across models', async () => {
    const def = definition({ grouping: { columnId: 'storey', columnIds: ['storey'], sumColumnIds: [] } });
    const result = await runListFederated(def, [pair('a'), pair('b')], { models: new Map([['a', {}], ['b', {}]]), ...noTags });
    assert.deepEqual(result.groups?.map((g) => [g.label, g.count]), [['Level 1', 1], ['Level 2', 1]]);
    assert.equal(result.summary?.count, 2);
  });

  it('throws the scope reason instead of returning an empty result when no model is in scope', async () => {
    const tags = new Map<string, ModelTag>([['t-mep', { id: 't-mep', name: 'MEP' }]]);
    const def = definition({ modelTagScope: { op: 'hasAny', tagIds: ['t-mep'] } });
    await assert.rejects(
      () => runListFederated(def, [pair('a')], { models: new Map([['a', {}]]), modelTags: tags, modelTagAssignments: new Map() }),
      /No loaded model matches this list's model tag scope/,
    );
  });
});

it('resolves layers once per occurrence, prefers overrides, and keeps equal express ids in two models separate', async () => {
  const source = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'Demo',$,$,$,$,$,#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#10=IFCWALL('0Wall000000000000000010',$,'Wall A',$,$,$,$,$,$);
#20=IFCWALL('0Wall000000000000000020',$,'Wall B',$,$,$,$,$,$);
#30=IFCWALLTYPE('0Type000000000000000030',$,'Type',$,$,$,$,$,$,.STANDARD.);
#31=IFCRELDEFINESBYTYPE('0Type000000000000000031',$,$,$,(#10,#20),#30);
#40=IFCMATERIAL('Board',$,$);
#41=IFCMATERIALLAYER(#40,25.,$,'Face',$,$,$);
#42=IFCMATERIALLAYER(#40,0.,$,'Film',$,$,$);
#43=IFCMATERIALLAYERSET((#41,#42),'Stack',$);
#44=IFCMATERIALLAYERSET((#41),'Single',$);
#45=IFCMATERIALLAYERSETUSAGE(#44,.AXIS2.,.POSITIVE.,0.,$);
#46=IFCRELASSOCIATESMATERIAL('0Mat000000000000000046',$,$,$,(#30),#43);
#47=IFCRELASSOCIATESMATERIAL('0Mat000000000000000047',$,$,$,(#20),#45);
ENDSEC;
END-ISO-10303-21;`;
  const pairs = await Promise.all(['a', 'b'].map(async modelId => {
    const file = modelId === 'a' ? source : source.replace("'Board'", "'Stone'").replace('#40,25.', '#40,50.');
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(file).buffer);
    return { modelId, store, provider: createListDataProvider(store, modelId) };
  }));
  const result = await runListFederated(definition({
    materialLayers: true,
    columns: ['Material', 'LayerIndex', 'LayerName', 'LayerThickness'].map(propertyName => ({
      id: propertyName, source: 'material', propertyName,
    })),
  }), pairs, { models: new Map(pairs.map(p => [p.modelId, {}])), modelTags: new Map(), modelTagAssignments: new Map() });
  assert.deepEqual(result.rows.map(r => [r.modelId, r.entityId, ...r.values]), [
    ['a', 10, 'Board', 1, 'Face', 0.025],
    ['a', 10, 'Board', 2, 'Film', 0],
    ['a', 20, 'Board', 1, 'Face', 0.025],
    ['b', 10, 'Stone', 1, 'Face', 0.05],
    ['b', 10, 'Stone', 2, 'Film', 0],
    ['b', 20, 'Stone', 1, 'Face', 0.05],
  ]);
});

it('separates list members, direct material, fractions and both profile positions without fabricating thickness', async () => {
  const source = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'Demo',$,$,$,$,$,$);
#10=IFCWALL('0Wall000000000000000010',$,'Panel',$,$,$,$,$,$);
#20=IFCMATERIAL('Steel',$,'Metal');
#21=IFCMATERIAL('Board',$,$);
#22=IFCMATERIALLIST((#20,#21,#20));
#23=IFCMATERIALCONSTITUENT('Facing',$,#21,0.25,$);
#24=IFCMATERIALCONSTITUENTSET('Panel',$,(#23));
#25=IFCRECTANGLEPROFILEDEF(.AREA.,'R100',$,0.1,0.2);
#26=IFCMATERIALPROFILE('Web',$,#20,#25,$,'Core');
#27=IFCMATERIALPROFILESET('Begin',$,(#26),$);
#28=IFCMATERIALPROFILESET('Finish',$,(#26),$);
#29=IFCMATERIALPROFILESETUSAGETAPERING(#27,5,$,#28,5);
#30=IFCMATERIALLAYER($,0.005,.F.,'Air gap',$,$,$);
#31=IFCMATERIALPROFILESETUSAGE(#27,5,$);
#41=IFCRELASSOCIATESMATERIAL('0Mat000000000000000041',$,$,$,(#10),#21);
#42=IFCRELASSOCIATESMATERIAL('0Mat000000000000000042',$,$,$,(#10),#22);
#43=IFCRELASSOCIATESMATERIAL('0Mat000000000000000043',$,$,$,(#10),#24);
#44=IFCRELASSOCIATESMATERIAL('0Mat000000000000000044',$,$,$,(#10),#29);
#45=IFCRELASSOCIATESMATERIAL('0Mat000000000000000045',$,$,$,(#10),#30);
#46=IFCRELASSOCIATESMATERIAL('0Mat000000000000000046',$,$,$,(#10),#31);
#47=IFCRELASSOCIATESMATERIAL('0Mat000000000000000047',$,$,$,(#10),#31);
ENDSEC;
END-ISO-10303-21;`;
  const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
  const provider = createListDataProvider(store);
  const def = definition({
    materialLayers: 'components',
    columns: ['MaterialKind', 'Material', 'LayerIndex', 'LayerThickness', 'Fraction', 'ProfileName', 'ProfilePosition'].map(propertyName => ({
      id: propertyName, source: 'material', propertyName,
    })),
  });
  const { rows } = executeList(migrateLegacyListDefinition(JSON.parse(JSON.stringify(def))), provider);
  assert.deepEqual(rows.map(r => r.values), [
    ['Material', 'Board', 1, null, null, null, null],
    ['List', 'Steel', 1, null, null, null, null],
    ['List', 'Board', 2, null, null, null, null],
    ['List', 'Steel', 3, null, null, null, null],
    ['Constituent', 'Board', 1, null, 0.25, null, null],
    ['Profile', 'Steel', 1, null, null, 'R100', 'Start'],
    ['Profile', 'Steel', 1, null, null, 'R100', 'End'],
    ['Layer', 'Air gap', 1, 0.005, null, null, null],
    ['Profile', 'Steel', 1, null, null, 'R100', null],
  ]);
  assert.equal(new Set(rows.map(r => JSON.stringify(r.layer))).size, rows.length);
  const categories = (data: ListDataProvider) => executeList({
    ...def, columns: [{ id: 'category', source: 'material', propertyName: 'MaterialCategory' }],
  }, data).rows.map(row => row.values[0]);
  assert.deepEqual(categories(provider), [null, 'Metal', null, 'Metal', null, 'Metal', 'Metal', null, 'Metal']);
  const missing = source.replace("'Steel',$,'Metal'", "'Steel',$,$");
  const noCategory = await new IfcParser().parseColumnar(new TextEncoder().encode(missing).buffer);
  assert.deepEqual(categories(createListDataProvider(noCategory)), Array(9).fill(null));
  assert.equal(executeList({ ...def, materialLayers: true }, provider).rows.length, 1);
});

describe('source layer numbering and incomplete assignments', () => {
  async function wall(members: string, target?: string, set = `IFCMATERIALLAYERSET((${members}),'Stack',$)`) {
    const relation = target ? `#14=IFCRELASSOCIATESMATERIAL('0Mat000000000000000014',$,$,$,(#10),${target});` : '';
    const source = `ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('t','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0Proj000000000000000001',$,'Demo',$,$,$,$,$,$);
#10=IFCWALL('0Wall000000000000000010',$,'Panel',$,$,$,$,$,$);
#11=IFCMATERIAL('Board',$,$);
#12=IFCMATERIALLAYER(#11,0.025,$,'Face',$,$,$);
#13=${set};
#20=IFCRECTANGLEPROFILEDEF(.AREA.,'Box',$,0.1,0.2);
#21=IFCMATERIALPROFILE('Web',$,#11,#20,$,$);
#22=IFCMATERIALCONSTITUENT('Facing',$,#11,0.25,$);
${relation}
ENDSEC;
END-ISO-10303-21;`;
    const store = await new IfcParser().parseColumnar(new TextEncoder().encode(source).buffer);
    return createListDataProvider(store, 'test');
  }

  const schedule = (materialLayers: true | 'components') => definition({
    materialLayers,
    columns: ['MaterialKind', 'LayerIndex', 'LayerThickness'].map(propertyName => ({
      id: propertyName, source: 'material', propertyName,
    })),
    grouping: { columnId: 'LayerIndex', sumColumnIds: ['LayerThickness'] },
  });

  it('retains original one-based positions in row identity, displayed numbers and group labels', async () => {
    for (const [members, positions] of [
      ['#999,#12', [2]], ['#12,#999,#12', [1, 3]], ['#12,#12', [1, 2]],
    ] as const) {
      const provider = await wall(members, '#13');
      const partial = members.includes('#999');
      for (const mode of [true, 'components'] as const) {
        const result = executeList(schedule(mode), provider);
        const layers = mode === true ? result.rows : result.rows.filter(row => row.values[0] === 'Layer');
        assert.deepEqual(layers.map(row => [row.layer?.set, row.layer?.index, ...row.values]),
          positions.map(i => [1, i, 'Layer', i, 0.025]), members);
        assert.equal(!!result.incompleteMaterials, partial);
        assert.equal(result.summary?.sums.LayerThickness, 0.025 * positions.length);
        if (mode === true) assert.deepEqual(result.groups?.map(g => g.label), positions.map(String));
        else assert.equal(result.rows.filter(row => row.values[0] === 'Unresolved').length, partial ? 1 : 0);
      }
    }
  });

  it('keeps positions, counts and coverage across invalid profile, constituent and list slots', async () => {
    for (const [kind, set] of [
      ['Profile', "IFCMATERIALPROFILESET('Beam',$,($,#21),$)"],
      ['Constituent', "IFCMATERIALCONSTITUENTSET('Parts',$,(#999,#22))"],
      ['List', 'IFCMATERIALLIST(($,#11))'],
    ]) {
      const result = executeList(schedule('components'), await wall('', '#13', set));
      assert.equal(result.incompleteMaterials, true, kind);
      assert.deepEqual(result.rows.map(row => [row.layer?.index, ...row.values]), [
        [2, kind, 2, null], [1, 'Unresolved', 1, null],
      ], kind);
      assert.equal(result.summary?.sums.LayerThickness, 0);
    }
  });

  it('adds no Unresolved component row for a readable empty set (#13351)', async () => {
    for (const set of ["IFCMATERIALCONSTITUENTSET('Parts',$,())", "IFCMATERIALCONSTITUENTSET('Parts',$,$)", 'IFCMATERIALLIST(())']) {
      const result = executeList(schedule('components'), await wall('', '#13', set));
      assert.ok(!result.incompleteMaterials, set);
      assert.equal(result.rows.filter(row => row.values[0] === 'Unresolved').length, 0, set);
    }
  });

  it('reports a layer set missing its entire member aggregate as incomplete', async () => {
    const result = executeList(schedule(true), await wall('', '#13', "IFCMATERIALLAYERSET($,'Stack',$)"));
    assert.equal(result.incompleteMaterials, true);
    assert.equal(result.totalCount, 0);
  });

  it('distinguishes a missing definition from a plain material or no assignment', async () => {
    for (const target of ['#999', '#11', undefined]) {
      const result = executeList(schedule(true), await wall('#12', target));
      assert.equal(!!result.incompleteMaterials, target === '#999', String(target));
      assert.equal(result.totalCount, 0);
      assert.equal(result.summary?.sums.LayerThickness, 0);
    }
  });
});
