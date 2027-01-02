/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Viewer `createQueryAdapter` single-walk `decomposes` tests (#16138):
 * parity with repeated `related()`, once-per-call overlay resolution with no
 * cross-call cache (review cases 1-3), real undo and redo, and wide/deep linear walks.
 */

import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { MutablePropertyView, undoRecordedMutationOperations } from '@ifc-lite/mutations';
import { IfcParser, type IfcDataStore } from '@ifc-lite/parser';
import { createBimContext, type BimBackend, type EntityRef } from '@ifc-lite/sdk';
import { useViewerStore, type FederatedModel } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { configureMutationView } from '@/utils/configureMutationView';
import { createQueryAdapter } from './query-adapter.js';

const MODEL_ID = 'viewer-decomp';
const ROOT: EntityRef = { modelId: MODEL_ID, expressId: 20 };

function treeStep(extraMembers: readonly number[] = []): string {
  const extras = extraMembers.map(
    (id) => `#${id}=IFCMEMBER('${String(id).padStart(22, '0')}',$,'M-${id}',$,$,$,$,$,.MULLION.);`,
  );
  return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('viewer-decomp.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,$);
#2=IFCSITE('0000000000000000000002',$,'S',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);
#3=IFCBUILDING('0000000000000000000003',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);
#4=IFCBUILDINGSTOREY('0000000000000000000004',$,'L1',$,$,$,$,$,.ELEMENT.,0.);
#5=IFCRELAGGREGATES('0000000000000000000005',$,$,$,#1,(#2));
#6=IFCRELAGGREGATES('0000000000000000000006',$,$,$,#2,(#3));
#7=IFCRELAGGREGATES('0000000000000000000007',$,$,$,#3,(#4));
#20=IFCCURTAINWALL('0000000000000000000020',$,'RootCW',$,$,$,$,$,.NOTDEFINED.);
#21=IFCMEMBER('0000000000000000000021',$,'L1-A',$,$,$,$,$,.MULLION.);
#22=IFCMEMBER('0000000000000000000022',$,'L1-B',$,$,$,$,$,.MULLION.);
#23=IFCMEMBER('0000000000000000000023',$,'L1-C',$,$,$,$,$,.MULLION.);
#31=IFCMEMBER('0000000000000000000031',$,'L2-A',$,$,$,$,$,.MULLION.);
#32=IFCMEMBER('0000000000000000000032',$,'L2-B',$,$,$,$,$,.MULLION.);
#33=IFCMEMBER('0000000000000000000033',$,'L2-Shared',$,$,$,$,$,.MULLION.);
#41=IFCMEMBER('0000000000000000000041',$,'L3-A',$,$,$,$,$,.MULLION.);
#42=IFCMEMBER('0000000000000000000042',$,'L3-B',$,$,$,$,$,.MULLION.);
#50=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000050',$,$,$,(#20),#4);
#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#21,#22));
#61=IFCRELNESTS('0000000000000000000061',$,$,$,#21,(#31));
#62=IFCRELAGGREGATES('0000000000000000000062',$,$,$,#22,(#32));
#63=IFCRELNESTS('0000000000000000000063',$,$,$,#31,(#41));
${extras.join('\n')}
ENDSEC;
END-ISO-10303-21;
`;
}

async function seedViewer(step: string): Promise<{ dataStore: IfcDataStore; view: MutablePropertyView }> {
  const bytes = new TextEncoder().encode(step);
  const dataStore = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const model = { ...fixtureModel(MODEL_ID), ifcDataStore: dataStore } as unknown as FederatedModel;
  const view = new MutablePropertyView(dataStore.properties || null, MODEL_ID);
  view.setExpressIdWatermark(10000);
  configureMutationView(view, dataStore);
  useViewerStore.setState({
    ...fixtureModels(model),
    editEnabled: true,
    mutationViews: new Map([[MODEL_ID, view]]),
    storeEditors: new Map(),
    undoStacks: new Map(),
  });
  return { dataStore, view };
}

function makeViewerBim() {
  const query = createQueryAdapter(useViewerStore);
  const bim = createBimContext({ backend: { query } as unknown as BimBackend });
  const relatedOnlyBim = createBimContext({
    backend: { query: { ...query, decomposes: undefined } } as unknown as BimBackend,
  });
  return { query, bim, relatedOnlyBim };
}

describe('viewer query adapter single-walk decomposes (#16138)', () => {
  beforeEach(() => {
    useViewerStore.setState({
      models: new Map(),
      activeModelId: null,
      mutationViews: new Map(),
      storeEditors: new Map(),
      undoStacks: new Map(),
    });
  });

  it('matches repeated related() calls on an edited model and resolves once per call', async (t) => {
    const { view } = await seedViewer(treeStep());
    view.setAttribute(60, 'RelatedObjects', '(#21,#23)');
    view.deleteEntity(63);
    view.deleteEntity(31);
    const added = view.createEntity('IfcMember', ['0000000000000000000091', null, 'Added', null, null, null, null, null, '.MULLION.']);
    view.createEntity('IfcRelAggregates', ['0000000000000000000092', null, null, null, '#21', ['#33']]);
    view.createEntity('IfcRelNests', ['0000000000000000000093', null, null, null, '#23', [`#${added.expressId}`, '#33']]);
    view.createEntity('IfcRelAggregates', ['0000000000000000000094', null, null, null, '#33', ['#42', '#20']]);

    const { bim, relatedOnlyBim } = makeViewerBim();
    const resolutions = t.mock.method(view, 'getEditedEntityIds');

    const first = bim.decomposes(ROOT, { transitive: true });
    assert.equal(resolutions.mock.callCount(), 1);

    const second = bim.decomposes(ROOT, { transitive: true });
    assert.equal(resolutions.mock.callCount(), 2);

    const viaRelated = relatedOnlyBim.decomposes(ROOT, { transitive: true });
    assert.deepEqual(first.map((e) => e.ref.expressId), [21, 23, 33, added.expressId, 42]);
    assert.deepEqual(first, viaRelated);
    assert.deepEqual(second, viaRelated);
  });

  it('handles retained attribute alias mutation, store refresh, and listener reads during clear/delete (review cases 1-3)', async () => {
    // Case 1: two successive mutations through a retained attribute array.
    {
      const { view } = await seedViewer(
        treeStep().replace("#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#21,#22));\n", ''),
      );
      const { bim } = makeViewerBim();
      const rel = view.createEntity('IfcRelAggregates', ['0000000000000000000095', null, null, null, '#20', ['#21']]);
      const attrs = view.getNewEntity(rel.expressId)!.attributes as unknown[];

      assert.deepEqual(bim.decomposes(ROOT, { transitive: true }).map((e) => e.ref.expressId), [21, 31, 41]);
      attrs[5] = ['#22'];
      assert.deepEqual(bim.decomposes(ROOT, { transitive: true }).map((e) => e.ref.expressId), [22, 32]);
      attrs[5] = ['#23'];
      assert.deepEqual(bim.decomposes(ROOT, { transitive: true }).map((e) => e.ref.expressId), [23]);
    }

    // Case 2: source refreshed in place on the same store object.
    {
      const initial = treeStep().replace(
        "#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#21,#22));",
        "#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#21));",
      );
      const refreshed = treeStep().replace(
        "#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#21,#22));",
        "#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#22));",
      );
      const { dataStore, view } = await seedViewer(initial);
      const { bim } = makeViewerBim();
      view.setAttribute(60, 'Name', 'RenamedRel');
      assert.deepEqual(bim.decomposes(ROOT, { transitive: true }).map((e) => e.ref.expressId), [21, 31, 41]);

      const refreshedStore = await new IfcParser().parseColumnar(
        new TextEncoder().encode(refreshed).buffer as ArrayBuffer,
        { disableWorkerScan: true },
      );
      Object.assign(dataStore, refreshedStore);
      assert.deepEqual(bim.decomposes(ROOT, { transitive: true }).map((e) => e.ref.expressId), [22, 32]);
    }

    // Case 3: synchronous listener reading during clear() and deleteEntity().
    {
      const { view } = await seedViewer(treeStep());
      const { bim } = makeViewerBim();
      const addedA = view.createEntity('IfcMember', ['0000000000000000000091', null, 'Added-A', null, null, null, null, null, '.MULLION.']);
      view.createEntity('IfcRelNests', ['0000000000000000000092', null, null, null, '#41', [`#${addedA.expressId}`]]);

      const stop = view.subscribeOverlayChanges(() => {
        bim.decomposes(ROOT, { transitive: true });
      });
      try {
        view.clear();
        assert.deepEqual(bim.decomposes(ROOT, { transitive: true }).map((e) => e.ref.expressId), [21, 22, 31, 32, 41]);

        const addedB = view.createEntity('IfcMember', ['0000000000000000000093', null, 'Added-B', null, null, null, null, null, '.MULLION.']);
        view.createEntity('IfcRelNests', ['0000000000000000000094', null, null, null, '#41', [`#${addedB.expressId}`]]);
        view.deleteEntity(addedB.expressId);
        assert.deepEqual(bim.decomposes(ROOT, { transitive: true }).map((e) => e.ref.expressId), [21, 22, 31, 32, 41]);
      } finally {
        stop();
      }
    }
  });

  it('tracks real undo, journal-replay redo, and linear wide/deep 3,000-part relations', async (t) => {
    // Real undo & redo.
    {
      const { view } = await seedViewer(treeStep());
      const { bim } = makeViewerBim();
      view.setAttribute(60, 'RelatedObjects', '(#21)');
      const recorded = view.getMutations().at(-1)!;
      assert.deepEqual(bim.decomposes(ROOT, { transitive: true }).map((e) => e.ref.expressId), [21, 31, 41]);

      undoRecordedMutationOperations(view, 1, (draft, mutation) => {
        if (mutation.type === 'UPDATE_ATTRIBUTE' && mutation.attributeName) {
          draft.removeAttributeMutation(mutation.entityId, mutation.attributeName);
        }
      });
      assert.deepEqual(bim.decomposes(ROOT, { transitive: true }).map((e) => e.ref.expressId), [21, 22, 31, 32, 41]);

      view.applyMutations([recorded]);
      assert.deepEqual(bim.decomposes(ROOT, { transitive: true }).map((e) => e.ref.expressId), [21, 31, 41]);
    }

    const childIds = Array.from({ length: 3000 }, (_, i) => 100 + i);
    const strippedStep = treeStep(childIds).replace(
      "#60=IFCRELAGGREGATES('0000000000000000000060',$,$,$,#20,(#21,#22));\n",
      '',
    );

    // Wide: 1 relation with 3,000 children.
    {
      const { view } = await seedViewer(strippedStep);
      const { bim } = makeViewerBim();
      view.createEntity('IfcRelAggregates', [
        '0000000000000000000099',
        null,
        null,
        null,
        '#20',
        childIds.map((id) => `#${id}`),
      ]);
      const resolutions = t.mock.method(view, 'getEditedEntityIds');
      assert.deepEqual(bim.decomposes(ROOT, { transitive: true }).map((e) => e.ref.expressId), childIds);
      assert.equal(resolutions.mock.callCount(), 1);
    }

    // Narrow: 3,000 single-child relations.
    {
      const { view } = await seedViewer(strippedStep);
      const { bim } = makeViewerBim();
      let parentId = 20;
      for (const childId of childIds) {
        view.createEntity('IfcRelNests', [
          String(50000 + childId).padStart(22, '0'),
          null,
          null,
          null,
          `#${parentId}`,
          [`#${childId}`],
        ]);
        parentId = childId;
      }
      const resolutions = t.mock.method(view, 'getEditedEntityIds');
      assert.deepEqual(bim.decomposes(ROOT, { transitive: true }).map((e) => e.ref.expressId), childIds);
      assert.equal(resolutions.mock.callCount(), 1);
    }
  });
});
