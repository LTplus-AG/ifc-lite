/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import '@/lib/placement-edit.boot';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { IfcParser } from '@ifc-lite/parser';
import { MutablePropertyView } from '@ifc-lite/mutations';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { decodeOpfsCpuGeometry, encodeOpfsCpuGeometry } from '@/services/opfs-cache/opfs-cpu-geometry';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { jobPlacementIsCurrent } from '@/lib/model-placement/placement-snapshot';
import { beginPlacement, cancelPlacement, emptyPlacementState, previewPlacement } from '@/lib/model-placement/state';
import { gatherClashElements } from './gather-elements';

it('#12980 gathers flat and instanced clash triangles after a GPU-only reopen', async t => {
  const bytes = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('clash.ifc','',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0aaaaaaaaaaaaaaaaaaaaa',$,'Wall',$,$,#3,$,$,.STANDARD.);
#2=IFCDOOR('0bbbbbbbbbbbbbbbbbbbbb',$,'Door',$,$,$,$,$,2.,1.,.DOOR.,.SINGLE_SWING_LEFT.,$);
#3=IFCLOCALPLACEMENT($,#4);
#4=IFCAXIS2PLACEMENT3D(#5,$,$);
#5=IFCCARTESIANPOINT((0.,0.,0.));
ENDSEC;
END-ISO-10303-21;`);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 11, y: 1, z: 1 } };
  const coordinateInfo = { originShift: bounds.min, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false };
  const wall: MeshData = {
    expressId: 1, ifcType: 'IFCWALL', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1],
  };
  const door = { ...wall, expressId: 2, ifcType: 'IFCDOOR' };
  const secondWallPiece: MeshData = { ...wall, origin: [10, 0, 0] };
  const flat = [wall, secondWallPiece];
  const geometry: GeometryResult = { meshes: flat, coordinateInfo, totalTriangles: 2, totalVertices: 6 };
  const cpu = await encodeOpfsCpuGeometry(flat, coordinateInfo);
  const before = useViewerStore.getState();
  t.after(() => { setGlobalRendererRef(null); useViewerStore.setState(before, true); });
  setGlobalRendererRef({ current: { getScene: () => ({ getAllInstancedMeshData: () => [door] }) } as unknown as Renderer });
  const modelId = 'snapshot-model';
  const model = { ...fixtureModel(modelId), ifcDataStore: store, maxExpressId: 5, geometryResult: geometry };
  useViewerStore.setState({ ...fixtureModels(model), modelPlacement: emptyPlacementState(), editEnabled: true,
    mutationViews: new Map([[modelId, new MutablePropertyView(store.properties ?? null, modelId)]]) });
  const cold = await gatherClashElements();
  assert.equal(cold.elements.length, 2);
  const state = useViewerStore.getState;
  const coldMove = state().translateEntity(modelId, 1, [5, 0, 0]);
  assert.ok(coldMove.ok, coldMove.ok ? '' : coldMove.reason);
  const movedCold = await gatherClashElements();
  assert.equal(movedCold.elements.find(element => element.ref === 1)?.positions[0], 5);
  state().undo(modelId);
  state().clearPendingMeshTranslations();

  const reopened = { ...geometry, meshes: [] };
  let beforeRead: Promise<void> | undefined;
  setOpfsAnalysisBacking(store, {
    flatEvidence: [{ expressId: wall.expressId }],
    async readMeshes() {
      await beforeRead;
      return decodeOpfsCpuGeometry(cpu, flat.length);
    },
  });
  useViewerStore.setState(fixtureModels({ ...model, geometryResult: reopened }));
  const warm = await gatherClashElements();
  assert.deepEqual(warm.elements, cold.elements);
  assert.equal(warm.elements.find(element => element.ref === 1)?.bounds.max[0], 11);
  assert.deepEqual(warm.exclusions, cold.exclusions);
  assert.equal(reopened.meshes.length, 0, 'analysis does not replace the displayed GPU snapshot');

  await t.test('refuses GPU-only flat placement before mutating IFC, undo history, or clash geometry', async () => {
    const before = state();
    const coordinates = before.readEntityPosition(modelId, 1);
    assert.ok(coordinates);
    for (const result of [
      before.translateEntity(modelId, 1, [5, 0, 0]),
      before.setEntityPosition(modelId, 1, [5, 0, 0]),
      before.rotateEntity(modelId, 1, Math.PI / 2),
    ]) {
      assert.equal(result.ok, false);
      if (!result.ok) assert.match(result.reason, /Reopen this IFC with Edit mode on/);
    }
    assert.deepEqual(state().readEntityPosition(modelId, 1), coordinates);
    assert.equal(state().undoStacks, before.undoStacks);
    assert.equal(state().mutationVersion, before.mutationVersion);
    assert.equal(state().pendingMeshTranslations, null);
    assert.equal(state().pendingMeshRotations, null);
    assert.deepEqual((await gatherClashElements()).elements, cold.elements);
  });

  await t.test('rejects placement previews cancelled during a read or before publication', async () => {
    const roundTripPreview = () => {
      const { modelPlacement } = state();
      useViewerStore.setState({ modelPlacement: previewPlacement(beginPlacement(modelPlacement, [modelId], new Set([modelId])), [4, 0, 0]) });
      useViewerStore.setState({ modelPlacement: cancelPlacement(state().modelPlacement) });
    };
    let finishRead!: () => void;
    beforeRead = new Promise<void>(resolve => { finishRead = resolve; });
    const racing = gatherClashElements();
    roundTripPreview();
    finishRead();
    await assert.rejects(racing, /models changed during the run/);
    const gathered = await gatherClashElements();
    assert.equal(jobPlacementIsCurrent(gathered.federationIdentity, state()), true);
    roundTripPreview();
    assert.equal(jobPlacementIsCurrent(gathered.federationIdentity, state()), false);
  });

  await t.test('a complete one-piece remesh supersedes both cached pieces of the wall', async () => {
    const replacement: MeshData = { ...wall, origin: [20, 0, 0] };
    state().replaceEntityMeshes(modelId, new Map([[wall.expressId, [replacement]]]), undefined, 'own');
    const live = await gatherClashElements();
    assert.deepEqual(live.elements.find(element => element.ref === 1)?.positions,
      new Float32Array([20, 0, 0, 21, 0, 0, 20, 1, 0]));
    assert.deepEqual(live.elements.find(element => element.ref === 2), warm.elements.find(element => element.ref === 2));
  });
});
