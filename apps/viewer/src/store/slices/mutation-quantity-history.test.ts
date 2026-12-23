/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { IfcParser, extractQuantitiesOnDemand } from '@ifc-lite/parser';
import { StepExporter } from '@ifc-lite/export';
import { MutablePropertyView, StoreEditor, changeSetToOps } from '@ifc-lite/mutations';
import { PropertyValueType, QuantityType } from '@ifc-lite/data';
import { pendingCompositionMutations } from '@/lib/layers/pending';
import { useViewerStore } from '@/store';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';

const MODEL='quantity',ID=1222;
async function seed(authored:boolean) {
  const bytes=readFileSync(new URL('../../../public/samples/hello-wall.ifc',import.meta.url));
  let store=await new IfcParser().parseColumnar(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),{disableWorkerScan:true});
  const qset=authored?'Qto_Authored':'Qto_Source';
  const name='Area';
  if(!authored) {
    // Materialize the canonical Qto in retained IFC bytes, preserving the real Bonsai products.
    const baseline=new MutablePropertyView(null,MODEL);
    new StoreEditor(store,baseline).addQuantitySet(ID,qset,[{name,value:12,quantityType:'AREA'}]);
    const exported=new StepExporter(store,baseline).export({schema:'IFC4',applyMutations:true}).content;
    store=await new IfcParser().parseColumnar(exported.slice().buffer as ArrayBuffer,{disableWorkerScan:true});
  }
  const view=new MutablePropertyView(null,MODEL);
  view.setQuantityExtractor(id=>extractQuantitiesOnDemand(store,id));
  if(authored) view.createQuantitySet(ID,qset,[{name,value:12,quantityType:QuantityType.Area,unit:'m2'}]);
  useViewerStore.setState({...fixtureModels({...fixtureModel(MODEL),ifcDataStore:store}),mutationViews:new Map([[MODEL,view]]),undoStacks:new Map(),redoStacks:new Map(),mutationBatchTags:new Map(),editEnabled:true,collabRoomId:null,canCollabEdit:()=>true});
  const read=()=> {
    const quantity=view.getQuantitiesForEntity(ID).find(set=>set.name===qset)!.quantities.find(quantity=>quantity.name===name)!;
    return structuredClone({...quantity,unit:quantity.unit});
  };
  return {view,qset,name,read};
}

for(const authored of [false,true]) it(`#6232 ${authored?'authored':'source'} quantity type and unit survive real viewer Undo/Redo`,async()=>{
  const {view,qset,name,read}=await seed(authored),before=read();
  assert.equal(before.type,QuantityType.Area);
  const mutation=view.setQuantity(ID,qset,name,7,QuantityType.Volume,null);
  useViewerStore.getState().recordMutationBatch(MODEL,[mutation]);
  const after=read();assert.equal(after.type,QuantityType.Volume);assert.equal(after.unit,undefined);
  useViewerStore.getState().undo(MODEL);assert.deepEqual(read(),before);
  useViewerStore.getState().redo(MODEL);assert.deepEqual(read(),after);
  assert.equal(mutation.oldQuantityType,before.type);
  assert.equal(mutation.oldUnit,before.unit??null);
});

it('#6232 legacy quantity history restores value while retaining effective metadata without guessing a lost prior type',async()=>{
  const {view,qset,name,read}=await seed(true),before=read();
  const mutation=view.setQuantity(ID,qset,name,7,QuantityType.Volume,'m3');
  delete mutation.oldQuantityType;delete mutation.oldUnit;
  useViewerStore.getState().recordMutationBatch(MODEL,[mutation]);
  const effective=read();
  useViewerStore.getState().undo(MODEL);
  assert.deepEqual(read(),{...effective,value:before.value});
  useViewerStore.getState().redo(MODEL);assert.deepEqual(read(),effective);
});

it('#14827 a quantity written into a deleted set of the file can be undone and redone',async()=>{
  const {view,qset,name}=await seed(false);
  const values=()=>view.getQuantitiesForEntity(ID).filter(set=>set.name===qset).map(set=>set.quantities.map(quantity=>[quantity.name,quantity.value]));
  const original=values();
  useViewerStore.getState().recordMutationBatch(MODEL,[view.deleteQuantitySet(ID,qset)]);
  const steps=[values()];
  for(const [member,value] of [['Added',7],[name,8],[name,9]] as const) {
    useViewerStore.getState().recordMutationBatch(MODEL,[view.setQuantity(ID,qset,member,value,QuantityType.Area)]);
    steps.push(values());
  }
  assert.deepEqual(steps,[[],[[['Added',7]]],[[['Added',7],[name,8]]],[[['Added',7],[name,9]]]]);
  for(const step of [...steps.slice(0,-1).reverse(),original]) {useViewerStore.getState().undo(MODEL);assert.deepEqual(values(),step);}
  for(const step of steps) {useViewerStore.getState().redo(MODEL);assert.deepEqual(values(),step);}
});

for(const kind of ['pset','qset'] as const) it(`#14827 a layer published after Undo does not delete the ${kind==='pset'?'property':'quantity'} set whose deletion was undone`,async()=>{
  const {view,qset}=await seed(false),store=useViewerStore.getState(),set=kind==='pset'?'Pset_Own':qset;
  useViewerStore.setState({ifcDataStore:store.models.get(MODEL)!.ifcDataStore}); // the composition's own model
  const write=(name:string,value:number)=>kind==='pset'?view.setProperty(ID,set,name,value,PropertyValueType.Real):view.setQuantity(ID,set,name,value,QuantityType.Area);
  const published=()=>changeSetToOps({id:'c',name:'c',createdAt:0,applied:false,mutations:pendingCompositionMutations()},{globalIdOf:()=>'wall'}).ops;
  const target={entity:'wall',componentKey:`${kind}:${set}`},own=(values:Record<string,number>)=>({op:'set-component',...target,values});
  const tombstone={op:'tombstone-component',...target};
  const expected=[[],[own({Before:1})],[tombstone],[tombstone,own({After:2})]];
  const edits=[()=>write('Before',1),()=>kind==='pset'?view.deletePropertySet(ID,set):view.deleteQuantitySet(ID,set),()=>write('After',2)];
  assert.deepEqual(published(),expected[0]);
  edits.forEach((edit,i)=>{store.recordMutationBatch(MODEL,[edit()]);assert.deepEqual(published(),expected[i+1]);});
  for(const ops of expected.slice(0,-1).reverse()) {store.undo(MODEL);assert.deepEqual(published(),ops);}
  for(const ops of expected.slice(1)) {store.redo(MODEL);assert.deepEqual(published(),ops);}
});
