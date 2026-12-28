/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import assert from 'node:assert/strict';
import test from 'node:test';
import { acquire, normaliseOsm } from './surroundings.js';
import type { ContextSettings } from './surroundings-types.js';
import { fetchTerrain } from './terrain.js';

test('terrain decodes relative Terrarium elevations and wraps tiles across the date line', async (t) => {
  const requested = new Set<string>();
  let closed = 0;
  function stubGlobal(name: string, value: unknown): void {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, name, previous);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const path = url.match(/\/terrarium\/(\d+)\/(\d+)\/(\d+)\.png$/);
    assert.ok(path);
    assert.ok(!requested.has(url), 'a tile should only be fetched once');
    requested.add(url);
    const [zoom, x, y] = path.slice(1).map(Number);
    assert.ok(x >= 0 && x < 2 ** zoom);
    const height = 100 + (x < 2 ** (zoom - 1) ? 20 : 0) + (y < 2 ** (zoom - 1) ? 10 : 0);
    return new Response(String(height));
  });
  stubGlobal('createImageBitmap', async (blob: Blob) => ({
    width: 256,
    height: 256,
    heightByte: Number(await blob.text()),
    close: () => { closed++; },
  }));
  stubGlobal('document', {
    createElement: () => ({
      getContext: () => {
        let heightByte = 0;
        return {
          drawImage: (bitmap: { heightByte: number }) => { heightByte = bitmap.heightByte; },
          getImageData: () => {
            const data = new Uint8ClampedArray(256 * 256 * 4);
            for (let offset = 0; offset < data.length; offset += 4) {
              data.set([128, heightByte, 128, 255], offset);
            }
            return { data };
          },
        };
      },
    }),
  });

  const result = await fetchTerrain(0, 180, undefined, undefined, new AbortController().signal);
  assert.equal(result.elevation, 120.5);
  assert.match(result.attribution, /Mapzen/);
  for (const [grid, radius] of [[result.near, 2000], [result.far, 50_000]] as const) {
    const center = (grid.size - 1) / 2;
    assert.equal(center * grid.step, radius);
    assert.equal(grid.heights.length, grid.size ** 2);
    assert.equal(grid.heights[center * grid.size + center], 0);
    assert.equal(grid.heights[0], -20);
    assert.equal(grid.heights.at(-1), 10);
  }
  assert.ok(result.far.step > result.near.step);
  assert.ok(requested.size <= 128);
  assert.equal(closed, requested.size);
  requested.clear();
  // #13853: capture settings before the first await and detach nested objects.
  const settings: ContextSettings = { radius:500, terrainRadius:2000, horizonRadius:50000,
    origin:[0,0,0], excluded:[], overrides:{} };
  const pending = acquire({ latitude:0,longitude:180,zone:'UTC',east:[1,0,0],north:[0,0,-1] },
    settings,new File(['{"elements":[]}'],'test.json'),new AbortController().signal);
  settings.radius = 1000;
  settings.origin[0] = 100;
  const snapshot = await pending;
  assert.equal(snapshot.settings.radius, 500);
  assert.equal(snapshot.settings.origin[0], 0);
});

test('terrain reports missing coverage and honors an already aborted signal', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  await assert.rejects(fetchTerrain(85, 0, 500, 80_000, new AbortController().signal), /latitude limit/);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(fetchTerrain(0, 0, 500, 10_000, controller.signal), { name: 'AbortError' });
  assert.equal(fetchMock.mock.callCount(), 0);
  await assert.rejects(fetchTerrain(0, 0, 500, 10_000, new AbortController().signal), /unavailable \(HTTP 404\)/);
});

test('#13853 share tagged outer geometry and exclude negative building tags', () => {
  const geometry = [{lat:1,lon:1},{lat:1,lon:2},{lat:2,lon:1},{lat:1,lon:1}];
  const outer = {type:'way',id:1,tags:{building:'yes'},geometry};
  const relation = {type:'relation',id:2,tags:{type:'multipolygon',building:'yes'},
    members:[{type:'way',ref:1,role:'outer',geometry}]};
  const elements = [relation,outer,{...outer,id:3,tags:{building:'no'}},
    {...outer,id:4,tags:{building:'no','building:part':'yes'}}];
  const data = JSON.parse(normaliseOsm(JSON.stringify({elements})));
  assert.deepEqual(data.elements.map((e:{id:number})=>e.id),[2,1,4]);
  // #14190: saved studies are accepted only in this form, so importing it again must not change it.
  assert.equal(normaliseOsm(JSON.stringify(data)),JSON.stringify(data));
  assert.deepEqual(data.elements[0].members,[{type:'way',ref:1,role:'outer'}]);
  assert.deepEqual(data.elements[1].geometry,geometry);
});

test('#13853 preserve a nested courtyard and reject missing ring references', () => {
  const square = (r: number) => [[-r,-r],[r,-r],[r,r],[-r,r],[-r,-r]].map(([lat,lon]) => ({lat,lon}));
  const parent = {type:'relation',id:1,tags:{building:'yes',type:'multipolygon'},members:[
    {type:'way',ref:3,role:'outer',geometry:square(2)}, {type:'relation',ref:2,role:'inner'},
  ]};
  const child = {type:'relation',id:2,tags:{type:'multipolygon'},members:[
    {type:'way',ref:4,role:'outer',geometry:square(1)},
  ]};
  const data = JSON.parse(normaliseOsm(JSON.stringify({elements:[parent,child]})));
  assert.deepEqual(data.elements[0].members[1], {type:'way',ref:4,role:'inner',geometry:square(1)});
  assert.equal(normaliseOsm(JSON.stringify(data)),JSON.stringify(data));
  assert.throws(() => normaliseOsm(JSON.stringify({elements:[parent]})), /nested OSM/);
});

// Dam square, Amsterdam: relation 3581185 lists the courtyard building 3581187 without a role.
test('Dam square: a building group keeps its relation members as references', () => {
  const square = (r: number) => [[-r,-r],[r,-r],[r,r],[-r,r],[-r,-r]].map(([lat,lon]) => ({lat,lon}));
  const group = (...roles: string[]) => ({type:'relation',id:1,tags:{building:'yes',type:'building'},
    members:roles.map(role => ({type:'relation',ref:2,role}))});
  const child = {type:'relation',id:2,tags:{building:'commercial',type:'multipolygon'},members:[
    {type:'way',ref:3,role:'outer',geometry:square(2)}, {type:'way',ref:4,role:'inner',geometry:square(1)},
  ]};
  for (const role of ['', 'outline', 'part']) {
    const data = JSON.parse(normaliseOsm(JSON.stringify({elements:[group(role),child]})));
    assert.deepEqual(data.elements, [group(role),child]);
    assert.equal(normaliseOsm(JSON.stringify(data)),JSON.stringify(data));
  }
  // An outline that is not itself a building would be lost, so it is still refused.
  assert.throws(() => normaliseOsm(JSON.stringify({elements:[group('outline'),{...child,tags:{type:'multipolygon'}}]})), /no geometry/);
});

test('#13853 download requests direct child relations with inline geometry', async (t) => {
  let query = '';
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    query = url.searchParams.get('data') ?? '';
    return new Response(null, {status:503});
  });
  await assert.rejects(acquire({latitude:0,longitude:0,zone:'UTC',east:[1,0,0],north:[0,0,-1]},
    {radius:500,terrainRadius:2000,horizonRadius:50000,origin:[0,0,0],excluded:[],overrides:{}},
    null,new AbortController().signal), /Overpass HTTP 503/);
  assert.match(query, /\(\._;rel\(r\);\);out geom;/);
});
