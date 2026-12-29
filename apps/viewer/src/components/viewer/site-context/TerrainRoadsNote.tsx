/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Checkbox } from '@/components/ui/checkbox';
import { registerEnglish, useTranslation } from '@/i18n';
import { siteRoadsEn } from '@/i18n/catalogues/site-roads.en';
import { useViewerStore } from '@/store';
import { IssueList } from './IssueList';
import { StreetscapeReach } from './StreetscapeCredit';

registerEnglish(siteRoadsEn);

/** The roads drawn on the terrain loaded for `modelId`, and what is missing from them. */
export function TerrainRoadsNote({ modelId }: { modelId: string }) {
  const { t } = useTranslation();
  const roads = useViewerStore(s => s.siteTerrainRoads);
  const visible = useViewerStore(s => s.siteRoadsVisible);
  if (roads?.modelId !== modelId) return null;
  const { drawn, failed, limitMetres, gapMetres, offGround, unstated, limitedRadius, reasons } = roads;
  return (
    <div className="space-y-1 text-2xs text-muted-foreground break-words" data-testid="terrain-roads">
      {drawn ? (
        <Checkbox
          containerClassName="text-xs"
          label={t('siteContext.worldwide.showLayer', { layer: t('siteContext.roads.title') })}
          checked={visible}
          onCheckedChange={checked => useViewerStore.getState().setSiteRoadsVisible(checked)}
        />
      ) : <p role={failed ? 'alert' : undefined} className={failed ? 'text-error' : undefined}>{t(failed ? 'siteContext.roads.failed' : 'siteContext.roads.none')}</p>}
      {limitMetres !== null && <p className="text-warn">{t('siteContext.roads.limit', { radius: Math.floor(limitMetres) })}</p>}
      {gapMetres >= 1 && <p>{t('siteContext.roads.gaps', { length: Math.round(gapMetres) })}</p>}
      {offGround > 0 && <p>{t('siteContext.roads.offGround', { count: offGround })}</p>}
      {unstated > 0 && <p>{t('siteContext.roads.unstated', { count: unstated })}</p>}
      {limitedRadius !== undefined && <p>{t('siteContext.plan.road')} <StreetscapeReach radius={limitedRadius} /></p>}
      <IssueList summary={t('siteContext.card.issues')} messages={failed ? [failed, ...reasons] : reasons} />
    </div>
  );
}
