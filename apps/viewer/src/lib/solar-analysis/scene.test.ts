/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { initSync } from '@ifc-lite/wasm/solar';
import { StudyScene } from './scene.js';
import { normaliseOsm } from './surroundings.js';
import type { PanelSpec, Source, StudyOptions, Surface, Weather } from './types.js';
import type { Snapshot } from './surroundings-types.js';
import { gridFaces } from './reference/gridding.js';
import { calculate } from './reference/exposure.js';
import { evaluateLayout, optimise } from './engine.js';
import { optimise as referenceLayout } from './reference/panels.js';

const wasm = initSync({module: readFileSync(new URL('ifc-lite-solar_bg.wasm', import.meta.resolve('@ifc-lite/wasm/solar')))});
const site: StudyOptions['site'] = {latitude:47,longitude:8,east:[1,0,0],north:[0,0,-1],zone:'Europe/Zurich'};
const roof:Source = {model:'roof',id:1,guid:'roof',name:'Roof',receiver:true,
  triangles:new Float32Array([0,4,0,0,4,2,2,4,2,0,4,0,2,4,2,2,4,0])};
const hours = (value:number)=>new Array<number>(8760).fill(value);
// Keep synthetic irradiance within daylight in Zurich throughout March (#13849).
const daylight = (value: number) => hours(value).map((v, i) => i % 24 >= 9 && i % 24 < 16 ? v : 0);
const weather:Weather = {station:'Test',latitude:47,longitude:8,offset:1,distanceKm:0,
  dni:daylight(600),dhi:daylight(100),ghi:daylight(400),wind:hours(2),temperature:hours(15)};
const options: StudyOptions={site,year:2025,month:3,minutes:10,step:1,weather};
const osm = JSON.stringify({elements:[{type:'way',id:1,tags:{building:'yes',height:'30'},
  geometry:[[7.9998,46.9999],[8.0002,46.9999],[8.0002,46.99995],[7.9998,46.99995],[7.9998,46.9999]]
    .map(([lon,lat])=>({lon,lat}))}]});
function snapshot(buildings=false,hill=0):Snapshot {
  const near={size:5,step:250,heights:Array(25).fill(0)};
  const far={size:5,step:5000,heights:Array(25).fill(hill)};
  return {...site,acquired:new Date().toISOString(),hash:'a'.repeat(64),
    settings:{origin:[0,0,0],radius:100,terrainRadius:500,horizonRadius:10000,excluded:[],overrides:{}},
    terrain:{near,far,elevation:0,attribution:'test'},osm:buildings?osm:'{"elements":[]}'};
}

function run(context:Snapshot, study = options) {
  const scene=new StudyScene({snapshot:context,sources:[roof],options:study});
  try {
    const {preview}=scene.review(context.settings);
    assert.equal(preview.length,1);
    assert.equal(preview[0].area,4);
    const progress:number[]=[];
    const [result]=scene.run([preview[0].key],v=>progress.push(v));
    assert.equal(progress.at(-1),1);
    return result;
  } finally {
    scene.free();
  }
}

test('WASM matches independent TS geometry and irradiance through the March DST transition',()=>{
  const [expected]=calculate([roof],gridFaces([roof],1),options,()=>undefined);
  const actual=run(snapshot());
  for (const key of ['hours','direct','diffuse','total','ac'] as const) {
    assert.ok(Math.abs(actual.values[key]![0]-expected.values[key]![0])<1e-6,key);
  }
  const spec={width:1,height:1,watts:430,count:2,margin:0,gap:0};
  const panels=optimise([actual],spec);
  assert.equal(panels.length,2);
  assert.ok(Math.abs(referenceLayout([expected],spec)[0].energy-panels[0].energy)<1e-6);
  assert.equal(evaluateLayout([actual],spec,panels).length,2);
});

test('#14190 WASM and the reference agree on one panel for an oversized roof', () => {
  const face = (width: number, ac: number[], height = 350, triangles = [0,0,width,0,width,height,0,0,width,height,0,height]): Surface => ({
    key:'roof', id:1, model:'roof', guid:'roof', name:'Roof', origin:[0,0,0], u:[1,0,0], v:[0,0,1], normal:[0,1,0],
    width, height, nx:ac.length, ny:1, areas:ac.map(() => width * height / ac.length), triangles,
    values:{ ac, hours:[], shadow:[] },
  });
  const spec: PanelSpec = { width:1, height:1, watts:430, count:1, margin:0, gap:0 };
  for (const faces of [
    [face(350, [100])],
    [face(350.5, [80])],
    [face(40_000.5, [100], 1)],
    [face(1, [100], 40_000.5)],
    [face(350, [100]), { ...face(350.5, [120]), key:'other' }],
  ]) {
    assert.deepEqual(optimise(faces, spec), referenceLayout(faces, spec));
  }
  assert.deepEqual(optimise([face(40_000.5, [100], 1)], spec), [{ key:'roof', x:0.25, y:0, width:1, height:1, energy:100 }]);
  // Rounding-aware peak (3 * 100.1 / 3) and overflow-then-enumerated-peak parity between WASM and TS.
  const wideSpec: PanelSpec = { width:3, height:1, watts:430, count:1, margin:0, gap:0 };
  const uniform1001 = [face(999, new Array<number>(999).fill(100.1), 1000)];
  assert.deepEqual(optimise(uniform1001, wideSpec), referenceLayout(uniform1001, wideSpec));
  const rectSpec: PanelSpec = { width:1, height:2, watts:430, count:1, margin:0, gap:0 };
  const overflowThenPeak = [
    { ...face(49_990, [100], 2), key:'a1' },
    { ...face(49_990, [100], 2), key:'a2' },
    { ...face(10, [150], 3, [0,0,10,0,10,1,0,0,10,1,0,1]), key:'b' },
  ];
  assert.deepEqual(optimise(overflowThenPeak, rectSpec), referenceLayout(overflowThenPeak, rectSpec));
  assert.deepEqual(optimise(overflowThenPeak, rectSpec), [{ key:'b', x:0, y:0, width:2, height:1, energy:150 }]);
  for (const faces of [
    [face(350, [50, 100])],
    [face(40_000.5, [50, 100], 1)],
    [face(350, [100], 350, [175,0,350,0,350,350,175,0,350,350,175,350])],
  ]) {
    assert.throws(() => optimise(faces, spec), /candidate budget/);
    assert.throws(() => referenceLayout(faces, spec), /candidate budget/);
  }
  const deficit = new Array<number>(999).fill(100);
  deficit[998] = 100.0001;
  assert.throws(() => optimise([face(999, deficit, 1000)], wideSpec), /candidate budget/);
  assert.throws(() => referenceLayout([face(999, deficit, 1000)], wideSpec), /candidate budget/);
});

test('OSM and a distant ridge each block sun and reduce AC, and exclusion restores the original hours',()=>{
  const baseline=run(snapshot()).values;
  const context=snapshot(true);
  const shaded=run(context).values;
  const ridge=run(snapshot(false,2000)).values;
  assert.ok(shaded.buildingShadow![0]>0 && shaded.buildingAcLoss![0]>0);
  assert.ok(ridge.terrainShadow![0]>0 && ridge.terrainAcLoss![0]>0);
  for (const result of [shaded,ridge]) {
    assert.ok(result.ac![0]<baseline.ac![0]);
    assert.ok(Math.abs(result.hours[0]+result.shadow[0]-baseline.hours[0])<1e-6);
  }
  context.settings.excluded=['way/1'];
  assert.deepEqual(run(context).values.hours,baseline.hours);
});

test('Overpass errors and unresolved ways cannot become an empty successful scene',()=>{
  assert.throws(()=>normaliseOsm('{"remark":"timeout","elements":[]}'),/timeout/);
  assert.throws(()=>normaliseOsm('{"elements":[{"type":"way","id":1,"tags":{"building":"yes"},"nodes":[1,2]}]}'),/missing coordinates/);
  assert.equal(JSON.parse(normaliseOsm(osm)).elements[0].geometry.length,5);
});

test('#13853 coverage changes require fresh data and #13852 failed selections preserve reviewed faces',()=>{
  const context=snapshot();
  const other={...roof,id:2,guid:'other',triangles:roof.triangles.map((v,i)=>i%3===0?v+6:v)};
  const scene=new StudyScene({snapshot:context,sources:[roof,other],options});
  try {
    for (const key of ['radius','terrainRadius','horizonRadius'] as const) {
      assert.throws(()=>scene.review({...context.settings,[key]:context.settings[key]+10}),/Refresh/);
    }
    const {preview:[a,b]}=scene.review(context.settings);
    assert.throws(()=>scene.run([a.key,'missing'],()=>undefined),/Invalid surface/);
    assert.throws(()=>scene.run([a.key,b.key],()=>{throw new Error('cancel');}), /progress callback failed/);
    assert.deepEqual(scene.run([a.key,b.key],()=>undefined).map(f=>f.key),[a.key,b.key]);
  } finally { scene.free(); }
});

test('#13853 rejects a snapshot acquired at another site', () => {
  for (const axis of ['latitude', 'longitude'] as const) {
    const context = snapshot();
    const scene = new StudyScene({ snapshot: { ...context, [axis]: context[axis] + 1 }, sources: [roof], options });
    try {
      assert.throws(() => scene.review(context.settings), /Site changed/);
    } finally { scene.free(); }
  }
});

test('worker applies settings sent during startup to the prepared scene (#13853)', async () => {
  const { createStudyHandler } = await import('../../workers/solar.worker.js');
  const context = snapshot();
  const updates: string[] = [];
  const receive = createStudyHandler(update => {
    if ('preview' in update) updates.push(update.preview[0].key);
    if ('results' in update) updates.push('results');
    if ('error' in update) updates.push(update.error);
  }, async () => wasm);
  const initial = receive({ sources: [roof], options, snapshot: context });
  const revision = receive({ settings: { ...context.settings, radius: 500 } });
  await Promise.all([initial, revision]);
  assert.equal(updates.length, 2);
  const key = updates[0];
  assert.match(updates[1], /Refresh/);
  await receive({ keys: [key] });
  assert.match(updates[2], /Review surroundings first/);
  await receive({ settings: context.settings });
  assert.equal(updates[3], key);
  await receive({ keys: [key] });
  assert.equal(updates[4], 'results');
});

test('#13850 IFC roof elevation limits OSM duplicate suppression', () => {
  const context = snapshot();
  const geometry = [[0,0],[2,0],[2,2],[0,2],[0,0]].map(([x,z]) => ({
    lat: site.latitude - z / 111319.49,
    lon: site.longitude + x / (111319.49 * Math.cos(site.latitude * Math.PI / 180)),
  }));
  // The same roof at y=4 can be a suspended slab or part of a solid to ground.
  const solid = {...roof, triangles: new Float32Array([...roof.triangles, 0,0,0, 2,0,0, 2,4,0])};
  for (const source of [roof, solid]) {
    const scene = new StudyScene({ snapshot: {...context, osm: JSON.stringify({elements:[
      {type:'way', id:1, tags:{building:'yes',height:'20'}, geometry},
    ]})}, sources:[source], options });
    try {
      const { settings } = context;
      assert.equal(scene.review(settings).view.buildings[0].duplicate, false);
      const shorter = {...settings, overrides:{'way/1':3}};
      assert.equal(scene.review(shorter).view.buildings[0].duplicate, source === solid);
    } finally {
      scene.free();
    }
  }
});

test('#13854 WASM retains direct energy when sunrise follows the hourly midpoint', () => {
  const equator = { ...site, latitude: 0, longitude: -10, zone: 'UTC' };
  const input = { ...weather, latitude: 0, longitude: -10, offset: 0, dni: hours(0), dhi: hours(0), ghi: hours(0) };
  // March 20, 06:00–07:00 UTC. The only beam arrives after 06:30.
  const row = 78 * 24 + 6;
  input.dni[row] = 400;
  input.ghi[row] = 200;
  const study = { ...options, site: equator, minutes: 60, weather: input };
  const [expected] = calculate([roof], gridFaces([roof], 1), study, () => undefined);
  const actual = run({ ...snapshot(), ...equator }, study);
  const direct = expected.values.direct![0];
  assert.ok(direct > 0);
  assert.ok(Math.abs(actual.values.direct![0] - direct) < 1e-6);
});

test('#13854 WASM counts the 23-hour spring day under continuous polar daylight', () => {
  // Sydney's clock at the South Pole keeps every interval observable, including midnight.
  const polar = { ...site, latitude: -90, longitude: 0, zone: 'Australia/Sydney' };
  const study = { ...options, site: polar, month: 10, minutes: 60, weather: undefined };
  const actual = run({ ...snapshot(), ...polar }, study);
  assert.ok(Math.abs(actual.values.hours[0] - (31 * 24 - 1)) < 1e-6, String(actual.values.hours[0]));
});

test('#13853 a tagged outer supplies height but casts only one reviewed building', () => {
  const outer = JSON.parse(osm).elements[0];
  const relation = {type:'relation',id:2,tags:{type:'multipolygon',building:'yes'},
    members:[{type:'way',ref:1,role:'outer',geometry:outer.geometry}]};
  const context = snapshot();
  context.osm = normaliseOsm(JSON.stringify({elements:[outer,relation]}));
  const scene = new StudyScene({snapshot:context,sources:[roof],options});
  try {
    const {view} = scene.review(context.settings);
    assert.deepEqual(view.buildings.map(b=>[b.key,b.height]),[['relation/2',30]]);
  } finally { scene.free(); }
});

test('Dam square: a courtyard building listed in a building group is reviewed once with its own height', () => {
  const ring = (r: number) => [[-r,-r],[r,-r],[r,r],[-r,r],[-r,-r]].map(([lat,lon]) => ({lat:47+lat,lon:8+lon}));
  const child = {type:'relation',id:2,tags:{type:'multipolygon',building:'commercial',height:'18.3'},members:[
    {type:'way',ref:3,role:'outer',geometry:ring(2e-4)}, {type:'way',ref:4,role:'inner',geometry:ring(1e-4)},
  ]};
  for (const role of ['', 'outline', 'part']) {
    const group = {type:'relation',id:1,tags:{type:'building',building:'yes'},members:[{type:'relation',ref:2,role}]};
    const context = snapshot();
    context.osm = normaliseOsm(JSON.stringify({elements:[group,child]}));
    const scene = new StudyScene({snapshot:context,sources:[roof],options});
    try {
      const {view} = scene.review(context.settings);
      assert.deepEqual(view.buildings.map(b=>[b.key,b.height]),[['relation/2',18.3]]);
    } finally { scene.free(); }
  }
});

test('#13853 review height changes the horizon chart while terrain rays originate at the selected roof', () => {
  const context = snapshot(false, 2000);
  const high = { ...roof, id: 2, guid: 'high', triangles: roof.triangles.map((v,i) =>
    i % 3 === 1 ? v + 100 : i % 3 === 0 ? v + 100 : v) };
  const scene = new StudyScene({ snapshot: context, sources: [roof, high], options });
  try {
    const { view, preview } = scene.review(context.settings);
    assert.equal(view.observerHeight, 54);
    const [result] = scene.run([preview.find(f => f.id === roof.id)!.key], () => {});
    const alone = run(context).values;
    assert.ok(alone.terrainShadow![0] > 0);
    assert.deepEqual(result.values.terrainShadow, alone.terrainShadow);
    assert.deepEqual(result.values.terrainAcLoss, alone.terrainAcLoss);
  } finally {
    scene.free();
  }
});

test('#13854 station daylight alone preserves diffuse energy without a site beam', () => {
  const equator = { ...site, latitude: 0, longitude: -13.35, zone: 'UTC' };
  const input = { ...weather, latitude: 0, longitude: -12.95, offset: 0, distanceKm: 44.5,
    dni: hours(0), dhi: hours(0), ghi: hours(0) };
  const row = 78 * 24 + 6;
  input.dni[row] = 10;
  input.dhi[row] = input.ghi[row] = 5;
  const study = { ...options, site: equator, minutes: 60, weather: input };
  const [expected] = calculate([roof], gridFaces([roof], 1), study, () => undefined);
  const actual = run({ ...snapshot(), ...equator }, study);
  for (const face of [expected, actual]) {
    assert.equal(face.values.direct![0], 0);
    assert.ok(Math.abs(face.values.diffuse![0] - 0.005) < 1e-6);
  }
});

test('#13849 February 28 beam does not carry into a dark leap-day hour', () => {
  const south = { ...site, latitude: -45, longitude: -19.88, zone: 'UTC' };
  const input = { ...weather, latitude: -45, longitude: -19.88, offset: 0, distanceKm: 0,
    dni: hours(0), dhi: hours(0), ghi: hours(0) };
  const row = 58 * 24 + 6;
  input.dni[row] = 10;
  input.dhi[row] = input.ghi[row] = 5;
  const study = { ...options, year: 2024, month: 2, site: south, minutes: 60, weather: input };
  const [expected] = calculate([roof], gridFaces([roof], 1), study, () => undefined);
  const actual = run({ ...snapshot(), ...south }, study);
  // #13854 Compare against a real leap calendar with no Feb 29 beam.
  const leap = structuredClone(study);
  for (const field of ['dni','dhi','ghi','wind','temperature'] as const) {
    leap.weather[field].splice(59 * 24, 0, ...Array<number>(24).fill(0));
  }
  const single = run({ ...snapshot(), ...south }, leap).values.direct![0];
  assert.ok(single > 0);
  for (const face of [expected, actual]) {
    assert.ok(Math.abs(face.values.direct![0] - single) < single * 1e-5);
    assert.ok(Math.abs(face.values.diffuse![0] - 0.010) < 1e-6);
  }
});

test('#13849 apparent sunrise permits measured radiation before geometric sunrise', () => {
  const equator = { ...site, latitude: 0, longitude: 1.57, zone: 'UTC' };
  const input = { ...weather, latitude: 0, longitude: 1.57, offset: 0, distanceKm: 0,
    dni: hours(0), dhi: hours(0), ghi: hours(0) };
  const row = 78 * 24 + 5;
  input.dni[row] = 10;
  input.dhi[row] = input.ghi[row] = 5;
  const study = { ...options, year: 2024, site: equator, minutes: 60, weather: input };
  const [expected] = calculate([roof], gridFaces([roof], 1), study, () => undefined);
  const actual = run({ ...snapshot(), ...equator }, study);
  for (const face of [expected, actual]) {
    assert.equal(face.values.direct![0], 0);
    assert.ok(Math.abs(face.values.diffuse![0] - 0.005) < 1e-6);
  }
});
