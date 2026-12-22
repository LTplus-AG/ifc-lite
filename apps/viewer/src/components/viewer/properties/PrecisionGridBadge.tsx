/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Small badge in the GeoreferencingPanel header that tells the user
 * whether their CRS is using a precision NTv2/GeoTIFF datum-shift grid
 * (sub-decimeter accuracy) or the +towgs84 fallback (up to ~120 m error
 * for Bessel-based national grids like RD/NL, OSGB/UK, MGI/AT).
 *
 * Re-checks on a short interval so it flips from "loading" → "loaded"
 * after the grid finishes downloading without forcing the parent to
 * re-render.
 */

import { useEffect, useState } from 'react';
import { CheckCircle2, AlertTriangle } from 'lucide-react';
import { Spinner } from '@/components/ui/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  PRECISION_GRIDS,
  hasFailedPrecisionGrid,
  hasLoadedPrecisionGrid,
} from '@ifc-lite/geo/proj4';
import { useChanged } from '@/hooks/useChanged';
import { useTranslation } from '@/i18n';

interface PrecisionGridBadgeProps {
  crsName: string | undefined;
}

function extractEpsgCode(crsName: string | undefined): string | null {
  if (!crsName) return null;
  const match = crsName.match(/EPSG[:\s]*(\d+)/i);
  return match ? match[1] : null;
}

type BadgeState = 'loading' | 'loaded' | 'failed';

function readBadgeState(code: string | null): BadgeState {
  if (!code || !PRECISION_GRIDS[code]) return 'loading';
  if (hasLoadedPrecisionGrid(code)) return 'loaded';
  return hasFailedPrecisionGrid(code) ? 'failed' : 'loading';
}

export function PrecisionGridBadge({ crsName }: PrecisionGridBadgeProps) {
  const { t } = useTranslation();
  const code = extractEpsgCode(crsName);
  const spec = code ? PRECISION_GRIDS[code] : undefined;
  const [state, setState] = useState<BadgeState>(() => readBadgeState(code));
  // Another CRS has its own grid: never carry the previous grid's result over.
  if (useChanged([code])) setState(readBadgeState(code));

  useEffect(() => {
    if (!spec || state !== 'loading') return;
    // Poll every 250ms until the grid loader settles (success or failure).
    // Cheap — PRECISION_GRIDS lookup is O(1) and most CRSs never trigger
    // this path. Stops as soon as the grid resolves or the component
    // unmounts.
    const id = setInterval(() => {
      if (hasLoadedPrecisionGrid(code!)) {
        setState('loaded');
      } else if (hasFailedPrecisionGrid(code!)) {
        setState('failed');
      }
    }, 250);
    return () => clearInterval(id);
  }, [spec, state, code]);

  // CRS without a registered precision grid — accuracy depends entirely on
  // whether its +towgs84 is good (ETRS89/WGS84-aligned CRSs: yes; old
  // Bessel/Airy national grids: no). Don't show a badge for these.
  if (!spec) return null;

  if (state === 'loaded') {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-2xs font-medium border border-ok-border bg-ok-surface text-ok shrink-0">
            <CheckCircle2 className="h-2.5 w-2.5" />
            {t('properties.precisionGrid.loadedBadge')}
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="text-xs max-w-xs">
          <div>{t('properties.precisionGrid.loadedTooltip', { region: spec.region })}</div>
          <div className="mt-1 text-2xs opacity-80">
            {t('properties.precisionGrid.loadedDetail', { filename: spec.filename })}
          </div>
          <div className="mt-1 text-2xs opacity-80">{spec.attribution.text} · {spec.attribution.licence}</div>
        </TooltipContent>
      </Tooltip>
    );
  }

  if (state === 'failed') {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-2xs font-medium border border-danger-border bg-danger-surface text-danger shrink-0">
            <AlertTriangle className="h-2.5 w-2.5" />
            {t('properties.precisionGrid.failedBadge')}
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="text-xs max-w-xs">
          <div>{t('properties.precisionGrid.failedTooltip', { region: spec.region })}</div>
          <div className="mt-1 text-2xs opacity-80">
            {t('properties.precisionGrid.failedDetail', { host: 'cdn.proj.org' })}
          </div>
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 text-2xs font-medium border border-warn-border bg-warn-surface text-warn shrink-0">
          <Spinner className="h-2.5 w-2.5" />
          {t('properties.precisionGrid.loadingBadge')}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="text-xs max-w-xs">
        <div>{t('properties.precisionGrid.loadingTooltip', { region: spec.region })}</div>
        <div className="mt-1 text-2xs opacity-80">
          {t('properties.precisionGrid.loadingDetail')}
        </div>
      </TooltipContent>
    </Tooltip>
  );
}
