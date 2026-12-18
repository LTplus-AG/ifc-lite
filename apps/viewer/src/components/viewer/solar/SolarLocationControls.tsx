/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { isFeatureEnabled, subscribeFeatureSelection } from '@/lib/features';
import { placementFor } from '@/lib/model-placement/state';
import { useViewerStore } from '@/store';
import { LocationMap } from '../properties/location-map-gate';

const geographic = { id: 2, name: 'EPSG:4326' };

export function SolarLocationControls() {
  const { t } = useTranslation();
  const latitude = useViewerStore(s => s.solarSunInfo?.latitude);
  const longitude = useViewerStore(s => s.solarSunInfo?.longitude);
  const north = useViewerStore(s => s.solarSunInfo?.siteNorth);
  const assumed = useViewerStore(s => s.solarSunInfo?.northAssumed);
  const manual = useViewerStore(s => s.solarManualSite);
  const setSite = useViewerStore(s => s.setSolarManualSite);
  const world = useViewerStore(s => s.cesiumEnabled && s.cesiumAvailable);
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
      {ready && <div className="flex justify-between gap-2">
        <span>{label}</span>
        <span className="tabular-nums">{latitude.toFixed(5)}°, {longitude.toFixed(5)}°</span>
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
              return <label className="flex items-center justify-between gap-2" key={field}>
                {t(`properties.studyLocation.${field}`)}
                <input ref={field === 'north' ? northInput : undefined} className="w-24 rounded border bg-background p-1" type="number" name={field} required
                  min={-limit} max={limit} step="any" defaultValue={{ latitude, longitude, north: modelNorth }[field]} />
              </label>;
            })}
            <Button type="submit" size="segment">{t('properties.studyLocation.apply')}</Button>
          </form>
          {allowed && <Button type="button" variant="outline" size="segment"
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
