/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contextModelFormat } from './contextJson';
import { nonModelContentReason } from './nonModelContent';
const city={type:'CityJSON',version:'2.0',CityObjects:{},vertices:[]};
async function route(body:string,name='ordinary.json') {
  const file=new File([body],name);return contextModelFormat(file,await file.slice(0,4096).arrayBuffer());
}
test('#13091 JSON routing and non-model admission agree on complete CityJSON and descriptors',async()=>{
  for(const value of [city,{type:'IfcLiteContextSource',version:1,provider:'3dbag',bagId:'NL.IMBAG.Pand.0123456789012345'}]) {
    const body=JSON.stringify(value);assert.notEqual(await route(body),null);
    assert.equal(await nonModelContentReason(new File([body],'ordinary.json')),null);
  }
  assert.equal(await route(JSON.stringify({header:{ifcxVersion:'ifcx_alpha'},imports:[],schemas:{},data:[]})),null);
  assert.equal(await route(JSON.stringify({error:'denied'})),null);
  assert.equal(await route(JSON.stringify({type:'CityJSON',error:'denied'})),null);
});
test('#13091 prefix routing ignores nested type markers and braces in strings',async()=>{
  const padding='x'.repeat(70_000);
  assert.equal(await route(JSON.stringify({metadata:{type:'CityJSON',comment:'} \\" {'},header:{ifcxVersion:'ifcx_alpha'},padding})),null);
  assert.equal(await route(JSON.stringify({metadata:{comment:'} \\" {'},type:'CityJSON',version:'2.0',CityObjects:{},vertices:[],padding})),'cityjson');
});

test('#13091 explicitly named CityJSON remains routable when root type follows the bounded prefix',async()=>{
  const body=JSON.stringify({metadata:{padding:'x'.repeat(70_000)},...city});
  const source=new File([body],'producer.city.json');
  const ends:number[]=[];
  const slice=source.slice.bind(source);
  Object.defineProperty(source,'slice',{value:(start?:number,end?:number)=>{ends.push(end??source.size);return slice(start,end);}});
  const head=await source.slice(0,4096).arrayBuffer();
  assert.equal(await contextModelFormat(source,head),'cityjson');
  assert.ok(ends.every(end=>end<=64*1024),'routing never reads the whole large document');
  assert.equal(await route(JSON.stringify({header:{ifcxVersion:'ifcx_alpha'},padding:'x'.repeat(70_000)}),'producer.json'),null);
});
