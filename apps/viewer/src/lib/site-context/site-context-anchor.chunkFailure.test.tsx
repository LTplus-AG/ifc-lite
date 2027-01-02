/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Regression test (#15338): transient chunk-load failures on the dynamic
 * imports in `site-context-anchor.ts` (`proj4` / `@/lib/geo/reproject` and
 * `@ifc-lite/site-context`) must return a retryable `position-unknown` anchor
 * result rather than rejecting and making the Site context section disappear.
 */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { registerHooks, type ResolveHookSync } from 'node:module';
import { afterEach, it } from 'node:test';
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { configureCrsLoaders } from '@ifc-lite/geo';
import type { MapConversion } from '@ifc-lite/parser';
import { useViewerStore, type FederatedModel } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { cleanup, click, render, settle, waitFor } from '@/test/render.js';
import { en } from '@/i18n/en';

let failPattern: string | null = null;
let failures = 0;

function resolve(
  specifier: string,
  context: Parameters<ResolveHookSync>[1],
  nextResolve: Parameters<ResolveHookSync>[2],
) {
  if (failPattern && specifier === failPattern) {
    failures++;
    throw new TypeError(`Failed to fetch dynamically imported module: ${specifier}`);
  }
  return nextResolve(specifier, context);
}

const hooks = registerHooks({ resolve });

const { resolveSiteContextAnchor } = await import('./site-context-anchor');
const { SiteContextSection } = await import('@/components/viewer/site-context/SiteContextSection');

const FRAME: CoordinateInfo = {
  originShift: { x: 0, y: 0, z: 0 },
  originalBounds: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 10, z: 5 } },
  shiftedBounds: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 10, z: 5 } },
  hasLargeCoordinates: false,
};

function makeModel(id: string, crsName: string, conversion: MapConversion, verticalDatum?: string): FederatedModel {
  const spatialReference = spatialReferenceFromIfc({
    mapConversion: conversion,
    projectedCRS: { id: 3, name: crsName, mapUnitScale: 1, ...(verticalDatum ? { verticalDatum } : {}) },
    lengthUnitScale: 1,
    coordinateInfo: FRAME,
  });
  return {
    ...fixtureModel(id),
    ifcDataStore: undefined,
    loadedAt: 1,
    spatialReference,
    geometryResult: { meshes: [], coordinateInfo: FRAME },
  } as unknown as FederatedModel;
}

afterEach(async () => {
  failPattern = null;
  cleanup();
  useViewerStore.setState({ models: new Map(), activeModelId: null, georefMutations: new Map(), anchorModelIdOverride: null, siteContextModels: new Map() });
  await settle();
});

it('recovers via Retry when @ifc-lite/site-context fails to load once on EPSG:2056 (#15338)', async () => {
  const swiss = makeModel('ch', 'EPSG:2056', { id: 1, sourceCRS: 2, targetCRS: 3, eastings: 2_600_000, northings: 1_200_000, orthogonalHeight: 500 }, 'LN02');
  useViewerStore.setState({ models: new Map([['ch', swiss]]), activeModelId: 'ch', siteContextModels: new Map() });

  failures = 0;
  failPattern = '@ifc-lite/site-context';
  const failed = await resolveSiteContextAnchor('ch');
  assert.equal(failures, 1, 'dynamic import was attempted once and failed');
  assert.deepEqual(failed, { ok: false, reason: 'position-unknown', detail: 'EPSG:2056' });

  // Verify the UI shows Retry on transient chunk failure and recovers once the chunk loads.
  const ui = render(<SiteContextSection modelId="ch" />);
  const retryButton = () => [...ui.querySelectorAll('button')].find((b) => b.textContent?.trim() === en['siteContext.worldwide.retry']);
  await waitFor(() => Boolean(retryButton()), 'SiteContextSection shows Retry button on chunk load failure');

  failPattern = null;
  click(retryButton()!);
  await waitFor(() => Boolean(ui.querySelector('[data-testid="swiss-context-section"]')), 'Retry recovers the Swiss context controls once the chunk loads');
  const recovered = await resolveSiteContextAnchor('ch');
  assert.equal(recovered.ok, true);
});

it('recovers when proj4/reproject fails to load once on a non-EPSG:2056 model (#15338)', async () => {
  const previous = configureCrsLoaders({
    epsgDefinition: async (code) => code === '25832' ? '+proj=utm +zone=32 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs +type=crs' : null,
  });
  try {
    const german = makeModel('de', 'EPSG:25832', { id: 1, sourceCRS: 2, targetCRS: 3, eastings: 456_000, northings: 5_428_000, orthogonalHeight: 115 }, 'EPSG:3855');
    useViewerStore.setState({ models: new Map([['de', german]]), activeModelId: 'de', siteContextModels: new Map() });

    failures = 0;
    failPattern = 'proj4';
    const failed = await resolveSiteContextAnchor('de');
    assert.equal(failures, 1, 'proj4 dynamic import was attempted once and failed');
    assert.deepEqual(failed, { ok: false, reason: 'position-unknown', detail: 'EPSG:25832' });

    failPattern = null;
    const recovered = await resolveSiteContextAnchor('de');
    assert.deepEqual(recovered, { ok: false, reason: 'outside-switzerland' });
  } finally {
    configureCrsLoaders(previous);
    hooks.deregister();
  }
});
