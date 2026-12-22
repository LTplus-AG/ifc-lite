/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useSyncExternalStore } from 'react';
import type { CesiumDataSource } from '@/store/slices/cesiumSlice';
import type { TranslationKey } from '@/i18n';
import { useTranslation } from '@/i18n';
import { isFeatureEnabled, subscribeFeatureSelection } from '@/lib/features';
import { useViewerStore } from '@/store';
import { GroundXrayControls } from '@/components/viewer/GroundXrayControls';
import { CustomBasemapEditor } from '@/components/viewer/CustomBasemapEditor';
import { CustomTilesetEditor } from '@/components/viewer/CustomTilesetEditor';

const SOURCES: Array<{ value: CesiumDataSource; labelKey: TranslationKey; hintKey: TranslationKey }> = [
  { value: 'osm-map', labelKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.osmMap.label', hintKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.osmMap.hint' },
  { value: 'osm-buildings', labelKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.osmBuildings.label', hintKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.osmBuildings.hint' },
  { value: 'google-photorealistic', labelKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.photorealistic.label', hintKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.photorealistic.hint' },
  { value: 'custom', labelKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.custom.label', hintKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.custom.hint' },
  { value: 'custom-3dtiles', labelKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.custom3dTiles.label', hintKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.custom3dTiles.hint' },
];

export function MapDisplayPanel() {
  const { t } = useTranslation();
  const thirdPartyEnabled = useSyncExternalStore(
    subscribeFeatureSelection,
    () => isFeatureEnabled('privacy.third-party'),
  );
  const source = useViewerStore((state) => state.cesiumDataSource);
  const setSource = useViewerStore((state) => state.setCesiumDataSource);

  if (!thirdPartyEnabled) return null;

  return (
    <div className="flex flex-col gap-2 p-3 text-xs">
      <label className="flex flex-col gap-1">
        <span className="text-2xs uppercase tracking-wider text-muted-foreground">{t('viewportLighting.sunSkyPanel.cesium.baseMapLabel')}</span>
        <select
          aria-label={t('viewportLighting.sunSkyPanel.cesium.baseMapAria')}
          value={source}
          onChange={(event) => setSource(event.target.value as CesiumDataSource)}
          title={t(SOURCES.find((item) => item.value === source)?.hintKey ?? SOURCES[0].hintKey)}
          className="w-full rounded border bg-muted/40 px-2 py-1.5 text-foreground"
        >
          {SOURCES.map((item) => <option key={item.value} value={item.value}>{t(item.labelKey)}</option>)}
        </select>
      </label>
      <GroundXrayControls source={source} />
      {source === 'custom' && <CustomBasemapEditor />}
      {source === 'custom-3dtiles' && <CustomTilesetEditor />}
    </div>
  );
}
