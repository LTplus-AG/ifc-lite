/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { IfcParser } from '@ifc-lite/parser';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { setGlobalRendererRef } from '@/hooks/useBCF';
import { setOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { decodeOpfsCpuGeometry, encodeOpfsCpuGeometry } from '@/services/opfs-cache/opfs-cpu-geometry';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { gatherClashElements } from './gather-elements';

it('#12980 gathers flat and instanced clash triangles after a GPU-only reopen', async t => {
  const bytes = new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('clash.ifc','',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('0aaaaaaaaaaaaaaaaaaaaa',$,'Wall',$,$,$,$,$,.STANDARD.);
#2=IFCDOOR('0bbbbbbbbbbbbbbbbbbbbb',$,'Door',$,$,$,$,$,2.,1.,.DOOR.,.SINGLE_SWING_LEFT.,$);
ENDSEC;
END-ISO-10303-21;`);
  const store = await new IfcParser().parseColumnar(bytes.buffer as ArrayBuffer, { disableWorkerScan: true });
  const bounds = { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } };
  const coordinateInfo = { originShift: bounds.min, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false };
  const wall: MeshData = {
    expressId: 1, ifcType: 'IFCWALL', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]), indices: new Uint32Array([0, 1, 2]), color: [1, 1, 1, 1],
  };
  const door = { ...wall, expressId: 2, ifcType: 'IFCDOOR' };
  const geometry: GeometryResult = { meshes: [wall], coordinateInfo, totalTriangles: 1, totalVertices: 3 };
  const cpu = await encodeOpfsCpuGeometry([wall], coordinateInfo);
  const before = useViewerStore.getState();
  t.after(() => { setGlobalRendererRef(null); useViewerStore.setState(before, true); });
  setGlobalRendererRef({ current: { getScene: () => ({ getAllInstancedMeshData: () => [door] }) } as unknown as Renderer });
  const model = fixtureModel('snapshot-model', { ifcDataStore: store, maxExpressId: 2, geometryResult: geometry });
  useViewerStore.setState(fixtureModels(model));
  const cold = await gatherClashElements();
  assert.equal(cold.elements.length, 2);
  const reopened = { ...geometry, meshes: [] };
  setOpfsAnalysisBacking(store, {
    evidence: { flat: [], instanced: [] },
    readMeshes: () => decodeOpfsCpuGeometry(cpu, 1),
  });
  useViewerStore.setState(fixtureModels({ ...model, geometryResult: reopened }));
  const warm = await gatherClashElements();
  assert.deepEqual(warm.elements, cold.elements);
  assert.deepEqual(warm.exclusions, cold.exclusions);
  assert.equal(reopened.meshes.length, 0, 'analysis does not replace the displayed GPU snapshot');
});
