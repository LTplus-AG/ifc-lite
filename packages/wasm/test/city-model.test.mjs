/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

// #13091: real WASM boundary, with independent world coordinates and hole area.
async function withEngine(t, run) {
  const binary = new URL('../pkg/ifc-lite_bg.wasm', import.meta.url);
  const glue = new URL('../pkg/ifc-lite.js', import.meta.url);
  if (!existsSync(binary) || !existsSync(glue)) { t.skip('WASM bundle missing; run pnpm build:wasm'); return; }
  const module = await import(glue.href);
  module.initSync({ module: readFileSync(binary) });
  await module.initExtras();
  const api = new module.IfcAPI();
  try { await run(api); } finally { api.free(); }
}
const bytes = (value) => new TextEncoder().encode(JSON.stringify(value));

test('CityJSON WASM preserves transformed world coordinates and triangulates a real hole (#13091)', async t => withEngine(t, api => {
  const source = { type: 'CityJSON', version: '2.0', transform: { scale: [0.5, 0.5, 0.5], translate: [85000, 447000, 10] }, vertices: [[0,0,0],[8,0,0],[8,8,0],[0,8,0],[2,2,0],[2,6,0],[6,6,0],[6,2,0]], CityObjects: { building: { type: 'Building', geometry: [{ type: 'MultiSurface', lod: '2.2', boundaries: [[[0,1,2,3],[4,5,6,7]]], semantics: { surfaces: [{type:'RoofSurface'}], values:[0] } }] } } };
  const result = JSON.parse(api.parseCityJsonBytes(bytes(source)));
  assert.equal(result.complete, true);
  const feature = result.features[0];
  let area = 0;
  for (let i=0;i<feature.mesh.indices.length;i+=3) {
    const [a,b,c] = feature.mesh.indices.slice(i,i+3).map(index => feature.mesh.positions.slice(index*3,index*3+3));
    area += Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]))/2;
  }
  assert.equal(area, 12, '4x4 outer minus2x2 inner, in transformed metres');
  const world = feature.mesh.positions.slice(0,3).map((n,i)=>n+feature.origin[i]);
  assert.ok(world[0]>=85000 && world[0]<=85004 && world[1]>=447000 && world[1]<=447004 && world[2]===10);
  assert.equal(feature.mesh.parts[0].semantic.type, 'RoofSurface');
}));

test('City-model WASM rejects DTD/entity expansion and ordinary JSON (#13091)', async t => withEngine(t, api => {
  assert.throws(()=>api.parseCityGmlBytes(new TextEncoder().encode('<!DOCTYPE x [<!ENTITY a "x">]><x/>')));
  assert.throws(()=>api.parseCityJsonBytes(bytes({type:'ordinary JSON'})));
}));

// The missing corner must never create an interpolated/fabricated height.
test('Height-grid WASM excludes nodata and preserves large world coordinates (#13091)', async t => withEngine(t, api => {
  const result = JSON.parse(api.buildHeightGridBytes(bytes({width:2,height:2,positions:[[85000,447000,10],[85001,447000,11],[85000,447001,12],[85001,447001,0]],valid:[true,true,true,false],metadata:{source:'control'}})));
  const feature = result.features[0];
  assert.equal(feature.mesh.indices.length,3);
  assert.equal(result.metadata.source,'control');
  for (const index of feature.mesh.indices) {
    const world=feature.mesh.positions.slice(index*3,index*3+3).map((n,i)=>n+feature.origin[i]);
    assert.ok(world[2]>=10 && world[2]<=12);
    assert.ok(world[0]>=85000 && world[1]>=447000);
  }
}));

test('Height-grid seam WASM bridges compatible border cells and refuses mismatched datums (#13091)', async t => withEngine(t, api => {
  const key = { crs: 'EPSG:32632', vertical_crs: 'EPSG:3855', source_kind: 'DSM', sampling: 'area-average-3' };
  const gridA = { width: 2, height: 2, positions: [[0, 10, 5], [10, 10, 6], [0, 0, 5], [10, 0, 6]], valid: [true, true, true, true], metadata: {} };
  const gridB = { width: 2, height: 2, positions: [[20, 10, 7], [30, 10, 8], [20, 0, 7], [30, 0, 8]], valid: [true, true, true, true], metadata: {} };
  const bridged = JSON.parse(api.buildHeightGridSeamBytes(bytes({ side: 'east-west', key_a: key, key_b: key, max_spacing_m: 15, grid_a: gridA, grid_b: gridB })));
  assert.equal(bridged.features[0].mesh.indices.length, 6);
  const refused = api.buildHeightGridSeamBytes(bytes({ side: 'east-west', key_a: key, key_b: { ...key, vertical_crs: 'EPSG:5728' }, max_spacing_m: 15, grid_a: gridA, grid_b: gridB }));
  assert.equal(refused, undefined);
}));

test('3DBAG WASM admits a one-cell display roof while the generic decoder stays strict', async t => withEngine(t, api => {
  const input = bytes({
    type: 'CityJSON',
    version: '2.0',
    metadata: { referenceSystem: 'https://www.opengis.net/def/crs/EPSG/0/7415' },
    transform: { scale: [0.001, 0.001, 0.001], translate: [120600, 487100, -1] },
    vertices: [[0, 0, 0], [10000, 0, 0], [10000, 10000, 1], [0, 10000, 0]],
    CityObjects: {
      part: { type: 'BuildingPart', geometry: [{ type: 'Solid', lod: '2.2', boundaries: [[[[0, 1, 2, 3]]]] }] },
    },
  });
  const bag = JSON.parse(api.parseThreeDBagCityJsonBytes(input));
  const strict = JSON.parse(api.parseCityJsonBytes(input));
  assert.equal(bag.complete, true);
  assert.equal(bag.features[0].mesh.indices.length, 6);
  assert.ok(bag.diagnostics.some(diagnostic => diagnostic.code === 'surface_quantization_accepted'));
  assert.equal(strict.complete, false);
  assert.equal(strict.features[0].mesh.indices.length, 0);
}));


test('CityGML WASM requires a provider profile for display recovery and reports face provenance', async t => withEngine(t, api => {
  const bytes = new TextEncoder().encode(`<c:CityModel xmlns:c="http://www.opengis.net/citygml/2.0" xmlns:b="http://www.opengis.net/citygml/building/2.0" xmlns:g="http://www.opengis.net/gml">
    <g:boundedBy><g:Envelope srsName="urn:adv:crs:ETRS89_UTM33*DE_DHHN2016_NH" srsDimension="3"/></g:boundedBy>
    <c:cityObjectMember><b:Building g:id="building"><b:lod2MultiSurface><g:MultiSurface><g:surfaceMember>
      <g:Polygon g:id="roof"><g:exterior><g:LinearRing>
        <g:posList>391000 5820000 30 391010 5820000 30 391010 5820010 30.001 391000 5820010 30 391000 5820000 30</g:posList>
      </g:LinearRing></g:exterior></g:Polygon>
    </g:surfaceMember></g:MultiSurface></b:lod2MultiSurface></b:Building></c:cityObjectMember>
  </c:CityModel>`);
  const strict = JSON.parse(api.parseCityGmlBytes(bytes, '2'));
  assert.equal(strict.complete, false);
  assert.deepEqual(strict.features[0].mesh.indices, []);
  const display = JSON.parse(api.parseCityGmlDisplayBytes(bytes, 'berlin-lod2', '2'));
  assert.equal(display.complete, true);
  assert.equal(display.metadata.geometryUse, 'display-only');
  assert.equal(display.features[0].mesh.indices.length, 6);
  const [face] = display.features[0].mesh.parts;
  assert.equal(face.semantic.polygonId, 'roof');
  assert.ok(face.display_tessellation.plane_band_m <= face.display_tessellation.grid_limit_m + 3e-9);
  assert.throws(() => api.parseCityGmlDisplayBytes(bytes, 'vienna-lod21', '2'), /CRS or units/);
  assert.throws(() => api.parseCityGmlDisplayBytes(bytes, 'unknown', '2'), /unknown CityGML display source/);
}));
