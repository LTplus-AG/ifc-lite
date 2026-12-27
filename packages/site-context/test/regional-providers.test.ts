/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, expect, it, vi } from 'vitest';
import { prepareBasemapContext, fetchThreeDBagBuilding, planContext, contextSnapshotFromCityModel } from '../src/index.js';
import { BASEMAP_CONTEXT_CATALOG } from '../src/providers/basemap.js';
import { THREE_D_BAG_CONTEXT_CATALOG } from '../src/providers/three-d-bag.js';
import type { CityModelData } from '../src/city-model.js';

const BAG = 'NL.IMBAG.Pand.1655100000500568';
function envelope() {
  return { id: BAG, links: [{ rel: 'next', href: 'https://evil.test/next' }],
    metadata: { type: 'CityJSON', version: '2.0', metadata: { referenceSystem: 'https://www.opengis.net/def/crs/EPSG/0/7415' }, transform: { scale: [0.001,0.001,0.001], translate: [91447.4215,398435.80225,0] }, vertices: [], CityObjects: {} },
    feature: { type: 'CityJSONFeature', id: BAG, vertices: [[1,2,3],[4,5,6],[7,8,9]], CityObjects: {
      [BAG]: { type: 'Building', children: [`${BAG}-0`] },
      [`${BAG}-0`]: { type: 'BuildingPart', parents: [BAG], geometry: [{ type: 'MultiSurface', lod: '2.2', boundaries: [[[0,1,2]]] }] },
    } },
  };
}

describe('#13091 regional provider admission', () => {
  it('refuses basemap persistent preparation before any request and reports per-use planning gaps', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    try {
      await expect(prepareBasemapContext()).rejects.toThrow(/persistent storage/);
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
    const plan = planContext({ bounds: [6.9,50.9,7,51], layers: ['buildings','terrain'], availableAdapters: ['basemap-service-v1'], availableCapabilities: ['service-only-runtime'], permittedUse: 'offline' }, BASEMAP_CONTEXT_CATALOG);
    expect(plan.layers.find(l => l.kind === 'buildings')?.gaps[0].reason).toBe('use-not-permitted');
    expect(plan.layers.find(l => l.kind === 'terrain')?.status).toBe('unavailable');
    expect(BASEMAP_CONTEXT_CATALOG.datasets[0].frame.verticalCrs).toBeNull();
  });
  it('assembles one 3DBAG envelope with unchanged source vertices, hierarchy and fractional LoD', async () => {
    const raw = envelope(); const requests: Array<{ input: RequestInfo | URL; init?: RequestInit }> = [];
    const result = await fetchThreeDBagBuilding({ bagId: BAG, fetch: async (input, init) => { requests.push({input,init}); return Response.json(raw); } });
    const assembled = JSON.parse(new TextDecoder().decode(result.bytes));
    expect(assembled.CityObjects).toEqual(raw.feature.CityObjects);
    expect(assembled.vertices).toEqual(raw.feature.vertices);
    expect(assembled.transform).toEqual(raw.metadata.transform);
    expect(assembled.type).toBe('CityJSON'); expect(assembled.version).toBe('2.0');
    expect(requests).toHaveLength(1);
    expect(requests[0].input).toBe(`https://archive.3dbag.nl/v20250903/api/features/collections/pand/items/${BAG}`);
    expect(requests[0].init).toMatchObject({redirect:'error',credentials:'omit',referrerPolicy:'no-referrer'});
    expect(result.source).toMatchObject({providerId:'3dbag',release:null});
    expect(result.source.rights.offline).toBe('allow');
    expect(THREE_D_BAG_CONTEXT_CATALOG.datasets[0].frame).toMatchObject({crs:'EPSG:28992',verticalCrs:'EPSG:5709'});
  });
  it('preserves verified attribution and source policy through the shared converter and snapshot surface', async () => {
    const { source } = await fetchThreeDBagBuilding({bagId:BAG,fetch:async()=>Response.json(envelope())});
    const model: CityModelData = {version:'2.0',metadata:{referenceSystem:'EPSG:7415'},complete:true,diagnostics:[],features:[
      {id:BAG,object_type:'Building',parents:[],children:[`${BAG}-0`],attributes:{},origin:[91447,398435,0],mesh:{positions:[],normals:[],indices:[],parts:[]}},
      {id:`${BAG}-0`,object_type:'BuildingPart',parents:[BAG],children:[],attributes:{},origin:[91447,398435,0],mesh:{positions:[0,0,0,1,0,0,0,1,0],normals:[0,0,1,0,0,1,0,0,1],indices:[0,1,2],parts:[{name:'RoofSurface',first_index:0,index_count:3,geometry_index:0,surface_index:0,boundary_path:[0],lod:'2.2',semantic:{type:'RoofSurface'}}]}},
    ]};
    const snapshot = await contextSnapshotFromCityModel(model,source);
    expect(snapshot.sources[0]).toMatchObject({providerId:'3dbag',datasetId:'3dbag-api-pand',rights:source.rights,release:null});
    expect(snapshot.layers[0].attribution[0].text).toBe('© 3DBAG by tudelft3d and 3DGI (modified)');
    expect(snapshot.layers[0].features[1].parentSourceObjectIds).toEqual([BAG]);
    expect(snapshot.layers[0].issues.some(i=>i.code==='source-terms-unknown')).toBe(false);
    expect(snapshot.frame).toMatchObject({crs:'EPSG:28992',verticalCrs:'EPSG:5709'});
  });
  it('rejects changed identities, undeclared height frames, invalid IDs and oversized responses', async () => {
    const malformed = envelope(); malformed.metadata.metadata.referenceSystem = 'EPSG:4326';
    await expect(fetchThreeDBagBuilding({bagId:BAG,fetch:async()=>Response.json(malformed)})).rejects.toThrow(/7415/);
    malformed.metadata.metadata.referenceSystem = 'https://www.opengis.net/def/crs/EPSG/0/7415'; malformed.feature.id='different';
    await expect(fetchThreeDBagBuilding({bagId:BAG,fetch:async()=>Response.json(malformed)})).rejects.toThrow(/identity/);
    let requests=0;
    await expect(fetchThreeDBagBuilding({bagId:'../../other',fetch:async()=>{requests++;return Response.json({});}})).rejects.toThrow(/identifier/);
    expect(requests).toBe(0);
    await expect(fetchThreeDBagBuilding({bagId:BAG,fetch:async()=>new Response(new Uint8Array(2*1024*1024+1))})).rejects.toThrow(/budget/);
  });
  it('honors cancellation before issuing the bounded request', async () => {
    const abort = new AbortController(); abort.abort(new Error('model removed'));
    let requests=0;
    await expect(fetchThreeDBagBuilding({bagId:BAG,signal:abort.signal,fetch:async()=>{requests++;return Response.json(envelope());}})).rejects.toThrow('model removed');
    expect(requests).toBe(0);
  });
});
