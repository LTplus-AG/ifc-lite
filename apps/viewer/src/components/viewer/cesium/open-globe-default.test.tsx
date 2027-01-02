/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { createStore } from 'zustand/vanilla';
import { useViewerStore } from '@/store';
import { createCesiumSlice, type CesiumCrossSliceState, type CesiumSlice } from '@/store/slices/cesiumSlice';
import { resolve } from '@/i18n/registry';
import { advance, cleanup, click, render, waitFor } from '@/test/render';
import { stubTerrainTiles } from '@/test/terrain-tiles';
import { pendingTerrain, resetCesiumStub, StubViewer, stubViewers } from '@/test/cesium-stub';
import { createCesiumViewer, setupCesiumDataSource } from './initCesiumViewer';
import { addDataSourceLayer } from './addDataSourceLayer';
import { CesiumViewerLifetime } from './cesium-viewer-lifetime';
import { CesiumOverlay } from '../CesiumOverlay';
import { openPlacementGlobe } from '../properties/placement-globe-scene';
import { MapDisplayPanel } from '../site-workspace/MapDisplayPanel';
import { WorldContextToggle } from '../site-context/WorldContextToggle';

const INITIAL_STORE_STATE = (() => {
  const s = useViewerStore.getState();
  return {
    cesiumAvailable: s.cesiumAvailable,
    cesiumEnabled: s.cesiumEnabled,
    cesiumDataSource: s.cesiumDataSource,
    cesiumIonToken: s.cesiumIonToken,
    cesiumTerrainEnabled: s.cesiumTerrainEnabled,
  };
})();

const INITIAL_ION_TOKEN = Cesium.Ion.defaultAccessToken;

const TEST_MAP_CONVERSION: MapConversion = {
  id: 1,
  sourceCRS: 2,
  targetCRS: 3,
  eastings: 2600000,
  northings: 1200000,
  orthogonalHeight: 400,
};

const TEST_PROJECTED_CRS: ProjectedCRS = {
  id: 3,
  name: 'EPSG:2056',
  mapUnitScale: 1,
};

beforeEach(() => {
  resetCesiumStub();
});

afterEach(() => {
  cleanup();
  Cesium.Ion.defaultAccessToken = INITIAL_ION_TOKEN;
  localStorage.removeItem('ifc-lite:cesium-ion-token');
  localStorage.removeItem('ifc-lite:cesium-data-source');
  resetCesiumStub();
  useViewerStore.setState(INITIAL_STORE_STATE);
});

function restoredSource() {
  return createStore<CesiumSlice & CesiumCrossSliceState>()((...args) => ({
    ...createCesiumSlice(...args),
    enterModelWorkspace: () => true,
  })).getState().cesiumDataSource;
}

test('open globe defaults to osm-buildings and normalizes photorealistic on load, selection and token removal (#14678)', () => {
  assert.equal(INITIAL_STORE_STATE.cesiumDataSource, 'osm-buildings');
  const { setCesiumDataSource, setCesiumIonToken } = useViewerStore.getState();
  const key = 'ifc-lite:cesium-data-source';

  localStorage.setItem(key, 'google-photorealistic');
  assert.equal(restoredSource(), 'osm-buildings');
  setCesiumDataSource('google-photorealistic');
  assert.equal(useViewerStore.getState().cesiumDataSource, 'osm-buildings');
  assert.equal(localStorage.getItem(key), 'osm-buildings');

  setCesiumIonToken(' user-token ');
  assert.equal(useViewerStore.getState().cesiumIonToken, 'user-token');
  setCesiumDataSource('google-photorealistic');
  assert.equal(useViewerStore.getState().cesiumDataSource, 'google-photorealistic');
  assert.equal(restoredSource(), 'google-photorealistic');
  setCesiumIonToken('');
  assert.equal(useViewerStore.getState().cesiumIonToken, '');
  assert.equal(useViewerStore.getState().cesiumDataSource, 'osm-buildings');
  assert.equal(localStorage.getItem(key), 'osm-buildings');
});

test('createCesiumViewer clears Cesium.Ion.defaultAccessToken when ionToken is empty (#14678)', () => {
  Cesium.Ion.defaultAccessToken = 'stale-default-token';
  const viewer = createCesiumViewer(Cesium, document.createElement('div'), '');
  try {
    assert.equal(Cesium.Ion.defaultAccessToken, '');
  } finally {
    viewer.destroy();
  }
});

test('addDataSourceLayer makes zero Cesium ion requests without an ion token (#14678)', async () => {
  const viewer = createCesiumViewer(Cesium, document.createElement('div'), '');
  const lifetime = new CesiumViewerLifetime(viewer);
  let ionCalls = 0;
  const spyCesium: typeof Cesium = {
    ...Cesium,
    createOsmBuildingsAsync: async () => {
      ionCalls += 1;
      throw new Error('unexpected ion osm buildings call');
    },
    createGooglePhotorealistic3DTileset: async () => {
      ionCalls += 1;
      throw new Error('unexpected ion photorealistic call');
    },
  };
  try {
    const osmResult = await addDataSourceLayer(spyCesium, viewer, 'osm-buildings', '', lifetime, () => {});
    const photoResult = await addDataSourceLayer(spyCesium, viewer, 'google-photorealistic', '', lifetime, () => {});
    assert.equal(osmResult, null);
    assert.equal(photoResult, null);
    assert.equal(ionCalls, 0);
  } finally {
    lifetime.retire();
    viewer.destroy();
  }
});

for (const route of ['osm-buildings', 'google-photorealistic', 'ion-fallback'] as const) {
  test(`#15830 discards a pending ${route} tileset when the ion token changes`, async (t) => {
    const viewer = createCesiumViewer(Cesium, document.createElement('div'), 'initial');
    const lifetime = new CesiumViewerLifetime(viewer);
    const tileset = await Cesium.createGooglePhotorealistic3DTileset();
    const destroy = t.mock.method(tileset, 'destroy');
    let token = 'initial';
    const load = async () => {
      await Promise.resolve();
      token = route === 'osm-buildings' ? '' : 'replacement';
      return tileset;
    };
    if (route === 'ion-fallback') t.mock.method(Cesium.Cesium3DTileset, 'fromIonAssetId', load);
    try {
      const layer = await addDataSourceLayer({
        ...Cesium,
        createOsmBuildingsAsync: load,
        createGooglePhotorealistic3DTileset: route === 'ion-fallback'
          ? async () => { throw new Error('use ion fallback'); }
          : load,
      }, viewer, route === 'ion-fallback' ? 'google-photorealistic' : route,
      token, lifetime, () => {}, () => token === 'initial');
      assert.equal(layer, null);
      assert.equal(destroy.mock.callCount(), 1);
      assert.equal(stubViewers[0].addedPrimitives.length, 0);
    } finally {
      lifetime.retire();
      viewer.destroy();
    }
  });
}

test('a delayed Google rejection only retries ion asset 2275207 for a live viewer (#14678)', async (t) => {
  const fallback = t.mock.method(Cesium.Cesium3DTileset, 'fromIonAssetId');
  for (const retire of [true, false]) {
    const viewer = createCesiumViewer(Cesium, document.createElement('div'), 'user-token');
    const lifetime = new CesiumViewerLifetime(viewer);
    let rejectGoogle!: (reason: Error) => void;
    const request = new Promise<never>((_, reject) => { rejectGoogle = reject; });
    try {
      const pending = addDataSourceLayer(
        { ...Cesium, createGooglePhotorealistic3DTileset: () => request },
        viewer, 'google-photorealistic', 'user-token', lifetime, () => {},
      );
      if (retire) lifetime.retire();
      rejectGoogle(new Error('delayed failure'));
      const layer = await pending;
      assert.equal(fallback.mock.callCount(), retire ? 0 : 1);
      assert.equal(layer === null, retire);
      if (!retire) assert.equal(fallback.mock.calls[0].arguments[0], 2275207);
    } finally {
      lifetime.retire();
      viewer.destroy();
    }
  }
});

test('setupCesiumDataSource uses open OSM imagery instead of Ion World Imagery when ionToken is empty (#14678)', async () => {
  let ionCalls = 0;
  const spyCesium: typeof Cesium = {
    ...Cesium,
    createWorldImageryAsync: async () => {
      ionCalls += 1;
      throw new Error('unexpected ion world imagery call');
    },
  };

  for (const dataSource of ['osm-buildings', 'google-photorealistic'] as const) {
    resetCesiumStub();
    const viewer = createCesiumViewer(Cesium, document.createElement('div'), '');
    const lifetime = new CesiumViewerLifetime(viewer);
    try {
      await setupCesiumDataSource({
        Cesium: spyCesium,
        viewer,
        lifetime,
        dataSource,
        customBasemap: null,
        customTilesetUrl: null,
        isCancelled: () => false,
        onBasemapWarning: () => {},
        onTileset: () => {},
        onBasemapErrorListener: () => {},
      });
      assert.equal(ionCalls, 0);
      assert.equal(viewer.scene.globe.show, true);
      assert.equal(stubViewers[0].imageryProviders.length, 1);
    } finally {
      lifetime.retire();
      viewer.destroy();
    }
  }
});

test('CesiumOverlay does not request Cesium ion terrain when ionToken is empty and terrainEnabled is true (#14678)', async () => {
  const tiles = stubTerrainTiles(545.5, { zoom: 16 });
  Cesium.Ion.defaultAccessToken = 'stale-default-token';
  try {
    useViewerStore.setState({
      cesiumEnabled: true,
      cesiumDataSource: 'osm-map',
      cesiumIonToken: '',
      cesiumTerrainEnabled: true,
    });
    render(
      <CesiumOverlay
        mapConversion={TEST_MAP_CONVERSION}
        projectedCRS={TEST_PROJECTED_CRS}
      />,
    );
    await waitFor(() => stubViewers.length === 1 && stubViewers[0].imageryProviders.length === 1, 'open globe initialized');
    assert.equal(Cesium.Ion.defaultAccessToken, '');
    // Allow the continuation after setupCesiumDataSource to start either terrain factory.
    await advance(0);
    assert.equal(pendingTerrain.length, 0, 'neither fromIonAssetId nor createWorldTerrainAsync');
  } finally {
    cleanup();
    tiles.restore();
  }
});

for (const initialToken of ['', 'user-token']) {
  const scenario = initialToken ? 'after clearing the token' : 'without a token';
  test(`placement uses open search ${scenario} (#14678)`, async (t) => {
    Cesium.Ion.defaultAccessToken = 'stale-default-token';
    useViewerStore.setState({
      cesiumDataSource: 'google-photorealistic',
      cesiumIonToken: initialToken,
      cesiumTerrainEnabled: !initialToken,
    });
    const geocode = t.mock.method(Cesium.IonGeocoderService.prototype, 'geocode');
    const searches: string[] = [];
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
      searches.push(String(input));
      return Response.json([{ display_name: 'Bern', lat: '46.95', lon: '7.45' }]);
    });
    const prevCamera = Object.getOwnPropertyDescriptor(StubViewer.prototype, 'camera');
    const prevEntities = Object.getOwnPropertyDescriptor(StubViewer.prototype, 'entities');
    const prevHandler = Object.getOwnPropertyDescriptor(StubViewer.prototype, 'screenSpaceEventHandler');
    Object.assign(StubViewer.prototype, {
      camera: { setView() {} },
      entities: { add: () => ({ id: 'pin' }) },
      screenSpaceEventHandler: { removeInputAction() {}, setInputAction() {} },
    });
    let warnings = 0;
    let globe: Awaited<ReturnType<typeof openPlacementGlobe>>;
    try {
      globe = await openPlacementGlobe(
        document.createElement('div'),
        {
          modelId: 'm',
          crs: { id: 2, name: 'EPSG:2154', mapUnitScale: 1 },
          lengthUnitScale: 1,
          conversion: { id: 3, sourceCRS: 1, targetCRS: 2, eastings: 0, northings: 0, orthogonalHeight: 0 },
        },
        () => {},
        () => false,
        () => { warnings += 1; },
      );
      assert.ok(globe);
      await advance(0);
      assert.equal(Cesium.Ion.defaultAccessToken, initialToken);
      assert.equal(warnings, 0);
      assert.equal(stubViewers[0].scene.globe.show, !initialToken);
      assert.equal(stubViewers[0].imageryProviders.length, 1);
      assert.equal(pendingTerrain.length, 0);
      if (initialToken) useViewerStore.getState().setCesiumIonToken('');
      const hits = await globe.search('Bern');
      assert.equal(geocode.mock.callCount(), 0);
      assert.equal(searches.length, 1);
      assert.match(searches[0], /^https:\/\/nominatim\.openstreetmap\.org\/search\?/);
      assert.deepEqual(hits, [{ display_name: 'Bern', lat: 46.95, lon: 7.45 }]);
    } finally {
      globe?.dispose();
      if (prevCamera) Object.defineProperty(StubViewer.prototype, 'camera', prevCamera);
      else Reflect.deleteProperty(StubViewer.prototype, 'camera');
      if (prevEntities) Object.defineProperty(StubViewer.prototype, 'entities', prevEntities);
      else Reflect.deleteProperty(StubViewer.prototype, 'entities');
      if (prevHandler) Object.defineProperty(StubViewer.prototype, 'screenSpaceEventHandler', prevHandler);
      else Reflect.deleteProperty(StubViewer.prototype, 'screenSpaceEventHandler');
    }
  });
}

test('MapDisplayPanel and WorldContextToggle gate photorealistic on ion token while offering open buildings (#14678)', async () => {
  const photoLabel = resolve('viewportLighting.sunSkyPanel.cesium.contextSources.photorealistic.label');
  const buildingsLabel = resolve('viewportLighting.sunSkyPanel.cesium.contextSources.osmBuildings.label');
  const baseMapAria = resolve('viewportLighting.sunSkyPanel.cesium.baseMapAria');

  useViewerStore.setState({
    cesiumAvailable: true,
    cesiumEnabled: true,
    cesiumDataSource: 'osm-map',
    cesiumIonToken: '',
  });
  const toggleWithoutKey = render(<WorldContextToggle />);
  assert.equal(toggleWithoutKey.querySelector('input[type="radio"]'), null);
  assert.equal(toggleWithoutKey.textContent?.includes(resolve('siteContext.world3d.photorealistic')), false);
  cleanup();

  const mapWithoutKey = render(<MapDisplayPanel />);
  const triggerWithoutKey = mapWithoutKey.querySelector(`[role="combobox"][aria-label="${baseMapAria}"]`);
  assert.ok(triggerWithoutKey);
  click(triggerWithoutKey);
  await advance(0);
  const optionsWithoutKey = [...document.querySelectorAll('[role="option"]')].map((n) => n.textContent);
  assert.equal(optionsWithoutKey.includes(photoLabel), false);
  assert.equal(optionsWithoutKey.includes(buildingsLabel), true);
  assert.ok(optionsWithoutKey.includes(resolve('viewportLighting.sunSkyPanel.cesium.contextSources.osmMap.label')));
  cleanup();

  useViewerStore.setState({
    cesiumAvailable: true,
    cesiumEnabled: true,
    cesiumDataSource: 'osm-map',
    cesiumIonToken: 'user-token',
  });
  const toggleWithKey = render(<WorldContextToggle />);
  const radios = [...toggleWithKey.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
  assert.equal(radios.length, 2);
  assert.ok(radios.every(radio => !radio.checked), 'neither tileset is active on osm-map');
  const google = radios.find(radio => radio.value === 'google-photorealistic');
  assert.ok(google);
  click(google);
  assert.equal(useViewerStore.getState().cesiumDataSource, 'google-photorealistic');
  assert.equal(google.checked, true);
  assert.equal(toggleWithKey.textContent?.includes(resolve('siteContext.world3d.photorealistic')), true);
  cleanup();

  const mapWithKey = render(<MapDisplayPanel />);
  const triggerWithKey = mapWithKey.querySelector(`[role="combobox"][aria-label="${baseMapAria}"]`);
  assert.ok(triggerWithKey);
  click(triggerWithKey);
  await advance(0);
  const optionsWithKey = [...document.querySelectorAll('[role="option"]')].map((n) => n.textContent);
  assert.equal(optionsWithKey.includes(photoLabel), true);
  assert.equal(optionsWithKey.includes(buildingsLabel), true);
});
