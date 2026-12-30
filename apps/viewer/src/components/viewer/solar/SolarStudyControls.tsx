/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { useId, useState, useSyncExternalStore } from 'react';
import { isPanelAvailable } from '@/lib/panels/availability';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Field } from '@/components/ui/field';
import { CompactSelect } from '@/components/ui/select';
import { useTranslation } from '@/i18n';
import { setStudyEnabled } from '@/lib/solar-enable';
import { isFeatureEnabled, subscribeFeatureSelection } from '@/lib/features';
import { toggleWorldContext } from '@/lib/geo/toggle-world';
import { useViewerStore } from '@/store';
import { SolarLocationControls } from './SolarLocationControls';
import { SolarTimeControls } from './SolarTimeControls';
import { SolarTransport } from './SolarToolbar';

export function SolarStudyControls() {
  const enabled = useViewerStore((s) => s.solarEnabled);
  const analysisAvailable = useSyncExternalStore(subscribeFeatureSelection, () => isPanelAvailable('solarAnalysis'));
  const titleId = useId();
  const [resetCount, setResetCount] = useState(0);
  const { t } = useTranslation();

  function toggleStudy() {
    setStudyEnabled(!useViewerStore.getState().solarEnabled);
  }

  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3 border-t pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={titleId} className="text-xs font-semibold">{t('viewportLighting.sunSkyPanel.sunStudy.title')}</h3>
        <Button type="button" variant="toggle" size="segment" className="min-h-7" aria-labelledby={titleId} aria-pressed={enabled} onClick={toggleStudy}>
          {enabled ? t('viewportLighting.sunSkyPanel.sunStudy.on') : t('viewportLighting.sunSkyPanel.sunStudy.off')}
        </Button>
      </div>
      {enabled && <>
        <SolarLocationControls />
        {analysisAvailable && <Button size="sm" variant="outline"
          onClick={() => { if (isPanelAvailable('solarAnalysis')) useViewerStore.getState().openWorkspacePanel('solarAnalysis'); }}>
          {t('solarAnalysis.analyse')}
        </Button>}
        <SolarTimeControls key={resetCount} />
        <PlaybackControls />
        <SceneControls onReset={() => {
          resetStudy();
          setResetCount((count) => count + 1);
        }} />
      </>}
    </section>
  );
}

function PlaybackControls() {
  const located = useViewerStore(s => Boolean(s.solarSunInfo));
  const mode = useViewerStore((s) => s.solarSweepMode);
  const speed = useViewerStore((s) => s.solarPlaybackSpeed);
  const daylightOnly = useViewerStore((s) => s.solarDaylightOnly);
  const { t, locale } = useTranslation();
  const number = new Intl.NumberFormat(locale);
  return (
    <fieldset className="space-y-2 border-t pt-2">
      <legend className="pr-2 font-medium">{t('viewportLighting.sunStudyControls.playback')}</legend>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SolarTransport />
        <fieldset aria-label={t('viewportLighting.sunStudyControls.sweepMode')} className="flex gap-1">
          {(['day', 'year'] as const).map((value) => (
            <Button key={value} type="button" variant="toggle" size="segment" className="min-h-7" aria-pressed={mode === value}
              onClick={() => {
                const state = useViewerStore.getState();
                state.setSolarPlaying(false);
                state.setSolarSweepMode(value);
              }}>
              {t(value === 'day' ? 'viewportLighting.sunSkyPanel.sunStudy.sweepModes.day.label' : 'viewportLighting.sunSkyPanel.sunStudy.sweepModes.year.label')}
            </Button>
          ))}
        </fieldset>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Field label={t('viewportLighting.sunStudyControls.speed')} className="flex-row items-center gap-1.5"
          labelClassName="text-xs font-normal">
          <CompactSelect className="w-auto px-1" value={speed} onValueChange={value => {
            const state = useViewerStore.getState();
            state.setSolarPlaying(false);
            state.setSolarPlaybackSpeed(value);
          }} options={[0.25, 0.5, 1, 2, 4].map(value => ({ value, label: `${number.format(value)}×` }))} />
        </Field>
        <label className="flex items-center gap-1.5">
          <Checkbox disabled={!located && !daylightOnly} checked={daylightOnly} onCheckedChange={(on) => {
            const state = useViewerStore.getState();
            state.setSolarPlaying(false);
            state.setSolarDaylightOnly(on);
          }} />
          {t('viewportLighting.sunStudyControls.daylightOnly')}
        </label>
      </div>
    </fieldset>
  );
}

function resetStudy() {
  const state = useViewerStore.getState();
  const defaults = useViewerStore.getInitialState();
  state.setSolarPlaying(false);
  state.setSolarManualSite(null);
  state.setSolarDateMs(defaults.solarDateMs);
  state.setSolarClockMode(defaults.solarClockMode);
  state.setSolarTimeZoneOverride(defaults.solarTimeZoneOverride);
  state.setSolarSweepMode(defaults.solarSweepMode);
  state.setSolarPlaybackSpeed(defaults.solarPlaybackSpeed);
  state.setSolarDaylightOnly(defaults.solarDaylightOnly);
  state.setSolarShowSunPath(defaults.solarShowSunPath);
  state.setSolarShowShadows(defaults.solarShowShadows);
}

function SceneControls({ onReset }: { onReset: () => void }) {
  const allowed = useSyncExternalStore(subscribeFeatureSelection, () => isFeatureEnabled('privacy.third-party'));
  const hasIonToken = useViewerStore((s) => Boolean(s.cesiumIonToken));
  const worldAvailable = useViewerStore((s) => s.cesiumAvailable);
  const worldEnabled = useViewerStore((s) => s.cesiumEnabled && s.cesiumAvailable);
  const source = useViewerStore((s) => s.cesiumDataSource);
  const dome = useViewerStore((s) => s.solarShowSunPath);
  const shadows = useViewerStore((s) => s.solarShowShadows);
  const { t } = useTranslation();
  const osmEnabled = worldEnabled && source === 'osm-buildings';

  return (
    <div className="flex flex-wrap items-center gap-1 border-t pt-2">
      {worldEnabled && <Button type="button" variant="toggle" size="segment" className="min-h-7" aria-pressed={dome} onClick={() => {
        const state = useViewerStore.getState();
        state.setSolarPlaying(false);
        state.setSolarShowSunPath(!state.solarShowSunPath);
      }}>
        {t('viewportLighting.sunSkyPanel.sunStudy.domeToggle')}
      </Button>}
      <Button type="button" variant="toggle" size="segment" className="min-h-7" aria-pressed={shadows} onClick={() => {
        const state = useViewerStore.getState();
        state.setSolarPlaying(false);
        state.setSolarShowShadows(!state.solarShowShadows);
      }}>
        {t('viewportLighting.sunSkyPanel.sunStudy.shadowsToggle')}
      </Button>
      {allowed && hasIonToken && <Button type="button" variant="toggle" size="segment" className="min-h-7" disabled={!worldAvailable && !osmEnabled} aria-pressed={osmEnabled} onClick={() => {
        if (!isFeatureEnabled('privacy.third-party')) return;
        const state = useViewerStore.getState();
        if (!state.cesiumIonToken || !state.cesiumAvailable) return;
        state.setSolarPlaying(false);
        if (!state.cesiumEnabled || osmEnabled) toggleWorldContext();
        if (!osmEnabled && useViewerStore.getState().cesiumEnabled) state.setCesiumDataSource('osm-buildings');
      }}>
        {t('viewportLighting.sunSkyPanel.cesium.contextSources.osmBuildings.label')}
      </Button>}
      <Button type="button" variant="outline" size="segment" className="ml-auto min-h-7" onClick={onReset}>
        {t('viewportLighting.sunStudyControls.reset')}
      </Button>
    </div>
  );
}
