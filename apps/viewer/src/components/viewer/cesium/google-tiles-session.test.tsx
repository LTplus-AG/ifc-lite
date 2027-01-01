/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { createStore } from 'zustand/vanilla';
import { BoundingSphere, Cartesian3, Event as CesiumEvent, Scene } from 'cesium';
import { useViewerStore } from '@/store';
import { createCesiumSlice, showsGoogleMaps, type CesiumCrossSliceState, type CesiumSlice } from '@/store/slices/cesiumSlice';
import { cleanup, render, waitFor } from '@/test/render';
import { pendingCustomTilesets, resetCesiumStub, stubProviders, stubViewers } from '@/test/cesium-stub';
import { dismiss, getToasts } from '@/components/ui/toast-store';
import { CesiumOverlay } from '../CesiumOverlay';
import { LocationMap } from '../properties/location-map-gate';
import { PlacementGlobe } from '../properties/PlacementGlobe';
import { MapDisplayPanel } from '../site-workspace/MapDisplayPanel';
import { WorldContextToggle } from '../site-context/WorldContextToggle';
import { googleBlocksImages } from '@/lib/geo/google-image-export';
import { forgetGoogleRoot } from './google-tiles';
import { startGoogleTiles } from './google-tiles-session';

const SOURCE = 'ifc-lite:cesium-data-source';
const conversion = { id: 1, sourceCRS: 2, targetCRS: 3, eastings: 2600000, northings: 1200000, orthogonalHeight: 400 };
const crs = { id: 3, name: 'EPSG:2056', mapUnitScale: 1 };
const env = (globalThis as typeof globalThis & { __VITE_ENV__?: Record<string, string | undefined> }).__VITE_ENV__ ??= {};
const initial = useViewerStore.getState();
const realFetch = globalThis.fetch;
let asked: string[] = [];
/** Each test has a key of its own, because a page keeps Google's root file per key. */
let keys = 0;

/** Google answers the root request with `status`; every other service is offline. */
function google(status: number) {
  globalThis.fetch = async (input) => {
    asked.push(String(input));
    if (!/googleapis/.test(String(input))) throw new Error('offline');
    return Response.json({ root: {} }, { status });
  };
}

beforeEach(() => { asked = []; resetCesiumStub(); localStorage.clear(); env.VITE_GOOGLE_MAPS_KEY = `key-${++keys}`; });
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
  delete env.VITE_GOOGLE_MAPS_KEY;
  for (const { id } of getToasts()) dismiss(id);
  useViewerStore.setState({ cesiumEnabled: false, cesiumDataSource: initial.cesiumDataSource, cesiumIonToken: '', cesiumAvailable: initial.cesiumAvailable, siteContextModels: new Map() });
});

function open() {
  if (env.VITE_GOOGLE_MAPS_KEY) useViewerStore.getState().setCesiumDataSource('google-photorealistic');
  useViewerStore.setState({ cesiumEnabled: true, cesiumIonToken: '', cesiumTerrainEnabled: true });
  return render(<CesiumOverlay mapConversion={conversion} projectedCRS={crs} />);
}

const source = () => useViewerStore.getState().cesiumDataSource;
const notices = () => getToasts().map(({ message }) => message);
const askedGoogle = () => asked.filter((url) => /googleapis/.test(url)).length;

/** The globe of step 1 is on screen: its own terrain and ground, and one notice that says why. */
async function openGlobeWith(notice: RegExp) {
  await waitFor(() => source() === 'osm-buildings' && stubViewers.at(-1)?.imageryProviders.length === 1 && !stubViewers.at(-1)!.destroyed, 'the open globe took over');
  const viewer = stubViewers.at(-1)!;
  assert.equal((viewer.terrainProvider as { credit?: { html: string } } | null)?.credit?.html.includes('Mapterhorn'), true, 'the open globe has no terrain');
  assert.equal(viewer.scene.globe.show, true);
  assert.equal(notices().length, 1, `notices: ${notices().join(' | ')}`);
  assert.match(String(notices()[0]), notice);
}

function tileset(tile: object = { boundingSphere: new BoundingSphere(new Cartesian3(), 1e9), children: [], content: undefined }) {
  return { root: tile, tileLoad: new CesiumEvent(), tileFailed: new CesiumEvent(), allTilesLoaded: new CesiumEvent(), destroyed: false, destroy() { this.destroyed = true; } };
}

async function shown(tiles = tileset()) {
  await waitFor(() => pendingCustomTilesets.length > 0, 'the tiles are asked for');
  await act(async () => { pendingCustomTilesets.at(-1)!.resolve(tiles); });
  await waitFor(() => stubViewers.at(-1)!.addedPrimitives.includes(tiles), 'the tiles are on the globe');
  return tiles;
}

/** What a browser that has stored a choice shows on its next visit. */
const restored = () => createStore<CesiumSlice & CesiumCrossSliceState>()((...args) => ({ ...createCesiumSlice(...args), enterModelWorkspace: () => true })).getState().cesiumDataSource;
const offered = () => {
  useViewerStore.setState({ cesiumAvailable: true, cesiumEnabled: true, cesiumDataSource: 'osm-buildings' });
  const radios = render(<WorldContextToggle />).querySelectorAll('input[value="google-photorealistic"]').length;
  cleanup();
  return radios > 0;
};

test('without a key nothing of Google is offered, asked or mentioned, also to a browser that chose it before', async () => {
  delete env.VITE_GOOGLE_MAPS_KEY;
  localStorage.setItem(SOURCE, 'google-photorealistic');
  google(200);
  assert.equal(offered(), false);
  assert.equal(restored(), 'osm-buildings');
  useViewerStore.getState().setCesiumDataSource('google-photorealistic');
  open();
  await waitFor(() => stubViewers.at(-1)?.imageryProviders.length === 1, 'the open globe is shown');
  assert.equal(source(), 'osm-buildings');
  assert.deepEqual([askedGoogle(), notices()], [0, []]);
});

test('with a key Google is offered, and is never the default: each page starts with the open globe', () => {
  assert.equal(restored(), 'osm-buildings', 'the open globe is the default');
  assert.equal(offered(), true);
  localStorage.setItem(SOURCE, 'google-photorealistic');
  assert.equal(restored(), 'osm-buildings', 'photorealistic tiles of an ion account are another service');
  useViewerStore.getState().setCesiumDataSource('google-photorealistic');
  assert.equal(source(), 'google-photorealistic');
  assert.equal(restored(), 'osm-buildings', 'a new page would spend a load that nobody asked for');
  useViewerStore.getState().setCesiumDataSource('osm-map');
  useViewerStore.getState().setCesiumDataSource('google-photorealistic');
  assert.equal(restored(), 'osm-map', 'the base map chosen before Google comes back');
  localStorage.clear();
  useViewerStore.setState({ cesiumIonToken: 'own', cesiumDataSource: 'google-photorealistic' });
  useViewerStore.getState().setCesiumIonToken('');
  assert.equal(source(), 'osm-buildings', 'removing the ion token must not switch over to Google');
  assert.equal(localStorage.getItem(SOURCE), 'osm-buildings');
});

test("the user's own ion token comes before the site's key", async () => {
  google(200);
  useViewerStore.setState({ cesiumEnabled: true, cesiumIonToken: 'own', cesiumDataSource: 'google-photorealistic', cesiumTerrainEnabled: false });
  render(<CesiumOverlay mapConversion={conversion} projectedCRS={crs} />);
  await waitFor(() => stubViewers.at(-1)?.addedPrimitives.length === 1, 'the tiles of the ion account are shown');
  assert.equal(askedGoogle(), 0);
});

test('at the daily limit the open globe takes over and Google is not asked again', async () => {
  google(429);
  open();
  await openGlobeWith(/daily limit/i);
  assert.deepEqual([askedGoogle(), restored()], [1, 'osm-buildings']);
});

test('when Google stops serving tiles that are on screen, the open globe takes over', async () => {
  google(200);
  open();
  const tiles = await shown();
  act(() => tiles.tileFailed.raiseEvent({ url: 'x', message: 'Request has failed. Status Code: 404' }));
  assert.equal(source(), 'google-photorealistic', 'one missing tile is no reason to leave');
  act(() => tiles.tileFailed.raiseEvent({ url: 'x', message: 'Request has failed. Status Code: 429' }));
  await openGlobeWith(/not available/i);
});

test('where Google has no 3D data the open globe takes over', async () => {
  google(200);
  open();
  const place = Cartesian3.fromDegrees(7.4386, 46.9511);
  const tiles = await shown(tileset({ boundingSphere: new BoundingSphere(place, 20_000), children: [], content: {} }));
  await waitFor(() => { act(() => tiles.allTilesLoaded.raiseEvent()); return source() === 'osm-buildings'; }, 'the coarse ground is recognised');
  await openGlobeWith(/no 3D data/i);
});

test('flat satellite tiles over a non-3D city bring back the open globe, screenshots, and location map', async () => {
  google(200);
  open();
  const place = Cartesian3.fromDegrees(7.4386, 46.9511, 400);
  const tile = (radius: number, trianglesLength: number, children: object[] = []) => ({
    boundingSphere: new BoundingSphere(place, radius),
    children,
    content: { ready: true, trianglesLength },
  });
  // Recorded Ulaanbaatar flat-terrain tile stack (d=15..25)
  const leaf = tile(31.9, 71);
  const stack = tile(8182.5, 204, [
    tile(4091.0, 129, [
      tile(2044.4, 91, [
        tile(1022.1, 101, [
          tile(510.9, 104, [
            tile(255.5, 100, [
              tile(127.7, 79, [
                tile(63.9, 73, [leaf]),
              ]),
            ]),
          ]),
        ]),
      ]),
    ]),
  ]);
  const root = { boundingSphere: new BoundingSphere(new Cartesian3(), 1.33e7), children: [stack], content: { ready: true, trianglesLength: 0 } };
  const tiles = await shown(tileset(root));
  const googleViewer = stubViewers.at(-1)!;
  const mapWhileGoogle = render(<LocationMap mapConversion={conversion} projectedCRS={crs} />);
  const placeWhileGoogle = render(<PlacementGlobe modelId="m" crs={crs} conversion={conversion} lengthUnitScale={1} onApply={() => {}} />);
  assert.equal(googleBlocksImages(), true);
  assert.throws(() => googleViewer.canvas.toDataURL(), /Google Maps/);
  assert.match(mapWhileGoogle.textContent ?? '', /hidden while Google Maps/i);
  assert.equal(placeWhileGoogle.textContent, '');

  act(() => {
    tiles.tileLoad.raiseEvent(stack);
    tiles.tileLoad.raiseEvent(leaf);
    tiles.allTilesLoaded.raiseEvent();
  });
  await openGlobeWith(/no 3D data/i);
  assert.equal(googleBlocksImages(), false);
  const rebuiltViewer = stubViewers.at(-1)!;
  assert.notEqual(rebuiltViewer, googleViewer);
  assert.doesNotThrow(() => rebuiltViewer.canvas.toDataURL());
  const mapAfter = render(<LocationMap mapConversion={conversion} projectedCRS={crs} />);
  assert.doesNotMatch(mapAfter.textContent ?? '', /hidden while Google Maps/i);
});

test('a flat spot in a 3D city stays on Google even after coarse ancestor tiles leave the tree', async () => {
  google(200);
  open();
  const place = Cartesian3.fromDegrees(7.4386, 46.9511, 400);
  const waterLeaf = { boundingSphere: new BoundingSphere(place, 32.2), children: [], content: { ready: true, trianglesLength: 62 } };
  const root = { boundingSphere: new BoundingSphere(new Cartesian3(), 1.33e7), children: [waterLeaf], content: { ready: true, trianglesLength: 0 } };
  const tiles = await shown(tileset(root));
  const richAncestor = { boundingSphere: new BoundingSphere(place, 8246.0), children: [], content: { ready: true, trianglesLength: 1394 } };

  act(() => {
    tiles.tileLoad.raiseEvent(richAncestor);
    tiles.allTilesLoaded.raiseEvent();
  });
  await new Promise((done) => setTimeout(done, 50));
  assert.deepEqual([source(), notices()], ['google-photorealistic', []]);
});

test('coarse land tiles wait without a notice and switch once finer flat tiles load on zoom-in', async () => {
  google(200);
  open();
  const place = Cartesian3.fromDegrees(7.4386, 46.9511, 400);
  const unrequestedChild = {
    boundingSphere: new BoundingSphere(place, 255.5),
    children: [] as object[],
    content: undefined as object | undefined,
    contentReady: false,
    contentUnloaded: true,
    contentFailed: false,
    contentExpired: false,
  };
  const coarseNode = {
    boundingSphere: new BoundingSphere(place, 510.9),
    children: [unrequestedChild],
    content: { ready: true, trianglesLength: 104 },
    contentReady: true,
    contentUnloaded: false,
    contentFailed: false,
    contentExpired: false,
  };
  const root = { boundingSphere: new BoundingSphere(new Cartesian3(), 1.33e7), children: [coarseNode], content: { ready: true, trianglesLength: 0 } };
  const tiles = await shown(tileset(root));
  const googleViewer = stubViewers.at(-1)!;

  act(() => {
    tiles.tileLoad.raiseEvent(coarseNode);
    tiles.allTilesLoaded.raiseEvent();
  });
  await new Promise((done) => setTimeout(done, 50));
  assert.deepEqual([source(), notices()], ['google-photorealistic', []]);

  const fineNode = {
    boundingSphere: new BoundingSphere(place, 127.7),
    children: [],
    content: { ready: true, trianglesLength: 79 },
    contentReady: true,
    contentUnloaded: false,
    contentFailed: false,
    contentExpired: false,
  };
  coarseNode.children = [fineNode];
  act(() => {
    tiles.tileLoad.raiseEvent(fineNode);
    tiles.allTilesLoaded.raiseEvent();
  });
  await openGlobeWith(/no 3D data/i);
  assert.equal(googleBlocksImages(), false);
  assert.notEqual(stubViewers.at(-1)!, googleViewer);
  assert.doesNotThrow(() => stubViewers.at(-1)!.canvas.toDataURL());
  assert.doesNotMatch(render(<LocationMap mapConversion={conversion} projectedCRS={crs} />).textContent ?? '', /hidden while Google Maps/i);
});

test('while Google is shown nothing else is loaded, its logo stands on the globe and other maps are hidden', async () => {
  google(200);
  const container = open();
  await shown();
  const [viewer] = stubViewers;
  assert.equal(viewer.scene.globe.show, false);
  assert.deepEqual([viewer.terrainProvider, viewer.imageryProviders.length, stubProviders.length], [null, 0, 0], 'open ground is loaded under the tiles');
  // The ground height under the model still comes from Mapterhorn's elevations, which are no map on screen.
  assert.deepEqual(asked.filter((url) => /imagery|openfreemap|overture|openstreetmap|cesium\.com/.test(url)), []);
  const logo = container.querySelector('img')!, line = logo.parentElement!;
  assert.deepEqual([logo.alt, logo.getAttribute('src')], ['Google Maps', '/assets/google-maps-logo-outlined.svg']);
  assert.match(line.textContent ?? '', /model: your file/i);
  act(() => { logo.dispatchEvent(new Event('error')); });
  assert.equal(line.querySelector('img'), null);
  assert.match(line.textContent ?? '', /^Google Maps/, 'without the logo file the name stands there');
  const map = render(<LocationMap mapConversion={conversion} projectedCRS={crs} />);
  assert.match(map.textContent ?? '', /hidden while Google Maps/i);
  const place = render(<PlacementGlobe modelId="m" crs={crs} conversion={conversion} lengthUnitScale={1} onApply={() => {}} />);
  assert.equal(place.textContent, '', 'the globe for picking a place shows another map');
  useViewerStore.setState({ cesiumAvailable: true });
  assert.match(render(<MapDisplayPanel />).textContent ?? '', /Photorealistic/);
});

test("no height or position is read from Google's surface, and none is kept", async () => {
  google(200);
  open();
  await waitFor(() => stubViewers.length > 0, 'a globe is built');
  const { scene, canvas } = stubViewers.at(-1)! as unknown as { scene: Record<string, (...at: unknown[]) => unknown>; canvas: HTMLCanvasElement };
  const surface = Object.assign(tileset(), { getHeight: () => 123 });
  await shown(surface);
  const names = Object.getOwnPropertyNames(Scene.prototype).filter((name) => /^(get|sample|clampTo)Height|^(drillP|p)ick(Position|FromRay)/.test(name) && !name.endsWith('Supported'));
  assert.ok(names.length > 8, 'CesiumJS has other names for its readers now');
  for (const name of names) {
    assert.equal(typeof scene[name], 'function', `${name} still reads Google's surface`);
    assert.deepEqual([await scene[name]([{}])].flat().filter((found) => found !== undefined), [], name);
  }
  assert.equal(surface.getHeight(), undefined);
  assert.throws(() => canvas.toDataURL(), /Google Maps/);
  const { cesiumTerrainHeight, cesiumTerrainSaveHeight, cesiumTerrainClipY, cesiumPlacementDraft } = useViewerStore.getState();
  assert.deepEqual([cesiumTerrainHeight, cesiumTerrainSaveHeight, cesiumTerrainClipY, cesiumPlacementDraft], [null, null, null, null]);
});

test('a site whose key is gone shows no mark and asks nothing', () => {
  google(200);
  useViewerStore.setState({ cesiumEnabled: true, cesiumIonToken: '', cesiumDataSource: 'google-photorealistic' });
  assert.equal(showsGoogleMaps(useViewerStore.getState()), true);
  env.VITE_GOOGLE_MAPS_KEY = ' ';
  assert.equal(showsGoogleMaps(useViewerStore.getState()), false);
  // A lifetime that fails on any use.
  startGoogleTiles({ Cesium: {} as never, lifetime: { viewer: {} } as never, tilesetRef: { current: null }, origin: () => null, onLoaded: () => {} });
  assert.deepEqual([askedGoogle(), notices()], [0, []]);
});

test('a page that outlives its permission asks for a new one and stays on Google', async () => {
  google(200);
  open();
  const old = await shown();
  const viewer = stubViewers.at(-1)!;
  Object.assign(viewer.scene.primitives, { remove: (tiles: { destroy(): void }) => { tiles.destroy(); return true; } });
  forgetGoogleRoot();
  act(() => old.tileFailed.raiseEvent({ url: 'x', message: 'Request has failed. Status Code: 403' }));
  await waitFor(() => pendingCustomTilesets.length === 2, 'the tiles are asked for again');
  const fresh = tileset();
  await act(async () => { pendingCustomTilesets.at(-1)!.resolve(fresh); });
  await waitFor(() => viewer.addedPrimitives.includes(fresh), 'the new tiles are shown');
  assert.deepEqual([old.destroyed, askedGoogle(), source(), notices()], [true, 2, 'google-photorealistic', []]);
});

test('loaded surroundings and Google are never shown together', async () => {
  google(200);
  useViewerStore.setState({ siteContextModels: new Map([['terrain', {} as never]]) });
  open();
  await openGlobeWith(/surroundings/i);
  assert.equal(askedGoogle(), 0);
});

test('surroundings loaded while Google is shown bring the open globe back', async () => {
  google(200);
  open();
  await shown();
  act(() => useViewerStore.setState({ siteContextModels: new Map([['terrain', {} as never]]) }));
  await openGlobeWith(/surroundings/i);
});
