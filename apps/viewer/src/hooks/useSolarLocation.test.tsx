/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { act } from 'react';
import { cleanup, render, renderCommits, waitFor } from '@/test/render.js';
import { useViewerStore } from '@/store';
import { useSolarEnvironment, type SolarEnvironmentGeoref } from './useSolarEnvironment';
import { siteTimeZone } from './useSolarLocation';

afterEach(() => {
  cleanup();
  useViewerStore.setState(useViewerStore.getInitialState(), true);
});

function Study({ georef = null }: { georef?: SolarEnvironmentGeoref | null }) {
  useSolarEnvironment(georef);
  return null;
}

test('the zone comes from the site regardless of the browser clock', () => {
  for (const [lat, lon, zone] of [
    [47.3769, 8.5417, 'Europe/Zurich'], [51.507, -0.128, 'Europe/London'],
    [40.71, -74, 'America/New_York'], [-33.87, 151.21, 'Australia/Sydney'],
    [27.718, 85.324, 'Asia/Kathmandu'], [69.649, 18.955, 'Europe/Oslo'],
    [-36.85, 174.76, 'Pacific/Auckland'],
  ] as const) {
    const actual = siteTimeZone(lat, lon);
    assert.ok(actual);
    for (const month of [0, 6]) {
      const instant = Date.UTC(2026, month, 21, 12);
      const local = (timeZone: string) => new Intl.DateTimeFormat('en', { timeZone, dateStyle: 'short', timeStyle: 'short' }).format(instant);
      assert.equal(local(actual), local(zone));
    }
  }
  assert.equal(siteTimeZone(91, 0), null);
});

test('rotating study north turns the sun without changing altitude or the studied instant', async () => {
  const site = { latitude: 47.3769, longitude: 8.5417, north: 0 };
  const instant = Date.UTC(2026, 5, 21, 9);
  useViewerStore.setState({ solarEnabled: true, solarDateMs: instant, solarManualSite: site });
  render(<Study />);
  const state = useViewerStore.getState;
  await waitFor(() => state().solarTimeZone === 'Europe/Zurich', 'site clock resolved');
  const before = state().solarSunDirection;
  assert.ok(before);
  act(() => state().setSolarManualSite({ ...site, north: 90 }));
  const after = state().solarSunDirection;
  assert.ok(after);
  assert.ok(Math.abs(after[0] + before[2]) < 1e-9 && Math.abs(after[2] - before[0]) < 1e-9);
  assert.ok(Math.abs(after[1] - before[1]) < 1e-9);
  assert.equal(state().solarDateMs, instant);
  act(() => state().setSolarManualSite(null));
  assert.equal(state().solarSunInfo, null);
  assert.equal(state().solarSunDirection, null);
  assert.equal(state().solarTimeZone, null);
});

test('keeps the IFC-only sun study updating while World is on without a ready Cesium bridge', async () => {
  const site = { latitude: 47.3769, longitude: 8.5417, north: 0 };
  const initialInstant = Date.UTC(2026, 5, 21, 9);
  const laterInstant = Date.UTC(2026, 5, 21, 11);
  const projectedCRS = { id: 1, name: 'EPSG:25832' };
  const mapConversion = {
    id: 2,
    sourceCRS: 0,
    targetCRS: 1,
    eastings: 465_000,
    northings: 5_247_000,
    orthogonalHeight: 400,
    xAxisAbscissa: 1,
    xAxisOrdinate: 0,
    scale: 1,
  };
  useViewerStore.setState({
    solarEnabled: true,
    solarDateMs: initialInstant,
    solarManualSite: site,
    cesiumAvailable: true,
    cesiumEnabled: true,
    cesiumGlobePlacementStatus: null,
  });
  const { rerender } = renderCommits(<Study georef={{ projectedCRS }} />, () => null);
  const state = useViewerStore.getState;
  await waitFor(() => state().solarSunInfo !== null, 'site readout published without bridge');
  const firstDir = state().solarSunDirection;
  const firstInfo = state().solarSunInfo;
  assert.ok(firstDir);
  assert.ok(firstInfo);

  act(() => state().setSolarDateMs(laterInstant));
  await waitFor(() => state().solarSunInfo?.azimuth !== firstInfo.azimuth, 'readout updated on time change');
  const secondDir = state().solarSunDirection;
  assert.ok(secondDir);
  assert.notDeepEqual(secondDir, firstDir);

  act(() => state().setSolarManualSite(null));
  assert.equal(state().solarSunDirection, null);
  assert.equal(state().solarSunInfo, null);

  // Once a live bridge publishes for a projected georeference, readout ownership yields to Cesium.
  const sentinelInfo = { ...firstInfo, azimuth: 123.45 };
  rerender(<Study georef={{ projectedCRS, mapConversion }} />);
  act(() => {
    state().setSolarManualSite(site);
    state().setCesiumGlobePlacementStatus({ mode: 'anchor', anchorErrorMetres: 0, prescribed: null });
    state().setSolarSunInfo(sentinelInfo);
  });
  await waitFor(() => state().solarSunDirection !== null, 'projected sun direction published');
  assert.equal(state().solarSunInfo?.azimuth, 123.45);
});
