/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewer reader parity across the three live states (#15341):
 *   1. no `MutablePropertyView` (before first selection),
 *   2. an untouched `MutablePropertyView` wired via `configureMutationView`,
 *   3. after an unrelated edit on both an occurrence (#100) and a type (#200).
 *
 * Covers Lens (#3 rule-based, #4 auto-colour & discovery), Lists (#6 class-less
 * and type-class lists, including `runListFederated` with property rules),
 * Charts (#7 elements dataset + source filter), and Search fields (#8
 * `discoverPropertyAndQuantitySchema` + `discoverFilterValues`).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcTypeEnum, PropertyValueType } from '@ifc-lite/data';
import { discoverDataSources, evaluateAutoColorLens, evaluateLens, type Lens } from '@ifc-lite/lens';
import { executeList, type ListDefinition } from '@ifc-lite/lists';
import { Rule } from '@ifc-lite/rules';
import { elementFieldColumnId, type ChartDataset, type ElementFieldBinding } from '@ifc-lite/charts';
import { configureMutationView } from '@/utils/configureMutationView';
import { useViewerStore } from '@/store/index.js';
import type { FederatedModel } from '@/store/types';
import { fixtureModel } from '@/test/store-fixture.js';
import { toGlobalIdFromModels } from '@/store/globalId';
import { createLensDataProvider } from '../lens/adapter';
import { evaluateLensGroups } from '../lens/evaluate-lens-groups';
import { createListDataProvider } from '../lists/adapter';
import { namedListSetReads } from '../lists/project-unit-quantities';
import { runListFederated } from '../lists/run-list';
import { buildElementsDataset } from '../charts/datasets/elements';
import { applyChartFilter, resolveChartFilter } from '../charts/source-filter';
import { discoverFilterValues, discoverPropertyAndQuantitySchema, propValueKey } from './filter-schema';

const FIXTURE = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('viewer-type-parity.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Proj00000000000000001',$,'P',$,$,$,$,$,#30);
#20=IFCCARTESIANPOINT((0.,0.,0.));
#21=IFCDIRECTION((0.,0.,1.));
#22=IFCDIRECTION((1.,0.,0.));
#23=IFCAXIS2PLACEMENT3D(#20,#21,#22);
#24=IFCLOCALPLACEMENT($,#23);
#25=IFCRECTANGLEPROFILEDEF(.AREA.,$,#23,1.,1.);
#26=IFCEXTRUDEDAREASOLID(#25,#23,#21,1.);
#27=IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#26));
#28=IFCPRODUCTDEFINITIONSHAPE($,$,(#27));
#30=IFCUNITASSIGNMENT((#31));
#31=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#100=IFCWALL('0Wall0000000000000001A',$,'Wall-A',$,$,#24,#28,$,.SOLIDWALL.);
#110=IFCWALL('0Wall0000000000000001B',$,'Wall-B',$,$,#24,#28,$,.SOLIDWALL.);
#120=IFCDOOR('0Door0000000000000001C',$,'Door-C',$,$,#24,#28,$,$,$,$,$);
#200=IFCWALLTYPE('0WType000000000000001A',$,'WT-Std',$,$,(#210),$,$,$,.STANDARD.);
#205=IFCDOORTYPE('0DType000000000000001A',$,'DT-Plain',$,$,(#215),$,$,$,.DOOR.,.NOTDEFINED.);
#208=IFCWALLTYPE('0WType000000000000002A',$,'WT-Unused',$,$,(#210,#218),$,$,$,.STANDARD.);
#210=IFCPROPERTYSET('0Pset0000000000000001A',$,'Pset_WallCommon',$,(#211,#212));
#211=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);
#212=IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('TYPE-REF'),$);
#215=IFCPROPERTYSET('0Pset0000000000000001B',$,'Pset_DoorCommon',$,(#216));
#216=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.F.),$);
#218=IFCPROPERTYSET('0Pset0000000000000001C',$,'Pset_UnusedTypeOnly',$,(#219));
#219=IFCPROPERTYSINGLEVALUE('Code',$,IFCLABEL('U1'),$);
#230=IFCRELDEFINESBYTYPE('0Rdbt0000000000000001A',$,$,$,(#100,#110),#200);
#235=IFCRELDEFINESBYTYPE('0Rdbt0000000000000001B',$,$,$,(#120),#205);
#250=IFCPROPERTYSET('0Pset0000000000000002A',$,'Pset_WallCommon',$,(#251));
#251=IFCPROPERTYSINGLEVALUE('Reference',$,IFCLABEL('INSTANCE-REF'),$);
#260=IFCRELDEFINESBYPROPERTIES('0Rdbp0000000000000001A',$,$,$,(#100),#250);
ENDSEC;
END-ISO-10303-21;
`;

const TYPE_IDS = new Set([200, 205, 208]);

async function buildStore(): Promise<IfcDataStore> {
  const bytes = new TextEncoder().encode(FIXTURE);
  return new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), { disableWorkerScan: true });
}

function makeModel(store: IfcDataStore): FederatedModel {
  return { ...fixtureModel('m1', { idOffset: 0 }), name: 'm1', ifcDataStore: store, maxExpressId: 300 };
}

function untouchedView(store: IfcDataStore): MutablePropertyView {
  const view = new MutablePropertyView(store.properties ?? null, 'm1');
  configureMutationView(view, store);
  return view;
}

function unrelatedEditView(store: IfcDataStore): MutablePropertyView {
  const view = untouchedView(store);
  view.setProperty(100, 'Pset_Unrelated', 'Note', 'edited-wall', PropertyValueType.Label);
  view.setProperty(200, 'Pset_Unrelated', 'Note', 'edited-type', PropertyValueType.Label);
  return view;
}

function threeViews(store: IfcDataStore): Array<[string, MutablePropertyView | undefined]> {
  return [
    ['no view', undefined],
    ['untouched view', untouchedView(store)],
    ['unrelated edit', unrelatedEditView(store)],
  ];
}

describe('viewer reader type-object parity across no view / untouched view / unrelated edit (#15341)', () => {
  it('Lens auto-colour, discovery, and rule-based evaluation keep type objects out unless a type class is named', async () => {
    const store = await buildStore();
    const models = new Map([['m1', makeModel(store)]]);

    for (const [label, view] of threeViews(store)) {
      const views = view ? new Map([['m1', view]]) : undefined;
      const provider = createLensDataProvider(models, null, views);

      // Auto-colour (#4): occurrences only (count 2: walls #100 and #110; never #200/#208).
      const autoColor = evaluateAutoColorLens(
        { source: 'property', psetName: 'Pset_WallCommon', propertyName: 'IsExternal' },
        provider,
      );
      assert.deepEqual(
        autoColor.legend.map((e) => [e.name, e.count]),
        [['true', 2]],
        `${label}: auto-colour legend`,
      );
      assert.deepEqual(
        [...autoColor.ruleEntityIds.values()].flat().sort((a, b) => a - b),
        [100, 110],
        `${label}: auto-colour ids`,
      );

      // Discovery (#4): type objects answer [] so an unused type's set never leaks into Lens discovery.
      assert.deepEqual(provider.getPropertySets(200), [], `${label}: getPropertySets on type`);
      assert.deepEqual(provider.getPropertySets(208), [], `${label}: getPropertySets on unused type`);
      const discovered = discoverDataSources(provider, { properties: true }).propertySets;
      assert.equal(
        discovered?.has('Pset_UnusedTypeOnly') ?? false,
        false,
        `${label}: Lens discovery excludes unused type-only set`,
      );
      assert.ok(
        discovered?.get('Pset_WallCommon')?.includes('IsExternal'),
        `${label}: Lens discovery still sees inherited Pset_WallCommon on occurrences`,
      );

      // Rule-based Lens (#3): class-less rules exclude types; explicit type-class rules match them.
      const lens: Lens = {
        id: 'l1',
        name: 'Lens',
        rules: [
          {
            id: 'r-present',
            name: 'Present',
            enabled: true,
            groups: [{ combinator: 'AND', rules: [Rule.property('Pset_WallCommon', 'IsExternal', 'isSet', '')] }],
            action: 'colorize',
            color: '#ff0000',
          },
          {
            id: 'r-missing',
            name: 'Missing',
            enabled: true,
            groups: [{ combinator: 'AND', rules: [Rule.property('Pset_WallCommon', 'IsExternal', 'isNotSet', '')] }],
            action: 'colorize',
            color: '#00ff00',
          },
          {
            id: 'r-types',
            name: 'WallTypes',
            enabled: true,
            groups: [{
              combinator: 'AND',
              rules: [
                Rule.ifcType(['IfcWallType']),
                Rule.property('Pset_WallCommon', 'IsExternal', 'isSet', ''),
              ],
            }],
            action: 'colorize',
            color: '#0000ff',
          },
        ],
      };
      const matched = await evaluateLensGroups(lens, [{ id: 'm1', store, mutationView: view }], models, new Set());
      const evaluated = evaluateLens(lens, provider, matched);
      assert.deepEqual((evaluated.ruleEntityIds.get('r-present') ?? []).sort((a, b) => a - b), [100, 110], `${label}: r-present`);
      assert.deepEqual(
        (evaluated.ruleEntityIds.get('r-missing') ?? []).filter((id) => TYPE_IDS.has(id)),
        [],
        `${label}: r-missing must exclude type objects`,
      );
      assert.deepEqual((evaluated.ruleEntityIds.get('r-types') ?? []).sort((a, b) => a - b), [200, 208], `${label}: r-types`);
    }
  });

  it('Lists read type-class properties and filter groups identically across all three states (#6)', async () => {
    const store = await buildStore();
    const emptyTagState = { models: new Map([['m1', makeModel(store)]]), modelTags: new Map(), modelTagAssignments: new Map() };

    const wallTypeList: ListDefinition = {
      id: 'wt',
      name: 'WallTypes',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWallType],
      groups: [],
      columns: [{ id: 'ext', source: 'property', psetName: 'Pset_WallCommon', propertyName: 'IsExternal' }],
    };
    const filteredTypeList: ListDefinition = {
      ...wallTypeList,
      id: 'wt-filtered',
      entityTypes: [IfcTypeEnum.IfcWallType, IfcTypeEnum.IfcDoorType],
      groups: [{ combinator: 'AND', rules: [Rule.property('Pset_WallCommon', 'IsExternal', 'isSet', '')] }],
    };
    const classlessList: ListDefinition = {
      id: 'all',
      name: 'All',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [],
      groups: [{ combinator: 'AND', rules: [Rule.property('Pset_WallCommon', 'IsExternal', 'isSet', '')] }],
      columns: [{ id: 'name', source: 'attribute', propertyName: 'Name' }],
    };
    const mixedOrList: ListDefinition = {
      id: 'mixed-or',
      name: 'Walls and WallTypes OR',
      createdAt: 0,
      updatedAt: 0,
      entityTypes: [IfcTypeEnum.IfcWall, IfcTypeEnum.IfcWallType],
      groups: [{
        combinator: 'OR',
        rules: [
          Rule.property('Pset_WallCommon', 'Reference', 'eq', 'INSTANCE-REF'),
          Rule.property('Pset_WallCommon', 'Reference', 'eq', 'TYPE-REF'),
        ],
      }],
      columns: [{ id: 'ref', source: 'property', psetName: 'Pset_WallCommon', propertyName: 'Reference' }],
    };

    for (const [label, view] of threeViews(store)) {
      const provider = createListDataProvider(store, 'm1', undefined, view);

      const directRows = executeList(wallTypeList, provider, 'm1').rows
        .map((row) => [row.entityId, row.values[0]]);
      assert.deepEqual(directRows, [[200, 'True'], [208, 'True']], `${label}: direct IfcWallType list`);

      const filteredRows = (await runListFederated(
        filteredTypeList,
        [{ modelId: 'm1', provider, store, mutationView: view }],
        emptyTagState,
      )).rows.map((row) => [row.entityId, row.values[0]]);
      assert.deepEqual(filteredRows, [[200, 'True'], [208, 'True']], `${label}: filtered type-class list`);

      const mixedOrRows = (await runListFederated(
        mixedOrList,
        [{ modelId: 'm1', provider, store, mutationView: view }],
        emptyTagState,
      )).rows.map((row) => [row.entityId, row.values[0]]);
      assert.deepEqual(
        mixedOrRows,
        [[100, 'INSTANCE-REF'], [110, 'TYPE-REF'], [200, 'TYPE-REF'], [208, 'TYPE-REF']],
        `${label}: mixed IfcWall + IfcWallType list with OR property rules`,
      );

      const classlessIds = (await runListFederated(
        classlessList,
        [{ modelId: 'm1', provider, store, mutationView: view }],
        emptyTagState,
      )).rows.map((row) => row.entityId).sort((a, b) => a - b);
      assert.deepEqual(classlessIds, [100, 110], `${label}: class-less list excludes types`);
    }

    // Single-pass check: 3 OR property misses on IfcWallType list does the same #210 lookups as 1 miss (not 3x).
    const origGet = store.entityIndex.byId.get.bind(store.entityIndex.byId);
    let pset210Lookups = 0;
    store.entityIndex.byId.get = (id: number) => {
      if (id === 210) pset210Lookups++;
      return origGet(id);
    };
    try {
      const provider = createListDataProvider(store, 'm1');
      const oneMissList: ListDefinition = {
        ...wallTypeList,
        id: 'wt-one-miss',
        groups: [{
          combinator: 'OR',
          rules: [Rule.property('Pset_WallCommon', 'Reference', 'eq', 'NOPE-1')],
        }],
      };
      const threeMissList: ListDefinition = {
        ...wallTypeList,
        id: 'wt-or-miss',
        groups: [{
          combinator: 'OR',
          rules: [
            Rule.property('Pset_WallCommon', 'Reference', 'eq', 'NOPE-1'),
            Rule.property('Pset_WallCommon', 'Reference', 'eq', 'NOPE-2'),
            Rule.property('Pset_WallCommon', 'Reference', 'eq', 'NOPE-3'),
          ],
        }],
      };
      pset210Lookups = 0;
      assert.deepEqual((await runListFederated(oneMissList, [{ modelId: 'm1', provider, store }], emptyTagState)).rows, []);
      const baselineLookups = pset210Lookups;
      pset210Lookups = 0;
      assert.deepEqual((await runListFederated(threeMissList, [{ modelId: 'm1', provider, store }], emptyTagState)).rows, []);
      assert.ok(baselineLookups > 0, 'baseline miss must actually extract #210');
      assert.equal(pset210Lookups, baselineLookups, '3 OR property misses must scan once per type, not 3x');
    } finally {
      store.entityIndex.byId.get = origGet;
    }
  });

  it('Search schema discovery includes type-object properties only when a type class is named (#8)', async () => {
    const store = await buildStore();

    for (const [label, view] of threeViews(store)) {
      const wallTypeSchema = discoverPropertyAndQuantitySchema(store, ['IfcWallType'], view);
      const wallCommon = wallTypeSchema.psets.find(([name]) => name === 'Pset_WallCommon');
      assert.deepEqual(wallCommon, ['Pset_WallCommon', ['IsExternal', 'Reference']], `${label}: IfcWallType schema`);

      // Whole-model discovery must not leak Pset_DoorCommon (type-only) or Pset_WallCommon.IsExternal (type-only).
      const wholeSchema = discoverPropertyAndQuantitySchema(store, undefined, view);
      assert.equal(
        wholeSchema.psets.some(([name]) => name === 'Pset_DoorCommon'),
        false,
        `${label}: whole-model schema excludes type-only Pset_DoorCommon`,
      );
      assert.deepEqual(
        wholeSchema.psets.find(([name]) => name === 'Pset_WallCommon'),
        ['Pset_WallCommon', ['Reference']],
        `${label}: whole-model Pset_WallCommon keeps occurrence properties only`,
      );

      const values = discoverFilterValues(store, view);
      assert.equal(
        values.propertyValues.has(propValueKey('Pset_DoorCommon', 'IsExternal')),
        false,
        `${label}: whole-model values exclude type-only properties`,
      );
      assert.deepEqual(
        values.propertyValues.get(propValueKey('Pset_WallCommon', 'Reference')),
        ['INSTANCE-REF'],
        `${label}: whole-model Reference values stay occurrence-only`,
      );
    }
  });

  it('Charts elements dataset and source filter give the same count and values across all three states (#7)', async () => {
    const store = await buildStore();
    const model = makeModel(store);
    const models = new Map([['m1', model]]);
    const field: ElementFieldBinding = {
      kind: 'property',
      psetName: 'Pset_WallCommon',
      propertyName: 'IsExternal',
      valueKind: 'boolean',
    };
    const colId = elementFieldColumnId(field);

    let baselineFilteredFingerprint: string | null = null;
    for (const [label, view] of threeViews(store)) {
      const state = {
        ...useViewerStore.getState(),
        models,
        activeModelId: 'm1',
        pinboardEntities: new Set<string>(),
        mutationViews: view ? new Map([['m1', view]]) : new Map(),
        mutationVersion: view ? 1 : 0,
        unitDisplayOverrides: {},
      };
      const dataset: ChartDataset = buildElementsDataset({ kind: 'all' }, [field], state);
      const colIdx = dataset.columns.findIndex((c) => c.id === colId);
      assert.ok(colIdx >= 0, `${label}: IsExternal column present`);
      assert.deepEqual(
        dataset.rows.map((row) => [row.ids[0], row.values[colIdx]] as const).sort((a, b) => Number(a[0]) - Number(b[0])),
        [[100, true], [110, true], [120, null]],
        `${label}: elements chart rows exclude type objects`,
      );

      const filterIds = await resolveChartFilter(
        [{ id: 'm1', store, mutationView: view }],
        { selector: '', groups: [{ combinator: 'AND', rules: [Rule.property('Pset_WallCommon', 'IsExternal', 'isSet', '')] }] },
        (modelId, expressId) => toGlobalIdFromModels(models, modelId, expressId),
      );
      assert.ok(filterIds);
      const filtered = applyChartFilter(dataset, filterIds);
      assert.deepEqual(filtered.rows.map((row) => row.ids[0]).sort((a, b) => a - b), [100, 110], `${label}: filtered chart rows`);
      const idPrefix = filtered.fingerprint.split(':').slice(0, 3).join(':');
      if (baselineFilteredFingerprint === null) baselineFilteredFingerprint = idPrefix;
      else assert.equal(idPrefix, baselineFilteredFingerprint, `${label}: filtered chart id fingerprint stays stable`);
    }
  });

  it('Lens, Lists, and Search schema treat type-object HasPropertySets quantities consistently across all three states (#15341)', async () => {
    const withTypeQto = FIXTURE
      .replace('#208=IFCWALLTYPE(\'0WType000000000000002A\',$,\'WT-Unused\',$,$,(#210,#218),$,$,$,.STANDARD.);',
        '#208=IFCWALLTYPE(\'0WType000000000000002A\',$,\'WT-Unused\',$,$,(#210,#218,#220),$,$,$,.STANDARD.);')
      .replace('ENDSEC;\nEND-ISO-10303-21;',
        '#220=IFCELEMENTQUANTITY(\'0Qset0000000000000001A\',$,\'Qto_UnusedTypeOnly\',$,$,(#221));\n'
        + '#221=IFCQUANTITYVOLUME(\'NetVolume\',$,$,9.5,$);\n'
        + 'ENDSEC;\nEND-ISO-10303-21;');
    const bytes = new TextEncoder().encode(withTypeQto);
    const store = await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), { disableWorkerScan: true });
    const models = new Map([['m1', makeModel(store)]]);

    for (const [label, view] of threeViews(store)) {
      // Lens leaves type objects out of quantity auto-colour and discovery.
      const lensProvider = createLensDataProvider(models, null, view ? new Map([['m1', view]]) : undefined);
      assert.equal(lensProvider.getQuantityValue?.(208, 'Qto_UnusedTypeOnly', 'NetVolume'), undefined, `${label}: Lens getQuantityValue excludes type`);
      assert.deepEqual(lensProvider.getQuantitySets?.(208), [], `${label}: Lens getQuantitySets excludes type`);

      // Lists targeting IfcWallType read the type object's own HasPropertySets quantity set (including with namedListSetReads).
      const listProvider = createListDataProvider(store, 'm1', undefined, view);
      const qsets = listProvider.getQuantitySets(208);
      assert.equal(qsets.find((s) => s.name === 'Qto_UnusedTypeOnly')?.quantities[0]?.value, 9.5, `${label}: List reads type HasPropertySets qset`);
      const named = namedListSetReads(listProvider, () => true, store, view);
      assert.ok(named, `${label}: named reads`);
      assert.equal(named.getPropertySetsByName?.(208, 'Pset_UnusedTypeOnly'), undefined, `${label}: namedListSetReads delegates type psets to provider`);
      assert.equal(named.getQuantitySetsByName?.(208, 'Qto_UnusedTypeOnly'), undefined, `${label}: namedListSetReads delegates type qsets to provider`);

      // Search schema omits type-only qsets in whole-model discovery and includes them when IfcWallType is selected.
      const whole = discoverPropertyAndQuantitySchema(store, undefined, view ?? null);
      assert.equal(whole.qtos.some(([name]) => name === 'Qto_UnusedTypeOnly'), false, `${label}: whole-model omits type-only qset`);
      const wallTypeScoped = discoverPropertyAndQuantitySchema(store, ['IfcWallType'], view ?? null);
      assert.equal(wallTypeScoped.qtos.some(([name]) => name === 'Qto_UnusedTypeOnly'), true, `${label}: IfcWallType includes type-only qset`);
    }
  });
});
