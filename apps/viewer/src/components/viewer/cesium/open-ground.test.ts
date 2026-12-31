/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom';
import assert from 'node:assert/strict';
import { afterEach, mock, test } from 'node:test';
import * as Cesium from 'cesium';
import type { StreetMapShape } from '@ifc-lite/site-context';
import { createOpenGround, drawStreetMap } from './open-ground';

afterEach(() => mock.restoreAll());

const street = (kind: string, tunnel = false): StreetMapShape =>
  ({ layer: 'transportation', class: kind, area: false, tunnel, parts: [[[0, 0.5], [1, 0.5]]] });

/** Records what is stroked and filled, in order. */
function recorder() {
  const drawn: Array<{ what: 'fill' | 'stroke'; colour: string; width: number; points: number }> = [];
  let points = 0;
  const context = {
    fillStyle: '', strokeStyle: '', lineWidth: 0, lineJoin: '', lineCap: '',
    setTransform: mock.fn(), fillRect() {}, closePath() {},
    beginPath() { points = 0; }, moveTo() { points++; }, lineTo() { points++; },
    fill() { if (points) drawn.push({ what: 'fill', colour: this.fillStyle, width: 0, points }); },
    stroke() { if (points) drawn.push({ what: 'stroke', colour: this.strokeStyle, width: this.lineWidth, points }); },
  };
  return { drawn, context: context as unknown as CanvasRenderingContext2D & typeof context };
}

function ground(imageStatus: number) {
  const images: string[] = [], streets: string[] = [];
  let renders = 0;
  const { context } = recorder();
  mock.method(HTMLCanvasElement.prototype, 'getContext', () => context);
  const provider = createOpenGround(Cesium, {
    signal: new AbortController().signal, requestRender: () => { renders++; },
    fetch: async (url) => { images.push(String(url)); return new Response(null, { status: imageStatus }); },
    readStreets: async (x, y) => { streets.push(`${x}/${y}`); return [street('minor')]; },
  });
  return { provider, images, streets, context, renders: () => renders };
}
/** The stand-in for CesiumJS's own image request records each one. */
const ownRequests = (provider: unknown) => (provider as { requests: Array<{ resolve: (image: unknown) => void }> }).requests;

test('from afar the ground is satellite images, without a look for anything else', () => {
  const { provider, images, streets } = ground(404);
  void provider.requestImage(4290, 2868, 13);
  assert.equal(ownRequests(provider).length, 1);
  assert.deepEqual([images, streets], [[], []]);
});

test('close up, a place without sharp images gets the street map, one download for all its tiles', async () => {
  const { provider, images, streets, context, renders } = ground(404);
  const tiles = await Promise.all([[34320, 22944], [34321, 22944], [34323, 22947]].map(([x, y]) => provider.requestImage(x, y, 16)));
  assert.ok(tiles.every((tile) => tile instanceof HTMLCanvasElement), 'the street map must be drawn');
  assert.deepEqual([images, streets], [['https://tiles.mapterhorn.com/imagery/14/8580/5736.webp'], ['8580/5736']]);
  assert.equal(ownRequests(provider).length, 0);
  await new Promise((done) => setTimeout(done));
  assert.equal(renders(), 3, 'the globe must be told to draw each finished tile');
  // The second image shows the second quarter of the first row: one image is 2048 px of the whole tile.
  const placements = context.setTransform.mock.calls.map(({ arguments: at }) => at as unknown as number[]).filter(([scale]) => scale !== 1);
  assert.deepEqual(placements.map(([a, , , d, e, f]) => [a, d, Math.abs(e), Math.abs(f)]),
    [[2048, 2048, 0, 0], [2048, 2048, 512, 0], [2048, 2048, 1536, 1536]]);
});

test('close up, a place with sharp images keeps them and never asks for streets', async () => {
  const { provider, streets } = ground(200);
  const first = provider.requestImage(34320, 22944, 16);
  await new Promise((done) => setTimeout(done));
  assert.equal(ownRequests(provider).length, 1);
  ownRequests(provider)[0].resolve('image');
  assert.equal(await first, 'image');
  assert.deepEqual(streets, []);
});

test('an image service that is down fails the tile instead of passing for a place without images', async () => {
  const { provider, streets } = ground(503);
  await assert.rejects(Promise.resolve(provider.requestImage(34320, 22944, 16)), /HTTP 503/);
  assert.deepEqual(streets, []);
});

test('the credit names every source on screen', () => {
  const { credit } = (ground(404).provider as unknown as { options: { credit: Cesium.Credit } }).options;
  for (const name of ['Mapterhorn', 'Copernicus', 'swisstopo', 'OpenFreeMap', 'OpenMapTiles', 'OpenStreetMap']) assert.ok(credit.html.includes(name), `${name} is missing`);
  assert.equal(credit.showOnScreen, true);
});

/** WCAG contrast of two colours. */
function contrast(a: string, b: string): number {
  const light = (colour: string) => [1, 3, 5].map((at) => parseInt(colour.slice(at, at + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const [low, high] = [light(a), light(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

test('water is as dark as in the satellite images, and streets stand out from their edges', () => {
  const { drawn, context } = recorder();
  const lake: StreetMapShape = { layer: 'water', class: 'lake', area: true, tunnel: false, parts: [[[0, 0], [1, 0], [1, 1]]] };
  drawStreetMap(context, [lake, street('minor')], { scale: 1, left: 0, top: 0, metresWide: 1600 });
  const [water, edge, road] = drawn.map(({ colour }) => colour);
  // Measured over New York harbour at zoom 13: #374944 to #2c3e38.
  assert.ok(contrast(water, '#324641') < 1.15, `water ${water} is a different sea`);
  assert.ok(contrast(road, edge) > 3, `the street ${road} disappears in its edge ${edge}`);
});

test('streets have their real width, wide ones on top, and tunnels stay out', () => {
  const { drawn, context } = recorder();
  drawStreetMap(context, [street('motorway'), street('minor'), street('primary', true)], { scale: 1, left: 0, top: 0, metresWide: 1600 });
  assert.deepEqual(drawn.map(({ colour, width }) => [colour, Math.round(width * 1600 * 10) / 10]),
    [['#7b7467', 8.5], ['#7b7467', 17.5], ['#e3dccf', 7], ['#ecd49a', 16]]);
});
