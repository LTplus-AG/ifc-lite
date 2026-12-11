/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';
import { GeodeticTrustBadge } from './GeodeticTrustBadge';

const BASE_INFO: SiteContextModelInfo = {
  kind: 'terrain',
  attribution: [],
  issues: [],
  complete: true,
  origin: [2_600_000, 1_200_000, 500],
  heightAssumed: false,
  legacySwiss: false,
  snapshot: {
    frame: {
      crs: 'EPSG:2056',
      verticalCrs: 'EPSG:5728',
      axes: 'east-north-up',
      unit: 'metre',
      origin: [2_600_000, 1_200_000, 500],
    },
    sources: [],
    coverage: { status: 'complete', requestedExtent: null, receivedExtent: null, reasons: [] },
  },
};

describe('GeodeticTrustBadge', () => {
  it('renders contextual-assumed tier when a control receipt fails rather than survey-verified', () => {
    const html = renderToStaticMarkup(
      createElement(GeodeticTrustBadge, {
        info: BASE_INFO,
        receipt: {
          receipt_sha256: 'a'.repeat(64),
          horizontal_crs: 'EPSG:2056',
          vertical_crs: 'EPSG:5728',
          grid_digests: [],
          control_count: 2,
          horizontal_rmse_m: 0.42,
          vertical_rmse_m: 0.19,
          max_horizontal_error_m: 0.5,
          max_vertical_error_m: 0.25,
          passed: false,
          residuals: [],
        },
      }),
    );
    assert.match(html, /data-trust-tier="contextual-assumed"/);
    assert.match(html, /EPSG:2056 \/ EPSG:5728/);
  });

  it('renders survey-verified tier with receipt prefix when control certification passes', () => {
    const html = renderToStaticMarkup(
      createElement(GeodeticTrustBadge, {
        info: BASE_INFO,
        receipt: {
          receipt_sha256: 'deadbeef1234' + '0'.repeat(52),
          horizontal_crs: 'EPSG:2056',
          vertical_crs: 'EPSG:5728',
          grid_digests: ['g'.repeat(64)],
          control_count: 3,
          horizontal_rmse_m: 0.012,
          vertical_rmse_m: 0.008,
          max_horizontal_error_m: 0.02,
          max_vertical_error_m: 0.01,
          passed: true,
          residuals: [],
        },
      }),
    );
    assert.match(html, /data-trust-tier="survey-verified"/);
    assert.match(html, /#deadbeef1234/);
  });
});
