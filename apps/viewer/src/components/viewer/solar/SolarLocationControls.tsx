/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useTranslation } from '@/i18n';
import { isFeatureEnabled, subscribeFeatureSelection } from '@/lib/features';
import { placementFor } from '@/lib/model-placement/state';
import { useViewerStore } from '@/store';
import { LocationMap } from '../properties/location-map-gate';

const geographic = { id: 2, name: 'EPSG:4326' };

import type { ResolvedSite } from '@/lib/solar-analysis/host';

export function SolarLocationControls({ resolved }: { resolved?: ResolvedSite | null } = {}) {
  const { t } = useTranslation();
  const latitude = useViewerStore(s => resolved === undefined ? s.solarSunInfo?.latitude : resolved?.latitude);
  const longitude = useViewerStore(s => resolved === undefined ? s.solarSunInfo?.longitude : resolved?.longitude);
  const north = useViewerStore(s => resolved === undefined ? s.solarSunInfo?.siteNorth : resolved && !resolved.projected ? (Math.atan2(resolved.north[0], -resolved.north[2])*180/Math.PI+360)%360 : undefined);
  const assumed = useViewerStore(s => resolved === undefined ? s.solarSunInfo?.northAssumed : resolved?.assumed);
  const manual = useViewerStore(s => s.solarManualSite);
  const setSite = useViewerStore(s => s.setSolarManualSite);
  const world = useViewerStore(s => resolved === undefined ? s.cesiumEnabled && s.cesiumAvailable : resolved?.projected);
  const rotation = useViewerStore(s => placementFor(s.modelPlacement,
    s.anchorModelIdOverride ?? s.models.keys().next().value ?? '__legacy__').rotation.angle);
  // The form edits model-relative north, while the resolved site is in workspace coordinates.
  const modelNorth = manual?.north ?? (north === undefined ? 0 : (north + rotation * 180 / Math.PI) % 360);
  const northInput = useRef<HTMLInputElement>(null);
  const [map, setMap] = useState(false);
  const allowed = useSyncExternalStore(subscribeFeatureSelection, () => isFeatureEnabled('privacy.third-party'));
  if (!allowed && map) setMap(false);
  const origin = useMemo(() => ({
    id: 1, sourceCRS: 0, targetCRS: geographic.id, eastings: longitude ?? 0,
    northings: latitude ?? 0, orthogonalHeight: 0,
  }), [latitude, longitude]);
  const ready = latitude !== undefined && longitude !== undefined;
  const label = t('properties.locationMap.heading');
  return (
    <div className="space-y-1">
      {ready && <div className="flex flex-wrap justify-between gap-x-2 gap-y-0.5">
        <span className="min-w-0 break-words">{label}</span>
        <span className="min-w-0 break-words wrap-anywhere tabular-nums">{latitude.toFixed(5)}°, {longitude.toFixed(5)}°</span>
      </div>}
      {world && <p className="text-muted-foreground">{t('properties.studyLocation.context')}</p>}
      {assumed && <output>{t('properties.studyLocation.assumed')}</output>}
      {!world && (!ready || north !== undefined) && <>
        {!ready && <p>{t('properties.studyLocation.prompt')}</p>}
        <details open={!ready || undefined}>
          <summary className="cursor-pointer">{t('properties.studyLocation.apply')}</summary>
          <form key={JSON.stringify([latitude, longitude, modelNorth])} className="mt-2 space-y-2" onSubmit={event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            setSite({ latitude: Number(data.get('latitude')), longitude: Number(data.get('longitude')), north: Number(data.get('north')) });
          }}>
            {(['latitude', 'longitude', 'north'] as const).map(field => {
              const limit = field === 'latitude' ? 90 : field === 'longitude' ? 180 : 360;
              return <label className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1" key={field}>
                <span className="min-w-0 break-words">{t(`properties.studyLocation.${field}`)}</span>
                <Input ref={field === 'north' ? northInput : undefined} className="h-auto w-24 max-w-full rounded border bg-background p-1 text-xs shadow-none" type="number" name={field} required
                  min={-limit} max={limit} step="any" defaultValue={{ latitude, longitude, north: modelNorth }[field]} />
              </label>;
            })}
            <Button type="submit" size="segment">{t('properties.studyLocation.apply')}</Button>
          </form>
          {allowed && <Button type="button" variant="outline" size="segment" className="button-label"
            aria-pressed={map} onClick={() => setMap(isFeatureEnabled('privacy.third-party') && !map)}>{t('properties.locationMap.clickToPlacePin')}</Button>}
          {allowed && map && <LocationMap editable projectedCRS={geographic} mapConversion={origin}
            onApplyPosition={({ easting, northing }) => {
              const draft = northInput.current;
              if (!isFeatureEnabled('privacy.third-party') || !draft?.reportValidity()) return;
              setSite({ latitude: northing, longitude: easting, north: draft.valueAsNumber });
              setMap(false);
            }} />}
          {manual && <Button type="button" size="segment" variant="outline" onClick={() => setSite(null)}>
            {t('properties.studyLocation.reset')}
          </Button>}
        </details>
      </>}
    </div>
  );
}
