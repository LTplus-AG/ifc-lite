/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The location map's tiles come from an outside map service. A deploying
 * host can switch such requests off (`privacy.third-party`, see
 * `lib/features`); the map is then not mounted, so no tile is requested.
 * Its own module because `LocationMap.tsx` and its caller are at their size
 * budgets.
 */

import { Suspense } from 'react';
import { useTranslation } from '@/i18n';
import { isFeatureEnabled } from '@/lib/features';
import { lazyChunk } from '@/lib/lazy-chunk';
import { useViewerStore } from '@/store';
import { showsGoogleMaps } from '@/store/slices/cesiumSlice';
import type { LocationMapProps } from './LocationMap';

export type { PickedPosition } from './LocationMap';

const HostedLocationMap = lazyChunk(() => import('./LocationMap').then((m) => ({ default: m.LocationMap })));

export function LocationMap(props: LocationMapProps) {
  const { t } = useTranslation();
  const google = useViewerStore(showsGoogleMaps);
  if (!isFeatureEnabled('privacy.third-party')) return null;
  // Google Maps may not be shown beside another map.
  if (google) return <p className="px-3 py-2 text-2xs text-muted-foreground">{t('cesiumGeo.google.otherMaps')}</p>;
  return <Suspense fallback={null}><HostedLocationMap {...props} /></Suspense>;
}
