// SPDX-License-Identifier: MPL-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
const ids = Array.from({ length: 63 }, (_, i) => i + 1);
const guid = id => "'" + String(id).padStart(22, '0') + "'";
const prefixes = ['$', '.CENTI.', '.MILLI.'];

function fixture(unit) {
  const input = [unit];
  const lines = [`ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Placement checks'),'2;1');
FILE_NAME('placements.ifc','2026-01-01T00:00:00',('test'),('test'),'test','test','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCDIRECTION((0.,0.,1.));
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-6,#2,$);
#5=IFCSIUNIT(*,.LENGTHUNIT.,${prefixes[unit]},.METRE.);
#6=IFCUNITASSIGNMENT((#5));
#7=IFCPROJECT(${guid(7)},$,'Project',$,$,$,$,(#4),#6);
#8=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.,6.);
#9=IFCEXTRUDEDAREASOLID(#8,#2,#3,7.);
#10=IFCDIRECTION((0.,2.,0.));
#11=IFCDIRECTION((3.,4.,0.));
#12=IFCDIRECTION((0.,-1.,0.));
#13=IFCDIRECTION((1.,0.,0.));
#14=IFCBUILDING(${guid(14)},$,'Building',$,$,$,$,$,.ELEMENT.,$,$,$);
#15=IFCRELAGGREGATES(${guid(15)},$,$,$,#7,(#14));
#16=IFCRELAGGREGATES(${guid(16)},$,$,$,#14,(#700,#701,#702));`];
  for (const id of ids) {
    const parent = Math.floor(id / 2);
    const xyz = [id % 7, id % 11, id % 5];
    const turn = id % 4;
    input.push(parent, ...xyz, turn);
    const axes = ['$,$', '#3,#10', '#3,#11', '#12,#13'][turn];
    lines.push(`#${100+id}=IFCCARTESIANPOINT((${xyz.join('.,')}.));
#${200+id}=IFCAXIS2PLACEMENT3D(#${100+id},${axes});
#${300+id}=IFCLOCALPLACEMENT(${parent ? '#' + (300+parent) : '$'},#${200+id});
#${400+id}=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#9));
#${500+id}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${400+id}));
#${600+id}=IFCWALL(${guid(600+id)},$,'Wall',$,$,#${300+id},#${500+id},$,$);`);
  }
  for (const group of [0, 1, 2]) {
    const members = ids.filter(id => id % 3 === group);
    for (const id of members) input.push(700+group, id);
    lines.push(`#${700+group}=IFCBUILDINGSTOREY(${guid(700+group)},$,'Level',$,$,$,$,$,.ELEMENT.,$);
#${800+group}=IFCRELCONTAINEDINSPATIALSTRUCTURE(${guid(800+group)},$,$,$,(${members.map(id => '#' + (600+id))}),#${700+group});`);
  }
  return { text: lines.join('\n') + '\nENDSEC;\nEND-ISO-10303-21;\n', input };
}

function reference(dir, input) {
  writeFileSync(join(dir, 'input'), input.join('\n') + '\n');
  const out = execFileSync(join(dir, 'oracle'), ['input'], { cwd: dir, timeout: 5000, encoding: 'utf8' });
  const points = new Map(ids.map(id => [600+id, []]));
  const inverse = new Map(ids.map(id => [600+id, []]));
  let scale;
  for (const line of out.trim().split('\n')) {
    const [kind, ...fields] = line.split(' ');
    const [id, ...args] = fields.map(Number);
    if (kind === 'scale') scale = id / 1e6;
    else if (kind === 'point') points.get(600+id).push(args.map(n => n / 15625e6));
    else if (kind === 'inverse') inverse.get(600+id).push(...args);
    else assert.fail(line);
  }
  for (const corners of points.values()) assert.equal(corners.length, 8);
  for (const owners of inverse.values()) assert.equal(owners.length, 1);
  return { points, inverse, scale };
}

import { tmpdir } from 'node:os';
import { mkdirSync } from 'node:fs';
const dir = mkdtempSync(join(tmpdir(), 'blood-reference-'));
const out = resolve(process.argv[2]);
mkdirSync(out, {recursive:true});
try {
  for (const name of ['main.blood','package.blood']) copyFileSync(join(import.meta.dirname,name),join(dir,name));
  const blood = process.env.BLOOD || 'blood';
  assert.match(execFileSync(blood,['--version'],{encoding:'utf8'}),/^blood 0\.0\.26\b/);
  execFileSync(blood,['build','--release','-o',join(dir,'oracle')],{cwd:dir,timeout:60000});
  const expected = {};
  for (const [unit,key] of ['m','cm','mm'].entries()) {
    const {text,input} = fixture(unit);
    writeFileSync(join(out,key+'.ifc'),text);
    const {scale,points,inverse} = reference(dir,input);
    const gid = id => String(id).padStart(22,'0');
    expected[key] = {scale,walls:Object.fromEntries([...points].map(([id,xyz])=>[gid(id),{
      storey:gid(inverse.get(id)[0]), corners:xyz.map(([x,y,z])=>[x,-z,y])
    }]))};
  }
  writeFileSync(join(out,'expected.json'),JSON.stringify(expected)+'\n');
} finally { rmSync(dir,{recursive:true,force:true}); }
