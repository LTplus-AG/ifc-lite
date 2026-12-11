/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Classifies the geodetic placement trust level of a loaded site-context model
 * without ever overstating accuracy or hiding vertical-datum assumptions.
 */

import type { GeodeticPlacementReceipt } from '@ifc-lite/site-context';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';

export type GeodeticTrustTier =
  | 'survey-verified'
  | 'grid-converted'
  | 'declared-frame'
  | 'contextual-assumed';

export interface GeodeticTrustAssessment {
  readonly tier: GeodeticTrustTier;
  readonly horizontalCrs: string | null;
  readonly verticalCrs: string | null;
  readonly gridDigestCount: number;
  readonly horizontalRmseM: number | null;
  readonly verticalRmseM: number | null;
  readonly receiptSha256Prefix: string | null;
}

function sourceGridDigestCount(info: SiteContextModelInfo): number {
  const sources = info.snapshot?.sources ?? [];
  let count = 0;
  for (const source of sources) {
    const prov = source.provenance;
    const raw = prov.grid_digests ?? prov.gridDigests;
    if (Array.isArray(raw)) {
      count += raw.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0).length;
    }
  }
  return count;
}

export function assessSiteContextGeodeticTrust(
  info: SiteContextModelInfo,
  receipt?: GeodeticPlacementReceipt | null,
): GeodeticTrustAssessment {
  const effectiveReceipt = receipt ?? info.placementReceipt ?? null;
  const frame = info.snapshot?.frame;
  const horizontalCrs = frame ? (frame.crs ?? null) : (info.legacySwiss ? 'EPSG:2056' : null);
  const verticalCrs = frame ? (frame.verticalCrs ?? null) : (info.legacySwiss ? 'EPSG:5728' : null);
  const receiptDigests = effectiveReceipt?.grid_digests ?? [];
  const gridDigestCount = receiptDigests.length + sourceGridDigestCount(info);

  if (effectiveReceipt && effectiveReceipt.passed === false) {
    return {
      tier: 'contextual-assumed',
      horizontalCrs,
      verticalCrs,
      gridDigestCount,
      horizontalRmseM: effectiveReceipt.horizontal_rmse_m,
      verticalRmseM: effectiveReceipt.vertical_rmse_m,
      receiptSha256Prefix: effectiveReceipt.receipt_sha256.slice(0, 12),
    };
  }

  if (effectiveReceipt && effectiveReceipt.passed && horizontalCrs !== null) {
    return {
      tier: 'survey-verified',
      horizontalCrs,
      verticalCrs,
      gridDigestCount,
      horizontalRmseM: effectiveReceipt.horizontal_rmse_m,
      verticalRmseM: effectiveReceipt.vertical_rmse_m,
      receiptSha256Prefix: effectiveReceipt.receipt_sha256.slice(0, 12),
    };
  }

  if (gridDigestCount > 0 && horizontalCrs !== null && verticalCrs !== null && !info.heightAssumed) {
    return {
      tier: 'grid-converted',
      horizontalCrs,
      verticalCrs,
      gridDigestCount,
      horizontalRmseM: null,
      verticalRmseM: null,
      receiptSha256Prefix: null,
    };
  }

  const hasPlacementCaveat = info.heightAssumed === true
    || horizontalCrs === null
    || verticalCrs === null
    || info.issues.some((issue) =>
      issue.code.includes('height')
      || issue.code.includes('datum')
      || issue.code.includes('accuracy')
      || issue.code.includes('unlocated'),
    );

  if (!hasPlacementCaveat) {
    return {
      tier: 'declared-frame',
      horizontalCrs,
      verticalCrs,
      gridDigestCount: 0,
      horizontalRmseM: null,
      verticalRmseM: null,
      receiptSha256Prefix: null,
    };
  }

  return {
    tier: 'contextual-assumed',
    horizontalCrs,
    verticalCrs,
    gridDigestCount,
    horizontalRmseM: null,
    verticalRmseM: null,
    receiptSha256Prefix: null,
  };
}
