// SPDX-License-Identifier: MPL-2.0
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import * as collab from '@ifc-lite/collab';
import type { MeshData } from '@ifc-lite/geometry';
import { convergeGeometryOntoRtcAnchor } from '@ifc-lite/geometry/rtc-rebase';
import { totalYupOffset } from '@ifc-lite/geometry/world-frame';
import { IfcParser } from '@ifc-lite/parser';
import { parseIfcxViewerModel } from '@/hooks/ingest/viewerModelIngest.js';
import type { FederatedModel } from '@/store/types.js';
import { fakeSession, geomApi, joiner, roomYjs, type RoomDoc } from '@/test/collab-room-harness.js';
import { fixtureModel } from '@/test/store-fixture.js';
import { buildGeometryResultFromMeshes, seedGeometryToRoom } from './geometry-sync.js';
import { decodeMesh } from './mesh-codec.js';
import { roomSlotRef } from './model-slot-ref.js';
import { runOwnerSeed } from './owner-seed.js';
import { createRoomSpatialContext } from './room-spatial-context.js';
import { buildShareSeed } from './share-scope.js';

const site = 2_600_000;
const anchor = { x: site + 0.5, y: 0.5, z: 0 };
const bytes = (text: string) => new TextEncoder().encode(text).buffer;
const parseIfcx = (buffer: ArrayBuffer) => parseIfcxViewerModel(buffer, undefined, { allowEmptyGeometry: true, paramEvaluation: false });

function file(x: number) {
  return JSON.stringify({
    header: { ifcxVersion: 'ifcx_alpha', id: 'site', dataVersion: '1' }, imports: [], schemas: {},
    data: [{ path: 'project', children: { Wall: 'wall' }, attributes: { 'bsi::ifc::class': { code: 'IfcProject', uri: '' } } },
      { path: 'wall', attributes: {
        'bsi::ifc::class': { code: 'IfcWall', uri: '' },
        'usd::usdgeom::mesh': { points: [[x, 0, 0], [x + 1, 0, 0], [x, 1, 0]], faceVertexIndices: [0, 1, 2] },
      } }],
  });
}

function absoluteTriangle(): MeshData {
  return {
    expressId: 10, ifcType: 'IfcWall', color: [1, 1, 1, 1],
    positions: Float32Array.of(site, 0, 0, site + 1, 0, 0, site, 0, -1),
    indices: Uint32Array.of(0, 1, 2), normals: Float32Array.of(0, 1, 0, 0, 1, 0, 0, 1, 0),
  };
}

async function ownerModel(id: string, x: number, step: boolean): Promise<FederatedModel> {
  const model = fixtureModel(id);
  if (step) {
    model.schemaVersion = 'IFC4';
    model.ifcDataStore = await new IfcParser().parseColumnar(bytes(`ISO-10303-21;
HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('a','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'P',$,$,$,$,$,#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCWALL('0000000000000000000010',$,'Wall',$,$,$,$,$,$);
ENDSEC;
END-ISO-10303-21;`), { disableWorkerScan: true });
    model.geometryResult = buildGeometryResultFromMeshes([absoluteTriangle()]);
  } else {
    const parsed = await parseIfcx(bytes(file(x)));
    model.schemaVersion = 'IFC5';
    model.ifcDataStore = parsed.dataStore;
    model.geometryResult = parsed.geometryResult;
  }
  convergeGeometryOntoRtcAnchor([model.geometryResult], anchor);
  return model;
}

const firstX = (mesh: MeshData) => mesh.positions[0] + (mesh.origin?.[0] ?? 0);

async function asGuest(doc: RoomDoc, blobs: collab.MemoryBlobStore, check: (models: FederatedModel[]) => void) {
  const peer = collab.createCollabDoc();
  roomYjs.applyUpdate(peer, roomYjs.encodeStateAsUpdate(doc));
  const guest = joiner(peer, blobs, 'site');
  try {
    await guest.reconstructor.reconstruct();
    check([...guest.store.state().models.values()]);
  } finally {
    guest.reconstructor.teardown();
    peer.destroy();
  }
}

for (const first of ['IFCX', 'STEP']) {
  it(`#16156 a guest sees the 500 m separation between ${first} and IFCX triangles`, async () => {
    const a = await ownerModel('A', site, first === 'STEP');
    const b = await ownerModel('B', site + 500, false);
    const seed = buildShareSeed(new Map([[a.id, a], [b.id, b]]), a.id, 'all');
    const doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
    try {
      const result = await runOwnerSeed({
        session: fakeSession(doc), seed, collab, geomApi, parseIfcx, makeBlobStore: async () => blobs,
        roomModels: new Map([[a.id, roomSlotRef(0)], [b.id, roomSlotRef(1)]]),
        stampBaseline: path => path, isCurrent: () => true, confirmRelay: async () => true,
        onPhase: () => {}, onProgress: () => {},
      });
      assert.equal(result?.phase, 'ready');
      await asGuest(doc, blobs, models => {
        assert.equal(models.length, 2);
        const xs = models.map(model => {
          const g = model.geometryResult!;
          assert.equal(g.meshes.length, 1);
          assert.equal(totalYupOffset(g.coordinateInfo).x, anchor.x);
          return firstX(g.meshes[0]);
        });
        assert.equal(xs[1] - xs[0], 500);
        assert.deepEqual(xs.map(x => x + anchor.x), [site, site + 500]);
      });
      // The existing blob reader must see the right position without any
      // guest-side correction or access to the original IFCX.
      const hash = collab.getGeometryRef(doc, '/m1/wall')?.geomIds[0];
      assert.ok(hash);
      const encoded = await blobs.get(hash);
      assert.ok(encoded);
      assert.equal(firstX(decodeMesh(encoded)), 499.5);
    } finally { doc.destroy(); }
  });
}

for (const mode of ['absolute blob', 'inline', 'inline with saved zero offset']) {
  it(`#16156 an old room keeps absolute coordinates (${mode})`, async () => {
    const doc = collab.createCollabDoc(), blobs = new collab.MemoryBlobStore();
    try {
      const spatialContext = mode === 'inline with saved zero offset'
        ? createRoomSpatialContext((await parseIfcx(bytes(file(site)))).dataStore,
          buildGeometryResultFromMeshes([absoluteTriangle()]).coordinateInfo)
        : undefined;
      const slot = collab.createModelSlot(doc, 'm0', { name: 'old.ifcx', order: 0, spatialContext });
      collab.seedFromIfcx(doc, file(site), { slot });
      if (mode === 'absolute blob') {
        const report = await seedGeometryToRoom(geomApi, fakeSession(doc), blobs, [absoluteTriangle()], () => '/m0/wall');
        assert.equal(report.seeded, 1);
      }
      await asGuest(doc, blobs, ([model]) => {
        const g = model.geometryResult!;
        assert.equal(g.coordinateInfo.wasmRtcOffset, undefined);
        assert.equal(firstX(g.meshes[0]), site);
        assert.equal(g.coordinateInfo.shiftedBounds.min.x, site);
      });
    } finally { doc.destroy(); }
  });
}
