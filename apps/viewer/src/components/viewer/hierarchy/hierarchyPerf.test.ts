/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Large-model hierarchy performance & parity regressions (#13918):
 * verifies exact structural parity alongside deterministic work/allocation
 * reductions for tree sharing, projection filtering, class tree scanning,
 * spatial element subtree emission, row selection, and ARIA attributes.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EntityTableBuilder, StringTable } from '@ifc-lite/data';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import type { FederatedModel } from '@/store';
import { shareUnchangedNodes } from './sharedTreeNodes.js';
import { filterNodes, flattenVisibleHierarchy, indexHierarchyTree } from './treeProjection.js';
import { buildTypeTree } from './typeTreeBuilder.js';
import { emitElementsWithOtherBucket, makeShapeTest } from './elementSubtree.js';
import { hierarchyRowSelection } from './rowSelection.js';
import { computeAriaTreeAttrs } from './ariaTreeAttrs.js';
import type { TreeNode } from './types.js';

function makeNode(overrides: Partial<TreeNode> & { id: string }): TreeNode {
  return {
    expressIds: [1],
    globalIds: [1],
    modelIds: ['m1'],
    modelId: 'm1',
    name: 'Node',
    type: 'element',
    ifcType: 'IfcWall',
    depth: 1,
    hasChildren: false,
    isExpanded: false,
    isVisible: true,
    ...overrides,
  };
}

function buildLargeStepWithNonProducts(nonProductCount: number, wallCount: number): string {
  const lines: string[] = [
    "#1=IFCPROJECT('0PROJ00000000000000001',$,'Project',$,$,$,$,$,$);",
    "#2=IFCSITE('0SITE00000000000000001',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);",
    "#3=IFCBUILDING('0BLDG00000000000000001',$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);",
    "#4=IFCBUILDINGSTOREY('0STRY00000000000000001',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);",
    "#20=IFCRELAGGREGATES('0RAGG00000000000000020',$,$,$,#1,(#2));",
    "#21=IFCRELAGGREGATES('0RAGG00000000000000021',$,$,$,#2,(#3));",
    "#22=IFCRELAGGREGATES('0RAGG00000000000000022',$,$,$,#3,(#4));",
  ];
  const wallRefs: string[] = [];
  for (let i = 0; i < wallCount; i++) {
    const id = 100 + i;
    wallRefs.push(`#${id}`);
    lines.push(`#${id}=IFCWALL('${String(id).padStart(22, '0')}',$,'Wall ${i}',$,$,$,$,$,$);`);
  }
  lines.push(`#23=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RCON00000000000000023',$,$,$,(${wallRefs.join(',')}),#4);`);
  for (let i = 0; i < nonProductCount; i++) {
    const id = 1000 + i;
    lines.push(`#${id}=IFCSYSTEM('${String(id).padStart(22, '0')}',$,'System ${i}',$,$);`);
  }
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION((''),'2;1');",
    "FILE_NAME('perf.ifc','2026-01-01T00:00:00',(''),(''),'','','');",
    "FILE_SCHEMA(('IFC4'));",
    'ENDSEC;',
    'DATA;',
    ...lines,
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n');
}

describe('hierarchy large-model performance & parity (#13918)', () => {
  it('shareUnchangedNodes preserves exact equality semantics without calling JSON.stringify', () => {
    const previous: TreeNode[] = [
      makeNode({
        id: 'storey-1',
        type: 'IfcBuildingStorey',
        depth: 0,
        hasChildren: true,
        isExpanded: true,
        expressIds: [4],
        globalIds: [4],
        storeyDisplayElevation: Number.NaN,
        countSummary: {
          counted: 3,
          rows: 4,
          typeCounts: [['IfcWall', 2], ['IfcDoor', 1]],
          withoutGeometry: 1,
          spacesNotCounted: 0,
          geometryKnown: true,
        },
      }),
      makeNode({
        id: 'type-IfcWall',
        type: 'type-group',
        depth: 0,
        expressIds: [10, 11, 12],
        globalIds: [10, 11, 12],
        memberGlobalIds: [10, 11, 12],
        assemblyChildGlobalIds: [20, 21],
      }),
    ];
    const identicalNext: TreeNode[] = [
      makeNode({
        id: 'storey-1',
        type: 'IfcBuildingStorey',
        depth: 0,
        hasChildren: true,
        isExpanded: true,
        expressIds: [4],
        globalIds: [4],
        storeyDisplayElevation: Number.NaN,
        countSummary: {
          counted: 3,
          rows: 4,
          typeCounts: [['IfcWall', 2], ['IfcDoor', 1]],
          withoutGeometry: 1,
          spacesNotCounted: 0,
          geometryKnown: true,
        },
      }),
      makeNode({
        id: 'type-IfcWall',
        type: 'type-group',
        depth: 0,
        expressIds: [10, 11, 12],
        globalIds: [10, 11, 12],
        memberGlobalIds: [10, 11, 12],
        assemblyChildGlobalIds: [20, 21],
      }),
    ];

    const counter = { stringifyCalls: 0 };
    const own = Object.getOwnPropertyDescriptor(JSON, 'stringify')!;
    Object.defineProperty(JSON, 'stringify', {
      configurable: true,
      get() {
        counter.stringifyCalls += 1;
        return own.value;
      },
    });
    try {
      const reused = shareUnchangedNodes(previous, identicalNext);
      assert.strictEqual(reused, previous, 'identical content returns exact previous array');
      assert.strictEqual(counter.stringifyCalls, 0, 'zero JSON.stringify calls');

      const changedCount: TreeNode[] = [
        {
          ...identicalNext[0],
          countSummary: {
            ...identicalNext[0].countSummary!,
            typeCounts: [['IfcWall', 3], ['IfcDoor', 1]],
          },
        },
        identicalNext[1],
      ];
      const partial = shareUnchangedNodes(previous, changedCount);
      assert.notStrictEqual(partial, previous);
      assert.notStrictEqual(partial[0], previous[0], 'changed countSummary produces new row');
      assert.strictEqual(partial[1], previous[1], 'unchanged sibling keeps prior reference');

      // JSON.stringify serializes NaN, Infinity, and -Infinity identically as null.
      const nonFiniteNext: TreeNode[] = [
        { ...identicalNext[0], storeyDisplayElevation: Number.POSITIVE_INFINITY },
        { ...identicalNext[1], expressIds: [10, Number.NEGATIVE_INFINITY, 12] },
      ];
      const nonFinitePrev: TreeNode[] = [
        { ...previous[0], storeyDisplayElevation: Number.NaN },
        { ...previous[1], expressIds: [10, Number.NaN, 12] },
      ];
      assert.strictEqual(
        shareUnchangedNodes(nonFinitePrev, nonFiniteNext),
        nonFinitePrev,
        'non-finite numbers match JSON.stringify null parity',
      );
      assert.strictEqual(counter.stringifyCalls, 0, 'still zero JSON.stringify calls');
    } finally {
      Object.defineProperty(JSON, 'stringify', own);
    }

    const emptyPrev: TreeNode[] = [];
    assert.strictEqual(shareUnchangedNodes(emptyPrev, []), emptyPrev);
  });

  it('filterNodes and tree projection preserve ancestor chains, secondaryName hits, and models-header', () => {
    const rows: TreeNode[] = [
      makeNode({ id: 'root', type: 'IfcProject', depth: 0, hasChildren: true, isExpanded: true, name: 'Project' }),
      makeNode({ id: 'bldg', type: 'IfcBuilding', depth: 1, hasChildren: true, isExpanded: true, name: 'Building' }),
      makeNode({ id: 'st1', type: 'IfcBuildingStorey', depth: 2, hasChildren: true, isExpanded: true, name: '01', secondaryName: 'Ground Floor' }),
      makeNode({ id: 'w1', depth: 3, name: 'Alpha Wall' }),
      makeNode({ id: 'w2', depth: 3, name: 'Beta Slab' }),
      makeNode({ id: 'models-header', type: 'model-header', depth: 0, name: 'Models', expressIds: [], globalIds: [], modelIds: [] }),
      makeNode({ id: 'model-a', type: 'model-header', depth: 0, hasChildren: true, isExpanded: true, name: 'Arch Model' }),
      makeNode({ id: 'm-w1', depth: 1, name: 'Alpha Facade' }),
    ];

    assert.strictEqual(filterNodes(rows, '   '), rows);
    assert.deepEqual(filterNodes(rows, 'no-such-entity'), []);
    assert.deepEqual(
      filterNodes(rows, 'ground floor').map((n) => n.id),
      ['root', 'bldg', 'st1'],
    );
    assert.deepEqual(
      filterNodes(rows, 'alpha').map((n) => n.id),
      ['root', 'bldg', 'st1', 'w1', 'models-header', 'model-a', 'm-w1'],
    );

    const indexed = indexHierarchyTree(rows.slice(0, 5));
    const collapsed = flattenVisibleHierarchy(indexed, new Set(['root', 'bldg']));
    assert.deepEqual(collapsed.map((n) => n.id), ['root', 'bldg', 'st1']);
    assert.strictEqual(collapsed[2].isExpanded, false);
  });

  it('buildTypeTree skips non-product entity lookups and avoids getTypeName binary searches on clean EntityTables', async () => {
    const text = buildLargeStepWithNonProducts(60, 4);
    const store: IfcDataStore = await new IfcParser().parseColumnar(
      new TextEncoder().encode(text).buffer,
      { disableWorkerScan: true },
    );
    assert.ok(store.entities.count >= 64, 'fixture populates non-product rows in EntityTable');
    const counter = { getNameCalls: 0, getTypeNameCalls: 0 };
    const origGetName = store.entities.getName.bind(store.entities);
    const origGetTypeName = store.entities.getTypeName.bind(store.entities);
    store.entities.getName = (id: number) => {
      counter.getNameCalls += 1;
      return origGetName(id);
    };
    store.entities.getTypeName = (id: number) => {
      counter.getTypeNameCalls += 1;
      return origGetTypeName(id);
    };

    const geometricIds = new Set<number>([100, 101, 102]);
    const ready = new Set<string>(['legacy']);
    const nodes = buildTypeTree(
      new Map<string, FederatedModel>(),
      store,
      new Set(['type-IfcWall', 'type-group-other']),
      false,
      geometricIds,
      [{ expressId: 100, globalId: 100, name: 'Wall 0', modelId: 'legacy', ifcType: 'IfcWall' }],
      ready,
    );

    const wallGroup = nodes.find((n) => n.id === 'type-IfcWall');
    const otherGroup = nodes.find((n) => n.id === 'type-group-other');
    assert.ok(wallGroup, 'IfcWall group emitted');
    assert.strictEqual(wallGroup.elementCount, 3, '3 shaped walls, duplicate authored product deduped');
    assert.ok(otherGroup, 'Other bucket emitted for shapeless wall #103');
    assert.deepEqual(otherGroup.expressIds, [103]);
    assert.strictEqual(counter.getNameCalls, 4, 'getName called only for the 4 surviving products, not 60 non-products');
    assert.strictEqual(counter.getTypeNameCalls, 0, 'direct typeEnum column skips getTypeName binary searches');
  });

  it('buildTypeTree falls back to last-row getTypeName parity when EntityTable contains duplicate expressIds', async () => {
    const text = buildLargeStepWithNonProducts(1, 1);
    const store: IfcDataStore = await new IfcParser().parseColumnar(
      new TextEncoder().encode(text).buffer,
      { disableWorkerScan: true },
    );
    const strings = new StringTable();
    const builder = new EntityTableBuilder(2, strings);
    builder.add(42, 'IFCWALL', '0000000000000000000042', 'Wall First', '', '', true, false);
    builder.add(42, 'IFCSLAB', '0000000000000000000042', 'Slab Last', '', '', true, false);
    store.entities = builder.build();

    const nodes = buildTypeTree(
      new Map<string, FederatedModel>(),
      store,
      new Set(['type-IfcSlab', 'type-IfcWall']),
      false,
      new Set<number>([42]),
      undefined,
      new Set<string>(['legacy']),
    );

    const slabGroup = nodes.find((n) => n.id === 'type-IfcSlab');
    const wallGroup = nodes.find((n) => n.id === 'type-IfcWall');
    assert.ok(slabGroup, 'duplicate expressId resolves last-row IfcSlab class');
    assert.strictEqual(wallGroup, undefined, 'first-row IfcWall class must not leak on duplicate expressId');
    assert.strictEqual(slabGroup.elementCount, 2);
  });

  it('emitElementsWithOtherBucket bypasses per-element overlay probes when MutablePropertyView has no edits', async () => {
    const text = buildLargeStepWithNonProducts(5, 8);
    const store: IfcDataStore = await new IfcParser().parseColumnar(
      new TextEncoder().encode(text).buffer,
      { disableWorkerScan: true },
    );
    const view = new MutablePropertyView(null, 'legacy');
    const counter = { overlayLookups: 0 };
    const origGetNew = view.getNewEntity.bind(view);
    const origGetAttr = view.getAttributeMutationsForEntity.bind(view);
    view.getNewEntity = (id: number) => {
      counter.overlayLookups += 1;
      return origGetNew(id);
    };
    view.getAttributeMutationsForEntity = (id: number, includeEarlier?: boolean) => {
      counter.overlayLookups += 1;
      return origGetAttr(id, includeEarlier);
    };

    const models = new Map<string, FederatedModel>();
    const ids = [100, 101, 102, 103, 104, 105, 106, 107];
    const geometricIds = new Set<number>([100, 101, 102, 103, 104, 105]);
    const hasShape = makeShapeTest(store, view, 'legacy', models, geometricIds, true);
    const nodes: TreeNode[] = [];

    emitElementsWithOtherBucket(
      ids,
      'legacy',
      models,
      store,
      view,
      2,
      new Set(['storey-other']),
      nodes,
      'name-asc',
      hasShape,
      'storey-other',
    );

    assert.strictEqual(nodes.filter((n) => n.type === 'element' && !n.noGeometry).length, 6);
    assert.strictEqual(nodes.filter((n) => n.type === 'other-group').length, 1);
    assert.strictEqual(nodes.filter((n) => n.type === 'element' && n.noGeometry).length, 2);
    assert.strictEqual(counter.overlayLookups, 0, 'clean MutablePropertyView skips per-element overlay map probes');
  });

  it('hierarchyRowSelection fast path and computeAriaTreeAttrs match exact structure', () => {
    const models = new Map([['m1', { idOffset: 100 }]]);
    const leaf = makeNode({ id: 'el-1', expressIds: [5], globalIds: [105], modelIds: ['m1'] });
    const header = makeNode({ id: 'model-m1', type: 'model-header', expressIds: [], globalIds: [], modelIds: ['m1'] });
    const counter = { resolveCalls: 0 };
    const resolve = (globalId: number) => {
      counter.resolveCalls += 1;
      return { modelId: 'm1', expressId: globalId - 100 };
    };

    assert.deepEqual(hierarchyRowSelection(leaf, models, resolve), [{ globalId: 105, modelId: 'm1', expressId: 5 }]);
    assert.deepEqual(hierarchyRowSelection(header, models, resolve), []);
    assert.strictEqual(counter.resolveCalls, 0, 'leaf and header rows never call resolveGlobalId');

    const tree: TreeNode[] = [
      makeNode({ id: 'p', depth: 0, hasChildren: true }),
      makeNode({ id: 's1', depth: 1, hasChildren: true }),
      makeNode({ id: 'e1', depth: 2 }),
      makeNode({ id: 'e2', depth: 2 }),
      makeNode({ id: 's2', depth: 1 }),
    ];
    assert.deepEqual(computeAriaTreeAttrs(tree), [
      { level: 1, posInSet: 1, setSize: 1 },
      { level: 2, posInSet: 1, setSize: 2 },
      { level: 3, posInSet: 1, setSize: 2 },
      { level: 3, posInSet: 2, setSize: 2 },
      { level: 2, posInSet: 2, setSize: 2 },
    ]);
  });
});
