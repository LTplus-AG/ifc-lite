/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { federationRegistry } from '@ifc-lite/renderer/core';
import { useViewerStore, type FederatedModel } from '@/store';
import {
  buildIfcTypeTree,
  buildMaterialTree,
  buildTypeTree,
  buildUnifiedStoreys,
  filterNodes,
  getUnifiedStoreyElements,
  splitNodes,
} from './treeDataBuilder.js';

const SAMPLE_IFC = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [CoordinationView]'),'2;1');
FILE_NAME('t.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'Proj',$,$,$,$,$,$);
#2=IFCSITE('0000000000000000000002',$,'Site',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#3=IFCBUILDING('0000000000000000000003',$,'Bldg',$,$,$,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('0000000000000000000004',$,'L1',$,$,$,$,$,.ELEMENT.,0.0);
#5=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#1,(#2));
#6=IFCRELAGGREGATES('0000000000000000000006',$,$,$,#2,(#3));
#7=IFCRELAGGREGATES('0000000000000000000007',$,$,$,#3,(#4));
#10=IFCWALL('0000000000000000000010',$,'Wall-1',$,$,$,$,$,$);
#11=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000011',$,$,$,(#10),#4);
#12=IFCWALLTYPE('0000000000000000000012',$,'WT-1',$,$,$,$,$,$,.STANDARD.);
#13=IFCRELDEFINESBYTYPE('0000000000000000000013',$,$,$,(#10),#12);
#14=IFCMATERIAL('Concrete',$,$);
#15=IFCRELASSOCIATESMATERIAL('0000000000000000000015',$,$,$,(#10),#14);
ENDSEC;
END-ISO-10303-21;`;

function makeModel(id: string, store: IfcDataStore, idOffset: number): FederatedModel {
  return { id, name: id, ifcDataStore: store, idOffset, visible: true } as unknown as FederatedModel;
}

afterEach(() => {
  federationRegistry.clear();
  useViewerStore.setState({ models: new Map() });
});

describe('treeDataBuilder decomposed builders', () => {
  it('merges unified storeys with globalId offsets, builds class/type/material trees, and filters/splits nodes', async () => {
    const parser = new IfcParser();
    const storeA = await parser.parseColumnar(new TextEncoder().encode(SAMPLE_IFC).buffer);
    const storeB = await parser.parseColumnar(new TextEncoder().encode(SAMPLE_IFC).buffer);
    federationRegistry.clear();
    const off1 = federationRegistry.registerModel('m1', 100);
    const off2 = federationRegistry.registerModel('m2', 100);
    const models = new Map<string, FederatedModel>([
      ['m1', makeModel('m1', storeA, off1)],
      ['m2', makeModel('m2', storeB, off2)],
    ]);
    useViewerStore.setState({ models });

    const unified = buildUnifiedStoreys(models);
    assert.equal(unified.length, 1);
    assert.ok(off2 > 0);
    assert.deepEqual(getUnifiedStoreyElements(unified[0], models), [
      federationRegistry.toGlobalId('m1', 10),
      federationRegistry.toGlobalId('m2', 10),
    ]);

    const typeNodes = buildTypeTree(
      new Map(), storeA, new Set(['type-IfcSlab']), false, new Set([10]),
      [{ modelId: 'legacy', expressId: 99, globalId: 99, name: 'Authored Slab', ifcType: 'IfcSlab' }],
    );
    assert.ok(typeNodes.some((n) => n.id === 'element-legacy-99' && n.name === 'Authored Slab'));

    const ifcTypeNodes = buildIfcTypeTree(
      new Map(), storeA, new Set(['typeclass-IfcWallType', 'ifctype-legacy-12']), false, new Set([10]),
    );
    assert.ok(ifcTypeNodes.some((n) => n.id === 'ifctype-legacy-12' && n.elementCount === 1));
    assert.ok(ifcTypeNodes.some((n) => n.id === 'element-legacy-10'));

    const matNodes = buildMaterialTree(new Map(), storeA, new Set(), false, new Set([10]));
    assert.equal(matNodes.length, 1);
    assert.equal(matNodes[0].name, 'Concrete');
    assert.equal(matNodes[0].elementCount, 1);

    const synthetic = [
      { id: 'unified-0', expressIds: [], globalIds: [], modelIds: [], name: 'L1', type: 'unified-storey' as const, depth: 0, hasChildren: false, isExpanded: false, isVisible: true },
      { id: 'models-header', expressIds: [], globalIds: [], modelIds: [], name: 'Models', type: 'model-header' as const, depth: 0, hasChildren: false, isExpanded: false, isVisible: true },
      { id: 'model-m1', expressIds: [], globalIds: [], modelIds: ['m1'], name: 'Arch', type: 'model-header' as const, depth: 0, hasChildren: true, isExpanded: true, isVisible: true },
      { id: 'el-1', expressIds: [10], globalIds: [10], modelIds: ['m1'], name: 'TargetWall', type: 'element' as const, depth: 1, hasChildren: false, isExpanded: false, isVisible: true },
    ];
    const filtered = filterNodes(synthetic, 'targetwall');
    const split = splitNodes(filtered, true);
    assert.equal(split.storeysNodes.length, 0);
    assert.deepEqual(split.modelsNodes.map((n) => n.id), ['model-m1', 'el-1']);
  });
});
