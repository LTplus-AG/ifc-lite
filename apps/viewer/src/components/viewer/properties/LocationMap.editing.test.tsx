/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import { act, useState } from 'react';
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { configureCrsLoaders } from '@ifc-lite/geo';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import { registerLocale, resolve, setLocale } from '@/i18n/registry.js';
import { restartCrsNetwork } from '@/lib/geo/crs-network.js';
import { markMapWebglUnsupported, resetMapWebglSupportForTests } from '@/lib/geo/map-webgl-support.js';
import { reprojectFromLatLon } from '@/lib/geo/reproject.js';
import { useViewerStore } from '@/store';
import { stubTerrainTiles } from '@/test/terrain-tiles';
import { cleanup, click, render, type, waitFor } from '@/test/render.js';
import { LocationMap, type PickedPosition } from './LocationMap.js';

const CONVERSION: MapConversion = { id: 50, sourceCRS: 10, targetCRS: 51, eastings: 465_000, northings: 5_247_000, orthogonalHeight: 0 };
const EPSG_32632 = { id: 51, name: 'EPSG:32632', mapUnitScale: 1 } as ProjectedCRS;
const ZURICH = { lat: 47.3769, lon: 8.5417, displayName: 'Zurich HB, Switzerland' };
const ELEVATION_M = 408.5;

let restoreTiles = () => {};
const originalState = useViewerStore.getState();

afterEach(() => {
  cleanup();
  resetMapWebglSupportForTests();
  restoreTiles();
  useViewerStore.setState(originalState, true);
});

function stubLocationApis(height: number | null = ELEVATION_M, place = ZURICH): void {
  restoreTiles = stubTerrainTiles(height, { other: (url) => {
    if (url.startsWith('https://nominatim.openstreetmap.org/search')) {
      return new Response(
        JSON.stringify([{ lat: String(place.lat), lon: String(place.lon), display_name: place.displayName }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response('', { status: 404 });
  } }).restore;
}

function findButtonByText(text: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.includes(text));
}

async function searchAndSelect(ui: HTMLElement, query: string, place = ZURICH): Promise<void> {
  const inputSelector = `input[placeholder="${resolve('properties.locationMap.searchPlaceholder')}"]`;
  const searchBtn = ui.querySelector<HTMLButtonElement>(`button[aria-label="${resolve('properties.locationMap.searchTooltip')}"]`);
  assert.ok(searchBtn, 'renders search toggle button in edit mode');
  if (!ui.querySelector(inputSelector)) click(searchBtn);

  const searchInput = ui.querySelector<HTMLInputElement>(inputSelector);
  assert.ok(searchInput, 'renders search input after clicking search toggle');
  type(searchInput, query);

  let resultBtn: HTMLButtonElement | undefined;
  await waitFor(() => {
    resultBtn = findButtonByText(place.displayName);
    return resultBtn !== undefined;
  }, `geocoded result "${place.displayName}" appears`);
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
      return (ui.textContent?.includes('408.5 m') ?? false) && btn !== undefined && !btn.disabled;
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

  it('credits the terrain and adds the geoid height only for a model with ellipsoidal heights', async () => {
    markMapWebglUnsupported('probe_no_context');
    stubLocationApis();
    const applied: PickedPosition[] = [];
    const ui = render(
      <LocationMap mapConversion={CONVERSION} projectedCRS={EPSG_32632} editable heightsAreEllipsoidal onApplyPosition={(pos) => applied.push(pos)} />,
    );
    await searchAndSelect(ui, 'Zurich');
    const label = resolve('properties.locationMap.applyToEastingsNorthingsHeight');
    await waitFor(() => findButtonByText(label)?.disabled === false, 'the searched point can be applied');
    assert.ok(ui.querySelector('a[href="https://mapterhorn.com/attribution"]'), 'the terrain source is credited');
    assert.ok(ui.textContent?.includes(resolve('properties.georef.groundEllipsoidal')), 'the geoid step is stated');
    click(findButtonByText(label)!);
    const added = (applied[0].terrainHeight ?? NaN) - ELEVATION_M;
    assert.ok(added > 46 && added < 49, `the geoid height in Zurich, about 47 m, is added once: ${added}`);
  });

  it('offers no height where the terrain has none, and says why', async () => {
    markMapWebglUnsupported('probe_no_context');
    stubLocationApis(null);
    ZURICH.lat += 0.001;
    const applied: PickedPosition[] = [];
    const ui = render(
      <LocationMap mapConversion={CONVERSION} projectedCRS={EPSG_32632} editable onApplyPosition={(pos) => applied.push(pos)} />,
    );
    await searchAndSelect(ui, 'Zurich');
    await waitFor(() => ui.textContent?.includes(resolve('properties.georef.groundNoData')) ?? false, 'the reason is shown');
    assert.equal(findButtonByText(resolve('properties.locationMap.applyToEastingsNorthingsHeight')), undefined);
    const apply = findButtonByText(resolve('properties.locationMap.applyToEastingsNorthings'));
    assert.ok(apply);
    click(apply);
    assert.equal(applied[0].terrainHeight, null);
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

// Independent PROJ 9.8.1 samples, 1 January 2027 (#16114).
describe('a picked position before writing the map conversion', () => {
  const UNSUPPORTED = "No map position: this coordinate system isn't supported.";

  for (const [name, code] of [
    ['Island grid', 2000],
    ['EPSG:2000', 9311],
  ] as const) {
    it(`explains the refusal for WKT EPSG:${code} before the display name ${name}`, async () => {
      markMapWebglUnsupported('probe_no_context');
      const wellKnownText = `PROJCRS["Grid",BASEGEOGCRS["Base",ID["EPSG",4326]],ID["EPSG",${code}]]`;
      const ui = render(<LocationMap mapConversion={CONVERSION} editable startPicking
        projectedCRS={{ ...EPSG_32632, name, wellKnownText }} />);
      await waitFor(() => ui.textContent?.includes(UNSUPPORTED) === true, 'the horizontal WKT refusal is explained');
      assert.doesNotMatch(ui.textContent ?? '', /PROJ|datum shift|operation accuracy/i);
    });
  }

  for (const code of [2000, 9311] as const) {
    it(`shows one plain refusal without the generic projection error box for EPSG:${code}`, async () => {
      markMapWebglUnsupported('probe_no_context');
      const ui = render(<LocationMap mapConversion={CONVERSION}
        projectedCRS={{ ...EPSG_32632, name: `EPSG:${code}` }} />);
      await waitFor(() => ui.textContent?.includes(UNSUPPORTED) === true, 'refusal notice renders');
      const alertEls = [...ui.querySelectorAll('[role="alert"]')];
      assert.deepEqual(alertEls.map((el) => el.textContent), [UNSUPPORTED]);
      assert.equal(alertEls[0]?.classList.contains('px-3'), true, 'LocationMap datum notice retains px-3 alignment');
      assert.equal(ui.textContent?.includes(resolve('properties.locationMap.projectionUnresolved')), false);
    });

    it(`keeps the projection error visible when a valid bounded WKT overrides EPSG:${code} and coordinates are out of extent`, async () => {
      markMapWebglUnsupported('probe_no_context');
      const boundedWkt =
        'PROJCRS["Bounded UTM 32N",BASEGEOGCRS["WGS 84",DATUM["World Geodetic System 1984",'
        + 'ELLIPSOID["WGS 84",6378137,298.257223563]]],CONVERSION["tm",METHOD["Transverse Mercator"],'
        + 'PARAMETER["Latitude of natural origin",0,ANGLEUNIT["degree",0.0174532925199433]],'
        + 'PARAMETER["Longitude of natural origin",9,ANGLEUNIT["degree",0.0174532925199433]],'
        + 'PARAMETER["Scale factor at natural origin",0.9996,SCALEUNIT["unity",1]],'
        + 'PARAMETER["False easting",500000,LENGTHUNIT["metre",1]],'
        + 'PARAMETER["False northing",0,LENGTHUNIT["metre",1]]],'
        + 'CS[Cartesian,2],AXIS["E",east],AXIS["N",north],LENGTHUNIT["metre",1],'
        + 'USAGE[SCOPE["Engineering"],BBOX[46.0,6.0,48.0,11.0]]]';
      const ui = render(<LocationMap
        mapConversion={{ ...CONVERSION, eastings: 500_000, northings: 100_000 }}
        projectedCRS={{ ...EPSG_32632, name: `EPSG:${code}`, wellKnownText: boundedWkt }}
      />);
      await waitFor(
        () => ui.textContent?.includes(resolve('properties.locationMap.projectionUnresolved')) === true,
        'out-of-extent WKT coordinates still show the projection error instead of a blank panel',
      );
      assert.equal(ui.textContent?.includes(UNSUPPORTED), false);
      assert.equal(ui.querySelector('[role="alert"]'), null);
    });
  }

  it('keeps the generic projection error box for a genuinely unknown EPSG code', async () => {
    markMapWebglUnsupported('probe_no_context');
    const ui = render(<LocationMap mapConversion={CONVERSION}
      projectedCRS={{ ...EPSG_32632, name: 'EPSG:999999' }} />);
    await waitFor(
      () => ui.textContent?.includes(resolve('properties.locationMap.projectionUnresolved')) === true,
      'unknown code still shows the generic projection error',
    );
    assert.equal(ui.textContent?.includes(UNSUPPORTED), false);
  });

  it('uses the larger of sample error and operation accuracy in the notice (EPSG:26902 -> 8 m)', async () => {
    markMapWebglUnsupported('probe_no_context');
    const ui = render(<LocationMap mapConversion={CONVERSION} editable startPicking
      projectedCRS={{ ...EPSG_32632, name: 'EPSG:26902' }} />);
    await waitFor(
      () => ui.textContent?.includes('This position can be about 8 m off. Check it before saving.') === true,
      'larger of 0.82 m sample error and 8 m stated accuracy is shown',
    );
  });

  it('updates and clears the datum warning dynamically when the CRS changes (#16114)', async () => {
    markMapWebglUnsupported('probe_no_context');
    let setCrs!: (next: ProjectedCRS) => void;
    function Host() {
      const [crs, setCrsState] = useState<ProjectedCRS>({ ...EPSG_32632, name: 'EPSG:2978' });
      setCrs = setCrsState;
      return <LocationMap mapConversion={CONVERSION} projectedCRS={crs} editable startPicking />;
    }
    const ui = render(<Host />);
    await waitFor(() => ui.textContent?.includes('about 160.06 m off') === true, 'initial regional warning renders');
    act(() => setCrs({ ...EPSG_32632, name: 'EPSG:2039' }));
    await waitFor(() => ui.querySelector('[role="alert"]') === null, 'exact CRS clears the warning');
    act(() => setCrs({ ...EPSG_32632, name: 'EPSG:2000' }));
    await waitFor(() => ui.textContent?.includes(UNSUPPORTED) === true, 'refused CRS shows its reason');
  });

  for (const [code, lat, lon, expected] of [
    [2000, 18.215, -63.06878, UNSUPPORTED],
    [9311, 45.13479, -129.02136, UNSUPPORTED],
    [2978, -9.144507, -139.876414, 'This position can be about 160.06 m off. Check it before saving.'],
    [2044, 15.865, 105.07, "We don't know how exact this position is. Check it before saving."],
    [2039, 31.365373231416484, 34.930693978872384, ''],
  ] as const) {
    it(`checks EPSG:${code} before Apply (#16114)`, async () => {
      markMapWebglUnsupported('probe_no_context');
      const place = { lat, lon, displayName: `Control ${code}` };
      stubLocationApis(null, place);
      const applied: PickedPosition[] = [];
      const ui = render(<LocationMap mapConversion={CONVERSION}
        projectedCRS={{ ...EPSG_32632, name: `EPSG:${code}` }} editable startPicking
        onApplyPosition={position => applied.push(position)} />);
      await searchAndSelect(ui, place.displayName, place);
      if (expected) await waitFor(() => ui.textContent?.includes(expected) ?? false, 'visible datum warning');
      const label = resolve('properties.locationMap.applyToEastingsNorthings');
      if (code === 2000 || code === 9311) {
        await waitFor(() => ui.textContent?.includes(resolve('properties.locationMap.pickProjectionFailed')) ?? false, 'projection refused');
        assert.ok(!findButtonByText(label) || findButtonByText(label)?.disabled);
        assert.equal(applied.length, 0);
        return;
      }
      await waitFor(() => findButtonByText(label)?.disabled === false, 'Apply is available');
      click(findButtonByText(label)!);
      assert.equal(applied.length, 1);
      if (code === 2039) {
        assert.equal(applied[0].easting, 193412.216);
        assert.equal(applied[0].northing, 585981.701);
      }
    });
  }

  it('keeps the datum notice tied to the exact resolution that produced the picked coordinates', async () => {
    markMapWebglUnsupported('probe_no_context');
    const zeroGrid = new Uint8Array(1032);
    zeroGrid.set(Buffer.from(
      'TU0AKgAAAAgAEAEAAAMAAAABAAIAAAEBAAMAAAABAAIAAAECAAMAAAACACAAIAEDAAMAAAABAAEAAAEGAAMAAAABAAEAAAERAAQAAAABAAAD6AEVAAMAAAABAAIAAAEWAAQAAAABAAAAAgEXAAQAAAABAAAAIAEcAAMAAAABAAEAAAExAAIAAAALAAAAzgFSAAMAAAAAAAAAAAFTAAMAAAACAAMAA4MOAAwAAAADAAAA2oSCAAwAAAAGAAAA8oevAAMAAAAIAAABIgAAAABnZW90aWZmLmpzAABAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAEAAAAAAAAEBLAAAAAAAAAAAAAAAAAAAAAQABAAAAAQgAAAAAARDm',
      'base64',
    ));
    let gridRequests = 0;
    let firstSuccessAt = Number.POSITIVE_INFINITY;
    const previousLoaders = configureCrsLoaders({
      gridFile: async () => {
        gridRequests += 1;
        return gridRequests >= firstSuccessAt ? zeroGrid.buffer.slice(0) : null;
      },
    });
    try {
      const firstPlace = { lat: 52.155, lon: 5.387, displayName: 'Amersfoort' };
      const secondPlace = { lat: 52.155, lon: 5.387, displayName: 'Amersfoort exact' };
      let currentPlace = firstPlace;
      restoreTiles = stubTerrainTiles(null, {
        other: (url) => {
          if (url.startsWith('https://nominatim.openstreetmap.org/search')) {
            return new Response(
              JSON.stringify([{ lat: String(currentPlace.lat), lon: String(currentPlace.lon), display_name: currentPlace.displayName }]),
              { status: 200, headers: { 'Content-Type': 'application/json' } },
            );
          }
          return new Response('', { status: 404 });
        },
      }).restore;

      const applied: PickedPosition[] = [];
      const rdNewCrs: ProjectedCRS = { ...EPSG_32632, name: 'EPSG:28992' };
      const ui = render(
        <LocationMap
          mapConversion={CONVERSION}
          projectedCRS={rdNewCrs}
          editable
          startPicking
          onApplyPosition={(pos) => applied.push(pos)}
        />,
      );
      const warning = 'This position can be about 1 m off. Check it before saving.';
      await waitFor(() => ui.textContent?.includes(warning) === true, 'initial grid miss shows RD New datum warning');

      // Allow the grid to become available on the request AFTER the first pin
      // projection so a second resolveCrs call would prematurely clear the warning
      // while Apply still holds the approximate coordinates from the failed fetch.
      const requestsBeforeFirstPin = gridRequests;
      firstSuccessAt = requestsBeforeFirstPin + 2;
      await searchAndSelect(ui, firstPlace.displayName, firstPlace);
      const applyLabel = resolve('properties.locationMap.applyToEastingsNorthings');
      await waitFor(
        () => findButtonByText(applyLabel)?.disabled === false && gridRequests > requestsBeforeFirstPin,
        'first pin projection finishes while grid is still unavailable',
      );
      await act(async () => {
        await new Promise((resolveTimer) => setTimeout(resolveTimer, 25));
      });
      assert.equal(
        gridRequests,
        requestsBeforeFirstPin + 1,
        'first pin projection resolves the CRS once without triggering a second grid fetch',
      );
      assert.equal(ui.textContent?.includes(warning), true, 'warning stays visible while picked coordinates are approximate');
      click(findButtonByText(applyLabel)!);
      assert.equal(applied.length, 1);

      currentPlace = secondPlace;
      await searchAndSelect(ui, secondPlace.displayName, secondPlace);
      await waitFor(
        () => findButtonByText(applyLabel)?.disabled === false && ui.querySelector('[role="alert"]') === null,
        'datum warning clears once the next pin projection loads the precision grid',
      );
      assert.equal(gridRequests, requestsBeforeFirstPin + 2, 'second pin loads the grid on its single CRS resolution');
      click(findButtonByText(applyLabel)!);
      assert.equal(applied.length, 2);

      const expectedExact = await reprojectFromLatLon({ lat: secondPlace.lat, lon: secondPlace.lon }, rdNewCrs, 1);
      assert.ok(expectedExact, 'reprojects with the now-loaded grid');
      assert.equal(applied[1].easting, Math.round(expectedExact.easting * 1000) / 1000);
      assert.equal(applied[1].northing, Math.round(expectedExact.northing * 1000) / 1000);
      assert.ok(
        applied[1].easting !== applied[0].easting || applied[1].northing !== applied[0].northing,
        'second pin updates projected coordinates from approximate Helmert to the loaded grid',
      );
    } finally {
      configureCrsLoaders(previousLoaders);
    }
  });

  it('formats known datum error distance with the active locale (de: 160,06 / 4; en: 160.06 / 4)', async () => {
    markMapWebglUnsupported('probe_no_context');
    const de = (await import('@/i18n/locales/de')).default;
    registerLocale('de', de);
    setLocale('de');
    try {
      let setCrs!: (next: ProjectedCRS) => void;
      const Host = () => {
        const [crs, setCrsState] = useState<ProjectedCRS>({ ...EPSG_32632, name: 'EPSG:2978' });
        setCrs = setCrsState;
        return <LocationMap mapConversion={CONVERSION} projectedCRS={crs} editable startPicking />;
      };
      const ui = render(<Host />);
      await waitFor(
        () => ui.textContent?.includes('etwa 160,06 m abweichen') === true,
        'German locale formats 160.06 with comma decimal separator',
      );
      assert.equal(ui.textContent?.includes('160.06'), false);

      act(() => setCrs({ ...EPSG_32632, name: 'EPSG:26918' }));
      await waitFor(
        () => ui.textContent?.includes('etwa 4 m abweichen') === true,
        'German locale formats integer 4 without trailing decimals',
      );

      act(() => {
        setLocale('en');
        setCrs({ ...EPSG_32632, name: 'EPSG:2978' });
      });
      await waitFor(
        () => ui.textContent?.includes('about 160.06 m off') === true,
        'English locale keeps 160.06 formatting',
      );

      act(() => setCrs({ ...EPSG_32632, name: 'EPSG:26918' }));
      await waitFor(
        () => ui.textContent?.includes('about 4 m off') === true,
        'English locale keeps integer 4 formatting',
      );
    } finally {
      setLocale('en');
    }
  });

  it('shows unknown accuracy for grid-unavailable CRSs like EPSG:7405 instead of shifted operation accuracy', async () => {
    markMapWebglUnsupported('probe_no_context');
    const ui = render(
      <LocationMap
        mapConversion={CONVERSION}
        projectedCRS={{ ...EPSG_32632, name: 'EPSG:7405' }}
        editable
        startPicking
      />,
    );
    await waitFor(
      () => ui.textContent?.includes("We don't know how exact this position is. Check it before saving.") === true,
      'grid-unavailable EPSG:7405 reports unknown accuracy',
    );
    assert.equal(ui.textContent?.includes('about 2 m off'), false);
  });

  it('honors mapZone precedence over a conflicting UTM zone in name, while valid WKT wins over mapZone', async () => {
    markMapWebglUnsupported('probe_no_context');
    const meridian9E = { lat: 47, lon: 9, displayName: 'Meridian 9E' };
    stubLocationApis(null, meridian9E);
    const applyLabel = resolve('properties.locationMap.applyToEastingsNorthings');

    const mapZoneCrs: ProjectedCRS = { ...EPSG_32632, name: 'WGS 84 / UTM zone 33N', mapZone: '32N' };
    const appliedMapZone: PickedPosition[] = [];
    const ui1 = render(
      <LocationMap
        mapConversion={CONVERSION}
        projectedCRS={mapZoneCrs}
        editable
        startPicking
        onApplyPosition={(pos) => appliedMapZone.push(pos)}
      />,
    );
    await searchAndSelect(ui1, meridian9E.displayName, meridian9E);
    await waitFor(() => findButtonByText(applyLabel)?.disabled === false, 'Apply enables for mapZone precedence');
    click(findButtonByText(applyLabel)!);
    const expectedMapZone = await reprojectFromLatLon({ lat: meridian9E.lat, lon: meridian9E.lon }, mapZoneCrs, 1);
    assert.ok(expectedMapZone);
    assert.equal(appliedMapZone.length, 1);
    assert.equal(appliedMapZone[0].easting, 500_000);
    assert.equal(appliedMapZone[0].easting, Math.round(expectedMapZone.easting * 1000) / 1000);
    assert.equal(appliedMapZone[0].northing, Math.round(expectedMapZone.northing * 1000) / 1000);
    cleanup();

    const invalidWktCrs: ProjectedCRS = {
      ...EPSG_32632,
      wellKnownText: 'invalid-wkt',
      name: 'WGS 84 / UTM zone 33N',
      mapZone: '32N',
    };
    const appliedInvalidWkt: PickedPosition[] = [];
    const ui2 = render(
      <LocationMap
        mapConversion={CONVERSION}
        projectedCRS={invalidWktCrs}
        editable
        startPicking
        onApplyPosition={(pos) => appliedInvalidWkt.push(pos)}
      />,
    );
    await searchAndSelect(ui2, meridian9E.displayName, meridian9E);
    await waitFor(() => findButtonByText(applyLabel)?.disabled === false, 'Apply enables for invalid WKT fallback');
    click(findButtonByText(applyLabel)!);
    assert.equal(appliedInvalidWkt.length, 1);
    assert.equal(appliedInvalidWkt[0].easting, 500_000);
    cleanup();

    const utm33Wkt =
      'PROJCRS["Custom UTM 33N",BASEGEOGCRS["WGS 84",DATUM["World Geodetic System 1984",'
      + 'ELLIPSOID["WGS 84",6378137,298.257223563]]],CONVERSION["tm",METHOD["Transverse Mercator"],'
      + 'PARAMETER["Latitude of natural origin",0,ANGLEUNIT["degree",0.0174532925199433]],'
      + 'PARAMETER["Longitude of natural origin",15,ANGLEUNIT["degree",0.0174532925199433]],'
      + 'PARAMETER["Scale factor at natural origin",0.9996,SCALEUNIT["unity",1]],'
      + 'PARAMETER["False easting",500000,LENGTHUNIT["metre",1]],'
      + 'PARAMETER["False northing",0,LENGTHUNIT["metre",1]]],'
      + 'CS[Cartesian,2],AXIS["E",east],AXIS["N",north],LENGTHUNIT["metre",1]]';
    const wktCrs: ProjectedCRS = { ...EPSG_32632, name: 'Custom WKT', mapZone: '32N', wellKnownText: utm33Wkt };
    const appliedWkt: PickedPosition[] = [];
    const ui3 = render(
      <LocationMap
        mapConversion={CONVERSION}
        projectedCRS={wktCrs}
        editable
        startPicking
        onApplyPosition={(pos) => appliedWkt.push(pos)}
      />,
    );
    await searchAndSelect(ui3, meridian9E.displayName, meridian9E);
    await waitFor(() => findButtonByText(applyLabel)?.disabled === false, 'Apply enables for valid WKT without EPSG');
    click(findButtonByText(applyLabel)!);
    const expectedWkt = await reprojectFromLatLon({ lat: meridian9E.lat, lon: meridian9E.lon }, wktCrs, 1);
    assert.ok(expectedWkt);
    assert.equal(appliedWkt.length, 1);
    assert.equal(appliedWkt[0].easting, Math.round(expectedWkt.easting * 1000) / 1000);
    assert.equal(appliedWkt[0].northing, Math.round(expectedWkt.northing * 1000) / 1000);
    assert.notEqual(appliedWkt[0].easting, 500_000, 'valid WKT wins over mapZone');
  });

  it('re-projects an active pin when restartCrsNetwork loads a previously missing grid', async () => {
    markMapWebglUnsupported('probe_no_context');
    const zeroGrid = new Uint8Array(1032);
    zeroGrid.set(Buffer.from(
      'TU0AKgAAAAgAEAEAAAMAAAABAAIAAAEBAAMAAAABAAIAAAECAAMAAAACACAAIAEDAAMAAAABAAEAAAEGAAMAAAABAAEAAAERAAQAAAABAAAD6AEVAAMAAAABAAIAAAEWAAQAAAABAAAAAgEXAAQAAAABAAAAIAEcAAMAAAABAAEAAAExAAIAAAALAAAAzgFSAAMAAAAAAAAAAAFTAAMAAAACAAMAA4MOAAwAAAADAAAA2oSCAAwAAAAGAAAA8oevAAMAAAAIAAABIgAAAABnZW90aWZmLmpzAABAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAEAAAAAAAAEBLAAAAAAAAAAAAAAAAAAAAAQABAAAAAQgAAAAAARDm',
      'base64',
    ));
    let allowGrid = false;
    const previousLoaders = configureCrsLoaders({
      gridFile: async () => (allowGrid ? zeroGrid.buffer.slice(0) : null),
    });
    try {
      const amersfoort = { lat: 52.155, lon: 5.387, displayName: 'Amersfoort' };
      stubLocationApis(ELEVATION_M, amersfoort);
      const applied: PickedPosition[] = [];
      const rdNewCrs: ProjectedCRS = { ...EPSG_32632, name: 'EPSG:28992' };
      const ui = render(
        <LocationMap
          mapConversion={CONVERSION}
          projectedCRS={rdNewCrs}
          editable
          startPicking
          onApplyPosition={(pos) => applied.push(pos)}
        />,
      );
      const warning = 'This position can be about 1 m off. Check it before saving.';
      await waitFor(() => ui.textContent?.includes(warning) === true, 'initial grid miss shows RD New datum warning');

      await searchAndSelect(ui, amersfoort.displayName, amersfoort);
      const applyLabel = resolve('properties.locationMap.applyToEastingsNorthingsHeight');
      await waitFor(() => findButtonByText(applyLabel)?.disabled === false, 'Apply enables with approximate coordinates');
      assert.equal(ui.textContent?.includes(warning), true, 'warning stays visible before restart');

      const approx = await reprojectFromLatLon({ lat: amersfoort.lat, lon: amersfoort.lon }, rdNewCrs, 1);
      assert.ok(approx);
      const approxRounded = {
        easting: Math.round(approx.easting * 1000) / 1000,
        northing: Math.round(approx.northing * 1000) / 1000,
      };

      allowGrid = true;
      act(() => restartCrsNetwork());

      await waitFor(
        () => ui.querySelector('[role="alert"]') === null && findButtonByText(applyLabel)?.disabled === false,
        'warning clears and Apply re-enables with post-restart exact grid coordinates',
      );
      click(findButtonByText(applyLabel)!);
      assert.equal(applied.length, 1);

      const exact = await reprojectFromLatLon({ lat: amersfoort.lat, lon: amersfoort.lon }, rdNewCrs, 1);
      assert.ok(exact);
      assert.deepEqual(applied[0], {
        easting: Math.round(exact.easting * 1000) / 1000,
        northing: Math.round(exact.northing * 1000) / 1000,
        terrainHeight: ELEVATION_M,
      });
      assert.ok(
        applied[0].easting !== approxRounded.easting || applied[0].northing !== approxRounded.northing,
        'Apply saves post-restart exact grid coordinates rather than stale approximate coordinates',
      );
    } finally {
      configureCrsLoaders(previousLoaders);
    }
  });

  it('keeps the datum warning and approximate coordinates when restartCrsNetwork still cannot load the grid', async () => {
    markMapWebglUnsupported('probe_no_context');
    let gridRequests = 0;
    const previousLoaders = configureCrsLoaders({
      gridFile: async () => {
        gridRequests += 1;
        return null;
      },
    });
    try {
      const amersfoort = { lat: 52.155, lon: 5.387, displayName: 'Amersfoort offline' };
      stubLocationApis(null, amersfoort);
      const applied: PickedPosition[] = [];
      const rdNewCrs: ProjectedCRS = { ...EPSG_32632, name: 'EPSG:28992' };
      const ui = render(
        <LocationMap
          mapConversion={CONVERSION}
          projectedCRS={rdNewCrs}
          editable
          startPicking
          onApplyPosition={(pos) => applied.push(pos)}
        />,
      );
      const warning = 'This position can be about 1 m off. Check it before saving.';
      await waitFor(() => ui.textContent?.includes(warning) === true, 'initial grid miss shows RD New datum warning');

      await searchAndSelect(ui, amersfoort.displayName, amersfoort);
      const applyLabel = resolve('properties.locationMap.applyToEastingsNorthings');
      await waitFor(() => findButtonByText(applyLabel)?.disabled === false, 'Apply enables with approximate coordinates');

      const requestsBeforeRestart = gridRequests;
      act(() => restartCrsNetwork());

      await waitFor(
        () => gridRequests > requestsBeforeRestart && findButtonByText(applyLabel)?.disabled === false,
        'failed restart re-queries the grid and re-enables Apply',
      );
      assert.equal(ui.textContent?.includes(warning), true, 'warning remains visible after failed restart');
      click(findButtonByText(applyLabel)!);
      assert.equal(applied.length, 1);

      const approx = await reprojectFromLatLon({ lat: amersfoort.lat, lon: amersfoort.lon }, rdNewCrs, 1);
      assert.ok(approx);
      assert.equal(applied[0].easting, Math.round(approx.easting * 1000) / 1000);
      assert.equal(applied[0].northing, Math.round(approx.northing * 1000) / 1000);
    } finally {
      configureCrsLoaders(previousLoaders);
    }
  });
});
