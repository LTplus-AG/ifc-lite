/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The Georeferencing panel's world-view section (Cesium overlay active): the
 * open-terrain ground height with its OrthogonalHeight snap, the vertical-datum
 * switch, and the lazy-loaded globe placement control.
 */

import { Suspense } from 'react';
import { PlainButton } from '@/components/ui/plain-button';
import { lazyChunk } from '@/lib/lazy-chunk';
import { Mountain } from 'lucide-react';
import { Checkbox } from '@/components/ui/checkbox';
import { TEXT_LINK_CLASS } from '@/components/ui/text-link';
import { useViewerStore } from '@/store';
import { useTranslation } from '@/i18n';
import { formatLocaleNumber } from '@/i18n/intlFormat';
import { GroundHeightNote } from './ground-height-note';

const GlobePlacementControl = lazyChunk(() => import('./GlobePlacementControl'));

export function WorldViewSettings({ onSetOrthogonalHeight }: {
  /** Snap OrthogonalHeight to the ground height; omitted when the georeference is not editable. */
  onSetOrthogonalHeight?: (terrainSaveHeight: number) => void;
}) {
  const { t, locale } = useTranslation();
  const cesiumTerrainHeight = useViewerStore((s) => s.cesiumTerrainHeight);
  // The same height in the model's own height frame (#1456).
  const cesiumTerrainSaveHeight = useViewerStore((s) => s.cesiumTerrainSaveHeight);
  const ground = useViewerStore((s) => s.cesiumTerrainSource);
  const heightsAreEllipsoidal = useViewerStore((s) => s.cesiumHeightsAreEllipsoidal);
  const setHeightsAreEllipsoidal = useViewerStore((s) => s.setCesiumHeightsAreEllipsoidal);
  const metres = (value: number) => formatLocaleNumber(locale, value, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return (
    <div className="px-3 py-1.5 border-t border-border space-y-1">
      <div className="flex items-center gap-2 @max-3xs/panel:flex-wrap">
        <Mountain className="h-3 w-3 text-muted-foreground shrink-0" />
        <span className="text-xs text-muted-foreground flex-1 @max-3xs/panel:min-w-0">{t('properties.georef.groundHeight')}</span>
        {cesiumTerrainHeight !== null ? (
          <span className="text-xs font-mono text-foreground">
            {t('properties.georef.heightMeters', { value: metres(cesiumTerrainHeight) })}
          </span>
        ) : !ground && (
          <span className="text-xs font-mono text-muted-foreground">{t('properties.georef.queryingEllipsis')}</span>
        )}
      </div>
      {ground && <div className="ml-5 @max-3xs/panel:ml-0"><GroundHeightNote ground={ground} /></div>}
      {ground?.ok && heightsAreEllipsoidal && (
        <p className="ml-5 @max-3xs/panel:ml-0 text-xs text-muted-foreground">{t('properties.georef.groundEllipsoidal')}</p>
      )}
      {cesiumTerrainSaveHeight !== null && onSetOrthogonalHeight && (
        <div className="flex items-center gap-1 ml-5 @max-3xs/panel:ml-0">
          <PlainButton
            onClick={() => onSetOrthogonalHeight(cesiumTerrainSaveHeight)}
            className={`flex items-start gap-1 max-w-full min-w-0 text-left text-xs ${TEXT_LINK_CLASS}`}
          >
            <Mountain className="mt-0.5 h-2.5 w-2.5 shrink-0" />
            <span className="min-w-0 @max-3xs/panel:wrap-anywhere">
              {t('properties.georef.setOrthogonalHeightButton', { value: metres(cesiumTerrainSaveHeight) })}
            </span>
          </PlainButton>
        </div>
      )}
      {/* Vertical-datum interpretation: OrthogonalHeight is orthometric by
          spec, so we add the geoid undulation N to convert it to the
          ellipsoidal height Cesium expects (default). Allow opting out for
          the rare file whose heights are already ellipsoidal (#1355). */}
      <Checkbox
        checked={heightsAreEllipsoidal}
        onCheckedChange={setHeightsAreEllipsoidal}
        containerClassName="ml-5 @max-3xs/panel:ml-0"
        className="mt-0.5 h-3 w-3"
        label={<span className="text-xs text-muted-foreground">{t('properties.georef.heightsEllipsoidalLabel')}</span>}
        description={<span className="text-xs text-muted-foreground @max-3xs/panel:wrap-anywhere">{t('properties.georef.heightsEllipsoidalHelp')}</span>}
      />
      <Suspense fallback={null}><GlobePlacementControl /></Suspense>
    </div>
  );
}
