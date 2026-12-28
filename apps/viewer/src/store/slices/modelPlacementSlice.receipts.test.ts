/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { useViewerStore } from '@/store';
import { fixtureModel } from '@/test/store-fixture';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';

const surveyed: SiteContextModelInfo = {
  kind: 'terrain', attribution: [], issues: [], complete: true, origin: [2_600_000, 1_200_000, 500],
  placementReceipt: {
    receipt_sha256: 'c'.repeat(64), horizontal_crs: 'EPSG:2056', vertical_crs: 'EPSG:5728', grid_digests: [], control_count: 3,
    horizontal_rmse_m: 0.01, vertical_rmse_m: 0.01, max_horizontal_error_m: 0.02, max_vertical_error_m: 0.02, passed: true, residuals: [],
  },
};
const receipt = () => useViewerStore.getState().siteContextModels.get('terrain')?.placementReceipt;
const angle = () => useViewerStore.getState().modelPlacement.placements.get('terrain')?.rotation.angle ?? 0;
const survey = () => useViewerStore.setState({ siteContextModels: new Map([['terrain', surveyed]]) });

describe('resetting a placement and the survey receipt (#14787)', () => {
  const initial = useViewerStore.getState();
  beforeEach(() => {
    useViewerStore.setState({ models: new Map([['terrain', fixtureModel('terrain')]]) });
    survey();
  });
  afterEach(() => useViewerStore.setState(initial, true));

  it('keeps the receipt of a model that goes back to where it was surveyed', () => {
    useViewerStore.getState().setModelRotation(['terrain'], { angle: 0.25, pivot: [0, 0, 0] });
    assert.equal(receipt(), undefined, 'turning it withdraws the receipt');
    survey();
    void useViewerStore.getState().resetModelTranslations(['terrain']);
    assert.equal(angle(), 0);
    assert.deepEqual(receipt(), surveyed.placementReceipt);
  });

  it('does not bring a withdrawn receipt back', () => {
    useViewerStore.getState().setModelRotation(['terrain'], { angle: 0.25, pivot: [0, 0, 0] });
    void useViewerStore.getState().resetModelTranslations(['terrain']);
    assert.equal(angle(), 0);
    assert.equal(receipt(), undefined);
  });
});
