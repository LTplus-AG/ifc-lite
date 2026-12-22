/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { decodeContextSnapshotGlb, encodeContextSnapshotGlb, type ContextSnapshot } from '@ifc-lite/site-context';
import { computeSourceFingerprint } from '@ifc-lite/cache';
import type { MeshData } from '@ifc-lite/geometry';
import { useViewerStore } from '@/store';
import { placementSourceIdentity } from '@/lib/model-placement/source-identity';
import { hashSource, blobChunks } from '@/lib/model-placement/source-identity-hash';
import { appearanceInstanceScene } from '@/test/appearance-instance-scene';
import { contextBudgetLedger, markContextGpuOwnership } from '@/lib/site-context/context-budget-session';
import { clearSceneSupersedingReplays } from '@/components/viewer/geometry-rebuild';
import { useIfcLoader } from './useIfcLoader';

const previousWorker=globalThis.Worker;
let workerCount=0;
let sceneUnderTest: ReturnType<typeof appearanceInstanceScene> | undefined;
function snapshot(buildingName='Source building',id='b',z=0):ContextSnapshot {
  return {frame:{crs:null,verticalCrs:null,origin:[0,0,0],axes:'east-north-up',unit:'metre'},requiredCapabilities:[],
    sources:[{id:'source',providerId:'local',datasetId:'source',release:null,
      frame:{crs:null,verticalCrs:null,horizontalUnitToMetres:1,verticalUnitToMetres:1,axes:['east','north','up']},
      operation:{kind:'identity',description:'Local source coordinates',accuracyMetres:null},
      rights:{display:'unknown',analysis:'unknown',export:'unknown',offline:'unknown',cache:'unknown'},provenance:{}}],
    layers:[{kind:'buildings',features:[{id:`source:${id}`,sourceId:'source',sourceObjectId:id,ifcType:'IfcBuilding',name:buildingName,origin:[0,0,0],
      mesh:{positions:Float32Array.of(0,0,z,2,0,z,0,2,z),normals:Float32Array.of(0,0,1,0,0,1,0,0,1),indices:Uint32Array.of(0,1,2)},attributes:{Name:buildingName},provenance:{}}],attribution:[],issues:[],complete:true,
      coverage:{status:'unknown',requestedExtent:null,receivedExtent:null,reasons:['Local source does not certify geographic coverage']}}]};
}
class DecoderWorker {
  onmessage:((event:MessageEvent<unknown>)=>void)|null=null;
  onerror:((event:ErrorEvent)=>void)|null=null;
  onmessageerror:((event:MessageEvent)=>void)|null=null;
  constructor(private readonly url: string | URL){if(String(url).includes('cityModel.worker'))workerCount++;}
  postMessage({file}:{file?:File}):void {
    if(!file)return;
    if(String(this.url).includes('source-identity.worker')) {
      void hashSource(file.size,blobChunks(file)).then(hash=>this.onmessage?.(new MessageEvent('message',{data:hash})));
    } else if(String(this.url).includes('cityModel.worker')) {
      void file.arrayBuffer().then(source=>{
        const parsed=JSON.parse(new TextDecoder().decode(source)) as {
          CityObjects?: Record<string, { attributes?: { Name?: string } }>;
          vertices?: number[][];
        };
        const [id='b',obj]=Object.entries(parsed.CityObjects??{})[0]??[];
        const buildingName=obj?.attributes?.Name??'Source building';
        const z=parsed.vertices?.[0]?.[2]??0;
        this.onmessage?.(new MessageEvent('message',{data:{ok:true,snapshot:snapshot(buildingName,id,z),source}}));
      });
    }
  }
  terminate():void {}
}
function cityFile(name='source.json',buildingName='Source building',id='b',z=0):File {
  return new File([JSON.stringify({type:'CityJSON',version:'2.0',CityObjects:{[id]:{type:'Building',attributes:{Name:buildingName}}},vertices:[[0,0,z],[2,0,z],[0,2,z]]})],name);
}
afterEach(()=>{
  mock.restoreAll();
  const native=sceneUnderTest ?? appearanceInstanceScene([]);
  for(const model of useViewerStore.getState().models.values()) {
    const meshes=model.geometryResult?.meshes??[];
    markContextGpuOwnership(native.scene,meshes);
    if(meshes.length)native.scene.appendToBatches(meshes,native.device,native.pipeline,false);
  }
  useViewerStore.getState().resetViewerState();useViewerStore.getState().clearAllModels();
  clearSceneSupersedingReplays(native.scene); sceneUnderTest=undefined;
  Object.defineProperty(globalThis,'Worker',{value:previousWorker,configurable:true,writable:true});
});
async function mounted(run:(api:ReturnType<typeof useIfcLoader>)=>Promise<void>):Promise<void> {
  useViewerStore.getState().resetViewerState();useViewerStore.getState().clearAllModels();workerCount=0;
  Object.defineProperty(globalThis,'Worker',{value:DecoderWorker,configurable:true,writable:true});
  sceneUnderTest=appearanceInstanceScene([]);
  const native=sceneUnderTest, uploaded=new WeakSet<MeshData>();
  const stop=useViewerStore.subscribe(state=>{
    for(const model of state.models.values()) {
      const meshes=(model.geometryResult?.meshes??[]).filter(mesh=>!uploaded.has(mesh));
      if(!meshes.length)continue;
      markContextGpuOwnership(native.scene,meshes);
      native.scene.appendToBatches(meshes,native.device,native.pipeline,false);
      for(const mesh of meshes)uploaded.add(mesh);
    }
  });
  let api:ReturnType<typeof useIfcLoader>|undefined;
  function Probe(){api=useIfcLoader();return null;}
  const host=document.createElement('div');document.body.appendChild(host);const root=createRoot(host);
  try {await act(async()=>root.render(<Probe/>));assert.ok(api);await run(api);}
  finally {stop();await act(async()=>root.unmount());host.remove();}
}

test('#13091 ordinary IFCX .json stays on IFCX parsing and never constructs the City worker',async()=>{
  await mounted(async api=>{
    const source=new File([JSON.stringify({header:{ifcxVersion:'ifcx_alpha'},imports:[],schemas:{},data:[{path:'wall',attributes:{'bsi::ifc::class':{code:'IfcWall'},'bsi::ifc::prop::Name':'Actual IFCX wall','usd::usdgeom::mesh':{points:[[0,0,0],[1,0,0],[0,1,0]],faceVertexIndices:[0,1,2]}}}]})],'model.json');
    await act(async()=>api.loadFile(source));
    assert.equal(workerCount,0);
    const model=[...useViewerStore.getState().models.values()][0];
    assert.ok(model?.ifcDataStore);assert.notEqual(model.loadState,'error');
    assert.equal(model.sourceFile,source);assert.ok(model.sourceContentHash);
  });
});

test('#13091 City primary and federated models retain category GLB sources with matching filename and identities',async()=>{
  await mounted(async api=>{
    await act(async()=>api.loadFile(cityFile()));
    const primary=[...useViewerStore.getState().models.values()][0];
    assert.equal(primary.sourceFile?.name,'site-context-buildings.glb');
    assert.ok(primary.sourceFingerprint);assert.ok(primary.sourceContentHash);
    assert.equal(primary.sourceContentHash,await placementSourceIdentity(primary.sourceFile!,()=>false));
    const primaryBytes=new Uint8Array(await primary.sourceFile!.arrayBuffer());
    assert.equal((await decodeContextSnapshotGlb(primaryBytes)).layers[0].features[0].name,'Source building');
    const primaryFingerprint=primary.sourceFingerprint;
    const primaryContentHash=primary.sourceContentHash;
    await act(async()=>api.loadFile(cityFile('second.json','Replacement building','b2',5),{kind:'federated',modelId:'second-city'}));
    assert.equal(workerCount,2);
    const models=[...useViewerStore.getState().models.values()];assert.equal(models.length,1,'the current category replaces its previous context');
    const model=models[0];assert.notEqual(model.loadState,'error');assert.ok(model.sourceFile);
    assert.equal(model.sourceFile.name,'site-context-buildings.glb');
    const bytes=new Uint8Array(await model.sourceFile.arrayBuffer());
    assert.equal(new DataView(bytes.buffer).getUint32(0,true),0x46546c67);
    const stored=model.ifcDataStore?.source;assert.ok(stored);
    assert.deepEqual(stored.slice(0,stored.byteLength),bytes);
    const decoded=await decodeContextSnapshotGlb(bytes);
    assert.equal(decoded.layers[0].features[0].name,'Replacement building');
    assert.equal(decoded.layers[0].features[0].sourceObjectId,'b2');
    assert.notEqual(model.sourceFingerprint,primaryFingerprint);
    assert.notEqual(model.sourceContentHash,primaryContentHash);
    assert.equal(model.sourceFingerprint,`${model.sourceFile.name}:${computeSourceFingerprint(bytes).hex}`);
    assert.equal(model.sourceContentHash,await placementSourceIdentity(model.sourceFile,()=>false));
  });
});

test('#13091 shared local admission refuses City decoding before worker construction',async()=>{
  await mounted(async api=>{
    await act(async()=>api.loadFile(cityFile('already-open.json')));
    const open=[...useViewerStore.getState().models.values()][0];assert.ok(open);
    assert.equal(workerCount,1);
    mock.method(WebAssembly,'validate',()=>false);
    await act(async()=>api.loadFile(cityFile('refused.json')));
    assert.equal(workerCount,1,'no second decoder starts after admission refuses');
    assert.equal(useViewerStore.getState().models.get(open.id),open,'refusal occurs before primary reset');
    assert.match(useViewerStore.getState().error??'',/SIMD/);
  });
});

function exhaustContextDecodedBudget(): { release(): void } {
  const snap=contextBudgetLedger.snapshot();
  const remaining=snap.capacities.decodedBytes-snap.used.decodedBytes;
  const drain=contextBudgetLedger.tryReserve(contextBudgetLedger.generation,{inFlightBytes:0,decodedBytes:remaining,gpuBytes:0,textureBytes:0,entityIds:0});
  assert.equal(drain.ok,true);
  return drain.reservation;
}

test('#14395 primary context load failing after prepareContextSource removes its empty placeholder (CityJSON and site-context GLB)',async()=>{
  await mounted(async api=>{
    const drain=exhaustContextDecodedBudget();
    try {
      let preparedSeen=false;
      const stop=useViewerStore.subscribe(state=>{
        for(const model of state.models.values()) {
          if(model.sourceFile?.name==='site-context-buildings.glb') preparedSeen=true;
        }
      });
      try {
        await act(async()=>api.loadFile(cityFile('over-budget.json')));
        assert.equal(preparedSeen,true,'prepareContextSource replaced sourceFile before failure');
        assert.equal(useViewerStore.getState().models.size,0,'failed primary CityJSON placeholder is discarded');
        assert.match(useViewerStore.getState().error??'',/budget|capacity|decodedBytes/i);

        preparedSeen=false;
        const glbBytes=await encodeContextSnapshotGlb(snapshot());
        const glbFile=new File([glbBytes.slice().buffer],'over-budget.glb',{type:'model/gltf-binary'});
        await act(async()=>api.loadFile(glbFile));
        assert.equal(preparedSeen,true,'prepareContextSource ran on primary site-context GLB too');
        assert.equal(useViewerStore.getState().models.size,0,'failed primary site-context GLB placeholder is discarded');
      } finally {stop();}
    } finally {drain.release();}
  });
});

test('#14395 failed primary context cleanup does not remove a row replaced by another load',async()=>{
  await mounted(async api=>{
    const drain=exhaustContextDecodedBudget();
    const replacement=new File(['replacement'],'replacement.ifc');
    let swapped=false;
    const stop=useViewerStore.subscribe(state=>{
      if(swapped)return;
      const row=state.models.get('shared-slot');
      if(row?.loadState==='error'&&row.sourceFile?.name==='site-context-buildings.glb') {
        swapped=true;
        useViewerStore.getState().updateModel('shared-slot',{sourceFile:replacement});
      }
    });
    try {
      await act(async()=>api.loadFile(cityFile('first.json'),{kind:'primary',modelId:'shared-slot'}));
      assert.equal(swapped,true,'row was reassigned to another load before finally cleanup');
      assert.equal(useViewerStore.getState().models.get('shared-slot')?.sourceFile,replacement,'cleanup preserves replacing load row');
    } finally {
      stop();
      drain.release();
    }
  });
});
