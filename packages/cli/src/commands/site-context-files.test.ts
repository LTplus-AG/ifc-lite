/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { link, mkdtemp, open, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as context from '@ifc-lite/site-context';
import { siteContextCommand } from './site-context.js';

// #13091: real local parser/frozen-byte I/O through the public CLI command.
let directory: string;
let stdout: string;
let stderr: string;
class Exit extends Error {}
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ifc-context-files-')); stdout = ''; stderr = '';
  vi.spyOn(process.stdout, 'write').mockImplementation(chunk => { stdout += String(chunk); return true; });
  vi.spyOn(process.stderr, 'write').mockImplementation(chunk => { stderr += String(chunk); return true; });
  vi.spyOn(process, 'exit').mockImplementation(() => { throw new Exit(); });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => { throw new Error('local context command attempted network'); });
});
afterEach(async () => { vi.restoreAllMocks(); await rm(directory, { recursive: true, force: true }); });

function cityJson(): string {
  return JSON.stringify({ type: 'CityJSON', version: '2.0',
    metadata: { referenceSystem: 'https://www.opengis.net/def/crs/EPSG/0/7415' },
    vertices: [[85000,447000,4],[85004,447000,4],[85000,447003,4]],
    CityObjects: { 'source-building': { type: 'Building', attributes: { Name: 'Local source' }, geometry: [{
      type: 'MultiSurface', lod: '2.2', boundaries: [[[0,1,2]]], semantics: { surfaces: [{type:'RoofSurface'}], values:[0] },
    }] } },
  });
}
async function permittedGlb(): Promise<Uint8Array> {
  const snapshot = context.contextSnapshotFromSiteContext({
    crs: 'EPSG:2056', verticalCrs: 'EPSG:5728', origin: [2600000,1200000,0],
    layers: [{ kind: 'terrain', complete: false, attribution: [], issues: [{ code:'missing-region',severity:'warning',message:'One region missing' }],
      features: [{ id:'owned-triangle',ifcType:'IfcGeographicElement',name:'Owned synthetic triangle',origin:[2600000,1200000,0],attributes:{},provenance:{},
        mesh:{positions:new Float32Array([0,0,0,1,0,0,0,1,0]),normals:new Float32Array([0,0,1,0,0,1,0,0,1]),indices:new Uint32Array([0,1,2])} }],
    }],
  });
  for (const source of snapshot.sources) source.rights = {display:'allow',analysis:'unknown',export:'allow',offline:'allow',cache:'allow'};
  return context.encodeContextSnapshotGlb(snapshot);
}

it('imports CityJSON through Rust and retains source identity, geometry and unknown permissions', async () => {
  const input = join(directory,'source.city.json'), output = join(directory,'context.glb');
  const original = cityJson(); await writeFile(input, original);
  await siteContextCommand(['--import-city-model',input,'--out',output,'--json']);
  const report = JSON.parse(stdout);
  expect(report).toMatchObject({format:'CityJSON',objects:1,complete:true,frame:{crs:'EPSG:28992',verticalCrs:'EPSG:5709'}});
  expect(await readFile(input,'utf8')).toBe(original);
  const snapshot = await context.decodeContextSnapshotGlb(await readFile(output));
  expect(snapshot.layers[0].features[0].sourceObjectId).toBe('source-building');
  expect(snapshot.layers[0].features[0].mesh?.indices.length).toBe(3);
  expect(snapshot.sources[0].id).toMatch(/^sha256:[a-f0-9]{64}$/);
  expect(Object.values(snapshot.sources[0].rights)).toEqual(Array(5).fill('unknown'));
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

it('routes .gml through the real CityGML parser and writes the format-2 snapshot', async () => {
  const input=join(directory,'source.gml'),output=join(directory,'context.glb');
  await writeFile(input,'<c:CityModel xmlns:c="http://www.opengis.net/citygml/2.0" xmlns:b="http://www.opengis.net/citygml/building/2.0" xmlns:g="http://www.opengis.net/gml"><g:boundedBy><g:Envelope srsName="EPSG:25832"/></g:boundedBy><c:cityObjectMember><b:Building g:id="gml-building"><b:boundedBy><b:RoofSurface><b:lod2MultiSurface><g:MultiSurface><g:surfaceMember><g:Polygon><g:exterior><g:LinearRing><g:posList>458875 5438350 112 458879 5438350 112 458875 5438353 112 458875 5438350 112</g:posList></g:LinearRing></g:exterior></g:Polygon></g:surfaceMember></g:MultiSurface></b:lod2MultiSurface></b:RoofSurface></b:boundedBy></b:Building></c:cityObjectMember></c:CityModel>');
  await siteContextCommand(['--import-city-model',input,'--out',output,'--json']);
  expect(JSON.parse(stdout)).toMatchObject({format:'CityGML',objects:1,frame:{crs:'EPSG:25832',verticalCrs:null}});
  const snapshot=await context.decodeContextSnapshotGlb(await readFile(output));
  expect(snapshot.layers[0].features[0].sourceObjectId).toBe('gml-building');
  expect(globalThis.fetch).not.toHaveBeenCalled();
});

it.each(['same','relative','symlink','hardlink'] as const)('refuses %s input/output aliases before altering source bytes', async alias => {
  const input=join(directory,'source.city.json'); const original=cityJson(); await writeFile(input,original);
  let output=input;
  if(alias==='relative')output=join(directory,'.','source.city.json');
  if(alias==='symlink'){output=join(directory,'alias.glb');await symlink(input,output);}
  if(alias==='hardlink'){output=join(directory,'alias.glb');await link(input,output);}
  await expect(siteContextCommand(['--import-city-model',input,'--out',output])).rejects.toBeInstanceOf(Exit);
  expect(stderr).toContain('must not overwrite the import input'); expect(await readFile(input,'utf8')).toBe(original);
});

it('preserves an existing output when source parsing fails', async () => {
  const input=join(directory,'bad.json'),output=join(directory,'old.glb');
  await writeFile(input,'not CityJSON');await writeFile(output,'keep existing output');
  await expect(siteContextCommand(['--import-city-model',input,'--out',output])).rejects.toBeInstanceOf(Exit);
  expect(await readFile(output,'utf8')).toBe('keep existing output');
});

it('freezes and verifies exact permitted bytes offline while retaining partial coverage', async () => {
  const input=join(directory,'context.glb'),output=join(directory,'frozen');const bytes=await permittedGlb();await writeFile(input,bytes);
  await siteContextCommand(['--freeze',input,'--out',output,'--json']);
  expect(JSON.parse(stdout)).toMatchObject({directory:output,scope:'rendered-snapshot',rawTransformationReproducible:false});
  expect(await readFile(join(output,'snapshot.glb'))).toEqual(Buffer.from(bytes));
  expect((await readdir(output)).sort()).toEqual(['manifest.json','snapshot.glb']);stdout='';
  await siteContextCommand(['--verify-frozen',output,'--json']);
  expect(JSON.parse(stdout)).toMatchObject({valid:true,layers:[{kind:'terrain',complete:false}]});
  expect(globalThis.fetch).not.toHaveBeenCalled();
  const changed=await readFile(join(output,'snapshot.glb'));changed[changed.length-1]^=1;await writeFile(join(output,'snapshot.glb'),changed);
  stdout='';await expect(siteContextCommand(['--verify-frozen',output,'--json'])).rejects.toBeInstanceOf(Exit);
  expect(stderr).toContain('SHA-256');expect(stdout).toBe('');
});

it('does not replace an existing frozen directory or create a directory for unknown rights', async () => {
  const input=join(directory,'context.glb'),output=join(directory,'frozen');await writeFile(input,await permittedGlb());
  await siteContextCommand(['--freeze',input,'--out',output]);
  const before=await readFile(join(output,'manifest.json'));
  await expect(siteContextCommand(['--freeze',input,'--out',output])).rejects.toMatchObject({code:'EEXIST'});
  expect(await readFile(join(output,'manifest.json'))).toEqual(before);
  const snapshot=await context.decodeContextSnapshotGlb(await readFile(input));snapshot.sources[0].rights.offline='unknown';
  await writeFile(input,await context.encodeContextSnapshotGlb(snapshot));const refused=join(directory,'refused');
  await expect(siteContextCommand(['--freeze',input,'--out',refused])).rejects.toBeInstanceOf(Exit);
  expect(await readdir(directory)).not.toContain('refused');
});

it.each([
  ['--import-city-model','absent.json'],
  ['--import-city-model','absent.json','--out','result.glb','--offline'],
  ['--import-city-model','absent.json','--out','result.glb','--format','2'],
  ['--freeze','absent.glb'],
  ['--freeze','absent.glb','--out','frozen','--inspect','other.glb'],
  ['--freeze','absent.glb','--out','frozen','--verify-frozen','existing'],
  ['--verify-frozen','absent','--out','result'],
  ['--verify-frozen','absent','--offline'],
])('refuses offline command argument conflicts before opening files: %s', async (...args) => {
  await expect(siteContextCommand(args)).rejects.toBeInstanceOf(Exit);
  expect(await readdir(directory)).toEqual([]);expect(globalThis.fetch).not.toHaveBeenCalled();
});

it('bounds import files and frozen manifests and refuses non-regular input', async () => {
  const input=join(directory,'large.city.json');const handle=await open(input,'w');
  try{await handle.truncate(64*1024*1024+1);}finally{await handle.close();}
  await expect(siteContextCommand(['--import-city-model',input,'--out',join(directory,'result.glb')])).rejects.toBeInstanceOf(Exit);
  expect(stderr).toContain('64 MiB limit');
  await expect(siteContextCommand(['--import-city-model',directory,'--out',join(directory,'result.glb')])).rejects.toBeInstanceOf(Exit);
  expect(stderr).toContain('regular local file');
  const packageDir=join(directory,'package');const good=join(directory,'context.glb');await writeFile(good,await permittedGlb());
  await siteContextCommand(['--freeze',good,'--out',packageDir]);const manifest=await open(join(packageDir,'manifest.json'),'w');
  try{await manifest.truncate(1024*1024+1);}finally{await manifest.close();}
  await expect(siteContextCommand(['--verify-frozen',packageDir])).rejects.toBeInstanceOf(Exit);
  expect(stderr).toContain('1 MiB limit');
});
