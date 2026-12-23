/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import '@/test/setup-dom.js';
import assert from 'node:assert/strict';
import { afterEach, it } from 'node:test';
import type { CoordinateInfo, ModelSpatialReference } from '@ifc-lite/geometry';
import type { FederatedModel } from '@/store';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import { cleanup, click, render, settle, waitFor } from '@/test/render.js';
import { resetFeaturesForTest } from '@/lib/features';
import { en } from '@/i18n/en';
import { spatialReferenceFromIfc } from '@/lib/geo/ifc-spatial-reference';
import { SiteContextSection } from './SiteContextSection';

const initialState = useViewerStore.getState();
const FRAME: CoordinateInfo = {
  originShift: { x: 0, y: 0, z: 0 },
  originalBounds: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 10, z: 5 } },
  shiftedBounds: { min: { x: -5, y: 0, z: -5 }, max: { x: 5, y: 10, z: 5 } },
  hasLargeCoordinates: false,
};

afterEach(async () => {
  cleanup();
  resetFeaturesForTest();
  useViewerStore.setState(initialState, true);
  await settle();
});

it('offers an explicit LN02 declaration when height is unknown and calls the supplied georeference edit path', async () => {
  const base = spatialReferenceFromIfc({
    mapConversion: { id: 1, sourceCRS: 2, targetCRS: 3, eastings: 2_600_000, northings: 1_200_000, orthogonalHeight: 500 },
    projectedCRS: { id: 3, name: 'EPSG:2056', mapUnitScale: 1 },
    lengthUnitScale: 1,
    coordinateInfo: FRAME,
  });
  const scanReference = {
    ...base,
    sourceMetadata: { ...base.sourceMetadata, format: 'las' },
  } as ModelSpatialReference;
  const scan = {
    ...fixtureModel('scan'),
    ifcDataStore: undefined,
    loadedAt: 1,
    spatialReference: scanReference,
    geometryResult: { meshes: [], coordinateInfo: FRAME },
  } as unknown as FederatedModel;
  useViewerStore.setState({
    models: new Map([['scan', scan]]),
    activeModelId: 'scan',
    siteContextModels: new Map(),
  });

  let confirmed = 0;
  const ui = render(<SiteContextSection modelId="scan" editable onConfirmVerticalDatum={() => { confirmed++; }} />);
  const declareButton = () => [...ui.querySelectorAll('button')].find((button) => button.textContent?.trim() === en['siteContext.refusal.declareLn02']);
  await waitFor(() => Boolean(declareButton()), 'height-unknown refusal offers the explicit declaration');
  click(declareButton()!);
  assert.equal(confirmed, 1, 'the declaration uses the supplied projectedCRS edit callback');
});
