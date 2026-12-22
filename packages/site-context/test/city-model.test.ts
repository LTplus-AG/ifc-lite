/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { expect, it } from 'vitest';
import * as context from '../src/index.js';
import type { CityModelData } from '../src/city-model.js';

// #13091: the adapter preserves Rust geometry; CRS normalization is shared with geo.
function model(referenceSystem: string | null = 'https://www.opengis.net/def/crs/EPSG/0/7415'): CityModelData {
  return { version: '2.0', metadata: { referenceSystem }, complete: true, diagnostics: [], features: [{
    id: 'building-1', object_type: 'Building', parents: [], children: ['part-1'], attributes: { Name: 'Source name', height: 4 }, origin: [85000, 447000, 4],
    mesh: { positions: [0, 0, 0, 4, 0, 0, 0, 3, 0], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1], indices: [0, 1, 2], parts: [{ name: 'RoofSurface', first_index: 0, index_count: 3, geometry_index: 0, surface_index: 0, boundary_path: [0, 0], lod: '2.2', semantic: { type: 'RoofSurface' } }] },
  }] };
}

it('normalizes declared Dutch compound CRS without moving source points or granting rights', async () => {
  const original = model();
  const snapshot = await context.contextSnapshotFromCityModel(original, { id: 'source', name: 'source.city.json' });
  expect(snapshot.frame).toMatchObject({ crs: 'EPSG:28992', verticalCrs: 'EPSG:5709', origin: [85000, 447000, 4] });
  const feature = snapshot.layers[0].features[0];
  expect(Array.from(feature.mesh!.positions)).toEqual(original.features[0].mesh.positions);
  expect(feature.mesh!.parts).toEqual([{ name: 'roof', firstIndex: 0, indexCount: 3 }]);
  expect(feature.sourceObjectId).toBe('building-1');
  expect(feature.attributes.CityJSON).toMatchObject({ Children: ['part-1'], Attributes: { height: 4 } });
  expect(Object.values(snapshot.sources[0].rights)).toEqual(Array(5).fill('unknown'));
  expect(snapshot.layers[0].coverage.status).toBe('unknown');
  const restored = await context.decodeContextSnapshotGlb(await context.encodeContextSnapshotGlb(snapshot));
  expect(restored.frame).toEqual(snapshot.frame);
  expect(restored.layers[0].features[0].provenance).toEqual(feature.provenance);
});

it('retains an undeclared local frame and preserves incomplete parser diagnostics independently of coverage', async () => {
  const raw = model(null); raw.complete = false;
  raw.diagnostics = [{ code: 'surface_refused', object_id: 'building-1', message: 'Independent bad surface' }];
  const snapshot = await context.contextSnapshotFromCityModel(raw, { id: 'source', name: 'local.json' });
  expect(snapshot.frame.crs).toBeNull(); expect(snapshot.frame.verticalCrs).toBeNull();
  expect(snapshot.sources[0].frame).toEqual({ crs: null, verticalCrs: null, horizontalUnitToMetres: null, verticalUnitToMetres: null, axes: null });
  expect(snapshot.sources[0].operation.kind).toBe('unknown');
  expect(snapshot.sources[0].operation.accuracyMetres).toBeNull();
  expect(snapshot.layers[0].complete).toBe(false);
  expect(snapshot.layers[0].issues.some(issue => issue.code === 'source-frame-undeclared')).toBe(true);
  expect(snapshot.layers[0].issues.some(issue => issue.code === 'surface_refused')).toBe(true);
  expect(snapshot.layers[0].coverage.status).toBe('unknown');
});

it('gives one line per kind to notes on geometry that is there, and one per object to missing geometry', async () => {
  const raw = model();
  const repeat = (code: string, count: number) => Array.from({ length: count }, (_, i) => ({ code, object_id: `building-${i}`, message: `Surface ${i}` }));
  raw.diagnostics = [...repeat('surface_quantization_accepted', 40), ...repeat('surface_refused', 2), ...repeat('parent_footprint_suppressed', 7)];
  const [layer] = (await context.contextSnapshotFromCityModel(raw, { id: 'source', name: 'local.json' })).layers;
  expect(layer.issues.filter(issue => issue.code !== 'source-terms-unknown').map(({ code, severity, count }) => [code, severity, count])).toEqual([
    ['surface_refused', 'warning', undefined], ['surface_refused', 'warning', undefined],
    ['surface_quantization_accepted', 'info', 40], ['parent_footprint_suppressed', 'info', 7],
  ]);
});

// #14048: the shared Rust reader keeps attribute sets, so a building holds more than it used to.
it('admits a district whose buildings each hold five attribute sets', async () => {
  const text = { value: 'some value', type: 'stringAttribute' };
  const sets = Object.fromEntries([1, 2, 3, 4, 5].map(i => [`set ${i}`, { type: 'genericAttributeSet', attributes: { a: text, b: text, c: text } }]));
  const original = model();
  const [feature] = original.features;
  original.features = Array.from({ length: 2000 }, (_, i) => ({ ...feature, id: `building-${i}`, children: [], attributes: sets }));
  const snapshot = await context.contextSnapshotFromCityModel(original, { id: 'source', name: 'district.gml', format: 'CityGML' });
  const restored = await context.decodeContextSnapshotGlb(await context.encodeContextSnapshotGlb(snapshot));
  expect(restored.layers[0].features).toHaveLength(2000);
  expect(restored.layers[0].features[1999].attributes).toEqual(snapshot.layers[0].features[1999].attributes);
}, 30_000);

it('passes the number of problems that are not listed on to the layer', async () => {
  const original = model(); original.complete = false;
  original.diagnostics = [
    { code: 'surface_refused', object_id: 'building-1', message: 'Independent bad surface' },
    { code: 'diagnostics_not_listed', object_id: null, message: 'Problems found but not listed: 234', count: 234 },
  ];
  const snapshot = await context.contextSnapshotFromCityModel(original, { id: 'source', name: 'district.gml', format: 'CityGML' });
  const restored = await context.decodeContextSnapshotGlb(await context.encodeContextSnapshotGlb(snapshot));
  const issue = (code: string) => restored.layers[0].issues.find(entry => entry.code === code);
  expect(issue('diagnostics_not_listed')?.count).toBe(234);
  expect(issue('surface_refused')).not.toHaveProperty('count');
});

it('encodes the attributes and provenance that a valid snapshot of many buildings holds', async () => {
  const original = model();
  const [feature] = original.features;
  const attributes = { description: 'x'.repeat(3000) };
  original.features = Array.from({ length: 6000 }, (_, i) => ({ ...feature, id: `building-${i}`, children: [], attributes }));
  const snapshot = await context.contextSnapshotFromCityModel(original, { id: 'source', name: 'district.gml', format: 'CityGML' });
  const restored = await context.decodeContextSnapshotGlb(await context.encodeContextSnapshotGlb(snapshot));
  expect(restored.layers[0].features).toHaveLength(6000);
}, 60_000);

it('encodes one object with many reported problems', async () => {
  const original = model(); original.complete = false;
  original.diagnostics = Array.from({ length: 20_000 }, (_, i) => ({ code: 'surface_refused', object_id: 'building-1', message: `Geometry 0 surface ${i}: Invalid CityJSON: non-planar surface exceeds relative tolerance 1e-6` }));
  const snapshot = await context.contextSnapshotFromCityModel(original, { id: 'source', name: 'source.city.json' });
  const restored = await context.decodeContextSnapshotGlb(await context.encodeContextSnapshotGlb(snapshot));
  expect(restored.layers[0].issues).toEqual(snapshot.layers[0].issues);
  expect(restored.layers[0].issues.filter(issue => issue.code === 'surface_refused')).toHaveLength(20_000);
}, 30_000);

it('says what is too large for a GLB', async () => {
  const original = model(); original.complete = false;
  original.diagnostics = Array.from({ length: 19 }, () => ({ code: 'surface_refused', object_id: null, message: 'x'.repeat(999_000) }));
  const snapshot = await context.contextSnapshotFromCityModel(original, { id: 'source', name: 'source.city.json' });
  await expect(context.encodeContextSnapshotGlb(snapshot)).rejects.toThrow('snapshot metadata (attributes, provenance, names and issues) exceeds validation work budget');
}, 30_000);

it('adds up the remarks that several files no longer list', async () => {
  const raw = model();
  const unlisted = (count: number) => ({ code: 'diagnostics_not_listed', object_id: null, message: `${count} more`, count });
  raw.diagnostics = [{ code: 'surface_refused', object_id: 'building-1', message: 'open' }, unlisted(30), unlisted(12)];
  const [layer] = (await context.contextSnapshotFromCityModel(raw, { id: 'source', name: 'local.json' })).layers;
  expect(layer.issues.filter(issue => issue.code === 'diagnostics_not_listed')).toEqual([
    { code: 'diagnostics_not_listed', severity: 'warning', message: '42 further decoder remarks are not listed.', count: 42 },
  ]);
});

it.each(['EPSG:4326', 'EPSG:2263', 'EPSG:999999'])('refuses unadmitted coordinate frames without relabeling them: %s', async reference => {
  await expect(context.contextSnapshotFromCityModel(model(reference), { id: 'source', name: 'source.json' })).rejects.toThrow();
});

it.each(['Bridge','Road','WaterBody','GenericCityObject','BuildingInstallation','CityObjectGroup'])('refuses unsupported %s semantics instead of inventing terrain (#13091)',async type=>{
  const original=model();original.features[0].object_type=type;
  await expect(context.contextSnapshotFromCityModel(original,{id:'source',name:'source.city.json'})).rejects.toThrow(`City object type "${type}" has no supported context category`);
});

it('admits actual TINRelief as terrain and preserves the original source type (#13091)',async()=>{
  const original=model();original.features[0].object_type='TINRelief';
  const snapshot=await context.contextSnapshotFromCityModel(original,{id:'source',name:'terrain.city.json'});
  expect(snapshot.layers[0].kind).toBe('terrain');
  expect(snapshot.layers[0].features[0].ifcType).toBe('IfcGeographicElement');
  expect(snapshot.layers[0].features[0].attributes.CityJSON).toMatchObject({Type:'TINRelief'});
});


it('refuses mixed supported/unsupported classes atomically instead of showing a bridge as terrain (#13091)',async()=>{
  const original=model();original.features.push({...original.features[0],id:'bridge-1',object_type:'Bridge'});
  await expect(context.contextSnapshotFromCityModel(original,{id:'source',name:'mixed.city.json'})).rejects.toThrow('City object type "Bridge" has no supported context category');
});

it('preserves parent relationships and refuses missing parents and cycles (#13091)', async () => {
  const raw=model();
  const child=structuredClone(raw.features[0]);
  child.id='part-1';child.object_type='BuildingPart';child.parents=['building-1'];child.children=[];
  raw.features.push(child);
  const snapshot=await context.contextSnapshotFromCityModel(raw,{id:'source',name:'hierarchy.city.json'});
  const restored=await context.decodeContextSnapshotGlb(await context.encodeContextSnapshotGlb(snapshot));
  expect(restored.layers[0].features[1].parentSourceObjectIds).toEqual(['building-1']);
  child.parents=['missing'];
  await expect(context.contextSnapshotFromCityModel(raw,{id:'source',name:'missing.city.json'})).rejects.toThrow(/undeclared object/);
  child.parents=['building-1'];raw.features[0].parents=['part-1'];
  await expect(context.contextSnapshotFromCityModel(raw,{id:'source',name:'cycle.city.json'})).rejects.toThrow(/cycle/);
});

it('coalesces adjacent display ranges while retaining original source surfaces (#13091)', async()=>{
  const raw=model();const mesh=raw.features[0].mesh;
  mesh.indices.push(...mesh.indices);
  mesh.parts.push({...structuredClone(mesh.parts[0]),first_index:3,surface_index:1});
  const snapshot=await context.contextSnapshotFromCityModel(raw,{id:'source',name:'surfaces.city.json'});
  const feature=snapshot.layers[0].features[0];
  expect(feature.mesh!.parts).toEqual([{name:'roof',firstIndex:0,indexCount:6}]);
  expect(feature.provenance).toMatchObject({surfaces:{rows:[
    ['RoofSurface',0,0,[0,0],'2.2',{type:'RoofSurface'}],
    ['RoofSurface',0,1,[0,0],'2.2',{type:'RoofSurface'}],
  ]}});
  const restored = await context.decodeContextSnapshotGlb(await context.encodeContextSnapshotGlb(snapshot));
  expect(restored.layers[0].features[0].attributes).toEqual(feature.attributes);
});

it('propagates optional terrain UVs from CityModelData into SiteContextMesh and GLB', async () => {
  const raw = model();
  raw.features[0].object_type = 'TINRelief';
  raw.features[0].mesh.uvs = [0, 0, 1, 0, 0, 1];
  const snapshot = await context.contextSnapshotFromCityModel(raw, { id: 'dem', name: 'dem.json' });
  const mesh = snapshot.layers[0].features[0].mesh!;
  expect(mesh.uvs).toBeInstanceOf(Float32Array);
  expect(Array.from(mesh.uvs!)).toEqual([0, 0, 1, 0, 0, 1]);
  const restored = await context.decodeContextSnapshotGlb(await context.encodeContextSnapshotGlb(snapshot));
  expect(Array.from(restored.layers[0].features[0].mesh!.uvs!)).toEqual([0, 0, 1, 0, 0, 1]);
});
