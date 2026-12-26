/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Picked-origin summary card and Apply action for `LocationMap`.
 */

import { Check, MapPin, Mountain, X } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { formatLocaleNumber, useTranslation } from '@/i18n';
import type { LatLon } from '@/lib/geo/reproject';
import { groundInModelFrame } from '@/lib/geo/ground-in-model-frame';
import type { GroundHeight } from '@/lib/geo/ground-height';
import { GroundHeightNote } from './ground-height-note';

export interface LocationMapPickedBarProps {
  pickedLatLon: LatLon;
  projectedCoords: { easting: number; northing: number } | null;
  projectionLoading: boolean;
  pickedGround: GroundHeight | null;
  heightsAreEllipsoidal?: boolean;
  elevationLoading: boolean;
  onApply: (() => void) | undefined;
  onClear: () => void;
}

export function LocationMapPickedBar({
  pickedLatLon,
  projectedCoords,
  projectionLoading,
  pickedGround,
  heightsAreEllipsoidal,
  elevationLoading,
  onApply,
  onClear,
}: LocationMapPickedBarProps) {
  const { t, locale } = useTranslation();

  return (
    <div className="bg-overlay-accent-soft border-t border-overlay-accent/40 px-3 py-2">
      <div className="flex items-center gap-2 mb-1.5">
        <MapPin className="h-3 w-3 text-overlay-accent shrink-0" />
        <span className="text-xs font-semibold text-foreground flex-1">
          {t('properties.locationMap.newPosition')}
        </span>
        <IconButton
          label={t('properties.locationMap.removePinTooltip')}
          size="icon-2xs"
          className="text-muted-foreground"
          onClick={onClear}
        >
          <X />
        </IconButton>
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-xs font-mono mb-2">
        <div className="text-muted-foreground">{t('properties.locationMap.latLon')}</div>
        <div className="text-foreground text-right">
          {formatLocaleNumber(locale, pickedLatLon.lat, { minimumFractionDigits: 6, maximumFractionDigits: 6 })}, {formatLocaleNumber(locale, pickedLatLon.lon, { minimumFractionDigits: 6, maximumFractionDigits: 6 })}
        </div>

        {projectedCoords && (
          <>
            <div className="text-muted-foreground">{t('properties.locationMap.easting')}</div>
            <div className="text-foreground text-right tabular-nums">
              {formatLocaleNumber(locale, projectedCoords.easting, { minimumFractionDigits: 3, maximumFractionDigits: 3 })}
            </div>
            <div className="text-muted-foreground">{t('properties.locationMap.northing')}</div>
            <div className="text-foreground text-right tabular-nums">
              {formatLocaleNumber(locale, projectedCoords.northing, { minimumFractionDigits: 3, maximumFractionDigits: 3 })}
            </div>
          </>
        )}

        <div title={t('properties.locationMap.terrainHeightHelp')} className="text-muted-foreground flex items-center gap-1">
          <Mountain className="h-2.5 w-2.5" />
          {t('properties.locationMap.elevation')}
        </div>
        <div className="text-foreground text-right tabular-nums">
          {elevationLoading ? (
            <Spinner className="h-2.5 w-2.5 inline" />
          ) : pickedGround?.ok ? (
            t('properties.locationMap.elevationMeters', { value: formatLocaleNumber(locale, groundInModelFrame(pickedGround.height, pickedLatLon, heightsAreEllipsoidal), { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })
          ) : (
            <span className="text-muted-foreground">—</span>
          )}
        </div>
      </div>

      {pickedGround && !elevationLoading && (
        <div className="mb-2">
          <GroundHeightNote ground={pickedGround} />
          {pickedGround.ok && heightsAreEllipsoidal && (
            <p className="text-xs text-muted-foreground">{t('properties.georef.groundEllipsoidal')}</p>
          )}
        </div>
      )}
      {!projectedCoords && (
        <output className="block text-xs text-muted-foreground">
          {t(projectionLoading ? 'properties.locationMap.resolvingCoordinates' : 'properties.locationMap.pickProjectionFailed')}
        </output>
      )}
      {onApply && projectedCoords && (
        <Button
          type="button"
          size="sm"
          onClick={onApply}
          disabled={elevationLoading}
          className="h-auto min-h-7 w-full gap-1.5 whitespace-normal bg-overlay-accent px-2 py-1.5 font-semibold text-overlay-halo hover:bg-overlay-accent/90 [&_svg]:size-3"
        >
          <Check />
          {pickedGround?.ok
            ? t('properties.locationMap.applyToEastingsNorthingsHeight')
            : t('properties.locationMap.applyToEastingsNorthings')}
        </Button>
      )}
    </div>
  );
}
