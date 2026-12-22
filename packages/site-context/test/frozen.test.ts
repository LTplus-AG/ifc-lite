/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { configureCrsLoaders } from '@ifc-lite/geo';
import * as context from '../src/index.js';
import type { ContextSnapshot } from '../src/snapshot-types.js';
import { stubGeodata } from './stub-geodata.js';

/** #13091: a declared metre triangle and explicit rights; tests prove the frozen byte/declaration contract. */
function sample(): ContextSnapshot {
  return {
    frame: { crs: 'EPSG:25832', verticalCrs: 'EPSG:5783', origin: [458875,5438350,112], axes: 'east-north-up', unit: 'metre' },
    requiredCapabilities: ['source-provenance','usage-policy'],
    sources: [{ id: 'original-source', providerId: 'fixture', datasetId: 'triangle', release: 'release-1',
      frame: { crs: 'EPSG:25832', verticalCrs: 'EPSG:5783', horizontalUnitToMetres: 1, verticalUnitToMetres: 1, axes: ['east','north','up'] },
      operation: { kind: 'identity', description: 'Source offsets are already in the stated metre frame.', accuracyMetres: 0 },
      rights: { display: 'allow', analysis: 'unknown', export: 'allow', offline: 'allow', cache: 'allow' },
      provenance: { terms: 'https://fixture.test/terms', sourceRevision: 'source-1' },
    }],
    layers: [{ kind: 'buildings', complete: false, attribution: [], issues: [{ code: 'missing-source-tile',severity: 'warning',message: 'One source tile was missing.' }],
      coverage: { status: 'partial',requestedExtent: [0,0,2,2],receivedExtent: [0,0,1,1],reasons: ['Missing source tile.'] },
      features: [{ id: 'building:1',sourceId: 'original-source',sourceObjectId: 'source-building:1',ifcType: 'IfcBuilding',name: 'triangle',origin: [458875,5438350,112],attributes: { Name: 'source name' },provenance: { surface: 'RoofSurface' },
        mesh: { positions: new Float32Array([0,0,0,1,0,0,0,1,0]),normals: new Float32Array([0,0,1,0,0,1,0,0,1]),indices: new Uint32Array([0,1,2]) } }],
    }],
  };
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('test object expected');
  return value as Record<string, unknown>;
}
function alterContainer(bytes: Uint8Array, edit: (value: Record<string, unknown>) => void): Uint8Array {
  const length = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(12,true);
  const json = record(JSON.parse(new TextDecoder().decode(bytes.subarray(20,20+length)))); edit(json);
  const encoded = new TextEncoder().encode(JSON.stringify(json)); const padded = Math.ceil(encoded.length/4)*4;
  const output = new Uint8Array(20+padded+bytes.length-20-length).fill(32);
  output.set(bytes.subarray(0,20));output.set(encoded,20);output.set(bytes.subarray(20+length),20+padded);
  const header = new DataView(output.buffer);header.setUint32(8,output.length,true);header.setUint32(12,padded,true);return output;
}

describe('#13091 frozen rendered context package', () => {
  it('hashes exact geometry bytes and keeps package completeness separate from partial query coverage', async () => {
    const original = sample(); const bytes = await context.encodeContextSnapshotGlb(original);
    const manifest = await context.freezeContextSnapshot(bytes);
    expect(manifest.contentId).toBe(`sha256:${manifest.blob.sha256}`);
    const independent = new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes)));
    expect(manifest.blob.sha256).toBe([...independent].map(v=>v.toString(16).padStart(2,'0')).join(''));
    expect(manifest.replay).toMatchObject({ packageComplete: true, rawTransformationReproducible: false, imagesAndTextures: 'unsupported-not-packaged' });
    expect(manifest.layers[0].coverage).toEqual(original.layers[0].coverage);
    expect(manifest.sources).toEqual(original.sources);
    const replay = await context.verifyFrozenContextSnapshot(bytes,JSON.stringify(manifest));
    expect(replay).toEqual(original);
    expect(replay.sources[0].rights.analysis).toBe('unknown');
    expect(replay.layers[0].complete).toBe(false);
  });
  it('freezes a snapshot with almost 16 MiB of JSON', async () => {
    const original = sample(); const [layer] = original.layers; const [feature] = layer.features;
    layer.features = Array.from({ length: 17 }, (_, i) => ({ ...feature, id: `building:${i}`, name: 'x'.repeat(480_000), mesh: null }));
    const bytes = await context.encodeContextSnapshotGlb(original);
    const manifest = await context.freezeContextSnapshot(bytes);
    expect((await context.verifyFrozenContextSnapshot(bytes, JSON.stringify(manifest))).layers[0].features).toHaveLength(17);
  }, 60_000);
  it('rejects byte tampering before accepting geometry or metadata', async () => {
    const bytes = await context.encodeContextSnapshotGlb(sample()); const manifest = await context.freezeContextSnapshot(bytes);
    const changed = bytes.slice();changed[changed.length-1]^=1;
    await expect(context.verifyFrozenContextSnapshot(changed,JSON.stringify(manifest))).rejects.toThrow(/SHA-256/);
  });
  it.each(['frame','rights','operation','coverage','replay'] as const)('rejects changed %s declarations despite an unchanged content digest', async field => {
    const bytes = await context.encodeContextSnapshotGlb(sample()); const manifest = await context.freezeContextSnapshot(bytes);
    if(field==='frame') manifest.frame.origin[0]+=1;
    if(field==='rights') manifest.sources[0].rights.analysis='allow';
    if(field==='operation') manifest.sources[0].operation.description='Different operation';
    if(field==='coverage') manifest.layers[0].coverage.receivedExtent=[0,0,2,2];
    if(field==='replay') record(manifest.replay).rawTransformationReproducible=true;
    await expect(context.verifyFrozenContextSnapshot(bytes,JSON.stringify(manifest))).rejects.toThrow(/declarations differ/);
  });
  it.each(['export','offline','cache'] as const)('requires explicit %s permission without upgrading unknown or denied rights', async use => {
    for(const permission of ['unknown','deny'] as const) {
      const document=sample();document.sources[0].rights[use]=permission;
      const bytes=await context.encodeContextSnapshotGlb(document);
      await expect(context.freezeContextSnapshot(bytes)).rejects.toThrow(`allow ${use}`);
    }
  });
  it('refuses missing source permissions in the actual bytes rather than trusting manifest assertions', async () => {
    const bytes=await context.encodeContextSnapshotGlb(sample());
    const missing=alterContainer(bytes,json=>{
      const metadata=record(record(record(json.asset).extras).ifcLiteSiteContext);
      if(!Array.isArray(metadata.sources)) throw new Error('test sources expected');
      delete record(metadata.sources[0]).rights;
    });
    await expect(context.freezeContextSnapshot(missing)).rejects.toThrow(/rights/);
  });
  it('refuses legacy files whose source permissions were not recorded', async () => {
    const document=await context.buildSiteContext({centre:{x:2600000,y:1200000},radius:5,resolution:5,layers:['terrain'],geodata:stubGeodata()});
    await expect(context.freezeContextSnapshot(context.encodeSiteContextGlb(document))).rejects.toThrow(/legacy source permissions are unknown/);
  });
  it('replays converted or unknown operations without asserting unavailable grid/raw-source reproducibility or fetching', async () => {
    const document=sample();document.sources[0].operation={kind:'unknown',description:'Original grid was not recorded.',accuracyMetres:null};
    document.sources[0].provenance.grid='not-packaged';
    const bytes=await context.encodeContextSnapshotGlb(document);
    const fetch=vi.spyOn(globalThis,'fetch').mockRejectedValue(new Error('unexpected fetch'));
    const definitionLoader=vi.fn(async()=>{throw new Error('unexpected CRS loader');});
    configureCrsLoaders({epsgDefinition:definitionLoader});
    try {
      const manifest=await context.freezeContextSnapshot(bytes);
      const replay=await context.verifyFrozenContextSnapshot(bytes,JSON.stringify(manifest));
      expect(replay.sources[0].operation.kind).toBe('unknown');
      expect(manifest.replay.rawTransformationReproducible).toBe(false);
      expect(fetch).not.toHaveBeenCalled();expect(definitionLoader).not.toHaveBeenCalled();
    } finally {configureCrsLoaders({});fetch.mockRestore();}
  });
  it('rejects external assets, embedded images and textured materials instead of claiming they are frozen', async () => {
    const bytes=await context.encodeContextSnapshotGlb(sample());
    const changes: Array<(json:Record<string,unknown>)=>void> = [
      json=>{json.buffers=[{byteLength:4,uri:'https://fixture.test/mutable.bin'}];},
      json=>{json.images=[{uri:'https://fixture.test/image.jpg'}];},
      json=>{json.images=[{bufferView:0,mimeType:'image/png'}];},
      json=>{json.materials=[{pbrMetallicRoughness:{baseColorTexture:{index:0}}}];},
    ];
    for(const change of changes) await expect(context.freezeContextSnapshot(alterContainer(bytes,change))).rejects.toThrow(/external|images|textured/);
  });
  it('rejects signed URLs and credentials already embedded in source metadata', async () => {
    const document=sample();document.sources[0].provenance.asset='https://fixture.test/model?X-Amz-Signature=secret';
    await expect(context.freezeContextSnapshot(await context.encodeContextSnapshotGlb(document))).rejects.toThrow(/signed URLs/);
    for (const field of ['Authorization', 'token', 'secret', 'signature', 'credential']) {
      document.sources[0].provenance = { [field]: 'secret-value' };
      await expect(context.freezeContextSnapshot(await context.encodeContextSnapshotGlb(document))).rejects.toThrow(/credential fields/);
    }
  });
  it('bounds oversized input, serialized manifests and nesting before parsing or copying', async () => {
    await expect(context.freezeContextSnapshot(new Uint8Array(128*1024*1024+1))).rejects.toThrow(/128 MiB/);
    const bytes=await context.encodeContextSnapshotGlb(sample());
    await expect(context.verifyFrozenContextSnapshot(bytes,' '.repeat(1024*1024+1))).rejects.toThrow(/1 MiB/);
    await expect(context.verifyFrozenContextSnapshot(bytes,'['.repeat(129)+'0'+']'.repeat(129))).rejects.toThrow(/nesting/);
  });
  it('accepts manifest object-key reordering while preserving exact source strings', async () => {
    const bytes=await context.encodeContextSnapshotGlb(sample());const manifest=await context.freezeContextSnapshot(bytes);
    const reordered=Object.fromEntries(Object.entries(manifest).reverse());
    expect((await context.verifyFrozenContextSnapshot(bytes,JSON.stringify(reordered))).sources[0].id).toBe('original-source');
  });
});
