/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ContextBudgetLedger } from '@ifc-lite/renderer/core';
import { resolve } from '@/i18n/registry';
import { runContextWorker } from './runContextWorker';

const MiB=1024*1024;
function ledger():ContextBudgetLedger {
  return new ContextBudgetLedger({inFlightBytes:64*MiB,decodedBytes:128*MiB,gpuBytes:256*MiB,textureBytes:256*MiB,entityIds:50_016});
}
class ControlledWorker {
  onmessage:((event:MessageEvent<void>)=>void)|null=null;
  onerror:((event:ErrorEvent)=>void)|null=null;
  onmessageerror:((event:MessageEvent)=>void)|null=null;
  posted=0;terminated=0;active=true;throwOnPost=false;throwOnTerminate=false;
  constructor(readonly budget:ContextBudgetLedger,readonly inputAllowance=16*MiB) {
    assert.ok(budget.snapshot().used.inFlightBytes>=inputAllowance,'reserve before worker constructor can allocate');
  }
  postMessage(_request:{work:'context'}):void {
    this.posted++;
    if(this.throwOnPost) throw new Error('postMessage failed');
  }
  terminate():void {
    assert.ok(this.budget.snapshot().used.inFlightBytes>=this.inputAllowance,'termination precedes refund');
    this.terminated++;
    if(this.throwOnTerminate) throw new Error('termination failed');
    this.active=false;
  }
  complete():void {this.onmessage?.(new MessageEvent<void>('message'));}
}
function start(budget:ContextBudgetLedger,controller:AbortController,create:()=>ControlledWorker,read=()=>{},inputBytes=0):Promise<void> {
  return runContextWorker<{work:'context'},void,void>({request:{work:'context'},signal:controller.signal,inputBytes,
    createWorker:create,readReply:read,errorMessage:'Worker failed',cancelMessage:'Worker cancelled',ledger:budget});
}
function empty(budget:ContextBudgetLedger):void {
  assert.equal(budget.snapshot().reservations,0);
  assert.deepEqual(budget.snapshot().used,{inFlightBytes:0,decodedBytes:0,gpuBytes:0,textureBytes:0,entityIds:0});
}

test('#13091 context workers reserve before creation, cap four concurrent owners and refuse a fifth',async()=>{
  const budget=ledger(),controllers=Array.from({length:4},()=>new AbortController()),workers:ControlledWorker[]=[];
  const jobs=controllers.map(controller=>start(budget,controller,()=>{const worker=new ControlledWorker(budget);workers.push(worker);return worker;}));
  const settled=Promise.allSettled(jobs);
  assert.equal(budget.snapshot().used.inFlightBytes,64*MiB);assert.equal(budget.snapshot().used.decodedBytes,0);
  let extraConstructed=false;
  await assert.rejects(start(budget,new AbortController(),()=>{extraConstructed=true;return new ControlledWorker(budget);}),/inFlightBytes/);
  assert.equal(extraConstructed,false);assert.equal(workers.filter(w=>w.active).length,4);
  for(const controller of controllers)controller.abort(new Error('cancel'));
  const results=await settled;assert.ok(results.every(result=>result.status==='rejected'));
  assert.ok(workers.every(worker=>!worker.active&&worker.terminated===1));empty(budget);
});

test('#13091 successful result is interpreted only after termination and pending accounting release',async()=>{
  const budget=ledger(),controller=new AbortController();let worker:ControlledWorker|undefined;let reads=0;
  const job=start(budget,controller,()=>{worker=new ControlledWorker(budget);return worker;},()=>{
    assert.equal(worker?.active,false);empty(budget);reads++;
  });
  assert.equal(worker?.posted,1);worker?.complete();await job;
  assert.equal(reads,1);assert.equal(worker?.terminated,1);
  controller.abort();assert.equal(worker?.terminated,1);empty(budget);
});

test('#13091 postMessage, worker-error and reply-reader exceptions all terminate before refund',async()=>{
  for(const failure of ['post','error','reader','messageerror']) {
    const budget=ledger();let worker:ControlledWorker|undefined;
    const job=start(budget,new AbortController(),()=>{
      worker=new ControlledWorker(budget);worker.throwOnPost=failure==='post';return worker;
    },()=>{if(failure==='reader')throw new Error('reply rejected');});
    const rejected=assert.rejects(job,/failed|rejected|decoded/);
    if(failure==='error')worker?.onerror?.(new ErrorEvent('error',{message:'decode failed'}));
    if(failure==='messageerror')worker?.onmessageerror?.(new MessageEvent('messageerror'));
    if(failure==='reader')worker?.complete();
    await rejected;assert.equal(worker?.active,false);assert.equal(worker?.terminated,1);empty(budget);
  }
});

test('a worker whose script does not load says so without advising a reload (#14702)',async()=>{
  const budget=ledger();let worker:ControlledWorker|undefined;
  const job=start(budget,new AbortController(),()=>worker=new ControlledWorker(budget));
  worker?.onerror?.(new Event('error') as ErrorEvent);
  await assert.rejects(job,(error:Error)=>error.message.includes(resolve('viewerShell.missingFile.message'))&&!/reload/i.test(error.message));empty(budget);
});

test('a worker that crashes without a text does not blame a missing file (#14702)',async()=>{
  const budget=ledger();let worker:ControlledWorker|undefined;
  const job=start(budget,new AbortController(),()=>worker=new ControlledWorker(budget));
  worker?.onerror?.(new ErrorEvent('error'));
  await assert.rejects(job,(error:Error)=>!error.message.includes(resolve('viewerShell.missingFile.message')));empty(budget);
});

test('#13091 worker constructor failure and already stale abort cannot leak a pending reservation',async()=>{
  const budget=ledger();
  await assert.rejects(start(budget,new AbortController(),()=>{throw new Error('constructor failed');}),/constructor failed/);empty(budget);
  const controller=new AbortController();controller.abort(new Error('stale request'));
  let constructed=false;
  await assert.rejects(start(budget,controller,()=>{constructed=true;return new ControlledWorker(budget);}),/stale request/);
  assert.equal(constructed,false);empty(budget);
});

test('#13091 abort during worker construction terminates the owner without posting stale work',async()=>{
  const budget=ledger(),controller=new AbortController();let worker:ControlledWorker|undefined;
  const job=start(budget,controller,()=>{worker=new ControlledWorker(budget);controller.abort(new Error('stale during construction'));return worker;});
  await assert.rejects(job,/stale during construction/);
  assert.equal(worker?.posted,0);assert.equal(worker?.terminated,1);empty(budget);
});

test('#13091 failed worker termination remains charged and retryable through shared owner disposal',async()=>{
  const budget=ledger();let worker:ControlledWorker|undefined;let read=false;
  const job=start(budget,new AbortController(),()=>{worker=new ControlledWorker(budget);worker.throwOnTerminate=true;return worker;},()=>{read=true;});
  worker?.complete();await assert.rejects(job,AggregateError);
  assert.equal(read,false);assert.equal(worker?.active,true);
  assert.equal(budget.snapshot().used.inFlightBytes,16*MiB);
  if(worker)worker.throwOnTerminate=false;
  budget.dispose();assert.equal(worker?.active,false);assert.equal(worker?.terminated,2);empty(budget);
});

test('#13091 larger files consume their real pending allowance and invalid inputs never construct workers',async()=>{
  const budget=ledger();let worker:ControlledWorker|undefined;
  const job=start(budget,new AbortController(),()=>{worker=new ControlledWorker(budget,48*MiB);return worker;},()=>{},48*MiB);
  assert.equal(budget.snapshot().used.inFlightBytes,48*MiB);
  await assert.rejects(start(budget,new AbortController(),()=>new ControlledWorker(budget),()=>{},17*MiB),/inFlightBytes/);
  worker?.complete();await job;empty(budget);
  for(const input of [-1,NaN,Infinity,0.1,Number.MAX_SAFE_INTEGER+1]) {
    let constructed=false;
    await assert.rejects(start(budget,new AbortController(),()=>{constructed=true;return new ControlledWorker(budget);},()=>{},input),RangeError);
    assert.equal(constructed,false);empty(budget);
  }
});
