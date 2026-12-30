/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { cleanup, render, renderCommits, waitFor } from '@/test/render';
import { stubTerrainTiles } from '@/test/terrain-tiles';
import {
  pendingCustomTilesets,
  pendingTerrain,
  resetCesiumStub,
  stubProviders,
  stubViewers,
} from '@/test/cesium-stub';
import { setHudRegionNode } from '@/components/viewport-ui/hud/hud-regions';
import { CreditDisplay, Ion } from 'cesium';
import { BROWSER_ACCESS_BLOCKED } from '@/lib/geo/custom-basemap';
import { CesiumOverlay } from './CesiumOverlay';

const INITIAL_STORE_STATE = (() => {
  const s = useViewerStore.getState();
  return {
    cesiumEnabled: s.cesiumEnabled,
    cesiumDataSource: s.cesiumDataSource,
    cesiumCustomBasemap: s.cesiumCustomBasemap,
    cesiumCustomTilesetUrl: s.cesiumCustomTilesetUrl,
    cesiumIonToken: s.cesiumIonToken,
    cesiumTerrainEnabled: s.cesiumTerrainEnabled,
  };
})();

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

let hudHost: HTMLDivElement | null = null;

beforeEach(() => {
  resetCesiumStub();
  hudHost = document.createElement('div');
  document.body.appendChild(hudHost);
  setHudRegionNode('top-left', hudHost);
});

afterEach(() => {
  cleanup();
  setHudRegionNode('top-left', null);
  hudHost?.remove();
  hudHost = null;
  resetCesiumStub();
  useViewerStore.setState(INITIAL_STORE_STATE);
});

test('configures transparent scene defaults, raises/retracts custom basemap warnings, and detaches on unmount', async () => {
  useViewerStore.setState({
    cesiumEnabled: true,
    cesiumDataSource: 'custom',
    cesiumCustomBasemap: {
      protocol: 'xyz',
      url: 'https://tiles.example.org/{z}/{x}/{y}.png',
      credit: 'Example Tiles',
    },
    cesiumIonToken: 'test-ion-token',
    cesiumTerrainEnabled: true,
  });

  render(
    <CesiumOverlay
      mapConversion={TEST_MAP_CONVERSION}
      projectedCRS={TEST_PROJECTED_CRS}
    />,
  );

  await waitFor(
    () => stubProviders.length === 1 && pendingTerrain.length === 1,
    'custom basemap viewer and provider initialized',
  );

  const viewer = stubViewers[0];
  const provider = stubProviders[0];
  assert.equal(viewer.scene.screenSpaceCameraController.enableInputs, false);
  assert.equal(viewer.scene.globe.depthTestAgainstTerrain, true);
  assert.equal(viewer.scene.globe.show, true);
  assert.equal(viewer.scene.fog.enabled, false);
  // The globe's own container ignores the pointer, so neither credit host may be inside it.
  const { creditContainer, creditViewport } = viewer.options as Record<'creditContainer' | 'creditViewport', HTMLElement>;
  for (const host of [creditContainer, creditViewport]) {
    assert.ok(host.isConnected);
    assert.equal(viewer.container.contains(host), false);
  }
  assert.notEqual(creditContainer, creditViewport);
  assert.deepEqual(viewer.imageryProviders, [provider]);
  assert.equal(provider.errorEvent.numberOfListeners, 1);

  act(() => {
    provider.errorEvent.raiseEvent({ error: { statusCode: 404 } });
  });
  assert.ok(!hudHost!.textContent?.includes(BROWSER_ACCESS_BLOCKED.reason));

  act(() => {
    provider.errorEvent.raiseEvent({ error: { statusCode: undefined } });
  });
  assert.ok(hudHost!.textContent?.includes('Loading 3D context...'));
  assert.ok(hudHost!.textContent?.includes(BROWSER_ACCESS_BLOCKED.reason));

  const tileReq = provider.requestImage();
  await act(async () => {
    provider.requests[0].resolve({});
    await tileReq;
    await Promise.resolve();
  });
  assert.ok(!hudHost!.textContent?.includes(BROWSER_ACCESS_BLOCKED.reason));
  assert.ok(hudHost!.textContent?.includes('Loading 3D context...'));

  cleanup();
  assert.equal(provider.errorEvent.numberOfListeners, 0);
  assert.equal(viewer.destroyed, true);
});

for (const source of ['osm-buildings', 'osm-map'] as const) {
  test(`${source} without the user's own token has terrain and asks Cesium ion for nothing`, async () => {
    // The answer of a user who once kept a token, and removed it.
    Ion.defaultAccessToken = 'left over';
    const asked: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (input) => { asked.push(String(input)); throw new Error('offline'); };
    try {
      useViewerStore.setState({ cesiumEnabled: true, cesiumDataSource: source, cesiumIonToken: '', cesiumTerrainEnabled: true });
      render(<CesiumOverlay mapConversion={TEST_MAP_CONVERSION} projectedCRS={TEST_PROJECTED_CRS} />);
      await waitFor(() => stubViewers.length === 1 && !hudHost!.textContent?.includes('Loading 3D context...'), 'the globe is ready');
      const [viewer] = stubViewers;
      assert.equal(Ion.defaultAccessToken, '', 'CesiumJS must have no token to use, not even its own');
      assert.doesNotMatch(CreditDisplay.cesiumCredit.html, /ion/i, 'the globe names a service it does not use');
      assert.equal(pendingTerrain.length, 0, 'terrain was asked of ion');
      assert.equal((viewer.terrainProvider as { credit?: { html: string } } | null)?.credit?.html.includes('Mapterhorn'), true);
      assert.equal(viewer.imageryProviders.length, 1);
      assert.deepEqual(asked.filter((url) => /cesium\.com/.test(url)), []);
    } finally { globalThis.fetch = realFetch; }
  });
}

test("the user's own token is used for terrain, as before", async () => {
  const tiles = stubTerrainTiles(545.5, { zoom: 16 });
  try {
    useViewerStore.setState({ cesiumEnabled: true, cesiumDataSource: 'osm-map', cesiumIonToken: 'own-token', cesiumTerrainEnabled: true });
    render(<CesiumOverlay mapConversion={TEST_MAP_CONVERSION} projectedCRS={TEST_PROJECTED_CRS} />);
    await waitFor(() => pendingTerrain.length === 1, 'terrain is asked of ion');
    assert.equal(Ion.defaultAccessToken, 'own-token');
    assert.match(CreditDisplay.cesiumCredit.html, /ion/i);
  } finally {
    cleanup();
    tiles.restore();
  }
});

test('attaches live custom-3dtiles tilesets and destroys cancelled ones instead of leaking primitives', async () => {
  useViewerStore.setState({
    cesiumEnabled: true,
    cesiumDataSource: 'custom-3dtiles',
    cesiumCustomTilesetUrl: 'https://example.org/tileset.json',
    cesiumIonToken: 'test-ion-token',
    cesiumTerrainEnabled: true,
  });

  render(
    <CesiumOverlay
      mapConversion={TEST_MAP_CONVERSION}
      projectedCRS={TEST_PROJECTED_CRS}
    />,
  );

  await waitFor(
    () => pendingCustomTilesets.length === 1 && stubViewers.length === 1,
    'live custom-3dtiles request started',
  );
  assert.equal(pendingCustomTilesets[0].url, 'https://example.org/tileset.json');

  const liveTileset = {
    destroyed: false,
    destroy() { this.destroyed = true; },
  };
  await act(async () => {
    pendingCustomTilesets[0].resolve(liveTileset);
  });
  await waitFor(
    () => stubViewers[0].addedPrimitives.includes(liveTileset),
    'live custom-3dtiles tileset added to viewer primitives',
  );
  assert.equal(liveTileset.destroyed, false);

  cleanup();
  resetCesiumStub();

  useViewerStore.setState({
    cesiumEnabled: true,
    cesiumDataSource: 'custom-3dtiles',
    cesiumCustomTilesetUrl: 'https://example.org/slow-tileset.json',
    cesiumIonToken: 'test-ion-token',
    cesiumTerrainEnabled: true,
  });

  render(
    <CesiumOverlay
      mapConversion={TEST_MAP_CONVERSION}
      projectedCRS={TEST_PROJECTED_CRS}
    />,
  );

  await waitFor(
    () => pendingCustomTilesets.length === 1 && stubViewers.length === 1,
    'cancelled custom-3dtiles request started',
  );
  const cancelledViewer = stubViewers[0];
  cleanup();

  const lateTileset = {
    destroyed: false,
    destroy() { this.destroyed = true; },
  };
  await act(async () => {
    pendingCustomTilesets[0].resolve(lateTileset);
    await Promise.resolve();
  });

  assert.equal(lateTileset.destroyed, true);
  assert.equal(cancelledViewer.addedPrimitives.length, 0);
});

test('renders warning output chips when custom basemap or custom tileset URL is missing', async () => {
  useViewerStore.setState({
    cesiumEnabled: true,
    cesiumDataSource: 'custom',
    cesiumCustomBasemap: null,
    cesiumIonToken: 'test-ion-token',
    cesiumTerrainEnabled: true,
  });

  render(
    <CesiumOverlay
      mapConversion={TEST_MAP_CONVERSION}
      projectedCRS={TEST_PROJECTED_CRS}
    />,
  );

  await waitFor(
    () => Boolean(hudHost?.querySelector('output')),
    'missing custom basemap warning output rendered',
  );
  assert.match(hudHost!.querySelector('output')?.textContent ?? '', /No custom basemap is configured/);

  cleanup();
  resetCesiumStub();

  useViewerStore.setState({
    cesiumEnabled: true,
    cesiumDataSource: 'custom-3dtiles',
    cesiumCustomTilesetUrl: null,
    cesiumIonToken: 'test-ion-token',
    cesiumTerrainEnabled: true,
  });

  render(
    <CesiumOverlay
      mapConversion={TEST_MAP_CONVERSION}
      projectedCRS={TEST_PROJECTED_CRS}
    />,
  );

  await waitFor(
    () => Boolean(hudHost?.querySelector('output')),
    'missing custom 3D tileset warning output rendered',
  );
  assert.match(hudHost!.querySelector('output')?.textContent ?? '', /No custom 3D Tiles URL is configured/);
});

test('the suggested ground height comes from the open terrain and stays the same in every view (#14679)', async () => {
  const tiles = stubTerrainTiles(545.5, { zoom: 16 });
  const roof = () => 999;
  try {
    // Without an ion token the overlay reaches `ready` without waiting for a terrain provider.
    useViewerStore.setState({ cesiumEnabled: true, cesiumDataSource: 'osm-map', cesiumIonToken: '', cesiumTerrainEnabled: false,
      cesiumTerrainHeight: null, cesiumTerrainSaveHeight: null });
    // The surface this view shows is a roof, which the suggestion must never read.
    const push = stubViewers.push.bind(stubViewers);
    stubViewers.push = (...added) => {
      for (const viewer of added) {
        Object.assign(viewer.scene, { sampleHeightSupported: true, sampleHeight: roof, sampleHeightMostDetailed: async () => [{ height: roof() }] });
        Object.assign(viewer.scene.globe, { getHeight: roof });
      }
      return push(...added);
    };
    render(<CesiumOverlay mapConversion={TEST_MAP_CONVERSION} projectedCRS={TEST_PROJECTED_CRS} />);
    const suggestion = () => {
      const { cesiumTerrainHeight, cesiumTerrainSaveHeight } = useViewerStore.getState();
      return { cesiumTerrainHeight, cesiumTerrainSaveHeight };
    };
    await waitFor(() => suggestion().cesiumTerrainHeight !== null, 'a ground height is suggested');
    assert.deepEqual(suggestion(), { cesiumTerrainHeight: 545.5, cesiumTerrainSaveHeight: 545.5 });
    act(() => useViewerStore.getState().setCesiumDataSource('custom'));
    assert.deepEqual(suggestion(), { cesiumTerrainHeight: 545.5, cesiumTerrainSaveHeight: 545.5 }, 'another view leaves it alone');
    await waitFor(() => stubViewers.length === 2, 'the other view is built');
    assert.deepEqual(suggestion(), { cesiumTerrainHeight: 545.5, cesiumTerrainSaveHeight: 545.5 });
  } finally {
    Reflect.deleteProperty(stubViewers, 'push');
    tiles.restore();
  }
});

/** The 3D world on a base map that needs no token, with nothing known about the ground. */
function openWorld(conversion: MapConversion) {
  useViewerStore.setState({ cesiumEnabled: true, cesiumDataSource: 'osm-map', cesiumIonToken: '', cesiumTerrainEnabled: false,
    cesiumTerrainHeight: null, cesiumTerrainSource: null, cesiumTerrainSaveHeight: null, cesiumTerrainClipY: null, cesiumGlobePlacementStatus: null });
  return <CesiumOverlay mapConversion={conversion} projectedCRS={TEST_PROJECTED_CRS} />;
}

test('a silent terrain host does not hold back the 3D world, and its height is filled in when it comes (#14679)', async () => {
  let answer!: () => void;
  const tiles = stubTerrainTiles(545.5, { zoom: 16, answer: new Promise<void>((done) => { answer = done; }) });
  try {
    render(openWorld({ ...TEST_MAP_CONVERSION, eastings: 2610000 }));
    await waitFor(() => useViewerStore.getState().cesiumGlobePlacementStatus !== null, 'the model is placed without the height');
    assert.ok(tiles.zooms.length > 0, 'the height has been asked for');
    assert.equal(useViewerStore.getState().cesiumTerrainSource, null, 'and is still outstanding');
    const placed = useViewerStore.getState().cesiumGlobePlacementStatus;
    await act(async () => { answer(); });
    await waitFor(() => useViewerStore.getState().cesiumTerrainHeight !== null, 'the height is filled in');
    const { cesiumTerrainHeight, cesiumTerrainSaveHeight, cesiumTerrainClipY, cesiumGlobePlacementStatus } = useViewerStore.getState();
    assert.deepEqual([cesiumTerrainHeight, cesiumTerrainSaveHeight], [545.5, 545.5]);
    assert.ok(cesiumTerrainClipY !== null && Math.abs(cesiumTerrainClipY - 145.5) < 0.01, `ground 145.5 m above the model, not ${cesiumTerrainClipY}`);
    assert.equal(cesiumGlobePlacementStatus, placed, 'the model is not placed a second time');
  } finally {
    tiles.restore();
  }
});

test('a late ground height leaves the height the user set meanwhile alone (#14679)', async () => {
  let answer!: () => void;
  const tiles = stubTerrainTiles(545.5, { zoom: 16, answer: new Promise<void>((done) => { answer = done; }) });
  const before = useViewerStore.getState().georefMutations;
  try {
    const conversion = { ...TEST_MAP_CONVERSION, eastings: 2620000 };
    useViewerStore.setState({ georefMutations: new Map([['m', { mapConversion: { orthogonalHeight: 500 } }]]) });
    const typed = useViewerStore.getState().georefMutations;
    const { rerender } = renderCommits(openWorld(conversion), () => null);
    await waitFor(() => useViewerStore.getState().cesiumGlobePlacementStatus !== null, 'the model is placed');
    const first = useViewerStore.getState().cesiumGlobePlacementStatus;
    rerender(<CesiumOverlay mapConversion={{ ...conversion, orthogonalHeight: 500 }} projectedCRS={TEST_PROJECTED_CRS} />);
    await waitFor(() => useViewerStore.getState().cesiumGlobePlacementStatus !== first, 'the model is placed at the typed height');
    await act(async () => { answer(); });
    await waitFor(() => useViewerStore.getState().cesiumTerrainHeight !== null, 'the height is filled in');
    const state = useViewerStore.getState();
    assert.equal(state.georefMutations, typed, 'nothing is written to the georeference');
    assert.ok(state.cesiumTerrainClipY !== null && Math.abs(state.cesiumTerrainClipY - 45.5) < 0.01, `measured from the typed height, not ${state.cesiumTerrainClipY}`);
  } finally {
    useViewerStore.setState({ georefMutations: before });
    tiles.restore();
  }
});

const suggested = () => {
  const { cesiumTerrainHeight, cesiumTerrainSource, cesiumTerrainSaveHeight } = useViewerStore.getState();
  return [cesiumTerrainHeight, cesiumTerrainSource, cesiumTerrainSaveHeight];
};

test('a ground height is not offered at a place the model has moved to while the 3D world was off (#14679)', async () => {
  const tiles = stubTerrainTiles(545.5, { zoom: 16 });
  try {
    render(openWorld({ ...TEST_MAP_CONVERSION, eastings: 2630000 }));
    await waitFor(() => useViewerStore.getState().cesiumTerrainSaveHeight === 545.5, 'the height at the first place');
    act(() => useViewerStore.getState().setCesiumEnabled(false));
    assert.deepEqual(suggested(), [null, null, null], 'the switch forgets it');
    cleanup();
  } finally {
    tiles.restore();
  }
  useViewerStore.setState({ cesiumEnabled: true, cesiumTerrainHeight: 545.5, cesiumTerrainSaveHeight: 545.5 });
  act(() => useViewerStore.getState().toggleCesium());
  assert.deepEqual(suggested(), [null, null, null], 'so does the shortcut');
});

test('a ground height is dropped as soon as the model moves, also when it cannot be placed there (#14679)', async () => {
  const tiles = stubTerrainTiles(545.5, { zoom: 16 });
  const conversion = { ...TEST_MAP_CONVERSION, eastings: 2640000 };
  try {
    const { rerender } = renderCommits(openWorld(conversion), () => null);
    await waitFor(() => useViewerStore.getState().cesiumTerrainSaveHeight === 545.5, 'the height at the first place');
    rerender(<CesiumOverlay mapConversion={{ ...conversion, orthogonalHeight: 410 }} projectedCRS={TEST_PROJECTED_CRS} />);
    assert.equal(suggested()[2], 545.5, 'another height of the model is the same place');
    // No request is answered for this code, so the model cannot be placed.
    rerender(<CesiumOverlay mapConversion={conversion} projectedCRS={{ ...TEST_PROJECTED_CRS, name: 'EPSG:999999' }} />);
    await waitFor(() => useViewerStore.getState().cesiumGlobePlacementStatus === null, 'the model has no place');
    assert.deepEqual(suggested(), [null, null, null]);
  } finally {
    tiles.restore();
  }
});

test('a height read close by stays the ground of the view when the exact place gives none, and is never offered (#14679)', async () => {
  const conversion = { ...TEST_MAP_CONVERSION, eastings: 2650000 };
  const { rerender } = renderCommits(openWorld(conversion), () => null);
  let tiles = stubTerrainTiles(545.5, { zoom: 16 });
  try {
    await waitFor(() => useViewerStore.getState().cesiumTerrainSaveHeight === 545.5, 'the height at the first place');
    tiles.restore();
    tiles = stubTerrainTiles(null, { status: 503 });
    rerender(<CesiumOverlay mapConversion={{ ...conversion, eastings: 2650200 }} projectedCRS={TEST_PROJECTED_CRS} />);
    await waitFor(() => useViewerStore.getState().cesiumTerrainSource?.ok === false, 'the exact place gives no height');
    assert.deepEqual(suggested(), [null, { ok: false, reason: 'unavailable' }, null]);
    const { cesiumTerrainClipY } = useViewerStore.getState();
    assert.ok(cesiumTerrainClipY !== null && Math.abs(cesiumTerrainClipY - 145.5) < 0.01, `the floor stays 145.5 m above the model, not ${cesiumTerrainClipY}`);
  } finally {
    tiles.restore();
  }
});
