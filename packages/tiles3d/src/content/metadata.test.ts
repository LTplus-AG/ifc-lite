/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { readTilesetRegion } from '../read.js';
import { contextWasmPath, skipWithoutContextWasm } from '../../test/context-wasm.js';
import { buildGlb, mapFetch, regionRad } from '../../test/support.js';

const skip = skipWithoutContextWasm();
// The source tree has no WASM in CI, so hand the reader the built one.
const metadataWasm = skip ? undefined : { bytes: new Uint8Array(readFileSync(contextWasmPath)) };

function content(options: { ids?: string[]; surface?: string[]; invalidOffsets?: boolean; twoTables?: boolean } = {}): Uint8Array {
  const positions = new Float32Array([0,0,0, 1,0,0, 0,0,-1, 2,0,0, 3,0,0, 2,0,-1]);
  const fid = new Uint8Array([0,0,0,1,1,1]);
  const arrays: Uint8Array[] = [new Uint8Array(positions.buffer), fid];
  const views: Array<{ buffer: number; byteOffset: number; byteLength: number }> = [];
  const add = (data: Uint8Array): number => { const id = arrays.length; arrays.push(data); return id; };
  const strings = (values: string[]): { values: number; stringOffsets: number; stringOffsetType: string } => {
    const encoded = values.map(s => new TextEncoder().encode(s));
    const bytes = new Uint8Array(encoded.reduce((n,b) => n+b.length,0)); const offsets = [0];
    let offset = 0;
    for (const value of encoded) { bytes.set(value,offset); offset += value.length; offsets.push(offset); }
    if (options.invalidOffsets) offsets[1] = 255;
    return { values: add(bytes), stringOffsets: add(new Uint8Array(offsets)), stringOffsetType: 'UINT8' };
  };
  const properties = { gml_id: strings(options.ids ?? ['DENW37AL1000eTuC','DENW37AL1000eTuC']), surface: strings(options.surface ?? ['WallSurface','RoofSurface']) };
  let offset = 0;
  for (const array of arrays) { views.push({ buffer:0,byteOffset:offset,byteLength:array.length }); offset += array.length; }
  const binary = new Uint8Array(offset); offset = 0;
  for (const array of arrays) { binary.set(array,offset); offset += array.length; }
  const primitive = { attributes:{ POSITION:0,_FEATURE_ID_0:1 }, extensions:{ EXT_mesh_features:{ featureIds:[{attribute:0,featureCount:2,propertyTable:0}] } } };
  return buildGlb({ asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[primitive, ...(options.twoTables ? [{ ...primitive, extensions:{EXT_mesh_features:{featureIds:[{attribute:0,featureCount:2,propertyTable:1}]}} }] : [])]}],
    accessors:[{bufferView:0,componentType:5126,count:6,type:'VEC3'},{bufferView:1,componentType:5121,count:6,type:'SCALAR'}],
    bufferViews:views,buffers:[{byteLength:binary.length}],extensionsUsed:['EXT_mesh_features','EXT_structural_metadata'],
    extensions:{ EXT_structural_metadata:{schema:{classes:{surface:{properties:{gml_id:{type:'STRING'},surface:{type:'STRING'}}}}},propertyTables:[{class:'surface',count:2,properties}, ...(options.twoTables ? [{class:'surface',count:2,properties}] : [])]} },
  },binary);
}
async function read(bytes: Uint8Array, options: Partial<Parameters<typeof readTilesetRegion>[0]> = {}) {
  return readTilesetRegion({ url:'https://fixture.test/root.json',region:{west:0,south:0,east:1,north:1},featureFilter:'tiles',
    fetch:mapFetch({'https://fixture.test/root.json':{asset:{version:'1.1'},root:{boundingVolume:{region:regionRad(0,0,1,1)},geometricError:0,content:{uri:'tile.glb'}}},'https://fixture.test/tile.glb':bytes}), metadataWasm, ...options });
}

describe.skipIf(skip)('#13091 explicit-tree structural metadata', () => {
  it('decodes actual Rust WASM tables and groups building surfaces without losing membership', async () => {
    const result = await read(content(), { metadataIdentityProperty:'gml_id' });
    expect(result.complete).toBe(true); expect(result.features).toHaveLength(1);
    const building = result.features[0];
    expect(building.sourceObjectId).toBe('DENW37AL1000eTuC');
    expect(building.indices).toHaveLength(6);
    expect(building.surfaces?.map(s => [s.featureId,s.attributes.surface,s.groups[0].start,s.groups[0].count])).toEqual([[0,'WallSurface',0,3],[1,'RoofSurface',3,3]]);
    expect(building.attributes).toEqual({ gml_id:'DENW37AL1000eTuC' });
  });
  it('keeps table/feature namespaces separate and preserves rows without grouping', async () => {
    const result = await read(content({twoTables:true}));
    expect(result.complete).toBe(true); expect(result.features).toHaveLength(4);
    expect(result.features.map(f => [f.surfaces?.[0].propertyTable,f.featureId])).toEqual([[0,0],[1,0],[0,1],[1,1]]);
  });
  it('reports malformed offsets as unsupported while retaining geometry and reducing completeness', async () => {
    const result = await read(content({invalidOffsets:true}));
    expect(result.complete).toBe(false); expect(result.features).toHaveLength(2);
    expect(result.issues.some(i => i.severity === 'unsupported' && i.message.includes('offset'))).toBe(true);
  });
  it('keeps prototype-looking building identities distinct and safe', async () => {
    const result = await read(content({ids:['__proto__','constructor']}),{metadataIdentityProperty:'gml_id'});
    expect(result.complete).toBe(true);
    expect(result.features.map(f => f.sourceObjectId)).toEqual(['__proto__','constructor']);
    expect(Object.getPrototypeOf(result.features[0].attributes)).toBe(Object.prototype);
  });
  it('reports a missing runtime as unsupported without discarding decoded meshes', async () => {
    const result = await read(content(),{decodeMetadata:async () => { throw new Error('WASM artifact unavailable'); }});
    expect(result.complete).toBe(false); expect(result.features).toHaveLength(2);
    expect(result.issues.some(i => i.message.includes('WASM artifact unavailable'))).toBe(true);
  });
});
