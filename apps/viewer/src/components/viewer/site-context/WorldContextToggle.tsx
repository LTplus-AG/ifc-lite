/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * One-click 3D World toggle. With a Google Maps key or the user's own ion token it also chooses
 * between photorealistic tiles and buildings. Enables sky/atmosphere alongside the globe
 * directly in the click handler (zero useEffect).
 */

import { Globe } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { isFeatureEnabled } from '@/lib/features';
import { useViewerStore } from '@/store';
import { offersPhotorealistic } from '@/store/slices/cesiumSlice';
import { Button } from '@/components/ui/button';
import { SegmentedControl } from '@/components/ui/segmented-control';

type WorldTileChoice = 'google-photorealistic' | 'osm-buildings';

/** `forBaseMap`: beside the base map's own source list, so it says what the switch is for instead of repeating the sources. */
export function WorldContextToggle({ forBaseMap = false }: { forBaseMap?: boolean }) {
  const { t } = useTranslation();
  const cesiumAvailable = useViewerStore((s) => s.cesiumAvailable);
  const cesiumEnabled = useViewerStore((s) => s.cesiumEnabled);
  const cesiumDataSource = useViewerStore((s) => s.cesiumDataSource);
  const photorealistic = useViewerStore(offersPhotorealistic);
  const setCesiumEnabled = useViewerStore((s) => s.setCesiumEnabled);
  const setCesiumDataSource = useViewerStore((s) => s.setCesiumDataSource);
  const setEnvSkyEnabled = useViewerStore((s) => s.setEnvSkyEnabled);

  if (!isFeatureEnabled('privacy.third-party') || !cesiumAvailable) return null;

  const toggle = () => {
    const next = !cesiumEnabled;
    setCesiumEnabled(next);
    if (next) setEnvSkyEnabled(true);
  };

  const activeSource = cesiumDataSource === 'osm-buildings' || cesiumDataSource === 'google-photorealistic'
    ? cesiumDataSource : undefined;

  return (
    <div className="space-y-1.5" data-testid="site-context-world-toggle">
      <Button
        type="button"
        size="sm"
        variant={cesiumEnabled ? 'default' : 'outline'}
        aria-pressed={cesiumEnabled}
        className="h-7 px-2 text-xs w-full justify-start"
        onClick={toggle}
      >
        <Globe className="h-3 w-3 shrink-0" />
        {t('siteContext.world3d.toggle')}
      </Button>
      {forBaseMap && !cesiumEnabled && <p className="text-2xs text-muted-foreground">{t('siteContext.world3d.baseMapHint')}</p>}
      {!forBaseMap && cesiumEnabled && photorealistic && (
        <SegmentedControl<WorldTileChoice>
          label={t('siteContext.world3d.source')}
          size="sm"
          value={activeSource}
          options={[
            { value: 'google-photorealistic', label: t('siteContext.world3d.photorealistic') },
            { value: 'osm-buildings', label: t('siteContext.world3d.osm') },
          ]}
          onValueChange={setCesiumDataSource}
        />
      )}
    </div>
  );
}
