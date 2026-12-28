/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { useTranslation } from '@/i18n';
import type { Building, ContextSettings, ContextView, Snapshot } from '@/lib/solar-analysis/surroundings-types';
import type { Site } from '@/lib/solar-analysis/types';
import { ContextReviewMap } from './ContextReviewMap';

/** `Input` brings a fixed height, a larger type size and a shadow; this compact field keeps none of them. */
const inputField = 'h-auto min-w-0 rounded border bg-background px-2 py-1 text-xs shadow-none';

function HorizonProfile({ horizon, observerHeight }: Pick<ContextView, 'horizon' | 'observerHeight'>) {
  const { t, locale } = useTranslation();
  if (!horizon.length) return null;

  const minimum = Math.min(...horizon);
  const maximum = Math.max(...horizon);
  const floor = Math.min(0, minimum);
  const range = Math.max(1, Math.max(0, maximum) - floor);
  const y = (angle: number) => 36 - 34 * (angle - floor) / range;
  const points = [...horizon, horizon[0]].map((angle, index) => `${index * 240 / horizon.length},${y(angle)}`).join(' ');
  const angle = (value: number) => `${value.toLocaleString(locale, { maximumFractionDigits: 1 })}°`;

  return <figure className="space-y-1">
    <figcaption className="flex flex-wrap justify-between gap-x-2">
      <span className="font-medium">{t('solarAnalysis.reviewHorizon')}</span>
      <span className="text-muted-foreground">{angle(minimum)} / {angle(maximum)}</span>
    </figcaption>
    <svg aria-hidden="true" viewBox="0 0 240 38" preserveAspectRatio="none"
      className="block h-12 w-full rounded border bg-muted text-primary">
      <line x1="0" y1={y(0)} x2="240" y2={y(0)} stroke="currentColor" opacity=".35" strokeDasharray="3 3" />
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
    <div aria-hidden="true" className="flex justify-between text-muted-foreground">
      <span>{t('solarAnalysis.reviewNorth')}</span><span>{t('solarAnalysis.reviewEast')}</span>
      <span>{t('solarAnalysis.reviewSouth')}</span><span>{t('solarAnalysis.reviewWest')}</span>
      <span>{t('solarAnalysis.reviewNorth')}</span>
    </div>
    <p className="text-muted-foreground">{t('solarAnalysis.reviewObserver', {
      height: observerHeight.toLocaleString(locale, { maximumFractionDigits: 1 }),
    })}</p>
  </figure>;
}

function BuildingRow({ building, excluded, override, setExcluded, setHeight }: {
  building: Building;
  excluded: boolean;
  override: number | undefined;
  setExcluded: (excluded: boolean) => void;
  setHeight: (height: number | undefined) => void;
}) {
  const { t } = useTranslation();
  const height = override ?? building.height;
  return <li className="space-y-1 border-b py-2 last:border-b-0">
    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
      <span className="min-w-0 break-words font-medium">{building.name}</span>
      <span className="text-muted-foreground">
        {building.estimated && t('solarAnalysis.reviewEstimated')}
        {building.estimated && building.duplicate && ' · '}
        {building.duplicate && t('solarAnalysis.reviewDuplicate')}
      </span>
    </div>
    <label className="flex w-fit items-center gap-1.5">
      <Checkbox checked={excluded} onCheckedChange={setExcluded}
        aria-label={t('solarAnalysis.reviewExcludeBuilding', { name: building.name })} />
      {t('solarAnalysis.reviewExclude')}
    </label>
    <form key={`${height}:${override}`} className="flex flex-wrap items-center gap-1.5" onSubmit={event => {
      event.preventDefault();
      const input = new FormData(event.currentTarget).get('height');
      const value = Number(input);
      if (Number.isFinite(value) && value > 0 && value <= 10_000 && value !== height) setHeight(value);
    }}>
      <Input aria-label={t('solarAnalysis.reviewBuildingHeight', { name: building.name })}
        title={t('solarAnalysis.height')} type="number" name="height" defaultValue={height}
        required step="any" min={Number.MIN_VALUE} max={10_000} className={`${inputField} w-20`} />
      <span>{t('solarAnalysis.metreUnit')}</span>
      <Button size="sm" variant="outline" type="submit" className="h-7 px-2 text-xs"
        aria-label={t('solarAnalysis.reviewApplyHeight', { name: building.name })}>{t('solarAnalysis.apply')}</Button>
      {override !== undefined && <Button size="sm" variant="ghost" type="button" className="h-7 px-2 text-xs"
        aria-label={t('solarAnalysis.reviewResetHeight', { name: building.name })}
        onClick={() => setHeight(undefined)}>{t('solarAnalysis.reviewReset')}</Button>}
    </form>
  </li>;
}

export function ContextReview({ view, snapshot, site, revise }: {
  view: ContextView;
  snapshot: Snapshot;
  site: Site;
  revise: (settings: ContextSettings) => void;
}) {
  const { t, locale } = useTranslation();
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const { settings } = snapshot;
  const excluded = useMemo(() => new Set(settings.excluded), [settings.excluded]);
  const { estimated, duplicates } = useMemo(() => {
    let estimatedCount = 0;
    let duplicateCount = 0;
    for (const building of view.buildings) {
      if (building.estimated && building.triangles.length) estimatedCount++;
      if (building.duplicate) duplicateCount++;
    }
    return { estimated: estimatedCount, duplicates: duplicateCount };
  }, [view.buildings]);
  const search = query.trim().toLocaleLowerCase(locale);
  const matches = useMemo(() => {
    if (!search) return view.buildings;
    return view.buildings.filter(building =>
      building.name.toLocaleLowerCase(locale).includes(search) ||
      building.key.toLocaleLowerCase(locale).includes(search));
  }, [view.buildings, locale, search]);

  return <section className="space-y-3 text-xs" aria-label={t('solarAnalysis.reviewTitle')}>
    <ContextReviewMap view={view} snapshot={snapshot} site={site} />
    <HorizonProfile horizon={view.horizon} observerHeight={view.observerHeight} />
    <div className="space-y-1">
      <output className="block text-muted-foreground">{t('solarAnalysis.reviewCounts', {
        estimated: estimated.toLocaleString(locale),
        duplicates: duplicates.toLocaleString(locale),
        excluded: excluded.size.toLocaleString(locale),
      })}</output>
      <Input type="search" className={`${inputField} w-full`} value={query} onChange={event => {setPage(0);setQuery(event.currentTarget.value);}}
        aria-label={t('solarAnalysis.reviewSearch')} placeholder={t('solarAnalysis.reviewSearch')} />
      {matches.length>30 && <div className="flex items-center justify-between">
        <Button size="segment" variant="outline" disabled={!page} onClick={()=>setPage(page-1)}>←</Button>
        <span>{page+1} / {Math.ceil(matches.length/30)}</span>
        <Button size="segment" variant="outline" disabled={(page+1)*30>=matches.length} onClick={()=>setPage(page+1)}>→</Button>
      </div>}
      {matches.length ? <ul className="max-h-64 overflow-auto pr-1">
        {matches.slice(page*30,page*30+30).map(building => <BuildingRow key={building.key} building={building}
          excluded={excluded.has(building.key)} override={settings.overrides[building.key]}
          setExcluded={value => revise({
            ...settings,
            excluded: value ? [...excluded, building.key] : settings.excluded.filter(key => key !== building.key),
          })}
          setHeight={height => {
            const overrides = { ...settings.overrides };
            if (height === undefined) delete overrides[building.key];
            else overrides[building.key] = height;
            revise({ ...settings, overrides });
          }} />)}
      </ul> : <output className="block text-muted-foreground">{t('solarAnalysis.reviewNoBuildings')}</output>}
    </div>
  </section>;
}
