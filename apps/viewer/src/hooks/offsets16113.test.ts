/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import type { GeometryResult } from '@ifc-lite/geometry';
import { Drawing2DGenerator, projectProfiles } from '@ifc-lite/drawing-2d';
import { installInProcessOverlayWorker } from '@/test/overlay-worker-shim';
import { roomDrawingContextKey } from '@/lib/collab/room-drawing-symbolic';
import { importPlacements } from '@/lib/model-placement/state';
import { resolveCachedProfiles, type DrawingProfileCacheEntry } from './drawingGenerationTypes';
import { drawingWithLevelMarkers } from './drawingLevelMarkers';
import { drawingRenderShift } from './drawingRenderShift';
import { load, skip, wallMeshes, bounds } from '@/test/blank-ifc-loader-harness';
import { installClashWorker } from '@/test/clash-worker-fixture';
import { corners } from '@/test/room-walls-fixture';
import { useViewerStore, type FederatedModel } from '@/store';
import { toGlobalIdFromModels } from '@/store/globalId';
import { subscribeInstancedShards } from '@/store/instancedShardQueue';
import { buildStoreyWorkplane } from '@/lib/commands/modeling/workplane';
import { storeyRoomGeometryIds } from '@/lib/rooms/storey-rooms';
import { liveStoreyMembers } from '@/lib/visibility/storey-context';
import { createStoreAdapter } from '@/sdk/adapters/store-adapter';
import { convergeFederationRtcFrame } from './ingest/federationRtcRebase';

import { readBCF } from '@ifc-lite/bcf';
import { runIdsBcfExport } from './ids/idsBcfExport';
import { getGlobalRenderer } from '@/lib/renderer-ref';
import { createPlacedEntityBoundsLookup } from '@/lib/model-placement/selection-bounds';

const state = useViewerStore.getState;
const guid = (id: number) => String(id).padStart(22, '0');

// Six partitions divide a 28 x 5 m hall into seven bays. All repeated
// walls belong to the upper storey, only the first six span the ground floor.
function building(far: boolean, stray = false): File {
  const lower: number[] = [], upper: number[] = [];
  const rows = [`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('hall.ifc','',(),(),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('${guid(1)}',$,'Project',$,$,$,$,(#4),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#5,$);
#5=IFCAXIS2PLACEMENT3D(#6,$,$);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCLOCALPLACEMENT($,#14);
#8=IFCSITE('${guid(8)}',$,'Site',$,$,#7,$,$,.ELEMENT.,$,$,$,$,$);
#9=IFCBUILDING('${guid(9)}',$,'Building',$,$,#16,$,$,.ELEMENT.,$,$,$);
#10=IFCBUILDINGSTOREY('${guid(10)}',$,'Ground',$,$,#17,$,$,.ELEMENT.,0.);
#11=IFCRELAGGREGATES('${guid(11)}',$,$,$,#1,(#8));
#12=IFCRELAGGREGATES('${guid(12)}',$,$,$,#8,(#9));
#13=IFCRELAGGREGATES('${guid(13)}',$,$,$,#9,(#10,#18));
#14=IFCAXIS2PLACEMENT3D(#15,$,$);
#15=IFCCARTESIANPOINT((${far ? '1600000.,1200000.,400.' : '0.,0.,0.'}));
#16=IFCLOCALPLACEMENT(#7,#5);
#17=IFCLOCALPLACEMENT(#16,#5);
#18=IFCBUILDINGSTOREY('${guid(18)}',$,'Upper',$,$,#19,$,$,.ELEMENT.,3.2);
#19=IFCLOCALPLACEMENT(#16,#20);
#20=IFCAXIS2PLACEMENT3D(#25,$,$);
#25=IFCCARTESIANPOINT((0.,0.,3.2));
#26=IFCDIRECTION((0.,0.,1.));`];
  function wall(id: number, x: number, y: number, z: number, width: number, depth: number, height: number) {
    const p = id * 10 + 1000;
    (id < 100 ? lower : upper).push(id);
    rows.push(`#${id}=IFCWALL('${guid(id)}',$,'Wall ${id}',$,$,#${p},#${p+1},$,.STANDARD.);
#${p}=IFCLOCALPLACEMENT(#17,#${p+2});
#${p+1}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${p+3}));
#${p+2}=IFCAXIS2PLACEMENT3D(#${p+4},$,$);
#${p+3}=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#${p+5}));
#${p+4}=IFCCARTESIANPOINT((${[x, y, z].map(n => n.toFixed(2)).join(',')}));
#${p+5}=IFCEXTRUDEDAREASOLID(#${p+6},#5,#26,${height}.);
#${p+6}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,${width},${depth});`);
  }
  wall(21, 14, 0, 0, 28.2, 0.2, 3);
  wall(22, 28, 2.5, 0, 0.2, 5.2, 3);
  wall(23, 14, 5, 0, 28.2, 0.2, 3);
  wall(24, 0, 2.5, 0, 0.2, 5.2, 3);
  if (stray) wall(27, 20000, 10, 58, 0.2, 1.2, 3);
  else {
    // #207 just touches the inset upper edge (3.2 - 0.2). The rest start above it.
    for (let i = 1; i <= 24; i++) wall(200 + i, 4 * i, 2.5, i <= 6 ? 0 : i === 7 ? 3 : 4, 0.2, 5.2, 6);
  }
  for (const [id, storey, list] of [[28, 10, lower], [29, 18, upper]] as const) {
    if (list.length) rows.push(`#${id}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(id)}',$,$,$,(#${list.join(',#')}),#${storey});`);
  }
  if (!stray) rows.push(`/*${' '.repeat(2 * 1024 * 1024)}*/`);
  rows.push('ENDSEC;', 'END-ISO-10303-21;');
  return new File([rows.join('\n')], far ? 'far.ifc' : 'near.ifc');
}

it('#16113 counts spanning instanced walls at both site heights', { skip }, async (t) => {
  t.after(installClashWorker(() => {}));
  let shards = 0;
  t.after(subscribeInstancedShards(event => { if (event.kind === 'enqueued') shards += event.shards?.length ?? 0; }));
  for (const far of [false, true]) {
    shards = 0;
    const file = building(far);
    assert.ok(file.size > 2 * 1024 * 1024);
    const model = await load(file);
    const { id, geometryResult: geometry, ifcDataStore: store } = model;
    assert.ok(store && geometry);
    const global = toGlobalIdFromModels(state().models, id, 201);
    const box = geometry.instancedGeometryAabbs?.get(global);
    t.diagnostic(JSON.stringify({ far, shards, box, info: geometry.coordinateInfo, flat: geometry.meshes.length }));
    assert.ok(shards && box);
    assert.equal(wallMeshes(id, 201).length, 0);
    assert.ok(wallMeshes(id, 21).length);
    assert.equal(box.min[1], far ? 400 : 0);
    assert.equal(box.max[1], far ? 406 : 6);
    const touching = toGlobalIdFromModels(state().models, id, 207);
    assert.equal(geometry.instancedGeometryAabbs?.get(touching)?.min[1], far ? 403 : 3);
    assert.ok(!Array.from(liveStoreyMembers(store, undefined, [10]).get(10) ?? []).includes(201));
    useViewerStore.setState({ modelPlacement: importPlacements(state().modelPlacement,
      new Map([[id, { translation: [0, 0, 12], locked: false }]])) });
    const plane = buildStoreyWorkplane(state(), id, 10, 0);
    assert.ok(!('refused' in plane));
    const ids = storeyRoomGeometryIds(state(), id, 10, plane);
    const { candidates } = await createStoreAdapter(useViewerStore).roomCommand!(id, 10, { action: 'query' });
    t.diagnostic(JSON.stringify({ ids, rooms: candidates.map(room => corners(room.inner)) }));
    assert.deepEqual(ids.sort((a, b) => a - b), [21, 22, 23, 24, 201, 202, 203, 204, 205, 206]);
    assert.deepEqual(candidates.map(room => corners(room.inner)).sort(),
      Array.from({ length: 7 }, (_, i) => corners([[4 * i + 0.1, 0.1], [4 * i + 3.9, 0.1], [4 * i + 0.1, 4.9], [4 * i + 3.9, 4.9]])).sort());
  }
});

it('#16113 combines both offsets in viewer axes', () => {
  for (const js of [false, true]) for (const rtc of [false, true]) {
    const originShift = js ? { x: 10, y: 30, z: -5 } : { x: 0, y: 0, z: 0 };
    const wasmRtcOffset = rtc ? { x: 100, y: 200, z: 400 } : undefined;
    assert.deepEqual(drawingRenderShift({ originShift, wasmRtcOffset }), {
      x: originShift.x + (rtc ? 100 : 0), y: originShift.y + (rtc ? 400 : 0), z: originShift.z - (rtc ? 200 : 0),
    });
  }
});

for (const farFirst of [false, true]) {
  it(`#16113 section datums and plan profiles follow the wall after federation, far first = ${farFirst}`, { skip }, async (t) => {
    t.after(installClashWorker(() => {}));
    const profileCacheRef = { current: null as DrawingProfileCacheEntry | null };
    async function profiles(model: FederatedModel, coordinateInfo: GeometryResult['coordinateInfo']) {
      const store = model.ifcDataStore!;
      const overlay = installInProcessOverlayWorker();
      try {
        return await resolveCachedProfiles({
          profileCacheRef, profilesNeeded: true, projectionOn: true, ifcDataStore: store,
          modelCacheKey: roomDrawingContextKey(store), coordinateInfo, isRegenerate: !!profileCacheRef.current,
          setDrawingProgress() {},
        });
      } finally {
        overlay.restore();
      }
    }
    const first = await load(building(farFirst, !farFirst));
    const before = farFirst ? null : await profiles(first, first.geometryResult!.coordinateInfo);
    if (before) assert.ok(before.some(profile => profile.expressId === 21));
    const second = await load(building(!farFirst, farFirst), 'other');
    convergeFederationRtcFrame();
    const near = state().models.get(farFirst ? second.id : first.id)!;
    const far = state().models.get(farFirst ? first.id : second.id)!;
    const geometry = near.geometryResult!, store = near.ifcDataStore!;
    const info = geometry.coordinateInfo;
    const wall = wallMeshes(near.id, 21);
    const { min, max } = bounds(wall);
    t.diagnostic(JSON.stringify({ info, far: far.geometryResult?.coordinateInfo, min, max }));
    assert.ok(info.wasmRtcOffset);
    if (!farFirst) assert.ok(Math.abs(info.originShift.x) > 9900 && info.originShift.y > 30);
    const generator = new Drawing2DGenerator();
    const draw = (axis: 'y' | 'z', position: number) => generator.generate(wall, {
      plane: { axis, position, flipped: false }, projectionDepth: 5, includeHiddenLines: false, creaseAngle: 30, scale: 100,
    }, { useGPU: false });
    const section = await draw('z', -(min[1] + max[1]) / 2);
    const plan = await draw('y', min[2] + 1);
    assert.equal(drawingWithLevelMarkers(plan, store, geometry), plan);
    const marker = drawingWithLevelMarkers(section, store, geometry).levelMarkers?.find(m => m.name === 'Ground');
    assert.ok(marker);
    assert.equal(marker.label, 'Ground ±0.00');
    assert.ok(Math.abs(marker.y - min[2]) < 0.001, `level ${marker.y}, wall foot ${min[2]}`);

    const moved = drawingWithLevelMarkers(section, store, geometry, {
      ...state(), modelPlacement: importPlacements(state().modelPlacement,
        new Map([[near.id, { translation: [0, 0, 12], locked: false }]])),
    }).levelMarkers?.find(m => m.name === 'Ground');
    assert.equal(moved?.label, marker.label);
    assert.equal(moved?.y, marker.y + 12);

    const entries = await profiles(near, info);
    if (before) assert.notEqual(entries, before);
    const lines = projectProfiles(entries.filter(p => p.expressId === 21), plan.config.plane, { below: 3, above: 3 });
    assert.ok(lines.length >= 4);
    const cut = plan.cutPolygons.flatMap(p => p.polygon.outer);
    assert.ok(cut.length >= 4);
    for (const { line } of lines) {
      assert.ok(cut.some(pt => Math.hypot(pt.x - line.start.x, pt.y - line.start.y) < 0.001), JSON.stringify({ line, cut }));
    }
    assert.equal(await profiles(near, info), entries);
    const redraw = await profiles(near, { ...info, originShift: { ...info.originShift, x: info.originShift.x + 10 } });
    assert.equal(redraw[0].transform[12], entries[0].transform[12] - 10);
  });
}

async function exportCamera(modelId: string, expressId: number, departingModel?: string) {
  const models = new Map(state().models);
  const globalId = guid(expressId);
  assert.equal(getGlobalRenderer(), null);
  assert.equal(createPlacedEntityBoundsLookup(null)(toGlobalIdFromModels(models, modelId, expressId)), null);
  let file: Blob | undefined;
  await runIdsBcfExport({
    report: {
      source: { kind: 'rules', ruleSet: { name: 'Missing fire rating' } },
      timestamp: new Date(), modelInfo: [],
      summary: { totalSpecifications: 1, passedSpecifications: 0, failedSpecifications: 1,
        totalEntitiesChecked: 1, totalEntitiesPassed: 0, totalEntitiesFailed: 1, overallPassRate: 0 },
      specificationResults: [{
        specification: { id: 'fire', name: 'Fire rating' }, status: 'fail',
        applicableCount: 1, passedCount: 0, failedCount: 1, passRate: 0,
        entityResults: [{ modelId, expressId, globalId, entityType: 'IfcWall', passed: false,
          requirementResults: [{ requirement: { id: 'rating', label: 'FireRating', optionality: 'required' },
            status: 'fail', facetType: 'property', checkedDescription: 'FireRating must exist' }] }],
      }],
    },
    models, legacyGeometryResult: state().geometryResult,
    toViewerGlobalId: (model, id) => toGlobalIdFromModels(models, model, id),
    settings: { topicGrouping: 'per-entity', includePassingEntities: false,
      includeCamera: true, includeSnapshots: false, loadIntoBcfPanel: false },
    bcfAuthor: 'reviewer@example.com', setBcfPanelVisible() {}, setBcfProject() {},
    setBcfExportProgress(progress) {
      if (departingModel && progress?.phase === 'writing') models.delete(departingModel);
    },
    emit(blob) { file = blob; },
  });
  assert.ok(file);
  if (departingModel) assert.ok(!models.has(departingModel));
  const project = await readBCF(await file.arrayBuffer());
  assert.equal(project.topics.size, 1);
  const vp = [...project.topics.values()][0].viewpoints[0];
  assert.deepEqual(vp.components?.selection?.map(c => c.ifcGuid), [globalId]);
  assert.ok(vp.perspectiveCamera);
  return vp.perspectiveCamera;
}

it('#16113 exported BCF camera frames the same absolute wall in either load order', { skip }, async (t) => {
  t.after(installClashWorker(() => {}));
  const control = await load(building(true));
  const expected = await exportCamera(control.id, 201);
  for (const farFirst of [false, true]) {
    const first = await load(building(farFirst, !farFirst));
    const second = await load(building(!farFirst, farFirst), 'other');
    convergeFederationRtcFrame();
    const far = farFirst ? first : second;
    const global = toGlobalIdFromModels(state().models, far.id, 201);
    assert.ok(state().models.get(far.id)?.geometryResult?.instancedGeometryAabbs?.has(global));
    assert.equal(wallMeshes(far.id, 201).length, 0);
    const camera = await exportCamera(far.id, 201);
    if (!farFirst) {
      // The unreported anchor leaves after bounds collection. Looking the
      // offset up again at write time would use the other model's frame.
      const afterDeparture = await exportCamera(far.id, 201, first.id);
      assert.deepEqual(afterDeparture.cameraViewPoint, camera.cameraViewPoint);
    }
    const eye = camera.cameraViewPoint;
    const direction = camera.cameraDirection;
    // Wall centre from the authored STEP in IFC Z-up, independent of either model's shifts.
    const target = { x: 1_600_004, y: 1_200_002.5, z: 403 };
    const depth = (target.z - eye.z) / direction.z;
    assert.ok(depth > 0);
    for (const axis of ['x', 'y', 'z'] as const) {
      assert.ok(Math.abs(eye[axis] - expected.cameraViewPoint[axis]) < 1e-6);
      assert.ok(Math.abs(eye[axis] + direction[axis] * depth - target[axis]) < 1e-6);
    }
  }
});
