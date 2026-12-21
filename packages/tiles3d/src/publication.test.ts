/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

const artifactDirectory = new URL('../dist/metadata-wasm/', import.meta.url);
const hasArtifact = existsSync(new URL('ifc_lite_context_bg.wasm', artifactDirectory));
async function fixture(mode: 'missing' | 'invalid' | 'runnable'): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'tiles-metadata-publication-'));
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const workspace = JSON.parse(await readFile(new URL('../../../package.json', import.meta.url), 'utf8'));
  await writeFile(join(directory,'package.json'),JSON.stringify({name:'metadata-publication-fixture',version:'0.0.0',type:'module',packageManager:workspace.packageManager,scripts:{prepublishOnly:pkg.scripts.prepublishOnly}}));
  await mkdir(join(directory,'scripts'));
  await copyFile(new URL('../scripts/validate-metadata-publication.mjs', import.meta.url),join(directory,'scripts/validate-metadata-publication.mjs'));
  if(mode !== 'missing') {
    const output = join(directory,'dist/metadata-wasm');await mkdir(output,{recursive:true});
    await copyFile(new URL('ifc_lite_context.js',artifactDirectory),join(output,'ifc_lite_context.js'));
    await copyFile(new URL('ifc_lite_context.d.ts',artifactDirectory),join(output,'ifc_lite_context.d.ts'));
    if(mode==='runnable') await copyFile(new URL('ifc_lite_context_bg.wasm',artifactDirectory),join(output,'ifc_lite_context_bg.wasm'));
    else await writeFile(join(output,'ifc_lite_context_bg.wasm'),new Uint8Array([0,97,115,109,1,0,0,0]));
  }
  return directory;
}
function invoke(directory: string) {
  return spawnSync('pnpm',['run','prepublishOnly'],{cwd:directory,encoding:'utf8',timeout:15_000,env:{...process.env,CI:'true'}});
}
describe('#13091 metadata WASM publication lifecycle', () => {
  it('runs the configured prepublish hook and refuses a package without its exported WASM artifact',async()=>{
    const directory=await fixture('missing');
    try {const result=invoke(directory);expect(result.status).not.toBe(0);expect(result.stdout+result.stderr).toContain('publication refused: metadata WASM artifact');}
    finally {await rm(directory,{recursive:true,force:true});}
  });
  it('refuses a valid empty WASM module with no runnable metadata ABI',async()=>{
    const directory=await fixture('invalid');
    try {const result=invoke(directory);expect(result.status).not.toBe(0);expect(result.stdout+result.stderr).toContain('publication refused: metadata WASM artifact');}
    finally {await rm(directory,{recursive:true,force:true});}
  });
  it.skipIf(!hasArtifact)('accepts the real built decoder through the configured lifecycle (requires context WASM build)',async()=>{
    const directory=await fixture('runnable');
    try {const result=invoke(directory);expect(result.status,result.stdout+result.stderr).toBe(0);expect(result.stdout).toContain('present and runnable');}
    finally {await rm(directory,{recursive:true,force:true});}
  });
});
