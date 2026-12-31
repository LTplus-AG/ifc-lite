/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useState } from 'react';
import { useTranslation } from '@/i18n';
import { useViewerStore } from '@/store';
import { showsGoogleMaps } from '@/store/slices/cesiumSlice';

/**
 * Google's outlined logo is their trademark, so this repository does not carry it. A deployment that
 * shows Google Maps copies it to this address (docs/guide/environment-variables.md).
 */
const logoAddress = () => `${import.meta.env?.BASE_URL ?? '/'}assets/google-maps-logo-outlined.svg`;

/**
 * Google's logo at the size and distance Google asks for, or its name where the deployment has no logo
 * file, and the statement which part of the picture is theirs. Stands in front of the data attribution
 * of the tiles.
 */
export function GoogleMapsMark() {
  const { t } = useTranslation();
  const [noLogo, setNoLogo] = useState(false);
  if (!useViewerStore(showsGoogleMaps)) return null;
  const name = t('cesiumGeo.google.logo');
  return (
    <div className="flex items-center gap-2.5 pt-2.5 pb-1.25 pl-2.5 text-2xs text-scrim-foreground [text-shadow:0_0_2px_black]">
      {noLogo
        ? <span translate="no" className="shrink-0 text-sm leading-4.5">{name}</span>
        : <img src={logoAddress()} alt={name} onError={() => setNoLogo(true)} className="h-4.5 w-auto shrink-0" />}
      <span>{t('cesiumGeo.google.parts')}</span>
    </div>
  );
}
