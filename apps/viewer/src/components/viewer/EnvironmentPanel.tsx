/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Environment panel — one place for sky, lighting and the sun-path study,
 * aware of which rendering path is active (#5506: the docked side panel
 * that replaced the floating "Sun & Sky" panel, `SunSkyPanel.tsx`):
 *
 *   • Standalone (WebGPU): lighting preset + exposure shape the model's
 *     shading, Sky draws the procedural sky, and the sun study drives the
 *     real sun direction when a site is available.
 *   • World context (Cesium): the model is composited into Cesium, which
 *     lights the scene from its sun and atmosphere — so preset/exposure
 *     hide and Sky toggles the atmosphere instead. The study adds the
 *     sun-path dome and real cast shadows.
 *
 * Docks in the right pane like every other side panel (`renderPanelBody`,
 * registry id `environment`) — no drag, no floating mount, no self-owned
 * open/collapse state; the sidebar shows or hides the whole panel.
 */

import { Sun, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { useViewerStore } from '@/store';
import { useEffectiveSkyEnabled } from '@/hooks/useEffectiveSkyEnabled';
import type { CesiumDataSource } from '@/store/slices/cesiumSlice';
import { GroundXrayControls } from './GroundXrayControls';
import { CustomBasemapEditor } from './CustomBasemapEditor';
import { CustomTilesetEditor } from './CustomTilesetEditor';
import { LIGHTING_PRESETS, LIGHTING_PRESET_ORDER, isLightingPresetId } from '@/lib/lighting-presets';
import { LightingTrimControls } from './LightingTrimControls';
import { ShadowControls } from './ShadowControls';
import { SunTimeControls } from './SunTimeControls';
import { SolarStudyControls } from './solar/SolarStudyControls';
import { useTranslation } from '@/i18n';
import type { TranslationKey } from '@/i18n';

/** `labelKey`/`hintKey` data table (`sectionConstants.ts`'s `AXIS_INFO` pattern). */
const CONTEXT_SOURCES: Array<{ value: CesiumDataSource; labelKey: TranslationKey; hintKey: TranslationKey }> = [
  { value: 'osm-map', labelKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.osmMap.label', hintKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.osmMap.hint' },
  { value: 'osm-buildings', labelKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.osmBuildings.label', hintKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.osmBuildings.hint' },
  { value: 'google-photorealistic', labelKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.photorealistic.label', hintKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.photorealistic.hint' },
  { value: 'custom', labelKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.custom.label', hintKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.custom.hint' },
  { value: 'custom-3dtiles', labelKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.custom3dTiles.label', hintKey: 'viewportLighting.sunSkyPanel.cesium.contextSources.custom3dTiles.hint' },
];

interface EnvironmentPanelProps {
  onClose?: () => void;
}

export function EnvironmentPanel({ onClose }: EnvironmentPanelProps) {
  const setSkyEnabled = useViewerStore((s) => s.setEnvSkyEnabled);
  const preset = useViewerStore((s) => s.envPreset);
  const setPreset = useViewerStore((s) => s.setEnvPreset);

  const hasSunDirection = useViewerStore((s) => !!s.solarSunDirection);
  const studying = useViewerStore((s) => s.solarEnabled);
  const cesiumEnabled = useViewerStore((s) => s.cesiumEnabled && s.cesiumAvailable);
  // Cesium-context "on by default until the user says otherwise" (#4771):
  // the toggle below only renders in that context, so this is always the
  // effective on-screen state, not the raw persisted flag.
  const skyEnabled = useEffectiveSkyEnabled();
  const dataSource = useViewerStore((s) => s.cesiumDataSource);
  const setDataSource = useViewerStore((s) => s.setCesiumDataSource);

  const { t } = useTranslation();

  return (
    <div className="flex h-full flex-col">
      {/* House header — icon, title, close, the same shape as every other
          docked side panel (Location zones, Load report, Cost). */}
      <div className="flex items-center gap-2 border-b p-3">
        <Sun className="h-4 w-4 text-muted-foreground" />
        <span className="flex-1 text-sm font-medium">{t('viewportLighting.sunSkyPanel.header.title')}</span>
        {onClose && (
          <IconButton label={t('viewportLighting.sunSkyPanel.header.closeTitle')} className="h-6 w-6" onClick={onClose}>
            <X className="h-3.5 w-3.5" />
          </IconButton>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-2 text-xs">
        <SolarStudyControls />
        {/* Environment — the preset IS the whole look: every preset except
            Default brings its own sky. In the world context the model is
            lit by Cesium's sun instead, so the choice becomes a single
            Sky switch (on by default there, #4771 — a persisted choice
            still wins). */}
        {cesiumEnabled ? (
          <>
            <div className="flex items-center gap-1">
              <ToggleChip
                label={t('viewportLighting.sunSkyPanel.cesium.skyToggleLabel')}
                active={skyEnabled}
                onClick={() => setSkyEnabled(!skyEnabled)}
                title={t('viewportLighting.sunSkyPanel.cesium.skyToggleTitle')}
              />
              <span className="flex-1 px-1 text-2xs leading-tight text-muted-foreground">
                {t('viewportLighting.sunSkyPanel.cesium.lightingHint')}
              </span>
            </div>
            {/* Base map — pick the real-world backdrop. Photorealistic can
                be overwhelming; the plain OSM map is a simple flat
                alternative (#1744). Lives here (not just in the sun study)
                so the choice is available whenever the world context is on. */}
            <label className="flex flex-col gap-0.5">
              <span className="text-2xs uppercase tracking-wider text-muted-foreground">{t('viewportLighting.sunSkyPanel.cesium.baseMapLabel')}</span>
              <select
                aria-label={t('viewportLighting.sunSkyPanel.cesium.baseMapAria')}
                value={dataSource}
                onChange={(e) => setDataSource(e.target.value as CesiumDataSource)}
                title={t(CONTEXT_SOURCES.find((s) => s.value === dataSource)?.hintKey ?? 'viewportLighting.sunSkyPanel.cesium.contextSources.osmMap.hint')}
                className="w-full bg-muted/40 rounded px-1.5 py-1 border text-foreground text-2xs"
              >
                {CONTEXT_SOURCES.map((src) => (
                  <option key={src.value} value={src.value}>{t(src.labelKey)}</option>
                ))}
              </select>
            </label>
            <GroundXrayControls source={dataSource} />
            {dataSource === 'custom' && <CustomBasemapEditor />}
            {dataSource === 'custom-3dtiles' && <CustomTilesetEditor />}
          </>
        ) : (
          <label className="flex flex-col gap-0.5">
            <span className="text-2xs uppercase tracking-wider text-muted-foreground">{t('viewportLighting.sunSkyPanel.standalone.environmentLabel')}</span>
            <select
              aria-label={t('viewportLighting.sunSkyPanel.standalone.environmentAria')}
              value={preset}
              onChange={(e) => { if (isLightingPresetId(e.target.value)) setPreset(e.target.value); }}
              title={LIGHTING_PRESETS[preset].hint}
              className="w-full bg-muted/40 rounded px-1.5 py-1 border text-foreground text-2xs"
            >
              {LIGHTING_PRESET_ORDER.map((id) => (
                <option key={id} value={id}>
                  {LIGHTING_PRESETS[id].label}{id === 'default' ? t('viewportLighting.sunSkyPanel.standalone.noSkySuffix') : ''}
                </option>
              ))}
            </select>
          </label>
        )}

        {/* WebGPU shading trims (exposure + light hardness + terminator
            softness) — hidden in world-context mode, where Cesium lights. */}
        {!cesiumEnabled && <LightingTrimControls />}

        {/* Sun cast shadows (#2670) — standalone WebGPU only; Cesium casts
            its own in world-context. */}
        {!cesiumEnabled && !studying && <ShadowControls />}

        {/* Manual time-of-day sun (#2670) for models without georeference —
            the study overrides it when a site is available. */}
        {!cesiumEnabled && !(studying && hasSunDirection) && <SunTimeControls />}

      </div>
    </div>
  );
}

/** Small pill toggle button. */
function ToggleChip({ label, active, onClick, title }: {
  label: string; active: boolean; onClick: () => void; title?: string;
}) {
  return (
    <Button
      type="button"
      variant="toggle"
      size="segment"
      onClick={onClick}
      aria-pressed={active}
      title={title}
      className="py-1 font-semibold uppercase"
    >
      {label}
    </Button>
  );
}
