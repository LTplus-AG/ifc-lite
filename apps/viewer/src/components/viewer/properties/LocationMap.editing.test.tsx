/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { act, useState } from 'react';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { resolve } from '@/i18n/registry.js';
import { markMapWebglUnsupported, resetMapWebglSupportForTests } from '@/lib/geo/map-webgl-support.js';
import { reprojectFromLatLon } from '@/lib/geo/reproject.js';
import { useViewerStore } from '@/store';
import { cleanup, click, render, type, waitFor } from '@/test/render.js';
import { LocationMap, type PickedPosition } from './LocationMap.js';

const CONVERSION: MapConversion = { id: 50, sourceCRS: 10, targetCRS: 51, eastings: 465_000, northings: 5_247_000, orthogonalHeight: 0 };
const EPSG_32632 = { id: 51, name: 'EPSG:32632', mapUnitScale: 1 } as ProjectedCRS;
const ZURICH = { lat: 47.3769, lon: 8.5417, displayName: 'Zurich HB, Switzerland' };
const ELEVATION_M = 408.4;

const originalFetch = globalThis.fetch;
const originalState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  resetMapWebglSupportForTests();
  globalThis.fetch = originalFetch;
  useViewerStore.setState(originalState, true);
});

function stubLocationApis(): void {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('https://nominatim.openstreetmap.org/search')) {
      return new Response(
        JSON.stringify([{ lat: String(ZURICH.lat), lon: String(ZURICH.lon), display_name: ZURICH.displayName }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.startsWith('https://api.open-meteo.com/v1/elevation')) {
      return new Response(
        JSON.stringify({ elevation: [ELEVATION_M] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response('', { status: 404 });
  }) as typeof fetch;
}

function findButtonByText(text: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(text));
}

async function searchAndSelect(ui: HTMLElement, query: string): Promise<void> {
  const inputSelector = `input[placeholder="${resolve('properties.locationMap.searchPlaceholder')}"]`;
  const searchBtn = ui.querySelector<HTMLButtonElement>(`button[aria-label="${resolve('properties.locationMap.searchTooltip')}"]`);
  assert.ok(searchBtn, 'renders search toggle button in edit mode');
  if (!ui.querySelector(inputSelector)) click(searchBtn);

  const searchInput = ui.querySelector<HTMLInputElement>(inputSelector);
  assert.ok(searchInput, 'renders search input after clicking search toggle');
  type(searchInput, query);

  let resultBtn: HTMLButtonElement | undefined;
  await waitFor(() => {
    resultBtn = findButtonByText(ZURICH.displayName);
    return resultBtn !== undefined;
  }, `geocoded result "${ZURICH.displayName}" appears`);
  assert.ok(resultBtn);
  click(resultBtn);

  await waitFor(
    () => ui.textContent?.includes(resolve('properties.locationMap.newPosition')) ?? false,
    'picked position bar appears after selecting search result',
  );
}

describe('LocationMap — editing, search, and picked position bar', () => {
  it('offers place search immediately for a new CRS, even without WebGL (#14151)', async () => {
    markMapWebglUnsupported('probe_no_context');
    stubLocationApis();
    const applied: PickedPosition[] = [];
    const ui = render(
      <LocationMap mapConversion={{ ...CONVERSION, eastings: 0, northings: 0 }}
        projectedCRS={EPSG_32632} editable startPicking onApplyPosition={(pos) => applied.push(pos)} />,
    );
    assert.ok(ui.querySelector(`input[aria-label="${resolve('properties.locationMap.searchPlaceholder')}"]`));
    assert.equal(ui.querySelector('a[href*="google.com/maps"]'), null, 'draft zero is never shown as an origin');

    await searchAndSelect(ui, 'Zurich');
    const label = resolve('properties.locationMap.applyToEastingsNorthingsHeight');
    await waitFor(() => findButtonByText(label)?.disabled === false, 'the searched point can be applied');
    const apply = findButtonByText(label);
    assert.ok(apply);
    assert.equal(applied.length, 0);
    click(apply);
    assert.equal(applied.length, 1);
    assert.ok(applied[0].easting > 400_000 && applied[0].northing > 5_000_000);
  });

  it('searches for a place, shows reprojected coordinates and elevation, and applies the rounded position', async () => {
    markMapWebglUnsupported('probe_no_context');
    stubLocationApis();
    const applied: PickedPosition[] = [];
    const ui = render(
      <LocationMap mapConversion={CONVERSION} projectedCRS={EPSG_32632} editable onApplyPosition={(pos) => applied.push(pos)} />,
    );

    await waitFor(
      () => ui.querySelector('a[href*="google.com/maps"]') !== null
        && (ui.textContent?.includes(resolve('properties.locationMap.unavailableOnDevice')) ?? false),
      'resolved origin and fallback map render',
    );
    await searchAndSelect(ui, 'Zurich');

    const applyLabel = resolve('properties.locationMap.applyToEastingsNorthingsHeight');
    await waitFor(() => {
      const btn = findButtonByText(applyLabel);
      return (ui.textContent?.includes('408.4 m') ?? false) && btn !== undefined && !btn.disabled;
    }, 'terrain elevation finishes loading and Apply button enables');

    const applyBtn = findButtonByText(applyLabel);
    assert.ok(applyBtn);
    click(applyBtn);

    const expected = await reprojectFromLatLon({ lat: ZURICH.lat, lon: ZURICH.lon }, EPSG_32632, 1);
    assert.ok(expected, 'reprojects Zurich coordinates into EPSG:32632');
    assert.equal(applied.length, 1);
    assert.ok(applied[0].easting > 400_000, 'applied easting preserves UTM coordinate rather than zeroing');
    assert.deepEqual(applied[0], {
      easting: Math.round(expected.easting * 1000) / 1000,
      northing: Math.round(expected.northing * 1000) / 1000,
      terrainHeight: ELEVATION_M,
    });
    assert.equal(ui.textContent?.includes(resolve('properties.locationMap.newPosition')), false);
  });

  it('clears the picked pin via remove button and when editable turns false', async () => {
    markMapWebglUnsupported('probe_no_context');
    stubLocationApis();
    const applied: PickedPosition[] = [];
    let setEditable!: (next: boolean) => void;

    function Host() {
      const [editable, setEditableState] = useState(true);
      setEditable = setEditableState;
      return <LocationMap mapConversion={CONVERSION} projectedCRS={EPSG_32632} editable={editable} onApplyPosition={(pos) => applied.push(pos)} />;
    }

    const ui = render(<Host />);
    await waitFor(() => ui.querySelector('a[href*="google.com/maps"]') !== null, 'resolved origin renders');

    await searchAndSelect(ui, 'Zurich');
    const removeBtn = ui.querySelector<HTMLButtonElement>(`button[aria-label="${resolve('properties.locationMap.removePinTooltip')}"]`);
    assert.ok(removeBtn, 'renders remove pin button');
    click(removeBtn);

    assert.equal(ui.textContent?.includes(resolve('properties.locationMap.newPosition')), false);
    assert.equal(applied.length, 0);

    await searchAndSelect(ui, 'Zurich HB');
    const searchBtn = ui.querySelector<HTMLButtonElement>(`button[aria-label="${resolve('properties.locationMap.searchTooltip')}"]`);
    assert.ok(searchBtn);
    click(searchBtn);
    assert.ok(ui.querySelector(`input[placeholder="${resolve('properties.locationMap.searchPlaceholder')}"]`), 'search input opens before leaving edit mode');

    act(() => setEditable(false));
    assert.equal(ui.textContent?.includes(resolve('properties.locationMap.newPosition')), false);
    assert.equal(ui.querySelector(`input[placeholder="${resolve('properties.locationMap.searchPlaceholder')}"]`), null);

    act(() => setEditable(true));
    assert.equal(ui.textContent?.includes(resolve('properties.locationMap.newPosition')), false);
    assert.equal(ui.querySelector(`input[placeholder="${resolve('properties.locationMap.searchPlaceholder')}"]`), null);
  });
});
