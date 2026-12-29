/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Which regions have detailed layers and their height reference. Information only. */

import { useMemo } from 'react';
import { crsLabel, useEpsgIndex } from '@/hooks/useEpsgIndex';
import { useTranslation } from '@/i18n';
import type { RegionalCoverageLayer } from '@/lib/site-context/regional-coverage';
import { regionalCoverageSummary } from '@/lib/site-context/regional-coverage-summary';
import { useHeightLabel } from './useHeightLabel';

const LAYER_KEY = {
  terrain: 'siteContext.category.terrain',
  buildings: 'siteContext.category.buildings',
  parcel: 'siteContext.category.parcel',
} as const satisfies Record<RegionalCoverageLayer, string>;

export function RegionalCoverageSummary({ defaultOpen }: { defaultOpen: boolean }) {
  const { t } = useTranslation();
  const heightLabel = useHeightLabel();
  const epsg = useEpsgIndex();
  const entries = useMemo(() => regionalCoverageSummary(), []);

  return (
    <details open={defaultOpen} className="space-y-1.5 border-t border-border pt-2" data-testid="regional-coverage-summary">
      <summary className="cursor-pointer text-xs font-medium text-foreground">
        {t('siteContext.coverage.title')}
      </summary>
      <p className="text-2xs text-muted-foreground">{t('siteContext.coverage.intro')}</p>
      <ul className="space-y-1.5">
        {entries.map(entry => (
          <li key={entry.id} className="rounded border border-border p-1.5 space-y-0.5" data-region={entry.id}>
            <div className="flex flex-wrap items-baseline justify-between gap-1">
              <span className="min-w-0 text-xs font-medium text-foreground">{t(entry.regionKey)}</span>
              <span className="min-w-0 text-2xs font-mono text-muted-foreground">
                {entry.verticalCrs ? `${entry.crs} / ${crsLabel(epsg, heightLabel(entry.verticalCrs))}` : entry.crs}
              </span>
            </div>
            <p className="text-2xs text-foreground">{entry.layers.map(layer => t(LAYER_KEY[layer])).join(' · ')}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}
