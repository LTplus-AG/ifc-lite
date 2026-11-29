/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import '@/test/setup-dom.js';
import { afterEach, it } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { IfcParser } from '@ifc-lite/parser';
import { DaluxBuildProvider } from '@ifc-lite/source-dalux';
import { PLUGIN_API_VERSION, type FileSourceProvider, type UploadResult } from '@ifc-lite/plugin-api';
import { render, click, cleanup } from '@/test/render';
import { fixtureModel, fixtureModels } from '@/test/store-fixture';
import { useViewerStore } from '@/store';
import { SourceHostProvider } from '@/services/sources/SourceHostProvider';
import { SourceWriteBackModels } from './SourceWriteBackAction';
import { SourceWriteBackDialog } from './SourceWriteBackDialog';
import { SourceWriteBackHost } from './SourceWriteBackHost';

const result: UploadResult = { ok:true, file:{id:'file',name:'House.ifc',containerId:'folder',currentRevisionId:'v2'},revision:{id:'v2',label:'Uploaded revision',createdAt:'2026-11-15T00:00:00Z'} };
async function setup(upload: NonNullable<FileSourceProvider['uploadFile']>) {
  const bytes=new TextEncoder().encode("ISO-10303-21;HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;DATA;#10=IFCWALL('0Wall00000000000000010',$,'Wall',$,$,$,$,$,$);ENDSEC;END-ISO-10303-21;");
  const store=await new IfcParser().parseColumnar(bytes.buffer,{disableWorkerScan:true});
  useViewerStore.setState({...fixtureModels({...fixtureModel('m'),name:'House.ifc',ifcDataStore:store}),mutationViews:new Map(),sourceTags:new Map([['m',{provider:'writeback-ui',projectId:'project',containerId:'folder',fileId:'file',revisionId:'v1',loadedAt:1}]])});
  const source:FileSourceProvider={manifest:{name:'writeback-ui',title:'UI source',api:PLUGIN_API_VERSION,auth:'preferences',permissions:{network:['source.example']},preferences:[],contributes:{fileSources:['./provider.ts']},capabilities:{containerListing:'direct-children',listFilesIsRecursive:false,revisionHistory:true,downloadHistoricalRevisions:false,changeDetection:false,search:false,writeBack:['new-version','new-file','new-location']}},
    listProjects:async()=>({items:[]}),listContainers:async()=>({items:[{id:'destination',name:'Chosen folder'}]}),listFiles:async()=>({items:[]}),download:async()=>{throw Error('No implicit download');},uploadFile:upload,
    listRevisions:async()=>({items:[{id:'v2',label:'Uploaded revision',createdAt:'2026-11-15'},{id:'v1',label:'Older history entry',createdAt:'2026-11-13'}]})};
  return source;
}
async function flush() { await act(async()=>{await new Promise(resolve=>setTimeout(resolve,0));}); }
function button(label:string):HTMLButtonElement {
  const node=[...document.querySelectorAll('button')].find(b=>b.textContent===label);assert.ok(node,`Missing button ${label}`);return node;
}
function radio(label:string):HTMLInputElement {
  const node=[...document.querySelectorAll('label')].find(l=>l.textContent===label)?.querySelector<HTMLInputElement>('input[type=radio]');assert.ok(node,`Missing option ${label}`);return node;
}
function confirm() { const checkbox=document.querySelector<HTMLInputElement>('input[type=checkbox]');assert.ok(checkbox);click(checkbox); }
afterEach(()=>{cleanup();useViewerStore.setState({models:new Map(),sourceTags:new Map(),mutationViews:new Map()});});

it('#9522 keeps local/read-only sources hidden and offers a write action for one loaded model',async()=>{
  const source=await setup(async()=>result);
  source.uploadFile=undefined;
  let ui=render(<SourceHostProvider additionalProviders={[()=>source]}><SourceWriteBackModels /></SourceHostProvider>);
  assert.equal(ui.querySelector('button'),null);cleanup();
  source.uploadFile=async()=>result;
  ui=render(<SourceHostProvider additionalProviders={[()=>source]}><SourceWriteBackModels /></SourceHostProvider>);
  assert.equal(ui.querySelector('button')?.getAttribute('aria-label'),'Save House.ifc to source');
  await act(async()=>{useViewerStore.getState().clearSourceTags();});assert.equal(ui.querySelector('button'),null);
});
it('#9522 opening a dialog never writes; confirmation sends once and shows the created revision/history',async()=>{
  let writes=0;const source=await setup(async()=>{writes++;return result;});
  render(<SourceHostProvider additionalProviders={[()=>source]}><SourceWriteBackDialog modelId="m" onClose={()=>{}} /></SourceHostProvider>);
  assert.equal(writes,0);assert.equal(button('Confirm and save').disabled,true);
  assert.match(document.querySelector('input[type=checkbox]')?.closest('label')?.textContent??'',/not atomically[^.]*can go undetected/,'the confirmation states the non-atomic check/write window');
  confirm();click(button('Confirm and save'));await flush();
  assert.equal(writes,1);assert.match(document.body.textContent??'',/Uploaded revision/);assert.match(document.body.textContent??'',/Older history entry/);
  assert.equal(useViewerStore.getState().sourceTags.get('m')?.revisionId,'v2');
});

it('#9522 shows the saved revision and reports unavailable history when the source cannot list revisions', async () => {
  const source = await setup(async () => result);
  source.listRevisions = undefined;
  render(<SourceHostProvider additionalProviders={[() => source]}><SourceWriteBackDialog modelId="m" onClose={() => {}} /></SourceHostProvider>);

  confirm();
  click(button('Confirm and save'));
  await flush();

  const dialog = document.querySelector('[role="dialog"]');
  assert.ok(dialog);
  assert.match(dialog.textContent ?? '', /Uploaded revision/);
  assert.match(dialog.textContent ?? '', /This source does not provide version history/);
  assert.equal(dialog.querySelector('section[aria-label="Saved file revision history"]'), null);
});

it('#10418 preserves calendar dates while formatting timestamps in the viewer timezone', async () => {
  const previousTimezone = process.env.TZ;
  try {
    process.env.TZ = 'America/Los_Angeles';
    const source = await setup(async () => result);
    render(<SourceHostProvider additionalProviders={[() => source]}><SourceWriteBackDialog modelId="m" onClose={() => {}} /></SourceHostProvider>);

    confirm();
    click(button('Confirm and save'));
    await flush();

    const revisions = document.querySelectorAll('section[aria-label="Saved file revision history"] li');
    assert.deepEqual(Array.from(revisions, row => row.textContent), [
      'Uploaded revision · Nov 14, 2026',
      'Older history entry · Nov 13, 2026',
    ]);
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }
});

it('#9522 exposes a stale-base conflict without a retry or provenance change',async()=>{
  let writes=0;const source=await setup(async()=>{writes++;return {ok:false,conflict:{kind:'stale-base',currentRevisionId:'v3'}};});
  render(<SourceHostProvider additionalProviders={[()=>source]}><SourceWriteBackDialog modelId="m" onClose={()=>{}} /></SourceHostProvider>);
  confirm();click(button('Confirm and save'));await flush();
  assert.equal(writes,1);assert.match(document.body.textContent??'',/source has a newer revision/);assert.equal(button('Confirm and save').disabled,true);
  assert.equal(useViewerStore.getState().sourceTags.get('m')?.revisionId,'v1');
  click(radio('A new file in the same folder'));
  assert.doesNotMatch(document.body.textContent??'',/source has a newer revision/,'a new destination clears the old conflict');
});
it('#9522 model replacement while the dialog is open disables outward writing',async()=>{
  let writes=0;const source=await setup(async()=>{writes++;return result;});
  render(<SourceHostProvider additionalProviders={[()=>source]}><SourceWriteBackDialog modelId="m" onClose={()=>{}} /></SourceHostProvider>);
  confirm();await act(async()=>{useViewerStore.setState({models:new Map()});});
  assert.equal(button('Confirm and save').disabled,true);click(button('Confirm and save'));await flush();assert.equal(writes,0);
});
it('#9522 new-location requires an actual chosen provider folder and renewed confirmation',async()=>{
  let target:Parameters<NonNullable<FileSourceProvider['uploadFile']>>[1]|undefined;
  const source=await setup(async(_ctx,value)=>{target=value;return result;});
  render(<SourceHostProvider additionalProviders={[()=>source]}><SourceWriteBackDialog modelId="m" onClose={()=>{}} /></SourceHostProvider>);
  confirm();click(radio('A new file in another folder'));await flush();
  assert.equal(button('Confirm and save').disabled,true);
  click(button('Chosen folder'));await flush();click(button('Use this folder'));confirm();click(button('Confirm and save'));await flush();
  assert.deepEqual(target,{mode:'new-location',projectId:'project',containerId:'destination',fileName:'House-edited.ifc'});
});

it('#9522 the loaded-model action opens the global dialog through the real source host',async()=>{
  let writes=0;const source=await setup(async()=>{writes++;return result;});
  const ui=render(<SourceHostProvider additionalProviders={[()=>source]}><SourceWriteBackHost /><SourceWriteBackModels /></SourceHostProvider>);
  const action=ui.querySelector('button');assert.ok(action);click(action);
  for(let attempt=0;attempt<100&&!document.querySelector('[role="dialog"]');attempt++)await flush();
  assert.ok(document.querySelector('[role="dialog"]'),'The actual model action opens Save to source');
  assert.equal(button('Confirm and save').disabled,true);assert.equal(writes,0);
});

it('#9522 the suggested new-file name keeps the model name and passes the save path\'s own filename check',async()=>{
  let target:Parameters<NonNullable<FileSourceProvider['uploadFile']>>[1]|undefined;
  const source=await setup(async(_ctx,value)=>{target=value;return result;});
  useViewerStore.setState(state=>({models:new Map([['m',{...state.models.get('m')!,name:'Haus (Rev 3).ifc'}]])}));
  render(<SourceHostProvider additionalProviders={[()=>source]}><SourceWriteBackDialog modelId="m" onClose={()=>{}} /></SourceHostProvider>);
  click(radio('A new file in the same folder'));confirm();click(button('Confirm and save'));await flush();
  assert.deepEqual(target,{mode:'new-file',projectId:'project',containerId:'folder',fileName:'Haus (Rev 3)-edited.ifc'});
});

it('#9522 a display name without .ifc still suggests a valid IFC filename',async()=>{
  let target:Parameters<NonNullable<FileSourceProvider['uploadFile']>>[1]|undefined;
  const source=await setup(async(_ctx,value)=>{target=value;return result;});
  useViewerStore.setState(state=>({models:new Map([['m',{...state.models.get('m')!,name:'House',sourceFile:new File([],'House.ifc')}]])}));
  render(<SourceHostProvider additionalProviders={[()=>source]}><SourceWriteBackDialog modelId="m" onClose={()=>{}} /></SourceHostProvider>);
  click(radio('A new file in the same folder'));confirm();click(button('Confirm and save'));await flush();
  assert.equal(target?.mode==='new-file'?target.fileName:undefined,'House-edited.ifc');
});

it('#9522 a stalled upload can be cancelled, which aborts it and frees the dialog',async()=>{
  let aborted=false;
  const source=await setup((_ctx,_target,_bytes,options)=>new Promise<UploadResult>((_resolve,reject)=>{
    options?.signal?.addEventListener('abort',()=>{aborted=true;reject(new DOMException('signal is aborted without reason','AbortError'));});
  }));
  render(<SourceHostProvider additionalProviders={[()=>source]}><SourceWriteBackDialog modelId="m" onClose={()=>{}} /></SourceHostProvider>);
  confirm();click(button('Confirm and save'));await flush();
  assert.equal(button('Close').disabled,true);
  click(button('Cancel upload'));await flush();
  assert.equal(aborted,true);assert.equal(button('Close').disabled,false);
  assert.match(document.body.textContent??'',/Save failed: the upload was cancelled\./);
  assert.equal(useViewerStore.getState().sourceTags.get('m')?.revisionId,'v1');
});

it('#9522 new-location never offers a container that refuses uploads as the destination',async()=>{
  const source=await setup(async()=>result);
  source.listContainers=async(_ctx,_project,parent)=>({items:parent?[{id:'area::folder',name:'Real folder',parentId:'area'}]:[{id:'area',name:'File area',acceptsUploads:false}]});
  render(<SourceHostProvider additionalProviders={[()=>source]}><SourceWriteBackDialog modelId="m" onClose={()=>{}} /></SourceHostProvider>);
  click(radio('A new file in another folder'));await flush();
  click(button('File area'));await flush();
  assert.equal([...document.querySelectorAll('button')].some(b=>b.textContent==='Use this folder'),false,'an upload-refusing container is not a destination');
  click(button('Real folder'));await flush();
  assert.ok(button('Use this folder'));
});

it('#11609 omits the same-folder save for a model loaded from a Dalux area root', async () => {
  const source = await setup(async () => result);
  source.canCreateFileIn = new DaluxBuildProvider().canCreateFileIn;
  const tag = useViewerStore.getState().sourceTags.get('m');
  assert.ok(tag);
  useViewerStore.getState().setSourceTag('m', { ...tag, containerId: 'file-area' });

  render(<SourceHostProvider additionalProviders={[() => source]}><SourceWriteBackDialog modelId="m" onClose={() => {}} /></SourceHostProvider>);
  const options = [...document.querySelectorAll('input[type="radio"]')].map(input => input.closest('label')?.textContent);
  assert.deepEqual(options, ['A new version of the original file', 'A new file in another folder']);
});

it('#9522 a destination the provider refuses says nothing was uploaded, not that a file may exist',async()=>{
  let writes=0;const source=await setup(async()=>{writes++;return {ok:false,conflict:{kind:'destination-refused',reason:'Choose a folder inside the file area.'}};});
  render(<SourceHostProvider additionalProviders={[()=>source]}><SourceWriteBackDialog modelId="m" onClose={()=>{}} /></SourceHostProvider>);
  click(radio('A new file in the same folder'));confirm();click(button('Confirm and save'));await flush();
  assert.equal(writes,1);
  assert.match(document.body.textContent??'',/Nothing was uploaded: Choose a folder inside the file area\./);
  assert.doesNotMatch(document.body.textContent??'',/does not always mean no file was created/);
  assert.equal(useViewerStore.getState().sourceTags.get('m')?.revisionId,'v1');
});

it('#11651 shows a committed save without a verified revision and leaves the model linked to its loaded revision', async () => {
  let writes = 0;
  const source = await setup(async () => {
    writes++;
    return { ...result, revision: null };
  });
  render(<SourceHostProvider additionalProviders={[() => source]}><SourceWriteBackDialog modelId="m" onClose={() => {}} /></SourceHostProvider>);
  const before = useViewerStore.getState().sourceTags.get('m');
  confirm();
  click(button('Confirm and save'));
  await flush();
  assert.equal(writes, 1);
  assert.match(document.body.textContent ?? '', /Saved to source/);
  assert.match(document.querySelector('[role=alert]')?.textContent ?? '', /revision could not be verified.*Reload the saved file/);
  assert.ok(![...document.querySelectorAll('button')].some(item => item.textContent === 'Confirm and save'));
  assert.deepEqual(useViewerStore.getState().sourceTags.get('m'), before);
});
