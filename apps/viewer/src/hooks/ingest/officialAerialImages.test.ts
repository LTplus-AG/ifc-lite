/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Official aerial images under the Natural style, against services that answer as the real ones did
 * on 2026-12-22: HTTP 404, plain white or plain black where they have no images. The download takes
 * long enough for the user to do something else meanwhile.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, before, beforeEach, test } from 'node:test';
import proj4 from 'proj4';
import type { MeshData } from '@ifc-lite/geometry';
import type { Renderer } from '@ifc-lite/renderer';
import { toast } from '@/components/ui/toast';
import { SiteContextCard } from '@/components/viewer/properties/SiteContextCard';
import { SiteContextAttribution } from '@/components/viewer/site-context/SiteContextAttribution';
import { ViewportHud } from '@/components/viewport-ui/hud/ViewportHud';
import de from '@/i18n/locales/de';
import { registerLocale, setLocale } from '@/i18n/registry';
import { resetFeaturesForTest } from '@/lib/features';
import { setGlobalRendererRef } from '@/lib/renderer-ref';
import { applySiteContextVisualStyle, clearSavedSiteContextDrapes } from '@/lib/site-context/apply-lookdev-style';
import * as lookdev from '@/lib/site-context/apply-lookdev-style';
import { siteContextSpatialReference } from '@/lib/site-context/site-context-model';
import { useViewerStore } from '@/store';
import { cleanup, click, render } from '@/test/render';
import { fixtureModel } from '@/test/store-fixture';
import { act, createElement } from 'react';
import { drapeRasterOnTerrains } from './terrainImageryDrape';

const initial = useViewerStore.getState();
const original = { error: toast.error, info: toast.info, fetch: globalThis.fetch, canvas: globalThis.OffscreenCanvas, bitmap: globalThis.createImageBitmap };

type Picture = 'photo' | 'white' | 'black' | 'grey' | 'half white' | null;
let requested: URL[];
let uploads: MeshData[][];
let messages: string[];
/** Notices that nothing failed, only that there is nothing to show. */
let notices: string[];
/** What the service answers for a level; `null` is HTTP 404. */
let answer: (zoom: number) => Picture;
let status: number;
/** Runs when the first image is asked for, before it arrives. */
let onDownload: () => void;
/** Optional gate that holds downloads open until released. */
let holdDownload: Promise<void> | null;
/** Runs when the finished image is prepared for the GPU. */
let onTexture: () => void;
/** Runs when the renderer requests a render. */
let onRender: () => void;
let sourceBitmaps: { created: number; closed: number };
let textureBitmaps: { created: number; closed: number };
let open: number;
let onTileDraw: () => void;
let closedTiles: number;

const zoomOf = (url: URL) => Number(url.searchParams.get('TILEMATRIX') ?? /\/(\d+)\/\d+\/\d+(\.jpeg)?$/.exec(url.pathname)?.[1] ?? NaN);
const zooms = () => [...new Set(requested.map(zoomOf))];
const hosts = () => [...new Set(requested.map(url => url.host))];
const terrain = () => useViewerStore.getState().models.get('terrain');
const imagery = () => useViewerStore.getState().siteContextModels.get('terrain')?.imagery;
const hasTexture = () => terrain()?.geometryResult?.meshes.some(mesh => mesh.textureRef) ?? false;

const pause = (ms: number) => new Promise(done => setTimeout(done, ms));
/** Loaded late, so that this file also runs without the module under test. Settles once every import asked for before it has. */
const lateModule = () => { const path = './officialAerialImages'; return import(path).catch(() => undefined); };
type CoverageModule = {
  officialImageryFor: (bounds: readonly [number, number, number, number]) => { area: string }[];
  hasImage: (context: OffscreenCanvasRenderingContext2D, rect: readonly [number, number, number, number]) => boolean;
  terrainPixels: (
    bounds: readonly [number, number, number, number],
    range: { zoom: number; xMin: number; xMax: number; yMin: number; yMax: number },
  ) => [number, number, number, number];
};
const lateCoverage = (): Promise<CoverageModule | undefined> => {
  const path = '../../lib/terrain-imagery/official-imagery-coverage';
  return import(path).catch(() => undefined);
};

/** Until nothing has been asked for, answered or drawn for a while. The import keeps a busy computer from looking like that. */
async function quiet(): Promise<void> {
  let seen = '';
  for (let still = 0; still < 6;) {
    await pause(15);
    await lateModule();
    const now = JSON.stringify([requested.length, uploads.length, messages.length, notices.length, open, Boolean(imagery())]);
    still = now === seen && open === 0 ? still + 1 : 0;
    seen = now;
  }
}
async function natural(): Promise<void> {
  applySiteContextVisualStyle('satellite-natural');
  uploads = [];
  // Joins the run the style just started: the first one loads modules for longer than a quiet moment lasts.
  await lookdev.drapeWorldwideTerrainForStyle?.('terrain');
  await quiet();
}

const PLACES = {
  utrecht: ['EPSG:25831', 5.12, 52.09], graz: ['EPSG:25833', 15.44, 47.07], paris: ['EPSG:25831', 2.35, 48.857], madrid: ['EPSG:25830', -3.70, 40.417],
  berlin: ['EPSG:25833', 13.405, 52.52], denver: ['EPSG:32613', -104.99, 39.74], munich: ['EPSG:25832', 11.57, 48.13], london: ['EPSG:25830', -0.12, 51.5],
  helsinki: ['EPSG:25835', 24.945, 60.17], anchorage: ['EPSG:32606', -149.9, 61.2], fiji: ['EPSG:32701', 179.9999, -16.8], ocean: ['EPSG:32629', -12, 45],
} as const;

function loadTerrain(place: keyof typeof PLACES, size = 80) {
  const [crs, lon, lat] = PLACES[place];
  const [zone, south] = [Number(crs.slice(-2)), crs.startsWith('EPSG:327')];
  proj4.defs(crs, `+proj=utm +zone=${zone}${south ? ' +south' : ''} +datum=WGS84 +units=m +no_defs`);
  const [east, north] = proj4('EPSG:4326', crs, [lon, lat]).map(Math.round);
  const bounds = { min: { x: 0, y: 0, z: -size }, max: { x: size, y: 10, z: 0 } };
  const mesh: MeshData = {
    expressId: 1, color: [0.5, 0.5, 0.5, 1], material: { roughness: 0.94 },
    positions: new Float32Array([0, 0, 0, size / 2, 0, -size / 2, size, 0, -size]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]),
  };
  const origin: [number, number, number] = [east, north, 0];
  const model = {
    ...fixtureModel('terrain'), visible: true, spatialReference: siteContextSpatialReference({ crs, verticalCrs: 'EPSG:3855', origin }, 'terrain', true),
    geometryResult: {
      meshes: [mesh], totalVertices: 3, totalTriangles: 1,
      coordinateInfo: { originShift: { x: 0, y: 0, z: 0 }, originalBounds: bounds, shiftedBounds: bounds, hasLargeCoordinates: false },
    },
  };
  useViewerStore.setState({ models: new Map([[model.id, model]]), siteContextModels: new Map(), siteContextVisualStyle: 'architectural-clay' });
  useViewerStore.getState().registerSiteContextModel(model.id, { kind: 'terrain', attribution: [], issues: [], complete: true, origin });
}
const removeTerrain = () => useViewerStore.setState({ models: new Map(), siteContextModels: new Map() });

/** A canvas that knows which picture lies where. */
class PaintedCanvas {
  private painted: Array<{ picture: Picture; x: number; y: number; right: number; bottom: number }> = [];
  constructor(readonly width: number, readonly height: number) {}
  getContext() {
    if (this.width % 256 === 2) onTexture();
    return {
      fillStyle: '', fillRect() {},
      drawImage: (image: { picture: Picture }, x: number, y: number, width = this.width, height = this.height) => {
        if (image.picture) onTileDraw();
        this.painted.push({ picture: image.picture, x, y, right: x + width, bottom: y + height });
      },
      getImageData: (left: number, top: number, width: number, height: number) => {
        const data = new Uint8ClampedArray(width * height * 4);
        const last = [...this.painted].reverse();
        for (let row = 0; row < height; row += 1) {
          for (let col = 0; col < width; col += 1) {
            const [x, y] = [left + col, top + row];
            const picture = last.find(entry => entry.x <= x && x < entry.right && entry.y <= y && y < entry.bottom)?.picture;
            if (!picture) continue;
            const white = picture === 'white' || (picture === 'half white' && y < this.height / 2);
            data.fill(white ? 255 : picture === 'black' ? 0 : picture === 'grey' ? 204 : 90 + ((x * 7 + y * 13) % 60), (row * width + col) * 4, (row * width + col) * 4 + 3);
          }
        }
        return { data };
      },
    };
  }
  transferToImageBitmap() {
    const bucket = this.width % 256 === 2 ? textureBitmaps : sourceBitmaps;
    bucket.created += 1;
    let closed = false;
    return {
      close() {
        if (!closed) { closed = true; bucket.closed += 1; }
      },
    };
  }
}

before(async () => {
  registerLocale('de', de);
  await lateModule();
});

beforeEach(() => {
  resetFeaturesForTest({ default: 'all' });
  requested = []; uploads = []; messages = []; notices = []; status = 200; open = 0;
  answer = () => 'photo'; onDownload = () => {}; holdDownload = null; onTexture = () => {}; onRender = () => {};
  onTileDraw = () => {};
  closedTiles = 0;
  sourceBitmaps = { created: 0, closed: 0 };
  textureBitmaps = { created: 0, closed: 0 };
  toast.error = (message: string) => { messages.push(message); };
  toast.info = (message: string) => { notices.push(message); };
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    requested.push(url);
    open += 1;
    if (requested.length === 1) onDownload();
    if (holdDownload) await holdDownload;
    await pause(3);
    open -= 1;
    const picture = answer(zoomOf(url));
    return picture === null ? new Response('gone', { status: 404 }) : new Response(picture, { status, headers: { 'content-type': 'image/jpeg' } });
  }) as typeof globalThis.fetch;
  globalThis.createImageBitmap = (async (blob: Blob) => ({
    picture: await blob.text(),
    close() { closedTiles += 1; },
  })) as unknown as typeof globalThis.createImageBitmap;
  globalThis.OffscreenCanvas = PaintedCanvas as unknown as typeof globalThis.OffscreenCanvas;
  setGlobalRendererRef({ current: {
    isReady: () => true, requestRender() { onRender(); }, getScene: () => ({ removeMeshesForEntities() {} }),
    addMeshes: (meshes: MeshData[]) => { uploads.push(meshes); return { ok: true }; },
  } as unknown as Renderer });
});

afterEach(() => {
  cleanup();
  setLocale('en');
  setGlobalRendererRef(null);
  clearSavedSiteContextDrapes();
  resetFeaturesForTest();
  useViewerStore.setState(initial, true);
  toast.error = original.error; toast.info = original.info;
  globalThis.fetch = original.fetch; globalThis.OffscreenCanvas = original.canvas; globalThis.createImageBitmap = original.bitmap;
});

for (const [place, host, zoom, credit] of [
  ['utrecht', 'service.pdok.nl', 21, 'Beeldmateriaal.nl'],
  ['graz', 'mapsneu.wien.gv.at', 20, 'Data source: basemap.at'],
  ['paris', 'data.geopf.fr', 19, 'Institut national de l\'information géographique et forestière (IGN)'],
  ['madrid', 'www.ign.es', 20, 'CC BY 4.0 scne.es'],
  ['berlin', 'gdi.berlin.de', NaN, 'Geoportal Berlin, Digitale farbige TrueOrthophotos 2026 (DOP20RGBI)'],
  ['denver', 'basemap.nationalmap.gov', 16, 'Map services and data available from U.S. Geological Survey, National Geospatial Program.'],
] as const) {
  test(`a site in ${place} shows the images of ${host} with their credit, and asks no other service`, async () => {
    loadTerrain(place);
    await natural();
    assert.ok(hasTexture(), `the terrain shows its images: ${messages.join()}`);
    assert.deepEqual(hosts(), [host]);
    assert.deepEqual(zooms(), [zoom], 'only the sharpest level is downloaded');
    assert.equal(imagery()?.attribution.text, credit);
    assert.deepEqual(messages, []);
  });
}

// #15789: all four corners and the centre are inside, but the northern edge crosses the boundary twice.
test('Berlin coverage excludes a box straddling the inward bend at 13.438° E', async () => {
  const coverage = await lateCoverage();
  assert.ok(coverage);
  assert.deepEqual(coverage.officialImageryFor([13.433, 52.637, 13.443, 52.6429]), []);
  assert.deepEqual(coverage.officialImageryFor([13.433, 52.637, 13.443, 52.641]).map(source => source.area), ['berlin']);
});

test('Berlin\'s service draws the whole area in one image, placed on the tile grid', async () => {
  loadTerrain('berlin');
  await natural();
  assert.equal(requested.length, 1, 'one request');
  const [west, south, east, north] = requested[0].searchParams.get('BBOX')!.split(',').map(Number);
  const [x, y] = proj4('EPSG:4326', 'EPSG:3857', [13.405, 52.52]);
  assert.ok(west <= x && x <= east && south <= y && y <= north, 'the box holds the site');
  const pixel = (east - west) / Number(requested[0].searchParams.get('WIDTH'));
  assert.ok(Math.abs(pixel - (2 * 20_037_508.342789244) / 256 / 2 ** 19) < 1e-6, `one pixel is one pixel of level 19: ${pixel}`);
});

for (const place of ['munich', 'london', 'helsinki', 'anchorage', 'ocean', 'fiji'] as const) {
  test(`${place} has no openly licensed images: nothing is asked for and one sentence says so`, async () => {
    loadTerrain(place);
    await natural();
    assert.deepEqual(notices, ['No openly licensed aerial images are available for this area, so the terrain stays plain.']);
    assert.deepEqual(messages, [], 'not shown as an error');
    assert.deepEqual(hosts(), []);
    assert.ok(!hasTexture(), 'the terrain stays plain');
  });
}

test('says so in the chosen language', async () => {
  setLocale('de');
  loadTerrain('munich');
  await natural();
  assert.deepEqual(notices, ['Für dieses Gebiet gibt es keine frei nutzbaren Luftbilder, das Gelände bleibt ohne Bild.']);
  assert.deepEqual(messages, [], 'not shown as an error');
});

for (const picture of ['white', 'black', 'grey', 'half white'] as const) {
  test(`a service that answers ${picture} for a place without images is not believed`, async () => {
    // A smaller crop can fall entirely in the photographed half of a lower zoom.
    answer = zoom => picture === 'half white' && zoom < 21 ? null : picture;
    loadTerrain('utrecht');
    await natural();
    assert.deepEqual(notices, ['No openly licensed aerial images are available for this area, so the terrain stays plain.']);
    assert.deepEqual(messages, [], 'not shown as an error');
    assert.ok(!hasTexture(), 'no empty image is shown');
    assert.equal(imagery(), undefined);
  });
}

// #15789: a successful download can still mean the service has no photo at this zoom.
test('Graz falls back from white HTTP 200 tiles at zoom 20 to photos at zoom 19', async () => {
  answer = zoom => zoom === 20 ? 'white' : 'photo';
  loadTerrain('graz');
  await natural();
  assert.deepEqual(zooms(), [20, 19]);
  assert.ok(hasTexture());
  assert.equal(imagery()?.attribution.text, 'Data source: basemap.at');
  assert.deepEqual(notices, []);
  assert.deepEqual(messages, []);
});

test('a photo beside or below a late white tile still covers its own crop (#15789)', async () => {
  const coverage = await lateCoverage();
  assert.ok(coverage);
  const context = new OffscreenCanvas(512, 512).getContext('2d');
  assert.ok(context);
  const photo = await createImageBitmap(new Blob(['photo']));
  const white = await createImageBitmap(new Blob(['white']));
  context.drawImage(photo, 256, 0, 256, 256);
  context.drawImage(photo, 0, 256, 256, 256);
  context.drawImage(white, 0, 0, 256, 256);
  photo.close();
  white.close();
  assert.equal(coverage.hasImage(context, [256, 0, 288, 32]), true);
  assert.equal(coverage.hasImage(context, [0, 256, 32, 288]), true);
  assert.equal(coverage.hasImage(context, [224, 0, 288, 32]), false);
});

test('closes each downloaded tile even when drawing the mosaic throws (#15789)', async () => {
  onTileDraw = () => { throw new Error('tile draw failed'); };
  loadTerrain('graz');
  await natural();
  assert.deepEqual(messages, ['tile draw failed']);
  assert.ok(requested.length > 0);
  assert.equal(closedTiles, requested.length);
  assert.equal(sourceBitmaps.created, 0);
});

test('takes the sharpest level the service has for the whole terrain', async () => {
  answer = zoom => (zoom > 18 ? null : 'photo');
  loadTerrain('graz');
  await natural();
  assert.ok(hasTexture(), 'the terrain shows its images');
  assert.deepEqual(zooms(), [20, 19, 18]);
});

test('a level that would not lie flat on a large terrain is never downloaded', async () => {
  loadTerrain('utrecht', 3900);
  await natural();
  assert.ok(hasTexture(), `the terrain shows its images: ${messages.join()}`);
  assert.deepEqual(zooms(), [15], 'level 16 would fit the texture, but not lie flat');
});

test('says why when the download or the drawing fails', async () => {
  status = 503;
  loadTerrain('utrecht');
  await natural();
  assert.equal(messages.length, 1);
  assert.match(messages[0], /^The official aerial images could not be reached \(service\.pdok\.nl answered HTTP 503\)/);
  messages = [];
  setLocale('de');
  loadTerrain('utrecht');
  await natural();
  assert.equal(messages.length, 1);
  assert.match(messages[0], /^Die amtlichen Luftbilder sind nicht erreichbar \(service\.pdok\.nl antwortete mit HTTP 503\)/);
  assert.doesNotMatch(messages[0], /\banswered\b/i);
  setLocale('en');
  messages = [];
  status = 200;
  onTexture = () => { throw new Error('no memory left'); };
  loadTerrain('utrecht');
  await natural();
  assert.deepEqual(messages, ['no memory left']);
  assert.equal(imagery(), undefined);
});

test('with third-party services turned off nothing is asked for', async () => {
  resetFeaturesForTest({ default: 'all', disable: ['privacy.third-party'] });
  loadTerrain('utrecht');
  await natural();
  assert.deepEqual(hosts(), []);
  resetFeaturesForTest({ default: 'all' });
  await natural();
  assert.ok(hasTexture(), 'turned on again, the images show');
});

/** Metres on a side, at level 18 or so: far more tiles than are asked for at the same time. */
const MANY_TILES = 1000;

for (const [what, leave] of [['another style is picked', () => applySiteContextVisualStyle('architectural-clay')], ['the terrain is removed', removeTerrain]] as const) {
  test(`once ${what} no further tile is asked for`, async () => {
    loadTerrain('utrecht', MANY_TILES);
    onDownload = () => { queueMicrotask(leave); };
    await natural();
    assert.ok(requested.length > 0 && requested.length <= 4, `only the requests already under way: ${requested.length}`);
    assert.ok(!hasTexture(), 'no image comes back');
    assert.equal(imagery(), undefined);
    assert.deepEqual(messages, []);
  });

  test(`${what} while the image is prepared: it does not come back into the scene`, async () => {
    loadTerrain('utrecht');
    let prepared = 0;
    onTexture = () => { prepared += 1; leave(); };
    await natural();
    assert.equal(prepared, 1, 'the image was prepared once');
    assert.ok(uploads.every(meshes => meshes.every(mesh => !mesh.textureRef)), 'the scene never gets the image');
    assert.equal(imagery(), undefined);
    assert.deepEqual(messages, []);
  });
}

test('Natural picked again meanwhile ends with the images', async () => {
  loadTerrain('utrecht');
  onDownload = () => { queueMicrotask(() => { applySiteContextVisualStyle('architectural-clay'); applySiteContextVisualStyle('satellite-natural'); }); };
  await natural();
  assert.ok(hasTexture(), 'the terrain shows its images');
  assert.equal(imagery()?.attribution.text, 'Beeldmateriaal.nl');
  assert.deepEqual(messages, []);
});

test('images that a change of the ground let go of are asked for again; an image of the user\'s own is not replaced', async () => {
  loadTerrain('utrecht');
  await natural();
  assert.ok(hasTexture(), 'setup: the terrain shows its images');
  /** What a pad cut under another style does: the terrain keeps no images to put back. */
  const loseImages = () => { applySiteContextVisualStyle('architectural-clay'); clearSavedSiteContextDrapes('terrain'); requested = []; };
  loseImages();
  applySiteContextVisualStyle('satellite-natural');
  await quiet();
  assert.deepEqual(hosts(), ['service.pdok.nl']);
  assert.ok(hasTexture() && imagery(), 'images and credit are back');

  loseImages();
  const drape = terrain()?.terrainImagery;
  assert.ok(drape, 'setup: the terrain records its image');
  useViewerStore.getState().updateModel('terrain', { terrainImagery: { ...drape, source: 'file', sourceName: 'own.tif' } });
  applySiteContextVisualStyle('satellite-natural');
  await quiet();
  assert.deepEqual(hosts(), []);
});

function Card() {
  const model = useViewerStore(s => s.models.get('terrain'));
  return model ? createElement(SiteContextCard, { model }) : null;
}
const cardButton = (card: HTMLElement) => [...card.querySelectorAll('button')].find(button => button.textContent === 'Show official aerial images');

test('the card\'s button shows the images in the Natural style, and leaving it takes them off', async () => {
  loadTerrain('utrecht');
  const card = render(createElement(Card));
  const button = cardButton(card);
  assert.ok(button, 'the button is offered');
  click(button);
  await quiet();
  assert.equal(useViewerStore.getState().siteContextVisualStyle, 'satellite-natural');
  assert.ok(hasTexture(), 'the terrain shows its images');
  applySiteContextVisualStyle('architectural-clay');
  assert.ok(!hasTexture() && !imagery(), 'images and credit are gone');
});

test('a style picked while the card\'s button downloads stops it', async () => {
  loadTerrain('utrecht', MANY_TILES);
  onDownload = () => { queueMicrotask(() => applySiteContextVisualStyle('architectural-clay')); };
  const card = render(createElement(Card));
  const button = cardButton(card);
  assert.ok(button, 'the button is offered');
  click(button);
  await quiet();
  assert.ok(requested.length > 0 && requested.length <= 4, `only the requests already under way: ${requested.length}`);
  assert.ok(!hasTexture() && !imagery(), 'neither images nor credit');
  assert.deepEqual(messages, []);
});

async function drapeOwnImage(name = 'own.tif', source: 'file' | 'tiles' = 'file'): Promise<void> {
  const [crs, lon, lat] = PLACES.utrecht;
  const [east, north] = proj4('EPSG:4326', crs, [lon, lat]).map(Math.round);
  const [outcome] = await drapeRasterOnTerrains({
    name, source,
    placement: { width: 200, height: 200, affine: { a: 1, b: 0, c: east - 50, d: 0, e: -1, f: north + 150 }, crs, crsSource: 'test', placement: 'GeoTIFF' },
    texture: async () => ({ bitmap: { close() {} } as unknown as ImageBitmap, imageWidth: 200, imageHeight: 200 }),
  }, ['terrain']);
  assert.ok(outcome?.result.ok, `setup: own image ${name} draped`);
}

for (const [label, name, source] of [
  ['an image file of the user\'s own', 'own.tif', 'file'],
  ['a custom tile source', 'custom.example tiles, zoom 18', 'tiles'],
] as const) {
  test(`${label} draped while the official download is under way is not overwritten`, async () => {
    loadTerrain('utrecht');
    let release!: () => void;
    holdDownload = new Promise<void>(resolve => { release = resolve; });
    let ownDrape: Promise<void> | undefined;
    onDownload = () => { ownDrape = drapeOwnImage(name, source).finally(release); };
    await natural();
    await ownDrape;
    assert.equal(terrain()?.terrainImagery?.sourceName, name, 'the user image stays on the terrain');
    assert.equal(imagery(), undefined, 'no official credit is attached');
    assert.deepEqual(messages, []);
  });
}

test('a user image draped while the official image is prepared is not overwritten', async () => {
  loadTerrain('utrecht');
  onTexture = () => {
    const current = terrain()!;
    const drape = { sourceName: 'own.tif', source: 'file' as const } as NonNullable<typeof current.terrainImagery>;
    useViewerStore.getState().updateModel('terrain', { terrainImagery: drape });
  };
  await natural();
  assert.equal(terrain()?.terrainImagery?.sourceName, 'own.tif');
  assert.equal(imagery(), undefined);
  assert.deepEqual(messages, []);
});

test('a user image draped after official images clears their credit in the card and viewport, also after switching styles', async () => {
  loadTerrain('utrecht');
  await natural();
  assert.equal(imagery()?.attribution.text, 'Beeldmateriaal.nl', 'setup: official credit is shown');

  // A style round trip caches the official credit for Natural.
  applySiteContextVisualStyle('architectural-clay');
  applySiteContextVisualStyle('satellite-natural');
  assert.equal(imagery()?.attribution.text, 'Beeldmateriaal.nl', 'setup: official credit returns with Natural');

  const root = render(createElement('div', null, createElement(ViewportHud), createElement(SiteContextAttribution), createElement(Card)));
  assert.match(root.textContent ?? '', /Beeldmateriaal\.nl/);

  await act(async () => { await drapeOwnImage('own.tif', 'file'); });
  assert.equal(imagery(), undefined, 'the old official metadata is cleared');
  assert.equal(terrain()?.terrainImagery?.sourceName, 'own.tif');
  assert.equal(root.querySelector('[data-testid="site-context-attribution"]'), null, 'viewport no longer credits the old provider');
  assert.ok(!(root.textContent ?? '').includes('Beeldmateriaal.nl'), 'card no longer credits the old provider');
  assert.match(root.textContent ?? '', /own\.tif/, 'card shows the user image');

  // Leaving Natural and coming back keeps the user image and never brings back the old official credit.
  act(() => {
    applySiteContextVisualStyle('architectural-clay');
    applySiteContextVisualStyle('satellite-natural');
  });
  await quiet();
  assert.ok(hasTexture(), 'the user image comes back in Natural');
  assert.equal(terrain()?.terrainImagery?.sourceName, 'own.tif');
  assert.equal(imagery(), undefined, 'cached official credit stays gone after style round trip');
  assert.equal(root.querySelector('[data-testid="site-context-attribution"]'), null, 'viewport stays clear of the old provider');
  assert.ok(!(root.textContent ?? '').includes('Beeldmateriaal.nl'), 'card stays clear of the old provider');
  assert.match(root.textContent ?? '', /own\.tif/, 'card still shows the user image');
});

test('hasImage accepts a 109x109 photo with a white or black bottom-right corner sliver and clamps out-of-bounds crops', async () => {
  const coverage = await lateCoverage();
  assert.ok(coverage, 'coverage module loaded');
  const makeContext = (sliverColour: 0 | 255 | null) => ({
    canvas: { width: 256, height: 256 },
    getImageData: (left: number, top: number, width: number, height: number) => {
      const data = new Uint8ClampedArray(width * height * 4);
      for (let row = 0; row < height; row += 1) {
        for (let col = 0; col < width; col += 1) {
          const x = left + col;
          const y = top + row;
          const i = (row * width + col) * 4;
          const outOfBounds = x < 0 || y < 0 || x >= 256 || y >= 256;
          const inSliver = sliverColour !== null && x >= 96 && x < 109 && y >= 96 && y < 109;
          const value = outOfBounds ? 0 : inSliver ? sliverColour : 90 + ((x * 7 + y * 13) % 60);
          data[i] = value;
          data[i + 1] = value;
          data[i + 2] = value;
          data[i + 3] = outOfBounds ? 0 : 255;
        }
      }
      return { data };
    },
  }) as unknown as OffscreenCanvasRenderingContext2D;

  for (const sliverColour of [255, 0] as const) {
    assert.equal(coverage.hasImage(makeContext(sliverColour), [0, 0, 109, 109]), true, `109x109 photo with ${sliverColour} bottom-right sliver`);
  }
  const photo = makeContext(null);
  assert.equal(coverage.hasImage(photo, [0, 0, 257, 257]), true, 'out-of-bounds right/bottom crop clamped to canvas');
  assert.equal(coverage.hasImage(photo, [-1, -1, 257, 257]), true, 'out-of-bounds crop clamped on all sides');
  assert.equal(coverage.hasImage(photo, [256, 0, 257, 109]), false, 'crop past canvas edge is empty');
  assert.equal(coverage.hasImage(photo, [50, 50, 50, 100]), false, 'zero-width crop is empty');
  assert.deepEqual(
    coverage.terrainPixels([-181, -86, 181, 86], { zoom: 0, xMin: 0, xMax: 0, yMin: 0, yMax: 0 }),
    [0, 0, 256, 256],
    'terrainPixels clamps to the tile canvas',
  );
});

test('closes stitched and bordered bitmaps when cancelled during preparation or when drawing throws', async () => {
  loadTerrain('utrecht');
  onTexture = () => { applySiteContextVisualStyle('architectural-clay'); };
  await natural();
  assert.equal(sourceBitmaps.created, 1, 'stitched bitmap was created');
  assert.equal(sourceBitmaps.closed, 1, 'stitched bitmap was closed on cancellation');
  assert.equal(textureBitmaps.created, 1, 'bordered bitmap was created');
  assert.equal(textureBitmaps.closed, 1, 'un-adopted bordered bitmap was closed on outdated skip');
  assert.ok(!hasTexture() && !imagery());

  sourceBitmaps = { created: 0, closed: 0 };
  textureBitmaps = { created: 0, closed: 0 };
  onTexture = () => { throw new Error('no memory left'); };
  loadTerrain('utrecht');
  await natural();
  assert.equal(sourceBitmaps.created, 1, 'stitched bitmap was created before throw');
  assert.equal(sourceBitmaps.closed, 1, 'stitched bitmap was closed after texture throw');
  assert.equal(textureBitmaps.created, 0);
  assert.deepEqual(messages, ['no memory left']);
});

test('official attribution is attached atomically before render so a style switch preserves the credit', async () => {
  loadTerrain('utrecht');
  let creditAtRender: string | undefined;
  let switched = false;
  onRender = () => {
    if (switched || !hasTexture()) return;
    switched = true;
    creditAtRender = imagery()?.attribution.text;
    applySiteContextVisualStyle('architectural-clay');
  };
  await natural();
  assert.equal(creditAtRender, 'Beeldmateriaal.nl', 'credit is already set before requestRender fires');
  assert.ok(!hasTexture() && !imagery(), 'clay style stripped both texture and credit');

  applySiteContextVisualStyle('satellite-natural');
  await quiet();
  assert.ok(hasTexture(), 'cached official texture returns with Natural');
  assert.equal(imagery()?.attribution.text, 'Beeldmateriaal.nl', 'cached official credit returns with Natural');
});
