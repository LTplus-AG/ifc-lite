/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import type { SiteContextLayer } from '@ifc-lite/site-context';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { clearSceneSupersedingReplays, reshapeSceneKeepingPresentInstanced } from '@/components/viewer/geometry-rebuild';
import {
  ContextBudgetSession, contextBudgetLedger, markContextGpuOwnership,
  reserveContextSnapshot, type ContextSnapshotLease,
} from './context-budget-session';

const initial=useViewerStore.getState();
afterEach(()=>{mock.restoreAll();useViewerStore.setState(initial,true);});
function triangle(expressId=1, modelIndex=0):MeshData {
  return {expressId,modelIndex,positions:Float32Array.of(0,0,0,1,0,0,0,1,0),normals:Float32Array.of(0,0,1,0,0,1,0,0,1),indices:Uint32Array.of(0,1,2),color:[0.5,0.5,0.5,1]};
}
function snapshot(mesh=triangle()):{layers:SiteContextLayer[]} {
  return {layers:[{kind:'buildings',features:[{id:'source:b',ifcType:'IfcBuilding',name:'Building',origin:[0,0,0],mesh,attributes:{},provenance:{}}],attribution:[],issues:[],complete:true}]};
}
function geometry(meshes:MeshData[]):GeometryResult {
  const bounds={min:{x:0,y:0,z:0},max:{x:1,y:1,z:0}};
  return {meshes,totalVertices:meshes.length*3,totalTriangles:meshes.length,
    coordinateInfo:{originShift:{x:0,y:0,z:0},originalBounds:bounds,shiftedBounds:bounds,hasLargeCoordinates:false}};
}
function assertEmpty(session:ContextBudgetSession):void {
  assert.deepEqual(session.ledger.snapshot().used,{inFlightBytes:0,decodedBytes:0,gpuBytes:0,textureBytes:0,entityIds:0});
  assert.equal(session.ledger.snapshot().reservations,0);
}

test('#13091 context host holds removed GPU ownership until actual Scene buffer destruction',()=>{
  const mesh=triangle(1,1), payload=geometry([mesh]);
  const lease=reserveContextSnapshot('ctx',snapshot(mesh),100);lease.adopt(payload);
  useViewerStore.setState({models:new Map([['ctx',fixtureModel('ctx')],['bim',fixtureModel('bim')]])});
  const native=appearanceInstanceScene([]);
  markContextGpuOwnership(native.scene,[mesh],new Map([['ctx',1],['bim',0]]));
  native.scene.appendToBatches([mesh],native.device,native.pipeline,false);
  assert.ok(native.scene.getResidentGpuBytes().total>0);
  const charged=contextBudgetLedger.snapshot().used.gpuBytes;
  useViewerStore.setState({models:new Map([['bim',fixtureModel('bim')]])});
  assert.equal(contextBudgetLedger.snapshot().used.gpuBytes,charged,'store removal is not GPU cleanup');
  lease.release();
  assert.equal(contextBudgetLedger.snapshot().used.gpuBytes,charged,'requested release still waits for real GPU owner');
  const clear=native.scene.clearFlatGeometryForRebuild.bind(native.scene);
  let observed=false;
  mock.method(native.scene,'clearFlatGeometryForRebuild',(...args:Parameters<typeof clear>)=>{
    clear(...args);observed=true;
    assert.equal(native.scene.getResidentGpuBytes().total,0);
    assert.equal(contextBudgetLedger.snapshot().used.gpuBytes,charged,'accounting survives through the physical destruction call');
  });
  reshapeSceneKeepingPresentInstanced(native.scene,new Set([0]),[]);
  assert.equal(observed,true);
  assert.equal(contextBudgetLedger.snapshot().used.gpuBytes,0);
  assert.equal(contextBudgetLedger.snapshot().used.decodedBytes,0);
});

test('#13091 context host preserves parent through 20 replacements, stale replies, clear and unload',()=>{
  const session=new ContextBudgetSession({inFlightBytes:1024,decodedBytes:4096,gpuBytes:16_000,textureBytes:16_000,entityIds:20});
  let previous:ContextSnapshotLease|undefined;
  let previousId:string|undefined;
  const native=appearanceInstanceScene([]);
  for(let i=0;i<20;i++) {
    const stale=session.reserve(`stale-${i}`,snapshot(),100);
    session.ledger.nextGeneration();
    assert.throws(()=>stale.adopt(geometry([triangle()])),/stale-generation/);
    stale.release();
    const id=`ctx-${i}`,mesh=triangle(i+1);
    const incoming=session.reserve(id,snapshot(mesh),100);
    incoming.adopt(geometry([mesh]));session.markUpload(native.scene,[mesh]);
    native.scene.appendToBatches([mesh],native.device,native.pipeline,false);
    previous?.release();
    assert.ok(session.ledger.snapshot().used.gpuBytes>0);
    assert.ok(session.ledger.snapshot().used.decodedBytes<=4096);
    native.scene.clearFlatGeometry();
    session.afterSceneCleanup(native.scene,new Set([id]));
    assert.equal(session.ledger.snapshot().adopted,1,`AOI ${i}, removed ${previousId}`);
    previous=incoming;previousId=id;
    // Model stays resident in CPU after scene rebuild and will re-upload.
    session.markUpload(native.scene,[mesh]);
    native.scene.appendToBatches([mesh],native.device,native.pipeline,false);
  }
  previous?.release();assert.ok(session.ledger.snapshot().used.gpuBytes>0);
  native.scene.clear();session.afterSceneCleanup(native.scene,new Set());
  assertEmpty(session);
});

test('#13091 context host cancellation, duplicate IDs and failed admission cannot leak reservations',()=>{
  const session=new ContextBudgetSession({inFlightBytes:128,decodedBytes:512,gpuBytes:5000,textureBytes:5000,entityIds:4});
  const pending=session.reserve('pending',snapshot(),100);
  assert.throws(()=>session.reserve('pending',snapshot(),100),/already owns/);
  pending.release();pending.release();assertEmpty(session);
  assert.throws(()=>session.reserve('too-large',snapshot(),1000),/decodedBytes/);
  assertEmpty(session);
  session.ledger.nextGeneration();
  const wrong=session.reserve('wrong',snapshot(),100);
  assert.throws(()=>wrong.adopt(geometry(Array.from({length:100},(_,i)=>triangle(i+1)))),/admission refused/);
  wrong.release();assertEmpty(session);
});

test('#13091 context post-destroy cleanup retains a live model across viewport remount',()=>{
  const session=new ContextBudgetSession({inFlightBytes:1024,decodedBytes:4096,gpuBytes:16_000,textureBytes:16_000,entityIds:20});
  const native=appearanceInstanceScene([]),mesh=triangle();
  const lease=session.reserve('ctx',snapshot(mesh),100);lease.adopt(geometry([mesh]));
  session.markUpload(native.scene,[mesh]);native.scene.appendToBatches([mesh],native.device,native.pipeline,false);
  const before=session.ledger.snapshot().used;
  native.scene.clear();session.afterRendererDestroyed(native.scene,new Set(['ctx']));
  assert.deepEqual(session.ledger.snapshot().used,before,'store CPU geometry and future upload slot remain owned');
  lease.release();assertEmpty(session);
});

test('#13091 shared clear hook frees owned context after clear-all without a per-model release callback',()=>{
  const mesh=triangle(),lease=reserveContextSnapshot('all-clear',snapshot(mesh),100);lease.adopt(geometry([mesh]));
  const native=appearanceInstanceScene([]);markContextGpuOwnership(native.scene,[mesh]);
  native.scene.appendToBatches([mesh],native.device,native.pipeline,false);
  useViewerStore.setState({models:new Map()});
  assert.ok(contextBudgetLedger.snapshot().used.gpuBytes>0);
  clearSceneSupersedingReplays(native.scene);
  assert.equal(native.scene.getResidentGpuBytes().total,0);
  assert.equal(contextBudgetLedger.snapshot().used.gpuBytes,0);
  assert.equal(contextBudgetLedger.snapshot().used.decodedBytes,0);
});

test('#13091 unrelated BIM scene rebuild cannot refund an in-progress context payload before commit',()=>{
  const session=new ContextBudgetSession({inFlightBytes:1024,decodedBytes:4096,gpuBytes:16_000,textureBytes:16_000,entityIds:20});
  const pending=session.reserve('not-committed',snapshot(),100);
  const before=session.ledger.snapshot().used;
  session.afterSceneCleanup({},new Set(['bim']));
  assert.deepEqual(session.ledger.snapshot().used,before);
  pending.adopt(geometry([triangle()]));pending.release();assertEmpty(session);
});

test('#13091 removal before first GPU upload refunds committed CPU ownership while pending loads remain reserved',()=>{
  const session=new ContextBudgetSession({inFlightBytes:1024,decodedBytes:4096,gpuBytes:16_000,textureBytes:16_000,entityIds:20});
  const committed=session.reserve('committed',snapshot(),100);committed.adopt(geometry([triangle()]));
  const pending=session.reserve('pending',snapshot(),100);
  session.modelsRemoved(new Map([['committed',{}]]),new Map());
  assert.equal(session.ledger.snapshot().reservations,1,'only the uncommitted source remains charged');
  pending.release();assertEmpty(session);
});

test('#13091 scene cleanup cannot invalidate shared worker reservations when no model owner remains',()=>{
  const session=new ContextBudgetSession({inFlightBytes:1024,decodedBytes:4096,gpuBytes:16_000,textureBytes:16_000,entityIds:20});
  const cancelled=session.reserve('cancelled',snapshot(),100);cancelled.release();
  const worker=session.ledger.tryReserve(session.ledger.generation,{inFlightBytes:10,decodedBytes:20,gpuBytes:0,textureBytes:0,entityIds:0});
  assert.ok(worker.ok);
  const generation=session.ledger.generation;
  session.afterSceneCleanup({},new Set());
  assert.equal(session.ledger.generation,generation);
  if(worker.ok) {assert.equal(worker.reservation.adjust({inFlightBytes:0,decodedBytes:20,gpuBytes:0,textureBytes:0,entityIds:0}).ok,true);worker.reservation.release();}
  session.afterSceneCleanup({},new Set());assertEmpty(session);
});

// #13091: FederationRegistry burns removed ranges. Keeping a terrain model must
// not allow stale building IDs to be reassigned during repeated replacements.
test('#13091 retained context keeps retired identities charged until scene reset',()=>{
  const session=new ContextBudgetSession({inFlightBytes:1024,decodedBytes:4096,gpuBytes:16_000,textureBytes:16_000,entityIds:12});
  const terrain=session.reserve('retained',snapshot(),100);
  for(let i=0;i<3;i++) session.reserve(`removed-${i}`,snapshot(),100).release();
  assert.equal(session.ledger.snapshot().used.entityIds,3);
  assert.equal(session.ledger.snapshot().retiredEntityIds,9);
  assert.throws(()=>session.reserve('exhausted',snapshot(),100),/entityIds/);
  terrain.release();session.afterSceneCleanup({},new Set());
  assert.equal(session.ledger.snapshot().retiredEntityIds,0);
  session.reserve('fresh-scene',snapshot(),100).release();
});

test('#13091 repeated pre-upload failures and post-cleanup worker releases recover retired entityIds',()=>{
  const session=new ContextBudgetSession({inFlightBytes:1024,decodedBytes:4096,gpuBytes:16_000,textureBytes:16_000,entityIds:6});
  // Repeated pre-upload cancellations/failures when no owners remain must not exhaust entityIds.
  for(let i=0;i<10;i++) {
    const failed=session.reserve(`failed-${i}`,snapshot(),100);
    failed.release();
  }
  assert.equal(session.ledger.snapshot().retiredEntityIds,0);

  // Worker finishing AFTER afterSceneCleanup: cleanup preserves the active worker generation,
  // and once the worker releases, the next reserve recovers retired entityIds cleanly.
  const owner=session.reserve('uploaded',snapshot(),100);
  const mesh=triangle(1);
  owner.adopt(geometry([mesh]));
  const scene={};
  session.markUpload(scene,[mesh]);
  const worker=session.ledger.tryReserve(session.ledger.generation,{inFlightBytes:10,decodedBytes:20,gpuBytes:0,textureBytes:0,entityIds:0});
  assert.ok(worker.ok);
  owner.release();
  const genBeforeCleanup=session.ledger.generation;
  session.afterSceneCleanup(scene,new Set());
  assert.equal(session.ledger.generation,genBeforeCleanup,'worker reservation prevents generation bump during cleanup');
  assert.equal(session.ledger.snapshot().retiredEntityIds,3);
  if(worker.ok) worker.reservation.release();
  assert.equal(session.ledger.snapshot().retiredEntityIds,0,'releasing the last worker reservation resets retired entityIds');
  assert.equal(session.ledger.generation,genBeforeCleanup+1);
  // Start zero-ID worker B before the snapshot retry and keep B live through the retry.
  const workerB=session.ledger.tryReserve(session.ledger.generation,{inFlightBytes:10,decodedBytes:20,gpuBytes:0,textureBytes:0,entityIds:0});
  assert.ok(workerB.ok);
  const genWithWorkerB=session.ledger.generation;
  // Next reserve must succeed with worker B live (6 entityIds total would fail if 3 stayed retired for a 2-feature layer).
  const twoFeatures:{layers:SiteContextLayer[]}={layers:[{kind:'buildings',features:[
    {id:'a',ifcType:'IfcBuilding',name:'A',origin:[0,0,0],mesh:triangle(2),attributes:{},provenance:{}},
    {id:'b',ifcType:'IfcBuilding',name:'B',origin:[0,0,0],mesh:triangle(3),attributes:{},provenance:{}},
  ],attribution:[],issues:[],complete:true}]};
  const next=session.reserve('retry-after-worker',twoFeatures,100);
  assert.equal(session.ledger.snapshot().retiredEntityIds,0);
  assert.equal(session.ledger.generation,genWithWorkerB,'snapshot retry must not invalidate live worker B');
  if(workerB.ok) {
    assert.equal(workerB.reservation.adjust({inFlightBytes:0,decodedBytes:20,gpuBytes:0,textureBytes:0,entityIds:0}).ok,true);
    workerB.reservation.release();
  }
  next.release();
  assertEmpty(session);
});

test('#13091 temporary sibling decode before snapshot retry and last-holder release recover retired entityIds safely',()=>{
  const session=new ContextBudgetSession({inFlightBytes:1024,decodedBytes:4096,gpuBytes:16_000,textureBytes:16_000,entityIds:6});
  const owner=session.reserve('uploaded',snapshot(),100);
  const mesh=triangle(1);
  owner.adopt(geometry([mesh]));
  const scene={};
  session.markUpload(scene,[mesh]);
  const workerA=session.ledger.tryReserve(session.ledger.generation,{inFlightBytes:10,decodedBytes:20,gpuBytes:0,textureBytes:0,entityIds:0});
  assert.ok(workerA.ok);
  owner.release();
  session.afterSceneCleanup(scene,new Set());
  assert.equal(session.ledger.snapshot().retiredEntityIds,3);
  if(workerA.ok) workerA.reservation.release();
  assert.equal(session.ledger.snapshot().retiredEntityIds,0);

  // Temporary sibling decode starts before the snapshot retry (as in loadSiteContextModel) and stays live through it.
  const siblingHold=session.reserveTemporaryDecode(snapshot(triangle(2)).layers);
  const genWithSibling=session.ledger.generation;
  const twoFeatures:{layers:SiteContextLayer[]}={layers:[{kind:'buildings',features:[
    {id:'a',ifcType:'IfcBuilding',name:'A',origin:[0,0,0],mesh:triangle(3),attributes:{},provenance:{}},
    {id:'b',ifcType:'IfcBuilding',name:'B',origin:[0,0,0],mesh:triangle(4),attributes:{},provenance:{}},
  ],attribution:[],issues:[],complete:true}]};
  const retry=session.reserve('retry-with-sibling',twoFeatures,100);
  assert.equal(session.ledger.generation,genWithSibling,'snapshot retry preserves active sibling decode generation');
  // Releasing the snapshot while siblingHold is still live must NOT reset generation early.
  retry.release();
  assert.equal(session.ledger.generation,genWithSibling,'active sibling decode keeps generation pinned');
  assert.equal(session.ledger.snapshot().retiredEntityIds,4);
  // Once siblingHold releases as the last active reservation, retiredEntityIds resets immediately.
  siblingHold.release();
  assert.equal(session.ledger.snapshot().retiredEntityIds,0);
  assert.equal(session.ledger.generation,genWithSibling+1);
  // A subsequent load preceded by another sibling hold succeeds cleanly.
  const secondSibling=session.reserveTemporaryDecode(snapshot(triangle(5)).layers);
  const secondRetry=session.reserve('retry-after-sibling-release',twoFeatures,100);
  secondSibling.release();
  secondRetry.release();
  assertEmpty(session);
});
