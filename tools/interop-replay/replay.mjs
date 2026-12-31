// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const root=fileURLToPath(new URL('.',import.meta.url));
const file=p=>join(root,p);
const read=p=>JSON.parse(readFileSync(p,'utf8'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const pins=readFileSync(file('manifest.json'));
const suite=hash(pins);
const programs={semantic:'v1/benchmark.mjs',placements:'placements/score.mjs',volume:'geometry/score.py'};
const scratch=mkdtempSync(join(tmpdir(),'ifc-replay-'));
function score(track,results) {
  assert(Object.hasOwn(programs,track),'Unknown track');
  const path=join(scratch,'results.json');
  writeFileSync(path,JSON.stringify(results));
  const args=[file(programs[track]),path];
  if(track==='semantic') args.splice(1,0,'score');
  const proc=spawnSync(track==='volume'?process.env.PYTHON||'python3':process.execPath,args,
    {encoding:'utf8',timeout:30000,maxBuffer:8*1024*1024});
  if(proc.error) throw proc.error;
  assert([0,1].includes(proc.status),proc.stderr||proc.stdout);
  const report=JSON.parse(proc.stdout);
  if(track==="volume") { report.passed=report.pass; delete report.pass; }
  assert.equal(report.passed,proc.status===0);
  return report;
}
function receipt(track,engine,results) {
  assert(typeof engine==='string' && engine.trim(),'Give engine name and build');
  return {format:'ifc-replay/1',suite,track,engine,results,report:score(track,results)};
}
function output(r) {
  console.log(JSON.stringify(r));
  if(!r.report.passed) process.exitCode=1;
}
try {
  for(const [name,digest] of Object.entries(JSON.parse(pins))) {
    assert.equal(hash(readFileSync(file(name))),digest,'Changed file '+name);
  }
  const [cmd,...args]=process.argv.slice(2);
  if(cmd==='record' && args.length===3) {
    output(receipt(args[0],args[1],read(args[2])));
  } else if(cmd==='verify' && args.length===1) {
    const r=read(args[0]);
    const fresh=receipt(r.track,r.engine,r.results);
    assert.deepEqual(r,fresh,'Receipt differs from local replay');
    output({engine:r.engine,track:r.track,report:fresh.report});
  } else if(cmd==='check' && !args.length) {
    const regenerated=spawnSync(process.execPath,[file(programs.semantic),'generate',scratch]);
    assert.equal(regenerated.status,0);
    for(const name of ['expected.json','base.ifc','renumbered.ifc','reassigned.ifc'])
      assert(readFileSync(join(scratch,name)).equals(readFileSync(file('v1/fixtures/'+name))),name);
    for(const name of ['web-ifc','ifc-lite','ifcopenshell','placements','volume']) {
      const track=['placements','volume'].includes(name)?name:'semantic';
      const path=name==='volume'?'geometry/measurements.json':'tests/fixtures/'+name+'.json';
      output({suite,name,report:score(track,read(file(path)))});
    }
    for(const mutate of [x=>x.cm.scale=1,x=>delete x.m.walls[Object.keys(x.m.walls)[0]],
      x=>Object.values(x.mm.walls)[0].corners[0][0]+=0.001,
      x=>Object.values(x.cm.walls)[0].storey='wrong']) {
      const rows=read(file('tests/fixtures/placements.json'));
      mutate(rows);
      assert.equal(score('placements',rows).passed,false);
    }
  } else throw Error('Use check | record TRACK "ENGINE BUILD" RAW.json | verify RECEIPT.json');
} catch(error) {
  console.error(error.message);
  process.exitCode=2;
} finally { rmSync(scratch,{recursive:true,force:true}); }
