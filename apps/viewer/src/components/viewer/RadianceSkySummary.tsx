/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import { useMemo } from 'react';
import { RADIANCE_DEFAULTS } from '@ifc-lite/export';
import { Label } from '@/components/ui/label';
import { useTranslation } from '@/i18n';
import { formatLocaleDate, formatLocaleNumber } from '@/i18n/intlFormat';
import { radianceExportSky, radianceStudySite } from '@/lib/export/radiance-export-site';
import { useViewerStore } from '@/store';

/** The date and place a Radiance export writes into the sky, shown before the export runs. */
export function RadianceSkySummary({ modelId }: { modelId: string }) {
  const { t, locale } = useTranslation();
  const study = useViewerStore((s) => radianceStudySite(s, modelId));
  const dateMs = useViewerStore((s) => s.solarDateMs);
  const store = useViewerStore((s) => s.models.get(modelId)?.ifcDataStore);
  const mutationVersion = useViewerStore((s) => s.mutationVersion);
  const sky = useMemo(
    () => radianceExportSky(useViewerStore.getState(), modelId),
    // The state is read in one go; these are the parts of it that change the answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [modelId, study, dateMs, store, mutationVersion],
  );
  const degrees = (value: number) => formatLocaleNumber(locale, value, { maximumFractionDigits: 4 });
  const source = study
    ? t('geometryExport.daylight.placeFromStudy')
    : sky.latitude === undefined
      ? t('geometryExport.daylight.placeMissing')
      : t('geometryExport.daylight.placeFromModel');

  return (
    <div className="grid gap-1 text-sm" data-radiance-sky>
      <div className="flex items-center gap-4">
        <Label className="w-32 text-muted-foreground">{t('geometryExport.daylight.dateLabel')}</Label>
        <span>{formatLocaleDate(locale, sky.date, {
          day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC', timeZoneName: 'short',
        })}</span>
      </div>
      <div className="flex items-center gap-4">
        <Label className="w-32 text-muted-foreground">{t('geometryExport.daylight.placeLabel')}</Label>
        <span>{t('geometryExport.daylight.placeCoordinates', {
          latitude: degrees(sky.latitude ?? RADIANCE_DEFAULTS.latitude),
          longitude: degrees(sky.longitude ?? RADIANCE_DEFAULTS.longitude),
        })}</span>
      </div>
      <p className="text-xs text-muted-foreground">{source} {t('geometryExport.daylight.dateHint')}</p>
    </div>
  );
}
