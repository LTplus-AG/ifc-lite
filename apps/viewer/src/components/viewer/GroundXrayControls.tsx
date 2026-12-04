/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useTranslation } from '@/i18n';
import { MAX_GROUND_OPACITY, MIN_GROUND_OPACITY, supportsGroundXray } from '@/lib/geo/ground-xray';
import { useViewerStore } from '@/store';
import type { CesiumDataSource } from '@/store/slices/cesiumSlice';

export function GroundXrayControls({ source }: { source: CesiumDataSource }) {
  const { t } = useTranslation();
  const enabled = useViewerStore((s) => s.groundXrayEnabled);
  const opacity = useViewerStore((s) => s.groundOpacity);
  const setEnabled = useViewerStore((s) => s.setGroundXrayEnabled);
  const setOpacity = useViewerStore((s) => s.setGroundOpacity);
  const supported = supportsGroundXray(source);

  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        type="button"
        variant="toggle"
        size="segment"
        aria-pressed={supported && enabled}
        disabled={!supported}
        onClick={() => setEnabled(!enabled)}
        className="py-1 font-semibold uppercase"
      >
        {t('viewportLighting.sunSkyPanel.cesium.groundXray')}
      </Button>
      {!supported && (
        <p className="text-2xs text-muted-foreground">
          {t('viewportLighting.sunSkyPanel.cesium.groundXrayUnavailable')}
        </p>
      )}
      {supported && enabled && (
        <label className="flex w-full flex-col gap-1">
          <span>{t('viewportLighting.sunSkyPanel.cesium.groundOpacity')} <span aria-hidden="true">{opacity}%</span></span>
          <Input
            type="range"
            className="h-5 rounded-none border-0 p-0 shadow-none accent-primary"
            min={MIN_GROUND_OPACITY}
            max={MAX_GROUND_OPACITY}
            value={opacity}
            aria-label={t('viewportLighting.sunSkyPanel.cesium.groundOpacity')}
            aria-valuetext={`${opacity}%`}
            onChange={(event) => setOpacity(event.currentTarget.valueAsNumber)}
          />
        </label>
      )}
    </div>
  );
}
