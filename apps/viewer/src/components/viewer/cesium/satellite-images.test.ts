/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom';
import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { setupCesiumDataSource, type SetupCesiumDataSourceParams } from './initCesiumViewer';

const env = (globalThis as typeof globalThis & { __VITE_ENV__?: Record<string, string | undefined> }).__VITE_ENV__ ??= {};
const realFetch = globalThis.fetch, realBitmap = globalThis.createImageBitmap;
/** A page reads the style once per key, so each test has a key of its own. */
let keys = 0;
let asked: string[] = [];
let drawn: unknown[][] = [];
let caching: unknown[] = [];
/** Images decoded and not yet released. */
let held = 0;

beforeEach(() => {
  asked = []; drawn = []; caching = []; held = 0;
  env.VITE_ARCGIS_API_KEY = `key-${++keys}`;
  globalThis.createImageBitmap = (async (blob: Blob) => { held++; return { from: await blob.text(), close() { held--; } }; }) as never;
  mock.method(HTMLCanvasElement.prototype, 'getContext', () => new Proxy({}, {
    get: (_, name) => (name === 'drawImage' ? (...at: unknown[]) => { drawn.push([(at[0] as { from: string }).from, ...at.slice(1)]); } : () => {}), set: () => true,
  }));
});
afterEach(() => {
  mock.restoreAll();
  mock.timers.reset();
  globalThis.fetch = realFetch;
  globalThis.createImageBitmap = realBitmap;
  delete env.VITE_ARCGIS_API_KEY;
  for (const { id } of getToasts()) dismiss(id);
});

interface Service {
  /** Status of the zoom 14 image of the open source: 200 where it has sharp images. */
  open?: number;
  style?: () => Response;
  tile?: (z: number, path: string) => Response;
}

const styleWith = (attribution: string, tiles = 'https://ibasemaps-api.arcgis.com/World_Imagery/MapServer/tile/{z}/{y}/{x}') =>
  Response.json({ version: 8, sources: { imagery: { type: 'raster', tiles: [tiles], attribution } } });

/** Recorded in shape from the public documentation of the service; the values are made up. */
function answers({ open = 404, style = () => styleWith('Esri, <b>Vantor</b>'), tile = () => new Response('image') }: Service = {}) {
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    asked.push(url);
    if (/tiles\.mapterhorn\.com/.test(url)) return new Response(null, { status: open });
    if (/styles\/arcgis\/imagery/.test(url)) return style();
    const [, path, z] = /MapServer\/tile\/((\d+)[\d/]+)/.exec(url) ?? [];
    if (z) { caching.push(init?.cache); return tile(Number(z), path); }
    return new Response(null, { status: 503 });
  };
}
const styles = () => asked.filter((url) => /styles\/arcgis\/imagery/.test(url)).length;
const paidTiles = () => asked.flatMap((url) => /MapServer\/tile\/([\d/]+)/.exec(url)?.[1] ?? []);
const streets = () => asked.filter((url) => /openfreemap/.test(url)).length;

async function globe() {
  const credits: string[] = [];
  let ground!: Cesium.UrlTemplateImageryProvider;
  const viewer = { scene: { globe: {} }, creditDisplay: { addStaticCredit: ({ html }: Cesium.Credit) => { credits.push(html); } },
    imageryLayers: { addImageryProvider: (provider: Cesium.UrlTemplateImageryProvider) => { ground = provider; } } };
  await setupCesiumDataSource({
    dataSource: 'osm-buildings', customBasemap: null, ionToken: '', Cesium, customTilesetUrl: null, isCancelled: () => false,
    viewer: viewer as unknown as SetupCesiumDataSourceParams['viewer'],
    lifetime: { host: () => ({ signal: new AbortController().signal, requestRender: () => {} }) } as SetupCesiumDataSourceParams['lifetime'],
    onBasemapWarning: () => {}, onTileset: () => {}, onBasemapErrorListener: () => {},
  });
  /** The street map is not on offer in these tests, so asking for it ends in an error. */
  const tile = (x: number, y: number, level: number) => Promise.resolve(ground.requestImage(x, y, level)).then(() => 'image', () => 'street map');
  return { credits, tile, afar: () => { void ground.requestImage(4290, 2868, 13); } };
}

test('close up, sharp images take the place of the street map, counted as images and not as sessions', async () => {
  answers();
  const first = await globe();
  assert.deepEqual(await Promise.all([first.tile(34320, 22944, 16), first.tile(34321, 22944, 16)]), ['image', 'image']);
  assert.deepEqual(paidTiles().slice(0, 4), ['17/45888/68640', '17/45888/68641', '17/45889/68640', '17/45889/68641'], 'a tile of 512 pixels is four of the next zoom');
  assert.equal(drawn.length, 8);
  assert.match(asked.find((url) => /MapServer/.test(url))!, new RegExp(`token=key-${keys}&blankTile=false$`));
  assert.deepEqual([...new Set(caching)], ['force-cache'], 'an image the browser still has is paid for again');
  assert.equal(held, 0, 'images stay in memory');
  assert.deepEqual(first.credits, ['<a href="https://www.esri.com/" target="_blank" rel="noopener">Powered by Esri</a> · Esri, Vantor']);
  const second = await globe();
  await second.tile(34330, 22944, 16);
  assert.equal(styles(), 1, 'globes share what the style says');
  assert.equal(asked.filter((url) => /session/i.test(url)).length, 0, 'a session token would count sessions');
  assert.equal(second.credits.length, 1, 'each globe needs the credit');
  assert.equal(streets(), 0);
});

test('Esri is not asked from afar or where open sharp images exist', async () => {
  answers({ open: 200 });
  const { tile, afar } = await globe();
  afar();
  void tile(34320, 22944, 16);
  await new Promise((done) => setTimeout(done, 20));
  assert.ok(asked.some((url) => /mapterhorn/.test(url)), 'the open images were not looked for');
  assert.equal(asked.filter((url) => /arcgis/.test(url)).length, 0);
});

test('without a key the street map stays, and nothing is asked of the service', async () => {
  delete env.VITE_ARCGIS_API_KEY;
  answers();
  assert.equal(await (await globe()).tile(34320, 22944, 16), 'street map');
  assert.deepEqual([asked.filter((url) => /arcgis/.test(url)).length, streets() > 0, getToasts().length], [0, true, 0]);
});

for (const [name, service, notice] of [
  ['the limit is reached', { style: () => new Response(null, { status: 429 }) }, /limit for satellite images is reached/i],
  ['the limit is reached while images load', { tile: () => new Response(null, { status: 429 }) }, /limit for satellite images is reached/i],
  ['the account loses access, as at the free limit', { tile: () => new Response(null, { status: 403 }) }, /Esri refuses.*limit/i],
  ['an image is refused in the body of an answer', { tile: () => Response.json({ error: { code: 498, message: 'Invalid token' } }) }, /Esri refuses.*limit/i],
  ['the key is refused in the body of an answer', { style: () => Response.json({ error: { code: 498, message: 'Invalid token' } }) }, /Esri refuses.*limit/i],
  ['the service cannot be reached', { style: () => { throw new TypeError('Failed to fetch'); } }, /not available/i],
  ['the style sends the key somewhere else', { style: () => styleWith('Esri', 'https://arcgis.com.example.org/{z}/{y}/{x}') }, /not available/i],
] as const satisfies ReadonlyArray<readonly [string, Service, RegExp]>) {
  test(`when ${name}, the street map comes back with one notice, and nothing is asked again`, async () => {
    answers(service);
    const { tile, credits } = await globe();
    assert.deepEqual(await Promise.all([tile(34320, 22944, 16), tile(34321, 22944, 16)]), ['street map', 'street map']);
    assert.ok(streets() > 0, 'the street map was not asked for');
    await (await globe()).tile(34400, 22944, 16);
    assert.equal(styles(), 1);
    assert.equal(asked.filter((url) => /example\.org/.test(url)).length, 0);
    assert.equal(getToasts().length, 1);
    assert.match(getToasts()[0].message, notice);
    assert.deepEqual(credits, []);
  });
}

test('where the images end, the finest one is enlarged, and the street map is the last resort', async () => {
  answers({ tile: (z) => (z > 15 ? new Response(null, { status: 404 }) : new Response(`z${z}`)) });
  assert.equal(await (await globe()).tile(34321, 22947, 16), 'image');
  assert.deepEqual(drawn, [['z15', 128, 128, 128, 128, 0, 0, 512, 512]]);
  answers({ tile: () => new Response(null, { status: 404 }) });
  assert.equal(await (await globe()).tile(34400, 22944, 16), 'street map');
  assert.equal(getToasts().length, 0, 'a gap in the images is not a failure of the service');
});

test('when one of four images is refused, the others are released and the refusal is told', async () => {
  let failed = 0;
  answers({ tile: (_, path) => (path.endsWith('/68640') ? new Response('image') : new Response(null, { status: failed++ ? 403 : 500 })) });
  const { tile } = await globe();
  assert.equal(await tile(34320, 22944, 16), 'street map');
  assert.equal(held, 0, 'images stay in memory');
  assert.match(getToasts()[0].message, /Esri refuses/);
});

test('the credit of the service is shown as text, never as markup', async () => {
  answers({ style: () => styleWith('A &amp; B, <img src=x onerror=alert(1)>&lt;script&gt;') });
  const { credits, tile } = await globe();
  await tile(34320, 22944, 16);
  assert.equal(credits[0].split(' · ')[1], 'A &amp; B, &lt;script&gt;');
});
