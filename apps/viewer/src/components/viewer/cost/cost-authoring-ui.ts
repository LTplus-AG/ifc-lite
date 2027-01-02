/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TranslationKey, TranslationParameters } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import type { CostEstimatePreview, CostQuantityBasis } from '@/lib/cost/cost-estimate-generator';
import {
  permissionBlockKey,
  type CostAuthoringEligibility,
} from '@/lib/cost/cost-estimate-writer';

type TFunction = (key: TranslationKey, params?: TranslationParameters) => string;

/** Map a cost-authoring refusal to its localized message, or `undefined` when eligible. */
export function costAuthoringBlockMessage(
  eligibility: CostAuthoringEligibility,
  t: TFunction,
): string | undefined {
  if (eligibility.eligible) return undefined;
  switch (eligibility.reason.kind) {
    case 'ifc2x3': return t('costEstimate.empty.blockedIfc2x3');
    case 'unsupported-schema': return t('costEstimate.empty.blockedUnsupportedSchema', { schema: eligibility.reason.schema });
    case 'no-source': return t('costEstimate.empty.unavailableMessage');
    case 'no-model': return t('costEstimate.empty.loadModelTitle');
    case 'permission': return t(permissionBlockKey(eligibility.reason.denial));
  }
}

export function missingBasisPhrase(
  basis: Exclude<CostQuantityBasis, 'count'> | 'mixed',
  t: TFunction,
): string {
  switch (basis) {
    case 'area': return t('costEstimate.dialog.missingBasisArea');
    case 'volume': return t('costEstimate.dialog.missingBasisVolume');
    case 'length': return t('costEstimate.dialog.missingBasisLength');
    case 'mixed': return t('costEstimate.dialog.missingBasisMixed');
  }
}

/** Localized `IfcCostItem.Description` recording partial element coverage for a physical basis. */
export function formatPartialCoverageDescription(
  measuredCount: number,
  totalCount: number,
  missingCount: number,
  basis: Exclude<CostQuantityBasis, 'count'>,
  locale: string,
  t: TFunction,
): string {
  return t('costEstimate.dialog.partialItemDescription', {
    measured: formatLocaleNumber(locale, measuredCount),
    total: formatLocaleNumber(locale, totalCount),
    missing: formatLocaleNumber(locale, missingCount),
    missingBasis: missingBasisPhrase(basis, t),
  });
}

/** Localized honest summary subtitle for `CreateCostEstimateDialog`. */
export function formatEstimateSummarySubtitle(
  preview: CostEstimatePreview,
  locale: string,
  t: TFunction,
): string {
  if (preview.pricedRowCount === 0) return t('costEstimate.dialog.summaryEnterRateHint');
  if (preview.pricedMissingElementCount === 0) {
    return t('costEstimate.dialog.summaryCounts', {
      count: preview.pricedRowCount,
      elements: formatLocaleNumber(locale, preview.pricedElementCount),
    });
  }
  const missingBases = Object.keys(preview.missingByBasis) as Array<Exclude<CostQuantityBasis, 'count'>>;
  const basisKey = missingBases.length === 1 ? missingBases[0] : 'mixed';
  return t('costEstimate.dialog.summaryCountsPartial', {
    count: preview.pricedRowCount,
    measured: formatLocaleNumber(locale, preview.pricedMeasuredElementCount),
    total: formatLocaleNumber(locale, preview.pricedElementCount),
    missing: formatLocaleNumber(locale, preview.pricedMissingElementCount),
    missingBasis: missingBasisPhrase(basisKey, t),
  });
}
