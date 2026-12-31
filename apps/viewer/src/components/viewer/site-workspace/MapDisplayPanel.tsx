/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useSyncExternalStore } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { availableCesiumSource, type CesiumDataSource } from '@/store/slices/cesiumSlice';
import type { TranslationKey } from '@/i18n';
import { useTranslation } from '@/i18n';
import { isFeatureEnabled, subscribeFeatureSelection } from '@/lib/features';
import { useViewerStore } from '@/store';
import { Button } from '@/components/ui/button';
import { createLazyExportDialog } from '@/components/viewer/toolbar/lazy-export-dialog';
import { GroundXrayControls } from '@/components/viewer/GroundXrayControls';
import { WorldContextToggle } from '@/components/viewer/site-context/WorldContextToggle';
import { CustomBasemapEditor } from '@/components/viewer/CustomBasemapEditor';
import { CustomTilesetEditor } from '@/components/viewer/CustomTilesetEditor';

const SOURCES: Array<{ value: CesiumDataSource; labelKey: TranslationKey; hintKey: TranslationKey }> = [
  { value: 'osm-map', labelKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.osmMap.label', hintKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.osmMap.hint' },
  { value: 'osm-buildings', labelKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.osmBuildings.label', hintKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.osmBuildings.hint' },
  { value: 'google-photorealistic', labelKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.photorealistic.label', hintKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.photorealistic.hint' },
  { value: 'custom', labelKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.custom.label', hintKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.custom.hint' },
  { value: 'custom-3dtiles', labelKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.custom3dTiles.label', hintKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.custom3dTiles.hint' },
];

const IonTokenDialog = createLazyExportDialog(() => import('@/components/viewer/CesiumIonExportDialog').then((m) => ({ default: m.CesiumIonExportDialog })));

export function MapDisplayPanel() {
  const { t } = useTranslation();
  const thirdPartyEnabled = useSyncExternalStore(
    subscribeFeatureSelection,
    () => isFeatureEnabled('privacy.third-party'),
  );
  const source = useViewerStore((state) => state.cesiumDataSource);
  const ionToken = useViewerStore((state) => state.cesiumIonToken);
  const setSource = useViewerStore((state) => state.setCesiumDataSource);

  if (!thirdPartyEnabled) return null;

  const visibleSources = SOURCES.filter(({ value }) => availableCesiumSource(value, ionToken) === value);
  const displayedSource = availableCesiumSource(source, ionToken);

  return (
    <div className="flex flex-col gap-2 p-3 text-xs">
      <WorldContextToggle forBaseMap />
      <div className="flex flex-col gap-1">
        <span className="text-2xs uppercase tracking-wider text-muted-foreground">{t('viewportLighting.sunSkyPanel.cesium.baseMapLabel')}</span>
        <Select value={displayedSource} onValueChange={(value) => setSource(value as CesiumDataSource)}>
          <SelectTrigger
            aria-label={t('viewportLighting.sunSkyPanel.cesium.baseMapAria')}
            title={t(visibleSources.find((item) => item.value === displayedSource)?.hintKey ?? visibleSources[0].hintKey)}
            className="h-7 text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {visibleSources.map((item) => <SelectItem key={item.value} value={item.value}>{t(item.labelKey)}</SelectItem>)}
          </SelectContent>
        </Select>
        <IonTokenDialog
          surface="location_map"
          trigger={<Button variant="link" size="sm" className="h-auto justify-start p-0 text-2xs">{t('viewportLighting.sunSkyPanel.cesium.ionToken')}</Button>}
        />
      </div>
      <GroundXrayControls source={displayedSource} />
      {displayedSource === 'custom' && <CustomBasemapEditor />}
      {displayedSource === 'custom-3dtiles' && <CustomTilesetEditor />}
    </div>
  );
}
