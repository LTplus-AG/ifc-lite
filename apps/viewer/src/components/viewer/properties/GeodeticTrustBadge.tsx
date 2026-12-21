/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Live Geodetic Trust HUD badge for a loaded site-context model.
 * Surfaces horizontal/vertical CRS, pinned grid digest count, and any
 * independent survey control receipt RMSE without overclaiming accuracy.
 */

import { ShieldAlert, ShieldCheck, ShieldQuestion } from 'lucide-react';
import type { GeodeticPlacementReceipt } from '@ifc-lite/site-context';
import { useTranslation } from '@/i18n';
import type { SiteContextModelInfo } from '@/store/slices/siteContextSlice';
import { assessSiteContextGeodeticTrust, type GeodeticTrustTier } from '@/lib/site-context/geodetic-trust';

type TrustLabelKey =
  | 'siteContext.trust.surveyVerified'
  | 'siteContext.trust.gridConverted'
  | 'siteContext.trust.declaredFrame'
  | 'siteContext.trust.contextualAssumed';

const TIER_STYLES: Record<GeodeticTrustTier, { box: string; labelKey: TrustLabelKey }> = {
  'survey-verified': {
    box: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    labelKey: 'siteContext.trust.surveyVerified',
  },
  'grid-converted': {
    box: 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300',
    labelKey: 'siteContext.trust.gridConverted',
  },
  'declared-frame': {
    box: 'border-border bg-muted/40 text-foreground',
    labelKey: 'siteContext.trust.declaredFrame',
  },
  'contextual-assumed': {
    box: 'border-warn-border bg-warn-surface text-foreground',
    labelKey: 'siteContext.trust.contextualAssumed',
  },
};

export function GeodeticTrustBadge({
  info,
  receipt, placementEdited,
}: {
  info: SiteContextModelInfo;
  receipt?: GeodeticPlacementReceipt | null; placementEdited?: boolean;
}) {
  const { t } = useTranslation();
  const assessment = assessSiteContextGeodeticTrust(info, receipt, placementEdited ? { placementEdited: true } : undefined);
  const style = TIER_STYLES[assessment.tier];
  const Icon = assessment.tier === 'survey-verified' || assessment.tier === 'grid-converted'
    ? ShieldCheck
    : assessment.tier === 'declared-frame'
      ? ShieldQuestion
      : ShieldAlert;
  const crsLabel = assessment.horizontalCrs
    ? `${assessment.horizontalCrs}${assessment.verticalCrs ? ` / ${assessment.verticalCrs}` : ''}`
    : t('siteContext.snapshot.local');
  const rmseLabel = assessment.horizontalRmseM !== null && assessment.verticalRmseM !== null
    ? t('siteContext.trust.rmse', {
        xy: assessment.horizontalRmseM.toFixed(3),
        z: assessment.verticalRmseM.toFixed(3),
      })
    : null;
  const hashLabel = assessment.receiptSha256Prefix ? `#${assessment.receiptSha256Prefix}` : null;
  const details = [crsLabel, rmseLabel, hashLabel].filter(Boolean).join(' · ');

  return (
    <div
      className={`mx-3 my-2 rounded border px-2.5 py-1.5 space-y-0.5 ${style.box}`}
      data-testid="geodetic-trust-badge"
      data-trust-tier={assessment.tier}
    >
      <div className="flex items-center gap-1.5 text-xs font-medium">
        <Icon className="h-3.5 w-3.5 shrink-0" />
        <span>{t(style.labelKey)}</span>
      </div>
      <p className="text-2xs font-mono opacity-85">{details}</p>
    </div>
  );
}
