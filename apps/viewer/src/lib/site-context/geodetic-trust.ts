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

const SHA256_HEX = /^[a-f0-9]{64}$/i;

function normalizeCrs(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed.toUpperCase() : null;
}

function isValidSha256(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX.test(value);
}

function hasAssumedSource(info: SiteContextModelInfo): boolean {
  return (info.snapshot?.sources ?? []).some((source) => source.operation.kind === 'assumed');
}

function collectDeclaredSourceGridDigests(info: SiteContextModelInfo): Set<string> | null {
  const digests = new Set<string>();
  for (const source of info.snapshot?.sources ?? []) {
    const prov = source.provenance;
    const raw = prov.grid_digests ?? prov.gridDigests;
    if (raw === undefined) continue;
    if (!Array.isArray(raw) || !raw.every(isValidSha256)) return null;
    for (const digest of raw) digests.add(digest.toLowerCase());
  }
  return digests;
}

function collectVerifiedSourceGridDigests(info: SiteContextModelInfo): Set<string> {
  const sources = info.snapshot?.sources ?? [];
  if (sources.length === 0 || hasAssumedSource(info)) {
    return new Set();
  }
  const digests = new Set<string>();
  for (const source of sources) {
    if (
      source.operation.kind !== 'converted'
      || typeof source.operation.accuracyMetres !== 'number'
      || !Number.isFinite(source.operation.accuracyMetres)
      || source.operation.accuracyMetres < 0
    ) {
      continue;
    }
    const prov = source.provenance;
    const raw = prov.grid_digests ?? prov.gridDigests;
    if (Array.isArray(raw)) {
      for (const digest of raw) {
        if (isValidSha256(digest)) digests.add(digest.toLowerCase());
      }
    }
  }
  return digests;
}

function sameDigestSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

function isReceiptApplicable(
  receipt: GeodeticPlacementReceipt | null,
  info: SiteContextModelInfo,
  horizontalCrs: string | null,
  verticalCrs: string | null,
): receipt is GeodeticPlacementReceipt {
  if (!receipt) return false;
  const modelH = normalizeCrs(horizontalCrs);
  const modelV = normalizeCrs(verticalCrs);
  if (modelH === null || modelV === null) return false;
  if (normalizeCrs(receipt.horizontal_crs) !== modelH) return false;
  if (normalizeCrs(receipt.vertical_crs) !== modelV) return false;
  if (!Number.isInteger(receipt.control_count) || receipt.control_count <= 0) return false;
  if (!Number.isFinite(receipt.horizontal_rmse_m) || receipt.horizontal_rmse_m < 0) return false;
  if (!Number.isFinite(receipt.vertical_rmse_m) || receipt.vertical_rmse_m < 0) return false;
  if (!isValidSha256(receipt.receipt_sha256)) return false;
  if (!Array.isArray(receipt.grid_digests) || !receipt.grid_digests.every(isValidSha256)) return false;
  if (info.snapshot) {
    const declared = collectDeclaredSourceGridDigests(info);
    if (declared === null) return false;
    const receiptSet = new Set(receipt.grid_digests.map((digest) => digest.toLowerCase()));
    if (!sameDigestSet(receiptSet, declared)) return false;
  }
  return true;
}

export function assessSiteContextGeodeticTrust(
  info: SiteContextModelInfo,
  receipt?: GeodeticPlacementReceipt | null, options?: { placementEdited?: boolean },
): GeodeticTrustAssessment {
  const effectiveReceipt = receipt ?? info.placementReceipt ?? null;
  const frame = info.snapshot?.frame;
  const horizontalCrs = frame ? (frame.crs ?? null) : (info.legacySwiss ? 'EPSG:2056' : null);
  const verticalCrs = frame ? (frame.verticalCrs ?? null) : (info.legacySwiss ? 'EPSG:5728' : null);
  const verifiedSourceDigests = collectVerifiedSourceGridDigests(info);

  if (effectiveReceipt && effectiveReceipt.passed === false) {
    const validReceiptDigests = (effectiveReceipt.grid_digests ?? [])
      .filter(isValidSha256)
      .map((digest) => digest.toLowerCase());
    return {
      tier: 'contextual-assumed',
      horizontalCrs,
      verticalCrs,
      gridDigestCount: new Set([...validReceiptDigests, ...verifiedSourceDigests]).size,
      horizontalRmseM: effectiveReceipt.horizontal_rmse_m,
      verticalRmseM: effectiveReceipt.vertical_rmse_m,
      receiptSha256Prefix: effectiveReceipt.receipt_sha256.slice(0, 12),
    };
  }

  const hasPlacementCaveat = options?.placementEdited === true
    || info.heightAssumed === true
    || hasAssumedSource(info)
    || normalizeCrs(horizontalCrs) === null
    || normalizeCrs(verticalCrs) === null
    || info.issues.some((issue) => {
      const code = issue.code.toLowerCase();
      return code.includes('height')
        || code.includes('datum')
        || code.includes('accuracy')
        || code.includes('unlocated');
    });

  const receiptMatches = isReceiptApplicable(effectiveReceipt, info, horizontalCrs, verticalCrs);
  const sourceGridCount = verifiedSourceDigests.size;
  const verifiedReceiptDigests = receiptMatches
    ? effectiveReceipt.grid_digests.filter(isValidSha256).map((digest) => digest.toLowerCase())
    : [];
  const verifiedGridDigestCount = new Set([...verifiedReceiptDigests, ...verifiedSourceDigests]).size;

  if (receiptMatches && effectiveReceipt?.passed && !hasPlacementCaveat) {
    return {
      tier: 'survey-verified',
      horizontalCrs,
      verticalCrs,
      gridDigestCount: verifiedGridDigestCount,
      horizontalRmseM: effectiveReceipt.horizontal_rmse_m,
      verticalRmseM: effectiveReceipt.vertical_rmse_m,
      receiptSha256Prefix: effectiveReceipt.receipt_sha256.slice(0, 12),
    };
  }

  if (!hasPlacementCaveat && sourceGridCount > 0) {
    return {
      tier: 'grid-converted',
      horizontalCrs,
      verticalCrs,
      gridDigestCount: sourceGridCount,
      horizontalRmseM: null,
      verticalRmseM: null,
      receiptSha256Prefix: null,
    };
  }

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
    gridDigestCount: sourceGridCount,
    horizontalRmseM: null,
    verticalRmseM: null,
    receiptSha256Prefix: null,
  };
}
