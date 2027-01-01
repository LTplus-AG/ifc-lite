/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';
import { GeodeticTrustBadge } from './GeodeticTrustBadge';

const VERIFIED_GRID_DIGEST = 'd'.repeat(64);

const BASE_SNAPSHOT: NonNullable<SiteContextModelInfo['snapshot']> = {
  frame: {
    crs: 'EPSG:2056',
    verticalCrs: 'EPSG:5728',
    axes: 'east-north-up',
    unit: 'metre',
    origin: [2_600_000, 1_200_000, 500],
  },
  sources: [],
  coverage: { status: 'complete', requestedExtent: null, receivedExtent: null, reasons: [] },
};

const BASE_INFO: SiteContextModelInfo = {
  kind: 'terrain',
  attribution: [],
  issues: [],
  complete: true,
  origin: [2_600_000, 1_200_000, 500],
  heightAssumed: false,
  legacySwiss: false,
  snapshot: BASE_SNAPSHOT,
};

const VERIFIED_INFO: SiteContextModelInfo = {
  ...BASE_INFO,
  snapshot: {
    ...BASE_SNAPSHOT,
    sources: [
      {
        id: 'src',
        providerId: 'swisstopo',
        datasetId: 'swissalti3d',
        release: '2024',
        frame: {
          crs: 'EPSG:2056',
          verticalCrs: 'EPSG:5728',
          horizontalUnitToMetres: 1,
          verticalUnitToMetres: 1,
          axes: ['east', 'north', 'up'],
        },
        operation: { kind: 'converted', description: 'grid', accuracyMetres: 0.05 },
        rights: { display: 'allow', analysis: 'allow', export: 'allow', offline: 'allow', cache: 'allow' },
        provenance: { grid_digests: [VERIFIED_GRID_DIGEST] },
      },
    ],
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
        info: VERIFIED_INFO,
        receipt: {
          receipt_sha256: 'deadbeef1234' + '0'.repeat(52),
          horizontal_crs: 'EPSG:2056',
          vertical_crs: 'EPSG:5728',
          grid_digests: [VERIFIED_GRID_DIGEST],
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

  it('does not promote to survey-verified when receipt grid_digests do not match snapshot sources (#13906)', () => {
    const html = renderToStaticMarkup(
      createElement(GeodeticTrustBadge, {
        info: BASE_INFO,
        receipt: {
          receipt_sha256: 'deadbeef1234' + '0'.repeat(52),
          horizontal_crs: 'EPSG:2056',
          vertical_crs: 'EPSG:5728',
          grid_digests: [VERIFIED_GRID_DIGEST],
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
    assert.match(html, /data-trust-tier="declared-frame"/);
  });

  it('downgrades survey-verified badge to contextual-assumed when placementEdited is true', () => {
    const html = renderToStaticMarkup(
      createElement(GeodeticTrustBadge, {
        info: VERIFIED_INFO,
        receipt: {
          receipt_sha256: 'deadbeef1234' + '0'.repeat(52),
          horizontal_crs: 'EPSG:2056',
          vertical_crs: 'EPSG:5728',
          grid_digests: [VERIFIED_GRID_DIGEST],
          control_count: 3,
          horizontal_rmse_m: 0.012,
          vertical_rmse_m: 0.008,
          max_horizontal_error_m: 0.02,
          max_vertical_error_m: 0.01,
          passed: true,
          residuals: [],
        },
        placementEdited: true,
      }),
    );
    assert.match(html, /data-trust-tier="contextual-assumed"/);
    assert.doesNotMatch(html, /#deadbeef1234/);
  });

  it('paints the verified and converted tiers with status roles, not hues (#13382)', () => {
    const boxClasses = (props: Parameters<typeof GeodeticTrustBadge>[0]) =>
      /class="([^"]*)"/.exec(renderToStaticMarkup(createElement(GeodeticTrustBadge, props)))?.[1].split(' ') ?? [];
    const verified = boxClasses({
      info: VERIFIED_INFO,
      receipt: {
        receipt_sha256: 'deadbeef1234' + '0'.repeat(52),
        horizontal_crs: 'EPSG:2056',
        vertical_crs: 'EPSG:5728',
        grid_digests: [VERIFIED_GRID_DIGEST],
        control_count: 3,
        horizontal_rmse_m: 0.012,
        vertical_rmse_m: 0.008,
        max_horizontal_error_m: 0.02,
        max_vertical_error_m: 0.01,
        passed: true,
        residuals: [],
      },
    });
    for (const role of ['border-ok-border', 'bg-ok-surface', 'text-ok']) assert.ok(verified.includes(role), role);
    const converted = boxClasses({ info: VERIFIED_INFO });
    for (const role of ['border-info-border', 'bg-info-surface', 'text-info']) assert.ok(converted.includes(role), role);
  });
});
