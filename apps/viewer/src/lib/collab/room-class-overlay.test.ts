/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { IfcParser } from '@ifc-lite/parser';
import { exportModelStep } from '@/lib/export/model-step-export.js';
import { useViewerStore } from '@/store';
import { fakeSession, roomYjs } from '@/test/collab-room-harness.js';
import { joinRoom, leaveRoom, stepFile } from '@/test/room-viewer-harness.js';
import { pathForEntity, registerStoreSlot } from './entity-paths.js';
import { roomSlotRef } from './model-slot-ref.js';
import { applyRemoteAttribute, attachRemoteApply } from './mutation-bridge.js';
import { hydrateStructuredEntityAttributes } from './room-structured-attributes.js';

const STEP = stepFile([
  "#1=IFCPROJECT('0proj00000000000000000',$,'P',$,$,$,$,(#7),#9);",
  '#5=IFCCARTESIANPOINT((0.,0.,0.));', '#6=IFCAXIS2PLACEMENT3D(#5,$,$);',
  "#7=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);",
  '#8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);', '#9=IFCUNITASSIGNMENT((#8));',
  '#20=IFCLOCALPLACEMENT($,#6);',
  "#30=IFCBUILDINGSTOREY('0storey000000000000000',$,'Ground',$,$,#20,$,$,.ELEMENT.,0.);",
  "#40=IFCRELAGGREGATES('0relagg000000000000000',$,$,$,#1,(#30));",
  "#41=IFCRELCONTAINEDINSPATIALSTRUCTURE('0relcon000000000000000',$,$,$,(#50,#51),#30);",
  "#50=IFCWALL('0wall00000000000000000',$,'Wall A',$,$,#60,$,$,$);",
  "#51=IFCWALLSTANDARDCASE('1wall00000000000000000',$,'Std Wall',$,$,#61,$,$,$);",
  '#60=IFCLOCALPLACEMENT(#20,#6);', '#61=IFCLOCALPLACEMENT(#20,#6);',
  "#70=IFCMATERIAL('Concrete',$,$);",
  "#71=IFCRELASSOCIATESMATERIAL('0relmat000000000000000',$,$,$,(#50),#70);",
  "#72=IFCCLASSIFICATION($,$,$,'Uniclass',$,$,$);",
  "#73=IFCCLASSIFICATIONREFERENCE($,'EF_25_10','Walls',#72,$,$);",
  "#74=IFCRELASSOCIATESCLASSIFICATION('0relcls000000000000000',$,$,$,(#50),#73);",
]);

const parse = (text: string) => new IfcParser().parseColumnar(
  new TextEncoder().encode(text).buffer,
  { disableWorkerScan: true },
);

afterEach(leaveRoom);

async function stepOwnerPeer() {
  const author = await joinRoom(STEP, { owner: true });
  const peerDoc = collab.createCollabDoc();
  roomYjs.applyUpdate(peerDoc, roomYjs.encodeStateAsUpdate(author.doc));

  const ownerStore = await parse(STEP);
  const ownerView = new MutablePropertyView(ownerStore.properties, 'owner');
  registerStoreSlot(ownerStore, roomSlotRef(0));
  const rejected: string[] = [];
  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  console.warn = (...args: unknown[]) => warnings.push(args);

  const detach = attachRemoteApply(
    { ...collab, XFORMOP_KEY: collab.USD_XFORMOP, placementFromXformOp: () => null },
    fakeSession(author.doc),
    () => ({ modelId: 'owner', store: ownerStore }),
    {
      isLocallyDeleted: (_model, id) => ownerView.isDeleted(id),
      onRejectedWrite: (reason) => rejected.push(reason),
      onProperty: () => {},
      onPropertyDelete: () => {},
      onAttribute: (_model, id, name, value) => {
        const reason = applyRemoteAttribute(ownerView, ownerStore, id, name, value);
        if (reason) rejected.push(reason);
      },
    },
  );

  const syncFromPeer = () => roomYjs.applyUpdate(author.doc, roomYjs.encodeStateAsUpdate(peerDoc));
  const teardown = () => {
    detach();
    console.warn = originalWarn;
  };
  return { author, peerDoc, ownerStore, ownerView, rejected, warnings, syncFromPeer, teardown };
}

describe('bsi::ifc::class handling on IFCX overlays and branch merges (#15374 follow-up)', () => {
  it('accepts unchanged bsi::ifc::class via applyIfcxOverlay and mergeBranch("layer") without notices or warnings, and hydrates on reopen', async () => {
    const { author, peerDoc, ownerStore, ownerView, rejected, warnings, syncFromPeer, teardown } = await stepOwnerPeer();
    try {
      const wallPath = pathForEntity(ownerStore, 50);
      const stdPath = pathForEntity(ownerStore, 51);
      assert.ok(wallPath && stdPath);

      // 1. Real applyIfcxOverlay path: full snapshot layer with unchanged bsi::ifc::class on every element.
      const layer = collab.snapshotToIfcx(peerDoc);
      const wallNode = layer.data.find((entry) => entry.path === wallPath);
      const stdNode = layer.data.find((entry) => entry.path === stdPath);
      assert.ok(wallNode?.attributes && stdNode?.attributes);
      wallNode.attributes['bsi::ifc::prop::Name'] = 'Overlay Wall A';
      // Different casing spelling of the same class must also pass silently.
      wallNode.attributes['bsi::ifc::class'] = { code: 'IFCWALL', uri: '' };
      stdNode.attributes['bsi::ifc::prop::Name'] = 'Overlay Std Wall';
      collab.applyIfcxOverlay(peerDoc, layer);
      syncFromPeer();

      assert.deepEqual(rejected, []);
      assert.deepEqual(warnings, []);
      assert.equal(useViewerStore.getState().collabGeometryNotice, null);
      assert.equal(ownerView.getPositionalMutationsForEntity(50)?.get(2), 'Overlay Wall A');
      assert.equal(ownerView.getPositionalMutationsForEntity(51)?.get(2), 'Overlay Std Wall');
      assert.equal(ownerView.getAttributeMutationsForEntity(50).some((m) => m.name === 'bsi::ifc::class'), false);

      // 2. Real mergeBranch(..., 'layer') path on a forked session.
      const parentSession = await collab.createCollabSession({ roomId: 'room-layer-merge', user: { id: 'p', name: 'P' }, provider: 'memory' });
      roomYjs.applyUpdate(parentSession.doc, roomYjs.encodeStateAsUpdate(peerDoc));
      const branch = await collab.forkSession(parentSession, { name: 'branch-1', provider: 'memory' });
      try {
        collab.setAttribute(branch.session.doc, wallPath, 'bsi::ifc::prop::Name', 'Merged Wall A');
        collab.mergeBranch(parentSession, branch, 'layer');
        roomYjs.applyUpdate(author.doc, roomYjs.encodeStateAsUpdate(parentSession.doc));
      } finally {
        branch.session.dispose();
        parentSession.dispose();
      }

      assert.deepEqual(rejected, []);
      assert.deepEqual(warnings, []);
      assert.equal(useViewerStore.getState().collabGeometryNotice, null);
      assert.equal(ownerView.getPositionalMutationsForEntity(50)?.get(2), 'Merged Wall A');

      const exportedBytes = (await exportModelStep({
        dataStore: ownerStore, modelId: 'owner', mutationView: ownerView, options: { schema: 'IFC4', applyMutations: true }, scheduleState: null,
      })).content;
      const exported = typeof exportedBytes === 'string' ? exportedBytes : new TextDecoder().decode(exportedBytes);
      assert.match(exported, /#50=IFCWALL\('0wall00000000000000000',[^,]*,'Merged Wall A',/);
      assert.match(exported, /#51=IFCWALLSTANDARDCASE\('1wall00000000000000000',[^,]*,'Overlay Std Wall',/);

      // 3. Room reopening hydration ignores bsi::ifc::class and restores edited attributes cleanly.
      const reopened = await parse(STEP);
      const snapshot = collab.snapshotToIfcx(author.doc);
      const byPath = new Map(snapshot.data.map((node) => [node.path, node]));
      const diagnostics = hydrateStructuredEntityAttributes(
        reopened,
        new Map([[wallPath, 50], [stdPath, 51]]),
        (path) => byPath.get(path),
      );
      assert.deepEqual(diagnostics, []);
      assert.equal(reopened.getEntity(50)?.attributes[2], 'Merged Wall A');
      assert.equal(reopened.getEntity(51)?.attributes[2], 'Overlay Std Wall');
    } finally {
      teardown();
    }
  });

  it('reports exactly one notice for a real class change or subtype mismatch, and rejects malformed bsi::ifc::class values', async () => {
    const { peerDoc, ownerStore, ownerView, rejected, warnings, syncFromPeer, teardown } = await stepOwnerPeer();
    try {
      const wallPath = pathForEntity(ownerStore, 50);
      const stdPath = pathForEntity(ownerStore, 51);
      assert.ok(wallPath && stdPath);

      // One element changes class (IfcWall -> IfcSlab); all other elements keep their class.
      const changedLayer = collab.snapshotToIfcx(peerDoc);
      const wallNode = changedLayer.data.find((entry) => entry.path === wallPath);
      assert.ok(wallNode?.attributes);
      wallNode.attributes['bsi::ifc::class'] = { code: 'IfcSlab', uri: '' };
      collab.applyIfcxOverlay(peerDoc, changedLayer);
      syncFromPeer();

      assert.deepEqual(rejected, ['no IFC slot for structured attribute bsi::ifc::class']);
      assert.equal(warnings.length, 1);
      assert.match(useViewerStore.getState().consumeCollabGeometryNotice() ?? '', /no IFC slot for structured attribute bsi::ifc::class/);

      // Subtype mismatch: local IfcWallStandardCase receives layer code IfcWall -> reported as a class change.
      rejected.length = 0;
      warnings.length = 0;
      const subtypeLayer = collab.snapshotToIfcx(peerDoc);
      const resetWall = subtypeLayer.data.find((entry) => entry.path === wallPath);
      const stdNode = subtypeLayer.data.find((entry) => entry.path === stdPath);
      assert.ok(resetWall?.attributes && stdNode?.attributes);
      resetWall.attributes['bsi::ifc::class'] = { code: 'IfcWall', uri: '' };
      stdNode.attributes['bsi::ifc::class'] = { code: 'IfcWall', uri: '' };
      collab.applyIfcxOverlay(peerDoc, subtypeLayer);
      syncFromPeer();

      assert.deepEqual(rejected, ['no IFC slot for structured attribute bsi::ifc::class']);
      assert.equal(warnings.length, 1);
      assert.match(useViewerStore.getState().consumeCollabGeometryNotice() ?? '', /no IFC slot for structured attribute bsi::ifc::class/);

      // Malformed bsi::ifc::class shapes must all be refused without writing a fake attribute.
      for (const bad of [{}, { code: '' }, { code: 42 }, { code: 'IfcWall', uri: 123 }, { code: 'IfcWall', extra: true }, ['IfcWall'], 'IfcWall', null]) {
        assert.equal(
          applyRemoteAttribute(ownerView, ownerStore, 50, 'bsi::ifc::class', bad),
          'no IFC slot for structured attribute bsi::ifc::class',
          `malformed bsi::ifc::class ${JSON.stringify(bad)}`,
        );
      }
      assert.equal(ownerView.getAttributeMutationsForEntity(50).some((m) => m.name === 'bsi::ifc::class'), false);
    } finally {
      teardown();
    }
  });
});
